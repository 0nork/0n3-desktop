/**
 * 0n3 DESKTOP (2026-11-09). Mike: "a desktop app that they download that adds a simple 'chat' floating icon on their desktop
 * that shows up on top of everything … a chat window that accesses 0n3, which essentially will use their desktop powered
 * AI — it will push the requests to 0n3 and 0n3 then carries all of the capability to run the requests."
 *
 * One download, three things:
 *   the BUBBLE   a small always-on-top button; click it (or ⌘⇧Space / Ctrl+Shift+Space) and the chat opens beside it
 *   the PANEL    https://0n3.app/chat — the person's 0n3 account, signed in once; a message is a desk run
 *   the DESK     the 0n3 desk agent (package 0nmcp, desk-agent.js) running as a child of this app: it claims runs for THIS
 *                computer and works them with the AI installed here (Claude Code, Codex, Gemini CLI)
 * The panel page hands this app a desk token ONCE (window.on3desktop.login) — it is written to ~/.0n/desk.json by the same
 * code `0n3 desk login` uses, and never shown again. Claude Code's turns call `0n3 desk ask/note/done`; there is no global
 * 0n3 command here, so the app writes a shim at ~/.0n/bin/0n3 that runs the bundled cli.js with this app's own Node.
 */
import { app, BrowserWindow, WebContentsView, Tray, Menu, globalShortcut, ipcMain, shell, screen, nativeImage, dialog } from 'electron';
import { spawn, execFileSync, execFile } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, writeFileSync, chmodSync, appendFileSync, unlinkSync, readFileSync, copyFileSync, statSync, watch, utimesSync } from 'node:fs';
import { join, dirname, basename, extname, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import { TermSession, TermLog, WORKSPACE, setAiContext } from './term-session.mjs';
import { History, newId } from './history.mjs';
import * as ai from './ai-setup.mjs';
import * as updater from './updater.mjs';
import { loopOrigins, mcpUrl, loginDecision, DEV_ORIGINS } from './door.mjs';
import * as keep from './keep.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// electron-builder leaves node_modules and the runner outside app.asar (asarUnpack) so a child Node process can read them.
const UNPACKED = HERE.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const PKG = join(UNPACKED, 'node_modules', '0nmcp');
const RUNNER = join(UNPACKED, 'agent-runner.mjs');
const PRELOAD = join(HERE, 'preload.cjs');
// The 0n3.app pages inside the full window get this one instead: no way into the app, only window.on3window = { full: true }.
const VIEW_PRELOAD = join(HERE, 'view-preload.cjs');
const ON3 = (process.env.ON3_URL || 'https://0n3.app').replace(/\/$/, '');
const HOME = os.homedir();
const LOG = join(HOME, '.0n', 'desk', 'app.log');
const WIN = process.platform === 'win32';
const SHIM = WIN ? join(HOME, '.0n', 'bin', '0n3.cmd') : join(HOME, '.0n', 'bin', '0n3');
const BUBBLE = 64; const PANEL = { w: 520, h: 720 };
const APP = join(HERE, 'app.html');
// The app's own installer for the AI programs (ai-setup.mjs): it fetches the official Node.js into ~/.0n/ai once and
// installs with that, so a computer with no Node, no npm and no terminal knowledge still gets Claude Code, Codex and Gemini CLI.
const AI = setAiContext(process.env.ON3_AI_CLEAN ? { extraDirs: [] } : {}); // ON3_AI_CLEAN: a proof run that sees only the PATH and the app's own installs
// PROOF RUNS of 0.12.0 (keep, the full window, sessions): no shim, no loopback door, no on3:// links, no global shortcuts, no
// AI installs and no real move / login item / shortcut. Run them with HOME=<tmp>, ON3_NO_AGENT=1 and --user-data-dir=<tmp>.
const PROOF = !!(process.env.ON3_KEEP_SHOT || process.env.ON3_FULL_SHOT);

const log = (s) => { try { mkdirSync(dirname(LOG), { recursive: true }); appendFileSync(LOG, `${new Date().toISOString()} ${s}\n`); } catch { /* */ } };
let deskMod = null;
const deskAgent = async () => deskMod || (deskMod = await import(pathToFileURL(join(PKG, 'desk-agent.js')).href));

/** The `0n3` command Claude Code's turns call, pointing at this app's Node and the bundled CLI. */
function writeShim() {
  mkdirSync(dirname(SHIM), { recursive: true });
  const cli = join(PKG, 'cli.js');
  if (WIN) writeFileSync(SHIM, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${cli}" %*\r\n`);
  else { writeFileSync(SHIM, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${cli}" "$@"\n`); chmodSync(SHIM, 0o755); }
  return SHIM;
}

// ── the desk agent, as a child of this app ───────────────────────────────────
let agent = null; let agentState = 'stopped'; let restartT = 0; let backoff = 5_000;
/**
 * ONE HELPER PER COMPUTER (2026-11-29, Mike agreed). The background helper (0n3-desk, started at login, self-updating) is
 * the worker: it keeps going when this window is closed. It writes ~/.0n/desk/helper.json every 30 s; while that is fresh
 * and its process is alive, this app is the window onto it and starts no helper of its own. Measured before: both ran,
 * each took three compute jobs, and six 4-hour ATLO solvers starved everything else. If the background helper is gone,
 * this app works the jobs itself until it is back (checked every minute), so a job never waits for nobody.
 */
const HELPER_ALIVE = join(os.homedir(), '.0n', 'desk', 'helper.json');
function backgroundHelper() {
  try {
    const h = JSON.parse(readFileSync(HELPER_ALIVE, 'utf8'));
    if (Date.now() - Date.parse(h.at) > 120_000) return null;
    try { process.kill(h.pid, 0); } catch (e) { if (e.code !== 'EPERM') return null; }
    return h;
  } catch { return null; }
}
let helperT = null;
function watchHelper() {
  if (helperT) return;
  helperT = setInterval(() => {
    const h = backgroundHelper();
    if (h && agent) { log(`background helper ${h.version} (pid ${h.pid}) is running: stopping this app's own helper`); clearTimeout(restartT); agent.kill(); agent = null; agentState = 'background'; refreshTray(); }
    else if (h && agentState !== 'background') { agentState = 'background'; refreshTray(); }
    else if (!h && !agent && agentState === 'background') { log('background helper gone: this app takes the jobs until it is back'); startAgent(); }
  }, 60_000);
}
async function startAgent() {
  if (process.env.ON3_NO_AGENT) { agentState = 'stopped'; return; } // proof runs on a machine whose desk is already working: never a second helper
  watchHelper();
  const bg = backgroundHelper();
  if (bg) { agentState = 'background'; refreshTray(); log(`background helper ${bg.version} (pid ${bg.pid}) does the jobs; not starting a second one`); return; }
  const { loadConfig } = await deskAgent();
  if (!loadConfig()?.token) { agentState = 'not signed in'; refreshTray(); return; }
  if (agent) return;
  const shim = writeShim();
  agent = spawn(process.execPath, [RUNNER], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ON3_DESK_EMBEDDED: '1', ON3_DESK_PKG: PKG, ON3_DESK_BIN: shim, ON3_URL: ON3 }, stdio: ['ignore', 'pipe', 'pipe'] });
  agentState = 'running'; refreshTray(); log(`agent start pid ${agent.pid}`);
  agent.stdout.on('data', (d) => log(`agent: ${String(d).trim()}`)); agent.stderr.on('data', (d) => log(`agent! ${String(d).trim()}`));
  agent.on('exit', (code) => {
    log(`agent exit ${code}`); agent = null;
    if (code === 3) { agentState = 'not signed in'; refreshTray(); return; } // the runner found no config
    if (agentState === 'background') return; // stopped on purpose: the background helper has the jobs
    agentState = 'restarting'; refreshTray();
    clearTimeout(restartT); restartT = setTimeout(() => { backoff = Math.min(backoff * 2, 120_000); startAgent(); }, backoff);
  });
  backoff = 5_000;
}
function stopAgent() { clearTimeout(restartT); if (agent) { agent.kill(); agent = null; } agentState = 'stopped'; refreshTray(); }

async function status() {
  const { loadConfig, AGENTS } = await deskAgent(); const cfg = loadConfig();
  return { loggedIn: !!cfg?.token, machine: cfg?.machine || os.hostname().replace(/\.local$/, ''), agent: cfg?.agent || 'claude_code', agentName: AGENTS[cfg?.agent || 'claude_code']?.name || 'Claude Code', running: agentState, version: app.getVersion(), platform: process.platform, url: ON3 };
}
/** Exactly what `0n3 desk login --token` does: check the token with 0n3, remember it, say hello, start working. */
async function login(token) {
  if (!/^0n_/.test(String(token || ''))) throw new Error('That is not an 0n token.');
  const { loadConfig, saveConfig, client, AGENTS } = await deskAgent();
  const prev = loadConfig() || {};
  const cfg = { ...prev, url: ON3, token, machine: prev.machine || os.hostname().replace(/\.local$/, ''), agent: AGENTS[prev.agent] ? prev.agent : 'claude_code' };
  const me = await client(cfg).call('/api/x/whoami');
  if (me.error) throw new Error(me.error);
  saveConfig(cfg); myTokenId = null; // Sessions asks again which key this computer now has
  await client(cfg).call('/api/desk/hello', { method: 'POST', body: JSON.stringify({ machine: cfg.machine, agent: cfg.agent, version: `desktop-${app.getVersion()}` }) }).catch(() => {});
  log(`signed in as ${me.account?.email || me.email || '?'} machine ${cfg.machine}`);
  await startAgent();
  setTimeout(() => provision('sign-in'), 500);
  setTimeout(() => keepQuestions({ skip: ['move'] }).catch((e) => log(`keep: ${e.message}`)), 5000); // now that it is signed in
  return status();
}
async function signOut() {
  stopAgent();
  const { CONFIG } = await deskAgent();
  try { unlinkSync(CONFIG); } catch { /* */ }
  myTokenId = null; refreshTray();
}

// ── first-run setup: find the AIs on this computer, put 0n3 inside each ─────────
const PATH_EXTRA = [join(HOME, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
const pathEnv = () => ({ ...process.env, PATH: [...(process.env.PATH || '').split(WIN ? ';' : ':'), ...(WIN ? [] : PATH_EXTRA)].filter(Boolean).join(WIN ? ';' : ':') });
function which(bin) {
  try { return execFileSync(WIN ? 'where' : 'sh', WIN ? [bin] : ['-c', `command -v ${bin}`], { encoding: 'utf8', env: pathEnv(), stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0] || null; } catch { return null; }
}
const setupMod = async () => import(pathToFileURL(join(PKG, 'desk-setup.js')).href);
async function detect() {
  const { detectClients } = await setupMod();
  const clients = detectClients({ platform: process.platform, home: HOME, env: process.env, exists: existsSync, which });
  log(`detect: ${clients.filter((c) => c.found).map((c) => c.key).join(', ') || 'nothing found'}`);
  return { platform: process.platform, clients };
}
/** Put 0n3 into one AI. Settings files are backed up beside the original before they change. */
async function connect(key, { token, mcp }) {
  if (!/^0n_/.test(String(token || ''))) throw new Error('No 0n3 key for this program.');
  const { planFor } = await setupMod();
  // the key goes beside 0n3's own address only (door.mjs mcpUrl): a caller cannot point the person's key at another server
  const where = mcpUrl(mcp, ON3); if (mcp && String(mcp) !== where) log(`connect ${key}: asked for ${String(mcp).slice(0, 120)}, wrote ${where}`);
  const plan = planFor(key, { platform: process.platform, home: HOME, env: process.env, token, mcp: where });
  if (plan.kind === 'file') {
    const existing = existsSync(plan.file) ? readFileSync(plan.file, 'utf8') : '';
    const next = plan.apply(existing);
    mkdirSync(dirname(plan.file), { recursive: true });
    if (existing) { const bak = `${plan.file}.0n3-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`; copyFileSync(plan.file, bak); }
    writeFileSync(plan.file, next);
    log(`connect ${key}: wrote ${plan.file}`);
    return { ok: true, did: 'file', file: plan.file };
  }
  if (plan.kind === 'command') {
    const bin = which(plan.bin); if (!bin) throw new Error(`${plan.bin} is not on this computer's PATH.`);
    // ASYNC on purpose (2026-11-10): execFileSync here blocked Electron's main process for up to 60 s per AI, which froze the
    // bubble, the panel and the loopback door at once — the "app freezes on Setup / Get" Mike saw.
    const run = (args) => new Promise((resolve) => execFile(bin, args, { encoding: 'utf8', env: pathEnv(), timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => resolve(err ? { ok: false, out: `${stdout || ''}${stderr || ''}${err.message || ''}` } : { ok: true, out: stdout })));
    let r = await run(plan.args);
    if (!r.ok && /already exists/i.test(r.out)) { await run(['mcp', 'remove', '--scope', 'user', '0n3']); r = await run(plan.args); }
    if (!r.ok) throw new Error(r.out.trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'the command failed');
    let skill = null;
    if (plan.alsoSkill) {
      // NEVER overwrite a SKILL.md the person wrote themselves (2026-11-10: this line replaced Mike's 1,000-line /0n3 skill with the
      // public one). Only write when the file is missing or is an earlier copy of the public skill (carries its marker line).
      try {
        const have = existsSync(plan.alsoSkill) ? readFileSync(plan.alsoSkill, 'utf8') : '';
        if (have && !/your connected apps, as tools|your 0n account as tools/.test(have)) log(`skill: kept the existing ${plan.alsoSkill} (not ours)`);
        else { const t = await (await fetch(`${ON3}/api/install/skill`)).text(); if (/^---\nname: 0n3/.test(t)) { mkdirSync(dirname(plan.alsoSkill), { recursive: true }); writeFileSync(plan.alsoSkill, t); skill = plan.alsoSkill; } }
      } catch (e) { log(`skill download failed: ${e.message}`); }
    }
    log(`connect ${key}: ran ${plan.bin} ${plan.args.slice(0, 3).join(' ')}…${skill ? ` + skill ${skill}` : ''}`);
    return { ok: true, did: 'command', skill };
  }
  if (plan.kind === 'manual') return { ok: true, did: 'manual', steps: plan.steps };
  return { ok: true, did: 'nothing', note: plan.note };
}

// ── the loopback door (2026-11-09): 0n3.app in a browser runs the same Setup through this app ─────────────────────────
// 127.0.0.1:7473 only. Answers only to 0n3.app (CORS + Origin check) and only for the account signed in on BOTH sides:
// every call carries the page's 0n token (x-0n3-token); its email must match the desk token's email (Rule 0-SSO: email is
// the join key). /login (door.mjs loginDecision, 2026-12-13): the desk key handed over must belong to the page's own account;
// a computer signed in as someone else is never switched; a computer not signed in yet asks the person at it first (one
// click: "Sign this computer in to 0n3 as …?"). The Vite dev pages are let in only when run from source.
const LOOP_PORT = Number(process.env.ON3_LOOP_PORT) || 7473; // ON3_LOOP_PORT: a proof run beside the installed app
const LOOP_ORIGINS = loopOrigins(ON3, { packaged: app.isPackaged });
const whoCache = new Map();
async function emailOf(token) {
  const hit = whoCache.get(token); if (hit && Date.now() - hit.at < 600_000) return hit.email;
  const r = await fetch(`${ON3}/api/x/whoami`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }); const j = await r.json().catch(() => ({}));
  const email = String(j.account?.email || j.email || '').trim().toLowerCase() || null;
  if (email) whoCache.set(token, { email, at: Date.now() }); return email; // a failed check is not remembered: the next try asks again
}
/** One question at a time, on this computer: may the 0n3 page in the browser sign it in as this account? */
let signInAsk = null;
async function askSignIn(email) {
  signInAsk = (async () => {
    try { app.focus({ steal: true }); } catch { /* */ }
    const r = await dialog.showMessageBox({ type: 'question', buttons: ['Sign in', 'Not now'], defaultId: 0, cancelId: 1, noLink: true, title: '0n3',
      message: `Sign this computer in to 0n3 as ${email}?`,
      detail: 'The 0n3 page in your browser asked to connect this computer. Jobs sent to that account will run here, with the AI on this computer.\n\nIf you did not just ask for this, press Not now.' });
    return r.response === 0;
  })();
  try { return await signInAsk; } finally { signInAsk = null; }
}
async function sameAccount(pageToken) {
  const { loadConfig } = await deskAgent(); const cfg = loadConfig();
  if (!cfg?.token) return { signedIn: false, same: false };
  const [a, b] = await Promise.all([emailOf(pageToken), emailOf(cfg.token)]);
  return { signedIn: true, same: !!a && a === b };
}
function startLoopback() {
  const send = (res, code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    const origin = String(req.headers.origin || '');
    if (LOOP_ORIGINS.has(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-0n3-token'); res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS'); res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
    if (!LOOP_ORIGINS.has(origin)) return send(res, 403, { error: 'Only 0n3.app may talk to this app.' });
    const token = String(req.headers['x-0n3-token'] || ''); if (!/^0n_/.test(token)) return send(res, 401, { error: 'Sign in to 0n3 first.' });
    let body = ''; for await (const c of req) { body += c; if (body.length > 65536) return send(res, 413, { error: 'Too big.' }); }
    const b = body ? (() => { try { return JSON.parse(body); } catch { return {}; } })() : {};
    try {
      const url = new URL(req.url, 'http://127.0.0.1'); const acct = await sameAccount(token);
      if (url.pathname === '/status' && req.method === 'GET') return send(res, 200, { app: true, ...(await status()), sameAccount: acct.same });
      if (url.pathname === '/login' && req.method === 'POST') {
        const next = String(b.token || token); if (!/^0n_/.test(next)) return send(res, 400, { error: 'That is not an 0n token.' });
        const [pageEmail, nextEmail] = await Promise.all([emailOf(token), next === token ? emailOf(token) : emailOf(next)]);
        const d = loginDecision({ signedIn: acct.signedIn, same: acct.same, pageEmail, nextEmail });
        if (d === 'refuse-key') return send(res, 403, { error: 'That key is not for the 0n3 account signed in on this page.' });
        if (d === 'refuse-other') return send(res, 403, { error: 'This computer is signed in as someone else.' });
        if (d === 'ask') {
          if (signInAsk) return send(res, 409, { error: 'The 0n3 app on this computer is already asking. Answer it there.' });
          if (!(await askSignIn(nextEmail))) { log(`loopback sign-in declined at the computer for ${nextEmail}`); return send(res, 403, { error: 'Not signed in: on this computer, the 0n3 app was told Not now.' }); }
        }
        return send(res, 200, await login(next));
      }
      if (acct.signedIn && !acct.same) return send(res, 403, { error: 'This computer is signed in to 0n3 as a different person.' });
      if (!acct.signedIn) return send(res, 409, { error: 'This computer is not signed in yet.', loggedIn: false });
      if (url.pathname === '/detect' && req.method === 'GET') return send(res, 200, await detect());
      if (url.pathname === '/ai-keys' && req.method === 'POST') { takeKeys(b.keys, '0n3.app'); provT = 0; setTimeout(() => provision('keys'), 300); return send(res, 200, { ok: true }); }
      if (url.pathname === '/connect' && req.method === 'POST') { try { return send(res, 200, await connect(String(b.key || ''), { token: b.token, mcp: b.mcp })); } catch (e) { return send(res, 200, { ok: false, error: e.message }); } }
      return send(res, 404, { error: 'No such door.' });
    } catch (e) { log(`loopback ${req.url}: ${e.message}`); return send(res, 500, { error: e.message }); }
  });
  server.on('error', (e) => log(`loopback not listening: ${e.message}`));
  server.listen(LOOP_PORT, '127.0.0.1', () => log(`loopback door on 127.0.0.1:${LOOP_PORT}`));
  return server;
}

// ── windows ──────────────────────────────────────────────────────────────────
let bubble = null; let panel = null; let tray = null; let fullWin = null; let fullView = null; let fullViewPage = null; let fullViewOn = false;
/** The app's own windows that show app.html right now: the corner panel and the full window (0.12.0). */
const appWindows = () => [panel, fullWin].filter((w) => w && !w.isDestroyed() && isAppUrl(w.webContents.getURL()));
const toApp = (channel, o) => { for (const w of appWindows()) { try { w.webContents.send(channel, o); } catch { /* closing */ } } };
// THE TERMINAL (2026-11-24): the panel opens on app.html — this app's own terminal, one live Claude session (term-session.mjs).
// The 0n3.app chat (jobs, the phone, alerts) is one tab away; the panel loads it and comes back with on3desktop.terminal().
// Every transcript event is also kept here (TermLog), so the window can draw the conversation again after it reloads.
const termLog = new TermLog();
// TERMINAL HISTORY (history.mjs, 0.11.0): the conversation on the screen is kept as a file after every answer, before New,
// before opening another and on quit; the History panel lists and reopens them.
const history = new History(); let convoId = newId(); let keepT = null;
function keepConvo() { clearTimeout(keepT); keepT = null; try { history.save(convoId, { events: termLog.all({ closeOpen: true }), term: term.snapshot() }); } catch (e) { log(`conversation not kept: ${e.message}`); } }
const keepSoon = () => { clearTimeout(keepT); keepT = setTimeout(keepConvo, 600); };
const sendTerm = (o) => { termLog.add(o); if (['done', 'shelldone', 'setupdone', 'error'].includes(o?.t)) keepSoon(); if (o?.t === 'done' || o?.t === 'shelldone' || o?.t === 'exit') setTimeout(() => liveRestartIfWanted(), 400); if (o?.t === 'turn' || o?.t === 'shell') lastAsk = { s: String(o.s || ''), at: Date.now() }; toApp('term:event', o); };
let lastAsk = null; // the last thing typed into this computer's terminal, for Sessions ("This computer")
const term = new TermSession(sendTerm);

// ── THE CONVERSATION SURVIVES A RESTART (2026-11-25) ──────────────────────────────────────────────────────────────────
// Before the app restarts itself (Update now, or a live edit of its own code) it writes what is on the screen and which
// Claude session it was; the next start reads it once, within ten minutes, and the terminal carries on where it was.
const RESUME_FILE = process.env.ON3_RESUME_FILE || join(HOME, '.0n', 'desk', 'resume.json');
function saveResume(note) {
  try { mkdirSync(dirname(RESUME_FILE), { recursive: true }); writeFileSync(RESUME_FILE, JSON.stringify({ at: Date.now(), convo: convoId, term: term.snapshot(), events: termLog.all({ closeOpen: true }), note: note || null, panel: !!(panel && panel.isVisible()) }), { mode: 0o600 }); return true; }
  catch (e) { log(`resume not saved: ${e.message}`); return false; }
}
let resumed = null;
function takeResume() {
  try {
    const o = JSON.parse(readFileSync(RESUME_FILE, 'utf8')); try { unlinkSync(RESUME_FILE); } catch { /* */ }
    if (!o || Date.now() - Number(o.at || 0) > 10 * 60_000) return null;
    termLog.load(o.events); term.restore(o.term); if (typeof o.convo === 'string' && /^[a-z0-9-]{6,60}$/.test(o.convo)) convoId = o.convo; if (o.note) termLog.add({ t: 'note', s: String(o.note).slice(0, 400) });
    log(`resumed the conversation${o.term?.sid ? ` ${o.term.sid}` : ''} (${termLog.list.length} lines on screen)`);
    return (resumed = o);
  } catch { return null; }
}

// ── LIVE EDIT (2026-11-25, Mike: "change the code of the app I am seeing in front of me so I can see … live") ───────────
// Only when the app is run from its source folder (`npm run live`), never in the downloaded app. A change to what the
// window shows (app.html, app.js, looks.js, bubble.html, assets) reloads that window at once. A change to the app's own
// engine (main.js, the terminal, the AI setup) needs the app to start again: it waits until nothing is running in the
// terminal, checks the changed files really parse, then restarts and the conversation carries over.
const LIVE = !app.isPackaged && !process.env.ON3_NO_LIVE && !process.env.ON3_SPLASH_SHOT && !process.env.ON3_SMOKE && !process.env.ON3_MINI_SHOT && !process.env.ON3_HIST_SHOT && !PROOF;
const PAGE_FILES = new Set(['app.html', 'app.js', 'looks.js', 'sessions-view.js']); const BUBBLE_FILES = new Set(['bubble.html', 'looks.js']);
const ENGINE_FILES = new Set(['main.js', 'preload.cjs', 'view-preload.cjs', 'term-session.mjs', 'engines.mjs', 'ai-setup.mjs', 'updater.mjs', 'door.mjs', 'keep.mjs', 'agent-runner.mjs', 'package.json']);
let liveT = 0; const liveChanged = new Set(); const liveEngine = new Set(); let liveBusy = false;
const parses = (file) => new Promise((ok) => { if (!/\.(m?js|cjs)$/.test(file)) return ok(file.endsWith('.json') ? (() => { try { JSON.parse(readFileSync(join(HERE, file), 'utf8')); return null; } catch (e) { return e.message; } })() : null); execFile(process.execPath, ['--check', join(HERE, file)], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20_000 }, (err, _o, stderr) => ok(err ? String(stderr || err.message).trim().split('\n').slice(0, 6).join('\n') : null)); });
async function liveRestartIfWanted() {
  if (!LIVE || !liveEngine.size || liveBusy || !term.idle || updBusy) return;
  liveBusy = true;
  try {
    const files = [...liveEngine];
    for (const f of files) { const bad = await parses(f); if (bad) { liveEngine.clear(); log(`live: ${f} does not parse, not restarting: ${bad}`); sendTerm({ t: 'note', bad: true, s: `Live edit: ${f} has a mistake in it, so 0n3 did not restart.\n${bad}` }); return; } }
    if (!term.idle) return; // something started while the files were being checked: after that turn
    log(`live: restarting for ${files.join(', ')}`);
    saveResume(`0n3 restarted with the new code (${files.join(', ')}). The conversation carried over.`);
    app.relaunch({ args: [...process.argv.slice(1).filter((a) => String(a).startsWith('--')), HERE] }); app.quit();
  } finally { liveBusy = false; }
}
function startLive() {
  if (!LIVE) return;
  const hit = (name) => {
    const f = String(name || '').replace(/\\/g, '/'); if (!f || f.startsWith('node_modules') || f.startsWith('dist') || f.startsWith('.git') || f.startsWith('test/')) return;
    liveChanged.add(f); clearTimeout(liveT);
    liveT = setTimeout(() => {
      const list = [...liveChanged]; liveChanged.clear();
      const engine = list.filter((x) => ENGINE_FILES.has(x)); const assets = list.some((x) => x.startsWith('assets/'));
      if (engine.length) { engine.forEach((x) => liveEngine.add(x)); log(`live: ${engine.join(', ')} changed, restart when the terminal is idle`); liveRestartIfWanted(); return; }
      if (assets || list.some((x) => PAGE_FILES.has(x))) for (const w of appWindows()) { log(`live: reloaded the window for ${list.join(', ')}`); w.webContents.reloadIgnoringCache(); }
      if ((assets || list.some((x) => BUBBLE_FILES.has(x))) && bubble && !bubble.isDestroyed()) bubble.webContents.reloadIgnoringCache();
    }, 180);
  };
  try { watch(HERE, { recursive: true }, (_ev, name) => hit(name)); log(`live edit on: ${HERE}`); } catch (e) { log(`live edit could not watch ${HERE}: ${e.message}`); }
}
const isAppUrl = (u) => { try { return new URL(u).protocol === 'file:' && decodeURIComponent(new URL(u).pathname).endsWith('/app.html'); } catch { return false; } };
// The app's own page: app.html in the corner panel or in the full window (0.12.0) — that exact window, and a file URL. The
// 0n3.app pages shown inside the full window are other webContents with no bridge (view-preload.cjs), so they never pass.
const fromApp = (e) => (e.sender === panel?.webContents || e.sender === fullWin?.webContents) && isAppUrl(e.senderFrame?.url || e.sender.getURL());
const fromOurPage = (e) => { try { return new URL(e.senderFrame?.url || e.sender.getURL()).origin === new URL(ON3).origin || e.sender === bubble?.webContents || fromApp(e); } catch { return false; } };

// ── YOUR AIs, SET UP FOR YOU (0.8.0, Mike 2026-11-25) ─────────────────────────────────────────────────────────────────
// "It also needs to install those CLI connections automatically with a login whenever Gemini, GPT or Claude is connected."
// At start, after sign-in and each time the window is opened (at most every 5 minutes): ask 0n3 which of the three the
// person connected, install the matching program if it is not on this computer, and sign it in with the connected key.
// A browser sign-in is never opened by the app on its own: that waits for the person to click the AI's name.
// X-0n3-Client (0.12.0): 0n3 files this app's own calls under ONE session, "Desktop app" (sessions.js), instead of a nameless
// Node client beside the desk helper's.
const on3Get = async (path) => { const { loadConfig } = await deskAgent(); const cfg = loadConfig(); if (!cfg?.token) return { status: 0, body: null }; const r = await fetch(`${ON3}${path}`, { headers: { Authorization: `Bearer ${cfg.token}`, 'X-0n3-Client': '0n3-desktop' }, signal: AbortSignal.timeout(20_000) }); return { status: r.status, body: await r.json().catch(() => null) }; };
let provT = 0; let provBusy = false; let provAgain = false; let keysAsked = 0;
function takeKeys(keys, from) { const next = ai.saveKeys(AI, keys || {}); log(`ai keys from ${from}: ${Object.entries(next).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'}`); return next; }
/** The keys can only be read by the person's own sign-in. A helper key made before 0.8.0 cannot: the signed-in 0n3 page hands them over instead. */
function askPageForKeys() {
  if (Date.now() - keysAsked < 10 * 60_000) return; keysAsked = Date.now();
  const w = new BrowserWindow({ show: false, width: 420, height: 600, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.loadURL(`${ON3}/chat?keys=1`).catch(() => {});
  setTimeout(() => { if (!w.isDestroyed()) w.destroy(); }, 40_000);
}
async function provision(why = 'start') {
  if (PROOF) return; // a proof run installs and signs in nothing
  if (provBusy) { if (why !== 'open') provAgain = true; return; }
  if (why === 'open' && Date.now() - provT < 5 * 60_000) return;
  provBusy = true; provT = Date.now();
  try {
    const k = await on3Get('/api/vault/ai-keys').catch(() => ({ status: 0 }));
    if (k.status === 0 && !k.body) { const { loadConfig } = await deskAgent(); if (!loadConfig()?.token) return; }
    if (k.status === 200 && k.body?.keys) takeKeys(k.body.keys, 'the helper key'); else if (k.status === 403) askPageForKeys();
    const r = await on3Get('/api/ai/router').catch(() => ({ status: 0 }));
    const connected = (r.body?.providers || []).filter((p) => p.connected && p.enabled !== false).map((p) => p.service || p.key);
    const wanted = [...new Set(connected.map((p) => ai.PROVIDER_TO_AI[p]).filter(Boolean))];
    log(`provision (${why}): connected on 0n3 = ${wanted.join(', ') || 'none of the three'} · here = ${Object.entries(ai.installed(AI)).filter(([, v]) => v).map(([n]) => n).join(', ') || 'none'}`);
    for (const key of wanted) { const res = await term.setup(key, { quiet: true }).catch((e) => ({ ok: false, error: e.message })); if (!res.ok && !res.needsBrowser) log(`provision ${key}: ${res.error}`); }
    await ai.writeLaunchMap(AI).catch((e) => log(`launch map: ${e.message}`));
    // Who you are talking to changes by itself ONLY when the current one cannot answer here (the Bot, or an AI that is gone).
    const here = ai.installed(AI);
    if (!term.picked && term.idle && (term.engine === 'bot' || !here[term.engine])) { const { loadConfig } = await deskAgent(); term.setEngine(ai.pickEngine({ deskAgent: loadConfig()?.agent, have: here, connected }), false); }
    sendTerm({ t: 'info', info: term.info() });
  } catch (e) { log(`provision: ${e.message}`); } finally { provBusy = false; if (provAgain) { provAgain = false; setTimeout(() => provision('again'), 500); } }
}

// ── THE START SCREEN (0.7.0) ──────────────────────────────────────────────────────────────────────────────────────────
// Mike: "I want this application to go through an installation process when called … something that at least shows the logo
// and progress bar saying 'installing' when it's run." A small window with the logo and a bar that follows the REAL start-up
// steps. The first time a version runs on this computer it says "Installing 0n3 x.y.z" (that is what is happening: the
// `0n3` command is written and your AI programs are found); after that it says "Starting 0n3".
let splash = null;
const VERSION_FILE = join(HOME, '.0n', 'desk', 'app-version');
const lastRunVersion = () => { try { return readFileSync(VERSION_FILE, 'utf8').trim(); } catch { return ''; } };
function makeSplash() {
  const { workArea } = screen.getPrimaryDisplay(); const w = 420; const h = 300;
  splash = new BrowserWindow({ width: w, height: h, x: Math.round(workArea.x + (workArea.width - w) / 2), y: Math.round(workArea.y + (workArea.height - h) / 2), frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: false, hasShadow: false, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  splash.on('closed', () => { splash = null; });
  const ready = new Promise((ok) => splash.webContents.once('did-finish-load', ok));
  splash.loadFile(join(HERE, 'splash.html'));
  splash.once('ready-to-show', () => splash && splash.show());
  return ready;
}
const splashSay = (o) => { try { if (splash && !splash.isDestroyed()) splash.webContents.send('splash', o); } catch { /* closing */ } };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// ── UPDATE NOW (0.7.0, updater.mjs) ───────────────────────────────────────────────────────────────────────────────────
let upd = { available: false, current: app.getVersion() }; let updBusy = false;
const updView = () => ({ ...upd, current: app.getVersion(), busy: updBusy, live: LIVE ? HERE.replace(HOME, '~') : null });
const updSay = (o) => toApp('app:update', o);
async function checkForUpdate() {
  if (updBusy) return updView();
  try { upd = await updater.check({ current: app.getVersion() }); } catch (e) { upd = { available: false, current: app.getVersion(), error: e.message }; }
  if (upd.error) log(`update check: ${upd.error}`); else if (upd.available) log(`update available: ${upd.version}`);
  refreshTray(); updSay({ t: 'state', ...updView() });
  return updView();
}
async function installUpdate() {
  if (updBusy) return { ok: false, error: 'An update is already being installed.' };
  if (!upd.available) await checkForUpdate();
  if (!upd.available) return { ok: false, error: upd.error || 'You already have the newest version.' };
  const target = updater.installTarget();
  if (!target.ok || !upd.asset) { shell.openExternal(upd.page || updater.RELEASES_PAGE); return { ok: false, manual: true, error: target.ok ? 'There is no download for this kind of computer in that release. The download page is open in your browser.' : `${target.why} The download page is open in your browser.` }; }
  updBusy = true; const tmp = join(app.getPath('temp'), `0n3-update-${upd.version}`);
  try {
    updSay({ t: 'progress', pct: 0, text: `Downloading 0n3 ${upd.version}…` });
    const file = await updater.download(upd.asset, tmp, ({ pct, got, total }) => updSay({ t: 'progress', pct: Math.round(pct * 0.9), text: `Downloading 0n3 ${upd.version}… ${pct}%${total ? ` of ${Math.round(total / 1048576)} MB` : ''}`, got }));
    // 0.12.1: the download is what the release's checksums file says (signed, once a release key is pinned), or nothing changes
    updSay({ t: 'progress', pct: 91, text: 'Checking the download…' });
    const checked = await updater.verifyDownload({ file, asset: upd.asset, version: upd.version, sums: upd.sums });
    for (const w of checked.warnings) log(`update ${upd.version}: ${w}`);
    log(`update ${upd.version}: download ${checked.checked ? `matches ${updater.CHECKSUMS_ASSET}${checked.signed ? ', signed by a pinned release key' : ' (NOT signed)'}` : 'checked by size only'}`);
    updSay({ t: 'progress', pct: 93, text: 'Installing…' });
    const r = await updater.install({ file, version: upd.version, target, tmp });
    saveResume(`0n3 was updated to ${upd.version}. The conversation carried over.`);
    log(`update ${upd.version}: ${r.restart} started; quitting`);
    updSay({ t: 'progress', pct: 100, text: 'Installed. 0n3 is restarting…', done: true });
    setTimeout(() => app.quit(), 900);
    return { ok: true };
  } catch (e) { updBusy = false; log(`update failed: ${e.message}`); updSay({ t: 'error', text: e.message }); return { ok: false, error: e.message }; }
}

function makeBubble() {
  const { workArea } = screen.getPrimaryDisplay();
  bubble = new BrowserWindow({ width: BUBBLE, height: BUBBLE, x: workArea.x + workArea.width - BUBBLE - 24, y: workArea.y + workArea.height - BUBBLE - 24, frame: false, transparent: true, alwaysOnTop: true, resizable: false, movable: true, skipTaskbar: true, hasShadow: false, show: false, webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  bubble.setAlwaysOnTop(true, 'screen-saver'); bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); // A10: the Dock has one owner (dockPolicy)
  bubble.loadFile(join(HERE, 'bubble.html'));
  bubble.once('ready-to-show', () => bubble.show());
  bubble.on('moved', placePanel);
  bubble.on('closed', () => { bubble = null; });
}
function makePanel() {
  panel = new BrowserWindow({ width: PANEL.w, height: PANEL.h, minWidth: 340, minHeight: 420, frame: false, alwaysOnTop: true, resizable: true, skipTaskbar: true, show: false, backgroundColor: winBg(), webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  panel.setAlwaysOnTop(true, 'floating'); panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  panel.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // the panel shows only 0n3 pages; a link elsewhere opens in the person's browser
  panel.webContents.on('will-navigate', (e, url) => { if (isAppUrl(url)) return; if (new URL(url).origin !== new URL(ON3).origin) { e.preventDefault(); shell.openExternal(url); } });
  panel.loadFile(APP);
  panel.on('closed', () => { panel = null; miniFrom = null; });
  panel.on('focus', keepOnFocus); // keep questions that wait for the person to come to 0n3
}
function placePanel() {
  if (!panel || !bubble) return;
  const b = bubble.getBounds(); const d = screen.getDisplayMatching(b).workArea; const S = miniFrom ? { w: MINI.w, h: MINI.h } : PANEL;
  const x = Math.max(d.x, Math.min(b.x + b.width - S.w, d.x + d.width - S.w));
  const y = b.y - S.h - 12 >= d.y ? b.y - S.h - 12 : Math.min(b.y + b.height + 12, d.y + d.height - S.h);
  panel.setPosition(Math.round(x), Math.round(y));
}
// THE SMALL BAR (0.10.0): the – button shrinks the window to its top bar (logo, status dot, what it is doing) and leaves it on
// top, so a long job can be watched without the window covering the screen. The bar keeps the window's bottom-right corner
// where it was; the same button opens the full window again at the size it had. × still hides everything to the bubble.
const MINI = { w: 320, h: 46 }; let miniFrom = null;
function setMini(on) {
  if (!panel || panel.isDestroyed() || !!on === !!miniFrom) return !!miniFrom;
  const b = panel.getBounds();
  if (on) {
    miniFrom = { width: b.width, height: b.height };
    panel.setMinimumSize(MINI.w, MINI.h); panel.setResizable(false);
    panel.setBounds({ x: b.x + b.width - MINI.w, y: b.y + b.height - MINI.h, width: MINI.w, height: MINI.h });
  } else {
    const f = miniFrom; miniFrom = null; const d = screen.getDisplayMatching(b).workArea;
    panel.setResizable(true);
    panel.setBounds({ x: Math.max(d.x, b.x + b.width - f.width), y: Math.max(d.y, b.y + b.height - f.height), width: f.width, height: f.height });
    panel.setMinimumSize(340, 420);
  }
  return !!miniFrom;
}
function togglePanel(force) {
  if (!panel) makePanel();
  const show = force !== undefined ? force : !panel.isVisible();
  if (show) { placePanel(); panel.show(); panel.focus(); provision('open'); } else panel.hide();
}

// ── KEEP 0n3 ON THIS COMPUTER (0.12.0, keep.mjs) ───────────────────────────────────────────────────────────────────────
// On first run it asks, one question at a time, and remembers each answer (~/.0n/desk/keep.json): macOS — move to
// Applications, open at login, show in the Dock (and how to keep it there); Windows — open at login, a desktop shortcut, how
// to pin to the taskbar. Asked only by the downloaded app, only while the terminal is idle, never twice. Settings shows every
// answer and changes it. A proof run (ON3_KEEP_SHOT) answers from ON3_KEEP_ANSWERS and does none of the real changes.
const KEEP_FILE = keep.keepFile();
let keepState = keep.read(KEEP_FILE);
const keepSave = () => { try { keep.save(KEEP_FILE, keepState); } catch (e) { log(`keep: not saved: ${e.message}`); } };
const keepDid = []; // proof runs: what would have been changed
// a proof run, or a run from the source folder (it would register Electron itself at login), changes nothing on the computer
const keepSide = (what, fn) => { if (PROOF || !app.isPackaged) { keepDid.push(what); log(`keep: not done here (${PROOF ? 'proof run' : 'run from source'}): ${what}`); return true; } try { fn(); return true; } catch (e) { log(`keep: ${what} failed: ${e.message}`); return false; } };
const loginSettings = () => { try { return app.getLoginItemSettings(keep.loginQuery()); } catch { return {}; } };
const shortcutFile = () => (WIN ? keep.shortcutPath(app.getPath('desktop')) : null);
function keepFacts() {
  if (process.env.ON3_KEEP_FACTS) { try { return JSON.parse(process.env.ON3_KEEP_FACTS); } catch { /* fall through to measured */ } }
  let inApplications; if (process.platform === 'darwin') { try { inApplications = app.isInApplicationsFolder(); } catch { /* */ } }
  return { packaged: app.isPackaged, inApplications, loginOn: keep.loginIsOn(loginSettings(), process.platform), shortcutExists: WIN ? existsSync(shortcutFile()) : false };
}
/**
 * The Dock has ONE owner (security review A10): shown when the person said yes, or while the full window is open.
 * macOS (Electron browser_mac.mm) ignores a hide that comes within one second of a show, so a full window opened and closed
 * quickly would leave the icon up; when the Dock should be hidden, it is looked at once more after that second.
 */
let dockT = null;
function dockPolicy(again = true) {
  if (process.platform !== 'darwin' || !app.dock) return;
  clearTimeout(dockT); dockT = null;
  const want = keep.dockVisible({ platform: 'darwin', state: keepState, fullOpen: !!(fullWin && !fullWin.isDestroyed()) });
  try { if (want && !app.dock.isVisible()) Promise.resolve(app.dock.show()).catch(() => {}); else if (!want && app.dock.isVisible()) app.dock.hide(); } catch (e) { log(`dock: ${e.message}`); }
  if (!want && again) dockT = setTimeout(() => { dockT = null; try { if (app.dock.isVisible()) dockPolicy(false); } catch { /* quitting */ } }, 1100);
}
/** The copy of 0n3 already in Applications, if any (its version, for the move's conflict rule). */
function installedVersion() {
  try { return (/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync('/Applications/0n3.app/Contents/Info.plist', 'utf8')) || [])[1] || null; } catch { return null; }
}
/**
 * Windows: remove every run-key entry for THIS 0n3 under another name. Up to 0.11 the tray's toggle wrote one under
 * Electron's default name (electron.app.0n3); 0.12 writes and deletes only keep.APP_ID, so without this, "off" would delete a
 * value that is not there and 0n3 would keep opening at login.
 */
function dropOtherLoginEntries() { if (WIN) for (const it of keep.otherLoginEntries(loginSettings())) app.setLoginItemSettings({ openAtLogin: false, name: it.name }); }
/** Windows, once at start: an enabled entry left by 0.11 or earlier becomes ours (APP_ID, with LOGIN_ARG so that start is quiet). */
function moveOldLoginEntry() {
  if (!WIN || PROOF || !app.isPackaged) return;
  const old = keep.otherLoginEntries(loginSettings()); if (!old.length) return;
  const on = old.some((it) => it.enabled !== false);
  keepSide(`login entry from an earlier 0n3 (${old.map((it) => it.name).join(', ')}) → ${keep.APP_ID}${on ? '' : ' (it was switched off, so it is only removed)'}`, () => { dropOtherLoginEntries(); if (on) app.setLoginItemSettings(keep.loginOptions(true)); });
}
// Set when this copy has moved itself into Applications: Electron starts the moved copy once this one has quit (after a
// short delay, not at once), so nothing more may start here, and the resume file is the moved copy's to read.
let movingAway = false;
/** Do what an answer means. Returns words for the person when there is something more to say. */
function keepApply(id, answer) {
  if (id === 'move' && answer === 'yes') {
    const inst = installedVersion();
    if (inst && keep.versionNewer(inst, app.getVersion())) return `A newer 0n3 (${inst}) is already in your Applications folder. Open that one; this copy can go in the Trash.`;
    // what is on the screen goes with it: written just before the move, taken away again if the move does not happen
    const saved = !PROOF && saveResume('0n3 moved itself to your Applications folder. The conversation carried over.');
    let ok = false; let conflict = null;
    keepSide('move to Applications', () => { ok = app.moveToApplicationsFolder({ conflictHandler: (type) => { conflict = type; return keep.moveConflict(type, { installed: installedVersion(), mine: app.getVersion() }); } }); });
    if (PROOF) return null;
    // no move, or the copy already in Applications was open and came forward instead (it never reads this file): no note left behind
    if (!ok || conflict === 'existsAndRunning') { if (saved) { try { unlinkSync(RESUME_FILE); } catch { /* */ } } }
    if (!ok) return '0n3 could not move itself. Drag 0n3 into your Applications folder in Finder; nothing else changes.';
    movingAway = true; log(`keep: moved to Applications${conflict ? ` (${conflict})` : ''}; this copy quits`);
    return null;
  }
  if (id === 'login') {
    keepSide(`open at login: ${answer}`, () => { app.setLoginItemSettings(keep.loginOptions(answer === 'yes')); dropOtherLoginEntries(); }); // on is ours alone; off is off
    const w = keep.loginWords(loginSettings(), process.platform); refreshTray();
    return answer === 'yes' && !PROOF && (w.waiting || !w.on) ? w.text : null;
  }
  if (id === 'dock') { dockPolicy(); return answer === 'yes' ? keep.howTo('dock', 'darwin') : null; }
  if (id === 'shortcut') {
    const f = shortcutFile(); if (!f) return null;
    if (answer === 'yes') keepSide('desktop shortcut', () => { if (!shell.writeShortcutLink(f, 'create', keep.shortcutDetails(process.execPath))) throw new Error('Windows did not make the shortcut'); });
    else keepSide('remove desktop shortcut', () => { if (existsSync(f)) unlinkSync(f); });
    return null;
  }
  return null;
}
/** One plain system question. A proof run answers from ON3_KEEP_ANSWERS ("move=no,login=yes,dock=yes") and writes it down. */
const keepAsked = [];
async function keepAsk(id) {
  const q = keep.QUESTIONS[id];
  if (PROOF) {
    const said = Object.fromEntries(String(process.env.ON3_KEEP_ANSWERS || '').split(',').map((x) => x.split('=').map((y) => y.trim())).filter(([k]) => k));
    const answer = q.how ? 'shown' : said[id] === 'yes' ? 'yes' : 'no'; keepAsked.push({ id, message: q.message, detail: q.detail, buttons: q.how ? [q.yes] : [q.yes, q.no], answer }); return answer;
  }
  // The move is asked the moment the person opens 0n3, so it may come forward. The rest are asked only while a 0n3 window
  // has the keyboard (keepQuestions waits for that): never over another app, where a Return meant for it would answer here.
  try { app.focus(id === 'move' ? { steal: true } : undefined); } catch { /* */ }
  // Return / Enter picks the safe button: what is remembered must be a choice, not a stray keystroke
  const r = await dialog.showMessageBox({ type: q.how ? 'info' : 'question', buttons: q.how ? [q.yes] : [q.yes, q.no], defaultId: q.how ? 0 : 1, cancelId: q.how ? 0 : 1, noLink: true, title: q.title, message: q.message, detail: q.detail, icon: nativeImage.createFromPath(join(HERE, 'assets', 'bubble.png')) });
  return q.how ? 'shown' : r.response === 0 ? 'yes' : 'no';
}
const keepSay = async (text) => { if (!text) return; if (PROOF) { keepAsked.push({ said: text }); return; } try { app.focus(); } catch { /* */ } await dialog.showMessageBox({ type: 'info', buttons: ['OK'], noLink: true, title: '0n3', message: 'Keep 0n3 handy', detail: text }); }; // right after an answer: 0n3 is the app in front already
let keepBusy = false; let askT = null; let keepWait = null;
/** A 0n3 window (the corner panel or the full window) has the keyboard. */
const ourWindowFocused = () => [panel, fullWin].some((w) => w && !w.isDestroyed() && w.isVisible() && w.isFocused());
/** A 0n3 window got the keyboard: questions that were waiting for that are asked now (after a moment, so it is not a jump). */
function keepOnFocus() {
  if (!keepWait || keepBusy || movingAway) return;
  const o = keepWait; clearTimeout(askT);
  askT = setTimeout(() => { if (ourWindowFocused()) keepQuestions(o).catch((e) => log(`keep: ${e.message}`)); }, 1500);
}
/**
 * Ask what is still unanswered, one at a time. The move is asked on its own before start-up (it restarts the app); the rest
 * after the corner button is up, while nothing runs in the terminal, this computer is signed in and a 0n3 window has the
 * keyboard (or it waits). Returns 'moving' when this copy has moved itself and is quitting.
 */
async function keepQuestions({ only = null, skip = [] } = {}) {
  if (movingAway) return 'moving';
  if (keepBusy || (!app.isPackaged && !PROOF)) return; // run from the source folder: never moved, never registered at login
  clearTimeout(askT); keepBusy = true; keepWait = null;
  try {
    keepState = keep.seed(keepState, { platform: process.platform, facts: keepFacts() }); keepSave();
    for (;;) {
      const id = keep.next(keepState, { platform: process.platform, facts: keepFacts(), only, skip });
      if (!id) return;
      if (id !== 'move' && !PROOF) {
        if (!term.idle || agentState === 'not signed in') { askT = setTimeout(() => keepQuestions({ only, skip }), 60_000); return; } // later, never in the middle of something
        if (!ourWindowFocused()) { keepWait = { only, skip }; return; } // when the person next comes to 0n3 (keepOnFocus)
      }
      const answer = await keepAsk(id);
      keepState = keep.record(keepState, id, answer); keepSave(); log(`keep: ${id} → ${answer}`);
      await keepSay(keepApply(id, answer));
      if (movingAway) return 'moving'; // the moved copy starts and carries on
      await pause(PROOF ? 50 : 700);
    }
  } finally { keepBusy = false; }
}
/** For Settings: every answer and what is true now, in words. */
function keepView() {
  const facts = keepFacts(); const ls = loginSettings();
  return {
    platform: process.platform, packaged: !!facts.packaged, answers: keepState.answers,
    inApplications: facts.inApplications ?? null, login: keep.loginWords(ls, process.platform),
    dock: process.platform === 'darwin' ? { shown: !!app.dock?.isVisible(), how: keep.howTo('dock', 'darwin'), tradeoff: keep.DOCK_TRADEOFF } : null,
    shortcut: WIN ? { exists: !!facts.shortcutExists } : null,
    taskbar: WIN ? keep.howTo('taskbar', 'win32') : null,
    questions: Object.fromEntries(keep.questionsFor(process.platform).map((id) => [id, keep.QUESTIONS[id].message])),
  };
}
/** Settings changed one answer (or "Ask me these again"). */
async function keepSet(id, value) {
  if (id === 'again') { keepState = keep.reset(); keepSave(); log('keep: asked to ask again'); dockPolicy(); setTimeout(() => keepQuestions({ skip: ['move'] }), 300); return keepView(); }
  if (!keep.QUESTIONS[id] || !['yes', 'no'].includes(value)) return keepView();
  if (id === 'move' && value === 'yes' && !(keepFacts().packaged && keepFacts().inApplications === false)) return keepView();
  keepState = keep.record(keepState, id, value, { how: 'settings' }); keepSave(); log(`keep: ${id} → ${value} (Settings)`);
  const say = keepApply(id, value);
  if (movingAway) return null; // this copy is quitting; the moved one opens
  if (say && id !== 'dock') await keepSay(say);
  return keepView();
}

// ── THE FULL WINDOW (0.12.0, D3) ───────────────────────────────────────────────────────────────────────────────────────
// A normal window with a menu rail, laid out like 0n3.app: Chat (this terminal), Sessions, Projects, History, Commands, Jobs &
// phone and Where we left off (0n3.app pages shown in the window), Settings. ⌘⇧0 / Ctrl+Shift+0, the tray, the ⤢ button in the
// corner panel or View → Open the full window. It can go full screen. While it is open, 0n3 is in the Dock.
// The 0n3.app pages are a WebContentsView with view-preload.cjs: no bridge into the app (A11), only on3window = { full: true }
// so their links stay in the window. They show only 0n3.app; any other link opens in the person's browser.
const WEB_PAGES = { chat: '/chat?embed=1', leftoff: '/left-off?embed=1' };
function makeFull() {
  const { workArea } = screen.getPrimaryDisplay(); const w = Math.min(1320, workArea.width - 60); const h = Math.min(880, workArea.height - 40);
  fullWin = new BrowserWindow({ width: w, height: h, x: Math.round(workArea.x + (workArea.width - w) / 2), y: Math.round(workArea.y + (workArea.height - h) / 2), minWidth: 820, minHeight: 540, show: false, title: '0n3', backgroundColor: winBg(), fullscreenable: true, ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } } : { autoHideMenuBar: true }), webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const win = fullWin;
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (isAppUrl(url)) return; e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); });
  win.loadFile(APP, { query: { view: 'full' } });
  win.once('ready-to-show', () => { if (!win.isDestroyed()) { win.show(); win.focus(); } });
  const say = () => toApp('full:state', fullState());
  win.on('enter-full-screen', () => { log('full window: full screen'); say(); }); win.on('leave-full-screen', say);
  win.on('focus', keepOnFocus);
  win.on('closed', () => { if (fullWin === win) { try { fullView?.webContents.close(); } catch { /* gone */ } fullWin = null; fullView = null; fullViewPage = null; fullViewOn = false; } dockPolicy(); });
  dockPolicy();
  return win;
}
const fullState = () => ({ open: !!(fullWin && !fullWin.isDestroyed()), screen: !!(fullWin && !fullWin.isDestroyed() && fullWin.isFullScreen()) });
function openFull() {
  if (!fullWin || fullWin.isDestroyed()) makeFull(); else { if (fullWin.isMinimized()) fullWin.restore(); fullWin.show(); fullWin.focus(); }
  if (panel && !panel.isDestroyed() && panel.isVisible()) panel.hide(); // one place to talk at a time
  return fullState();
}
function closeFull() { if (fullWin && !fullWin.isDestroyed()) fullWin.close(); return { open: false, screen: false }; }
const toggleFull = () => (fullWin && !fullWin.isDestroyed() && fullWin.isVisible() && fullWin.isFocused() ? closeFull() : openFull());
/** Show one 0n3.app page in the full window's content area (the page tells main where that area is), or hide it. */
function fullWeb(o) {
  if (!fullWin || fullWin.isDestroyed()) return false;
  const page = o && Object.hasOwn(WEB_PAGES, o.page) ? o.page : null;
  if (!page) { if (fullView) fullView.setVisible(false); fullViewOn = false; return true; }
  if (!fullView) {
    fullView = new WebContentsView({ webPreferences: { preload: VIEW_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false } });
    fullView.setBackgroundColor(winBg());
    const wc = fullView.webContents; const ours = (u) => { try { return new URL(u).origin === new URL(ON3).origin; } catch { return false; } };
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    wc.on('will-navigate', (e, url) => { if (ours(url)) return; e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); });
    wc.on('will-redirect', (e, url) => { if (!ours(url)) e.preventDefault(); });
    fullWin.contentView.addChildView(fullView);
  }
  if (fullViewPage !== page) { fullViewPage = page; fullView.webContents.loadURL(`${ON3}${WEB_PAGES[page]}`).catch((e) => log(`full window: ${page} did not load: ${e.message}`)); }
  const r = o.rect || {}; const n = (v) => Math.max(0, Math.round(Number(v) || 0));
  const [cw, ch] = fullWin.getContentSize();
  fullView.setBounds({ x: Math.min(n(r.x), cw), y: Math.min(n(r.y), ch), width: Math.min(n(r.width), cw), height: Math.min(n(r.height), ch) });
  fullView.setVisible(true); fullViewOn = true;
  return true;
}

// ── SESSIONS (0.12.0, D2) ──────────────────────────────────────────────────────────────────────────────────────────────
// GET 0n3.app/api/sessions with this computer's own key (the ONE store; sessions.js on 0n3), the left-off pages, and what only
// this computer knows: its terminal (which AI, which folder, the last thing typed), its helper and its kept conversations.
// Which of 0n3's rows are THIS computer: the ones keyed on this computer's key — its id comes from GET /api/me, once.
let myTokenId = null;
async function sessionsList() {
  const { loadConfig } = await deskAgent(); const cfg = loadConfig();
  const bg = backgroundHelper();
  const lastTurn = lastAsk || (() => { const t = [...termLog.list].reverse().find((o) => o.t === 'turn' || o.t === 'shell'); return t ? { s: String(t.s || ''), at: null } : null; })();
  const local = {
    machine: cfg?.machine || os.hostname().replace(/\.local$/, ''), engine: term.engine, busy: !term.idle, folder: term.cwd || null,
    lastRequest: lastTurn ? lastTurn.s.slice(0, 400) : null, lastAt: lastTurn?.at ? new Date(lastTurn.at).toISOString() : null,
    helper: { state: agentState, background: bg ? { version: bg.version || null } : null }, version: app.getVersion(),
    conversations: (() => { try { return history.list().slice(0, 40).map((c) => ({ id: c.id, title: c.title, at: c.at, cwd: c.cwd, engine: c.engine })); } catch { return []; } })(),
  };
  if (!cfg?.token) return { ok: false, why: 'signin', local };
  try {
    if (!myTokenId) { const me = await on3Get('/api/me').catch(() => null); const id = me?.body?.account?.permissions?.tokenId; if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) myTokenId = id; }
    const [s, p] = await Promise.all([on3Get('/api/sessions'), on3Get('/api/leftoff').catch(() => ({ status: 0, body: null }))]);
    const pages = p.status === 200 && Array.isArray(p.body?.pages) ? p.body.pages.map((x) => ({ name: x.name, updated_at: x.updated_at, updated_by: x.updated_by, chars: x.chars })) : null;
    if (s.status === 200 && s.body?.ok) return { ok: true, at: new Date().toISOString(), me: { tokenId: myTokenId }, server: s.body, pages, local };
    if (s.status === 401) return { ok: false, why: 'signin', status: 401, error: s.body?.error || null, local };
    if (s.status === 403) return { ok: false, why: 'denied', status: 403, error: s.body?.error || null, pages, local };
    return { ok: false, why: 'server', status: s.status, error: s.body?.error || null, pages, local };
  } catch (e) { return { ok: false, why: 'offline', error: e.message, local }; }
}
async function leftOffPage(name) {
  const n = String(name || '').trim().slice(0, 120); if (!n) return { ok: false, error: 'No page name.' };
  try {
    const r = await on3Get(`/api/leftoff/${encodeURIComponent(n)}`);
    if (r.status === 200 && r.body?.page) { const pg = r.body.page; return { ok: true, page: { name: pg.name, body: String(pg.body || '').slice(0, 60_000), updated_at: pg.updated_at || null, updated_by: pg.updated_by || null } }; }
    return { ok: false, status: r.status, error: r.body?.error || (r.status === 0 ? 'Sign this computer in to 0n3 first.' : `0n3 answered ${r.status}.`) };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** The menu bar (macOS) and the full window's menu (Windows, Alt shows it). Edit keeps copy and paste working in the windows. */
function appMenu() {
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : [{ role: 'fileMenu' }]),
    { role: 'editMenu' },
    { label: 'View', submenu: [
      // the same keys work everywhere (global shortcuts); here they are shown, not registered twice
      { label: 'Open the full window', accelerator: 'CommandOrControl+Shift+0', registerAccelerator: false, click: () => openFull() },
      { label: 'Open the small window', accelerator: 'CommandOrControl+Shift+Space', registerAccelerator: false, click: () => { closeFull(); togglePanel(true); } },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    ] },
    { role: 'windowMenu' },
  ]));
}
function refreshTray() {
  if (!tray) return;
  const label = agentState === 'running' ? 'Your AI is running on this computer' : agentState === 'background' ? 'Your computer is connected (background helper)' : agentState === 'not signed in' ? 'Open the chat to sign this computer in' : agentState === 'restarting' ? 'Your AI stopped — restarting' : 'Your AI is stopped';
  tray.setToolTip(`0n3 — ${label}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label, enabled: false },
    { type: 'separator' },
    ...(upd.available ? [{ label: `Update to ${upd.version} now`, click: () => { if (!panel) makePanel(); else if (!isAppUrl(panel.webContents.getURL())) panel.loadFile(APP); togglePanel(true); setTimeout(() => installUpdate(), 600); } }, { type: 'separator' }] : []),
    { label: 'Open the terminal', accelerator: 'CommandOrControl+Shift+Space', click: () => { if (!panel) makePanel(); else if (!isAppUrl(panel.webContents.getURL())) panel.loadFile(APP); togglePanel(true); } },
    { label: 'Open the full window', accelerator: 'CommandOrControl+Shift+0', click: () => openFull() },
    { label: 'Jobs & phone (0n3 chat)', click: () => { if (!panel) makePanel(); panel.loadURL(`${ON3}/chat`); togglePanel(true); } },
    { label: 'Open 0n3.app', click: () => shell.openExternal(ON3) },
    { label: 'Open 0nCanvas', click: () => shell.openExternal(`${ON3}/canvas`) },
    { label: 'Alerts', click: () => shell.openExternal(`${ON3}/alerts`) },
    { type: 'separator' },
    // the same answer as Settings → Keep 0n3 handy (keep.mjs); "on" only when it really is (macOS may still wait for an OK)
    { label: 'Open 0n3 when I log in', type: 'checkbox', checked: keep.loginShownOn(keep.loginWords(loginSettings(), process.platform)), click: (m) => keepSet('login', m.checked ? 'yes' : 'no') },
    { label: agentState === 'stopped' ? 'Start your AI' : 'Pause your AI', enabled: agentState !== 'not signed in', click: () => (agentState === 'stopped' ? startAgent() : stopAgent()) },
    { label: 'Sign this computer out', enabled: agentState !== 'not signed in', click: () => signOut() },
    { label: `Log file: ${LOG}`, enabled: false },
    { type: 'separator' },
    { label: 'Quit 0n3', click: () => { app.quit(); } },
  ]));
}

// ── app ──────────────────────────────────────────────────────────────────────
// on3://setup — a link on 0n3.app opens this app and runs the Setup here (works in every browser, Safari included).
// The scheme is `on3`, not `0n3`: a URL scheme must start with a letter (RFC 3986), and macOS treats `0n3://…` as a file path.
const SCHEME = 'on3';
function deepLink(url) {
  const u = String(url || ''); if (!u.startsWith(`${SCHEME}://`)) return;
  log(`deep link ${u}`);
  if (!panel) makePanel();
  if (u.startsWith(`${SCHEME}://setup`)) panel.loadURL(`${ON3}/chat?setup=1`);
  togglePanel(true);
}
// (the start-screen proof run registers nothing: it must not take the 0n3:// links away from the installed app)
if (!process.env.ON3_SPLASH_SHOT && !process.env.ON3_MINI_SHOT && !process.env.ON3_HIST_SHOT && !process.env.ON3_DOOR_SHOT && !PROOF) { if (process.defaultApp) app.setAsDefaultProtocolClient(SCHEME, process.execPath, [join(HERE, 'main.js')]); else app.setAsDefaultProtocolClient(SCHEME); }
app.on('open-url', (e, url) => { e.preventDefault(); if (app.isReady()) deepLink(url); else app.whenReady().then(() => deepLink(url)); });
if (!process.env.ON3_SPLASH_SHOT && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (e, argv) => { const link = (argv || []).find((a) => String(a).startsWith(`${SCHEME}://`)); if (link) deepLink(link); else togglePanel(true); });
app.on('window-all-closed', () => { /* stay in the tray */ });
// Clicking 0n3 in the Dock (shown when the person said yes to the Dock question) opens the full window. Not at start-up.
let started = false;
app.on('activate', () => { if (started && process.platform === 'darwin' && app.dock?.isVisible()) openFull(); });
app.on('will-quit', () => { keepConvo(); globalShortcut.unregisterAll(); stopAgent(); term.kill(); for (const x of Object.values(term.alt)) x.kill(); });

ipcMain.handle('desk:status', (e) => (fromOurPage(e) ? status() : null));
ipcMain.handle('desk:login', (e, token) => (fromOurPage(e) ? login(token) : null));
ipcMain.handle('desk:open', (e, url) => { if (fromOurPage(e) && /^https?:\/\//.test(String(url))) shell.openExternal(String(url)); });
ipcMain.handle('desk:detect', (e) => (fromOurPage(e) ? detect() : null));
ipcMain.handle('desk:connect', async (e, key, o) => { if (!fromOurPage(e)) return null; try { return await connect(String(key || ''), o || {}); } catch (err) { log(`connect ${key} failed: ${err.message}`); return { ok: false, error: err.message }; } });
ipcMain.handle('bubble:toggle', (e) => { if (fromOurPage(e)) togglePanel(); });
ipcMain.handle('panel:hide', (e) => { if (fromOurPage(e)) togglePanel(false); });
// the small bar is the corner panel's alone: any other page (the full window too) is told "not small" and changes nothing
ipcMain.handle('panel:mini', (e, what) => (fromOurPage(e) && e.sender === panel?.webContents ? (what === 'toggle' ? setMini(!miniFrom) : !!miniFrom) : false));
// the terminal's own calls: only from app.html in the panel
// THE LOOK (0.9.0): which color theme and which corner icon. looks.js owns the lists; here only the choice is kept
// (~/.0n/desk/look.json) and handed to the two windows. Only the app's own Settings may change it.
const LOOK_FILE = process.env.ON3_LOOK_FILE || join(HOME, '.0n', 'desk', 'look.json');
const lookId = (s, d) => (typeof s === 'string' && /^[a-z0-9-]{1,24}$/.test(s) ? s : d);
const cleanLook = (o) => ({ theme: lookId(o?.theme, 'light'), icon: lookId(o?.icon, 'grid') });
// 0.13.0: the light look is the new default. A choice saved before it existed (no `v`) moves to it ONCE and keeps its icon;
// after that the file carries v 2 and whatever the person picks in Settings (any dark theme included) is kept.
const LOOK_V = 2;
const saveLook = () => { mkdirSync(dirname(LOOK_FILE), { recursive: true }); writeFileSync(LOOK_FILE, JSON.stringify({ ...look, v: LOOK_V })); };
let look = (() => { try { const raw = JSON.parse(readFileSync(LOOK_FILE, 'utf8')); return cleanLook(raw?.v >= LOOK_V ? raw : { ...raw, theme: 'light' }); } catch { return cleanLook(null); } })();
try { if (!(JSON.parse(readFileSync(LOOK_FILE, 'utf8'))?.v >= LOOK_V)) saveLook(); } catch { /* no file yet: written on the first choice */ }
// The colour a window shows before its page has painted, so a light look never flashes black (and a dark one never white).
const LIGHT_THEMES = new Set(['light']);
const winBg = () => (LIGHT_THEMES.has(look.theme) ? '#fafafa' : '#0a0d0a');
ipcMain.handle('look:get', (e) => (fromApp(e) || e.sender === bubble?.webContents ? look : null));
ipcMain.handle('look:set', (e, o) => {
  if (!fromApp(e)) return null;
  look = cleanLook(o);
  try { saveLook(); } catch (err) { log(`look not saved: ${err.message}`); return null; }
  try { if (bubble && !bubble.isDestroyed()) bubble.webContents.send('look', look); } catch { /* closing */ }
  toApp('look', look); // the other app window (small or full) changes with it
  for (const w of [panel, fullWin]) { try { if (w && !w.isDestroyed()) w.setBackgroundColor(winBg()); } catch { /* closing */ } }
  return look;
});
ipcMain.handle('update:state', (e) => (fromApp(e) ? updView() : null));
ipcMain.handle('update:check', (e) => (fromApp(e) ? checkForUpdate() : null));
ipcMain.handle('update:install', (e) => (fromApp(e) ? installUpdate() : null));
ipcMain.handle('term:info', (e) => (fromApp(e) ? term.info() : null));
ipcMain.handle('term:replay', (e) => (fromApp(e) ? termLog.all({ closeOpen: term.idle }) : []));
ipcMain.handle('term:send', (e, text) => (fromApp(e) ? term.send(String(text || '').slice(0, 20000)) : false));
ipcMain.handle('term:stop', (e) => (fromApp(e) ? term.stop() : false));
ipcMain.handle('term:engine', (e, name) => (fromApp(e) ? term.setEngine(String(name || '')) : null));
// Click an AI's name: it is installed if missing, signed in if it is not, and becomes the one you talk to.
ipcMain.handle('term:setup', async (e, name) => { if (!fromApp(e)) return null; const r = await term.setup(String(name || ''), { switchTo: true }).catch((err) => ({ ok: false, error: err.message })); return { ...r, info: term.info() }; }); // the Jobs helper is NOT restarted (that kills a job in flight): it reads launch.json on every turn
// "Sign in to … with my account": the key connected on 0n3 steps aside and the AI's own browser sign-in opens.
ipcMain.handle('term:signin', async (e, name) => { if (!fromApp(e)) return null; const r = await term.setup(String(name || ''), { switchTo: true, account: true }).catch((err) => ({ ok: false, error: err.message })); return { ...r, info: term.info() }; });
// The person's own signed-in 0n3 page hands over the AI keys they connected (never an app or AI key: see /api/vault/ai-keys).
ipcMain.handle('ai:keys', (e, keys) => { try { if (new URL(e.senderFrame?.url || e.sender.getURL()).origin !== new URL(ON3).origin) return false; } catch { return false; } takeKeys(keys, 'the 0n3 page'); provT = 0; setTimeout(() => provision('keys'), 300); return true; });
ipcMain.handle('term:reset', (e) => { if (!fromApp(e)) return false; keepConvo(); convoId = newId(); return term.reset(); });
// History (history.mjs): list, open one (it replaces what is on the screen and carries on), forget one.
ipcMain.handle('term:history', (e) => (fromApp(e) ? { current: convoId, list: history.list() } : null));
ipcMain.handle('term:open', (e, id) => {
  if (!fromApp(e)) return null; id = String(id || '');
  if (id === convoId) return { ok: true, same: true };
  if (term.busy) return { ok: false, error: 'It is still answering. Press Stop first, then open the other conversation.' };
  const o = history.get(id); if (!o) return { ok: false, error: 'That conversation is not on this computer any more.' };
  keepConvo(); term.open({ sid: o.sid, cwd: o.cwd, engine: o.engine, picked: true }); termLog.load(o.events); convoId = id;
  return { ok: true, resumable: !!(o.engine === 'claude' && o.sid), engine: o.engine };
});
ipcMain.handle('term:forget', (e, id) => (fromApp(e) ? history.remove(String(id || '')) : false));
// The picker hangs off the window that asked (the panel or the full window). Never a hidden window: macOS would attach the
// sheet to it anyway, out of sight, and the promise would never settle.
ipcMain.handle('term:pick', async (e) => {
  if (!fromApp(e)) return null;
  const parent = BrowserWindow.fromWebContents(e.sender); const opts = { properties: ['openDirectory', 'createDirectory'], defaultPath: term.cwd || WORKSPACE, title: 'The folder your terminal works in' };
  const r = parent && !parent.isDestroyed() && parent.isVisible() ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  return r.canceled || !r.filePaths[0] ? term.info() : term.setCwd(r.filePaths[0]);
});
// Dropped onto the terminal: say what each path is (folder, image or file) so the page can show it and the AI is told the kind.
const IMG = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.bmp', '.tif', '.tiff', '.svg', '.avif']);
function describeDrop(paths) {
  const out = []; const seen = new Set();
  for (const p of (Array.isArray(paths) ? paths : []).slice(0, 60)) {
    const path = String(p || ''); if (!path || !isAbsolute(path) || seen.has(path)) continue; seen.add(path);
    try { const st = statSync(path); out.push({ path, name: basename(path) || path, kind: st.isDirectory() ? 'folder' : IMG.has(extname(path).toLowerCase()) ? 'image' : 'file', size: st.isDirectory() ? null : st.size }); }
    catch (err) { log(`drop: cannot read ${path}: ${err.message}`); }
  }
  return out;
}
ipcMain.handle('term:attach', (e, paths) => (fromApp(e) ? describeDrop(paths) : []));
ipcMain.handle('term:jobs', (e) => { if (fromApp(e) && panel) panel.loadURL(`${ON3}/chat`); });
ipcMain.handle('panel:terminal', (e) => { if (fromOurPage(e) && panel) panel.loadFile(APP); });
// KEEP 0n3 HANDY (keep.mjs): Settings reads every answer and changes one; only the app's own page.
ipcMain.handle('keep:state', (e) => (fromApp(e) && !movingAway ? keepView() : null));
ipcMain.handle('keep:set', (e, id, value) => (fromApp(e) ? keepSet(String(id || ''), String(value || '')) : null));
// SESSIONS + PROJECTS (D2): read with this computer's own key, in main; the page gets the answer, never the key.
ipcMain.handle('sessions:list', (e) => (fromApp(e) ? sessionsList() : null));
ipcMain.handle('sessions:page', (e, name) => (fromApp(e) ? leftOffPage(name) : null));
// THE FULL WINDOW (D3): open it, back to the small window, full screen; and where its 0n3.app page goes (that window only).
ipcMain.handle('full:open', (e, what) => {
  if (!fromApp(e)) return null;
  if (what === 'full') return openFull();
  if (what === 'small') { closeFull(); togglePanel(true); return fullState(); }
  if (what === 'screen' && fullWin && !fullWin.isDestroyed()) { fullWin.setFullScreen(!fullWin.isFullScreen()); return { ...fullState(), screen: fullWin.isFullScreen() }; }
  return fullState();
});
ipcMain.handle('full:web', (e, o) => (fromApp(e) && e.sender === fullWin?.webContents ? fullWeb(o) : false));

app.whenReady().then(async () => {
  // Windows: the installer's id first, before anything reads or writes the login item (its run-key name) or a window groups
  if (process.platform === 'win32') try { app.setAppUserModelId(keep.APP_ID); } catch { /* */ }
  dockPolicy(); // macOS: hidden unless the person chose the Dock (keep.mjs); the corner button and the menu bar are home
  if (!updater.updatesSigned()) { log(updater.UNSIGNED_UPDATES); try { process.stdout.write(`${updater.UNSIGNED_UPDATES}\n`); } catch { /* no console */ } }
  const version = app.getVersion(); const fresh = lastRunVersion() !== version; const t0 = Date.now();
  const title = fresh ? `Installing 0n3 ${version}` : 'Starting 0n3';
  // ON3_SPLASH_SHOT=<dir>: prove the start screen and nothing else — no tray, no bubble, no agent. Captures each step, quits.
  if (process.env.ON3_SPLASH_SHOT) {
    const dir = process.env.ON3_SPLASH_SHOT; mkdirSync(dir, { recursive: true });
    try {
      await makeSplash(); await pause(700);
      const shots = [[12, 'Getting things ready…'], [45, 'Looking for the AI programs on this computer…'], [72, 'Starting your desk…'], [100, 'Ready']];
      for (const [i, [pct, text]] of shots.entries()) { splashSay({ title: process.env.ON3_SPLASH_TITLE || title, version: `v${version}`, pct, text, done: pct === 100 }); await pause(650); writeFileSync(join(dir, `splash-${i + 1}.png`), (await splash.webContents.capturePage()).toPNG()); }
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.exit(0); return;
  }
  // ON3_DOOR_SHOT=<dir>: prove the loopback door's rules on THIS build (packaged or from source) and nothing else — no tray,
  // no bubble, no agent, no shim, no on3:// registration. Run with ON3_LOOP_PORT=<free port> and --user-data-dir=<tmp> beside
  // the installed app. Every probe carries a made-up token, so each is refused before anything happens: no sign-in, no
  // dialog, no settings file written. Writes door.json, quits.
  if (process.env.ON3_DOOR_SHOT) {
    const dir = process.env.ON3_DOOR_SHOT; mkdirSync(dir, { recursive: true });
    try {
      const server = startLoopback(); await new Promise((r) => (server.listening ? r() : server.once('listening', r)));
      const base = `http://127.0.0.1:${LOOP_PORT}`;
      const probe = async (method, path, headers, body) => { const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, allowOrigin: r.headers.get('access-control-allow-origin'), error: (await r.json().catch(() => ({}))).error || null }; };
      const fake = { 'x-0n3-token': '0n_doorshot_not_a_real_token' };
      const results = {
        ...Object.fromEntries(await Promise.all(DEV_ORIGINS.map(async (o) => [`GET /status from Origin ${o}`, await probe('GET', '/status', { Origin: o, ...fake })]))),
        [`POST /login from Origin ${DEV_ORIGINS[0]}`]: await probe('POST', '/login', { Origin: DEV_ORIGINS[0], ...fake }, { token: '0n_doorshot_other' }),
        'GET /status from Origin https://evil.example': await probe('GET', '/status', { Origin: 'https://evil.example', ...fake }),
        'GET /status from 0n3.app without a token': await probe('GET', '/status', { Origin: ON3 }),
        'OPTIONS /status from 0n3.app': await probe('OPTIONS', '/status', { Origin: ON3 }),
        'POST /login from 0n3.app, key for another account': await probe('POST', '/login', { Origin: ON3, ...fake }, { token: '0n_doorshot_other' }),
        'POST /connect from 0n3.app, not this computer\'s account': await probe('POST', '/connect', { Origin: ON3, ...fake }, { key: 'cursor', token: '0n_doorshot_other', mcp: 'https://example.com/mcp' }),
      };
      writeFileSync(join(dir, 'door.json'), JSON.stringify({ version, packaged: app.isPackaged, origins: [...LOOP_ORIGINS], mcpFor: { 'https://example.com/mcp': mcpUrl('https://example.com/mcp', ON3), 'https://0n3.app/mcp': mcpUrl('https://0n3.app/mcp', ON3) }, results }, null, 2));
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.exit(0); return;
  }
  // back from a restart of its own (an update, a live edit, a move): no start screen, no waiting, straight back to the
  // conversation. Read BEFORE the move question, so a move carries it on (saveResume writes what is on the screen).
  // Opened at login (keep.mjs openedAtLogin): no start screen either; 0n3 just appears in its corner.
  const back = (process.env.ON3_LOOK_SHOT || process.env.ON3_TERM_SHOT) && !process.env.ON3_RESUME_FILE ? null : takeResume();
  // KEEP 0n3 ON THIS MAC (keep.mjs): the one question asked before anything starts — moving to Applications restarts the app
  const OTHER_SHOT = !!(process.env.ON3_LOOK_SHOT || process.env.ON3_TERM_SHOT || process.env.ON3_HIST_SHOT || process.env.ON3_MINI_SHOT || process.env.ON3_LIVE_SHOT || process.env.ON3_SMOKE);
  if (!OTHER_SHOT && process.platform === 'darwin' && (await keepQuestions({ only: ['move'] }).catch((e) => log(`keep: ${e.message}`))) === 'moving') return; // the moved copy starts once this one has quit
  if (!OTHER_SHOT) moveOldLoginEntry(); // Windows: a login entry left by 0.11 or earlier becomes ours
  const quiet = !!back || PROOF || keep.openedAtLogin(loginSettings(), { platform: process.platform, argv: process.argv });
  if (!quiet) await makeSplash();
  const step = (pct, text) => splashSay({ title, version: `v${version}`, pct, text });
  step(10, fresh ? 'Setting up the 0n3 command…' : 'Getting things ready…');
  tray = new Tray(nativeImage.createFromPath(join(HERE, 'assets', 'tray.png')));
  tray.on('click', () => togglePanel());
  refreshTray();
  if (!process.env.ON3_MINI_SHOT && !process.env.ON3_HIST_SHOT && !PROOF) { try { writeShim(); } catch (e) { log(`shim: ${e.message}`); }
  startLoopback(); }
  if (!PROOF) { globalShortcut.register('CommandOrControl+Shift+Space', () => togglePanel()); globalShortcut.register('CommandOrControl+Shift+0', () => toggleFull()); }
  appMenu();
  step(35, 'Looking for the AI programs on this computer…');
  try { await Promise.race([detect(), pause(6000)]); } catch (e) { log(`detect: ${e.message}`); }
  step(60, 'Starting your desk…');
  try { await ai.writeLaunchMap(AI); } catch (e) { log(`launch map: ${e.message}`); } // the Jobs helper starts the same AIs the terminal does
  await startAgent();
  setTimeout(() => provision('start'), 4000);
  step(82, 'Checking for a newer version…');
  if (back) checkForUpdate().catch(() => {}); else await Promise.race([checkForUpdate(), pause(5000)]);
  setInterval(() => checkForUpdate().catch(() => {}), 6 * 60 * 60 * 1000); // and again every six hours while the app stays open
  if (!quiet) await pause(Math.max(0, 1800 - (Date.now() - t0))); // long enough to be read, never longer than the work plus this
  splashSay({ title, version: `v${version}`, pct: 100, text: upd.available ? `Ready. Version ${upd.version} is available.` : 'Ready', done: true });
  if (!quiet) await pause(650);
  try { mkdirSync(dirname(VERSION_FILE), { recursive: true }); writeFileSync(VERSION_FILE, version); } catch (e) { log(`version file: ${e.message}`); }
  if (splash && !splash.isDestroyed()) splash.close();
  makeBubble();
  startLive();
  started = true;
  // the rest of the keep questions, one at a time, once the corner button is up (and only when nothing is running)
  if (!OTHER_SHOT && !process.env.ON3_FULL_SHOT) setTimeout(() => keepQuestions({ skip: ['move'] }).catch((e) => log(`keep: ${e.message}`)), PROOF ? 300 : 6000);
  if (back && back.panel !== false) setTimeout(() => togglePanel(true), 250);
  // first run: open the chat so the person signs in and this computer becomes their desk
  if (agentState === 'not signed in') setTimeout(() => togglePanel(true), 800);
  // ON3_LOOK_SHOT=<dir>: prove the look — the terminal with a sample conversation, Settings, then every theme and the
  // corner button with every icon. Run with ON3_LOOK_FILE=<tmp file> and ON3_NO_AGENT=1 so nothing of the person's changes.
  if (process.env.ON3_LOOK_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_LOOK_SHOT; mkdirSync(dir, { recursive: true });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const js = (c) => panel.webContents.executeJavaScript(c);
    const cap = async (w, name) => writeFileSync(join(dir, `${name}.png`), (await w.webContents.capturePage()).toPNG());
    try {
      togglePanel(true); await wait(2500);
      const lists = await js('({ themes: Object.keys(LOOKS.THEMES), icons: Object.keys(LOOKS.ICONS) })');
      await cap(panel, '1-open');
      await js(`bubble('Check my websites and tell me what is broken', 'me'); newCard(); ensureText().innerHTML = inl(esc('All **4 sites** answer. One thing to fix: \`0ncore.com/pricing\` loads in 4.1 s.')); (() => { const s = document.createElement('div'); s.className = 'step ok'; s.textContent = 'check 4 websites'; card.appendChild(s); const m = document.createElement('div'); m.className = 'meta'; m.textContent = 'done · 6.2s'; card.appendChild(m); })(); bubble('$ ls', 'me cmd'); newCard(); out = document.createElement('pre'); out.className = 'out'; out.textContent = 'notes.txt  photos  site'; card.appendChild(out); 1`);
      await wait(300); await cap(panel, '2-conversation');
      await js("document.querySelector('[data-p=cmds]').click(); 1"); await wait(300); await cap(panel, '3-commands');
      await js("document.querySelector('[data-p=set]').click(); 1"); await wait(400); await cap(panel, '4-settings');
      for (const [i, t] of lists.themes.entries()) {
        await js(`document.querySelector('[data-p=set]').click(); document.querySelector('[data-theme=${t}]').click(); document.querySelector('[data-icon=${lists.icons[(i + 1) % lists.icons.length]}]').click(); 1`); await wait(450);
        await cap(bubble, `bubble-${t}`);
        if (i === 1) await cap(panel, `settings-${t}`);
        await js("document.querySelector('[data-p=term]').click(); 1"); await wait(300); await cap(panel, `theme-${t}`);
      }
      const seen = await js("({ saved: localStorage.getItem('0n3.look'), neon: getComputedStyle(document.documentElement).getPropertyValue('--neon') })");
      writeFileSync(join(dir, 'look.json'), JSON.stringify({ lists, look, file: readFileSync(LOOK_FILE, 'utf8'), seen, bubbleIcon: await bubble.webContents.executeJavaScript("document.getElementById('btn').dataset.icon") }, null, 2));
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
  // ON3_HIST_SHOT=<dir>: prove History — with ON3_HISTORY_DIR=<tmp> holding sample conversations (and ON3_RESUME_FILE,
  // ON3_LOOK_FILE, ON3_NO_AGENT=1, --user-data-dir=<tmp>): open the panel, open one conversation, ask to delete one, then the
  // wide window with the panel docked. Sends nothing to any AI; touches nothing of the person's.
  if (process.env.ON3_HIST_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_HIST_SHOT; mkdirSync(dir, { recursive: true });
    const js = (c) => panel.webContents.executeJavaScript(c); const text = () => js("document.getElementById('log').innerText");
    const shot = async (n, extra = {}) => { writeFileSync(join(dir, `${n}.json`), JSON.stringify({ log: await text(), list: await js("document.getElementById('histlist').innerText"), term: term.snapshot(), convo: convoId, ...extra }, null, 2)); writeFileSync(join(dir, `${n}.png`), (await panel.webContents.capturePage()).toPNG()); };
    try {
      togglePanel(true); await pause(2200);
      await js("document.getElementById('histbtn').click(); 1"); await pause(700); await shot('1-history-open');
      await js("[...document.querySelectorAll('#histlist .hi button.o')].find((b) => /Base44/.test(b.textContent)).click(); 1"); await pause(900); await shot('2-opened-claude');
      await js("document.getElementById('hist').classList.contains('open') || document.getElementById('histbtn').click(); 1"); await pause(600);
      await js("document.querySelectorAll('#histlist .hi .d')[0].click(); 1"); await pause(400); await shot('3-delete-asks');
      panel.setSize(1100, 760); await pause(800); await shot('4-wide-docked');
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
  // ON3_LIVE_SHOT=<dir>: prove live edit from a script, sending nothing to any AI. Start it with a resume file: (1) the kept
  // conversation is on the screen, (2) touching app.js reloads the window and the conversation is still there, (3) touching
  // main.js restarts the app and the conversation is there again. Use ON3_RESUME_FILE, ON3_LOOK_FILE, ON3_NO_AGENT=1 and
  // --user-data-dir=<tmp> so nothing of the person's is touched and the installed app keeps running.
  if (process.env.ON3_LIVE_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_LIVE_SHOT; mkdirSync(dir, { recursive: true });
    const js = (c) => panel.webContents.executeJavaScript(c); const text = () => js("document.getElementById('log').innerText");
    const shot = async (n, extra = {}) => { writeFileSync(join(dir, `${n}.json`), JSON.stringify({ text: await text(), term: term.snapshot(), live: LIVE, ...extra }, null, 2)); writeFileSync(join(dir, `${n}.png`), (await panel.webContents.capturePage()).toPNG()); };
    try {
      togglePanel(true); await pause(2200);
      if (/restarted with the new code/.test(String(back?.note || ''))) { await shot('3-after-restart'); app.quit(); return; }
      await js('window.__mark = 1; true'); await shot('1-replayed');
      const now = new Date(); utimesSync(join(HERE, 'app.js'), now, now); await pause(1800);
      await shot('2-after-reload', { markGone: !(await js('window.__mark || 0')) });
      utimesSync(join(HERE, 'main.js'), new Date(), new Date()); await pause(12_000);
      writeFileSync(join(dir, 'error.txt'), 'main.js was touched and the app did not restart within 12 s');
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
  // ON3_TERM_SHOT=<dir>: prove the terminal — open it, say one thing, run one command, capture each, quit.
  if (process.env.ON3_TERM_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_TERM_SHOT; mkdirSync(dir, { recursive: true });
    try {
      togglePanel(true); await new Promise((r) => setTimeout(r, 2500));
      writeFileSync(join(dir, '1-open.png'), (await panel.webContents.capturePage()).toPNG());
      // ON3_SHOT_SETUP=<ai>: prove click-to-install on a fresh profile — click the name, wait for the card, say one thing.
      if (process.env.ON3_SHOT_SETUP) {
        const k = process.env.ON3_SHOT_SETUP;
        await panel.webContents.executeJavaScript(`document.querySelector('#eng [data-e=${k}]').click();true`); await new Promise((r) => setTimeout(r, 6000));
        writeFileSync(join(dir, 's1-setting-up.png'), (await panel.webContents.capturePage()).toPNG());
        for (let i = 0; i < 90 && term.info().setting.length; i++) await new Promise((r) => setTimeout(r, 2000));
        await new Promise((r) => setTimeout(r, 1500));
        writeFileSync(join(dir, 's2-ready.png'), (await panel.webContents.capturePage()).toPNG());
        await panel.webContents.executeJavaScript("document.getElementById('in').value='Say hello in five words.';document.getElementById('f').requestSubmit();true");
        await new Promise((r) => setTimeout(r, 25000));
        writeFileSync(join(dir, 's3-answer.png'), (await panel.webContents.capturePage()).toPNG());
        writeFileSync(join(dir, 'setup.json'), JSON.stringify({ info: term.info(), text: await panel.webContents.executeJavaScript("document.getElementById('log').innerText") }, null, 2));
        app.quit(); return;
      }
      await panel.webContents.executeJavaScript("document.getElementById('in').value='Use 0n3 to tell me which account I am signed in as, in one short sentence.';document.getElementById('f').requestSubmit();true");
      await new Promise((r) => setTimeout(r, 20000));
      writeFileSync(join(dir, '2-answer.png'), (await panel.webContents.capturePage()).toPNG());
      await panel.webContents.executeJavaScript("document.getElementById('in').value='Thanks. Now list three things you could do for me on this computer, one line each.';document.getElementById('f').requestSubmit();true");
      await new Promise((r) => setTimeout(r, 9000));
      await panel.webContents.executeJavaScript("document.getElementById('in').value='$ echo terminal ok && sw_vers -productVersion';document.getElementById('f').requestSubmit();true");
      await new Promise((r) => setTimeout(r, 2500));
      writeFileSync(join(dir, '2b-followup.png'), (await panel.webContents.capturePage()).toPNG());
      // 0.8.0: the 0n3 Bot (nothing installed), then "Which AIs do I have?"
      await panel.webContents.executeJavaScript("document.querySelector('#eng [data-e=bot]').click();true"); await new Promise((r) => setTimeout(r, 1200));
      await panel.webContents.executeJavaScript("document.getElementById('in').value='In one short sentence: which 0n3 account is this?';document.getElementById('f').requestSubmit();true");
      await new Promise((r) => setTimeout(r, Number(process.env.ON3_BOT_WAIT || 25000)));
      writeFileSync(join(dir, '2c-bot.png'), (await panel.webContents.capturePage()).toPNG());
      writeFileSync(join(dir, 'info.json'), JSON.stringify({ info: term.info(), text: await panel.webContents.executeJavaScript("document.getElementById('log').innerText") }, null, 2));
      await panel.webContents.executeJavaScript("document.querySelector('.tab[data-p=cmds]').click();true"); await new Promise((r) => setTimeout(r, 800));
      writeFileSync(join(dir, '3-commands.png'), (await panel.webContents.capturePage()).toPNG());
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
  // ON3_MINI_SHOT=<dir>: prove the small bar — press the real – button, capture, press it again, write the three window sizes.
  // Touches nothing of the person's: no shim, no on3:// registration, no loopback door. Run with ON3_NO_AGENT=1 and its own
  // --user-data-dir so it runs beside the real app.
  if (process.env.ON3_MINI_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_MINI_SHOT; mkdirSync(dir, { recursive: true });
    try {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const press = () => panel.webContents.executeJavaScript("document.getElementById('mini').click()");
      const look = async () => ({ bounds: panel.getBounds(), resizable: panel.isResizable(), onTop: panel.isAlwaysOnTop(), ...(await panel.webContents.executeJavaScript("({ mini: document.body.classList.contains('mini'), button: document.getElementById('mini').textContent, title: document.getElementById('mini').title, shown: [...document.body.children].filter((e) => e.offsetParent !== null).map((e) => e.className || e.id) })")) });
      togglePanel(true); await wait(3500);
      const before = await look(); writeFileSync(join(dir, 'full.png'), (await panel.webContents.capturePage()).toPNG());
      await press(); await wait(900);
      const small = await look(); writeFileSync(join(dir, 'small.png'), (await panel.webContents.capturePage()).toPNG());
      await press(); await wait(900);
      const after = await look();
      writeFileSync(join(dir, 'mini.json'), JSON.stringify({ version: app.getVersion(), before, small, after }, null, 2));
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
  // ON3_KEEP_SHOT=<dir>: prove "keep 0n3 handy" without changing this computer. Run with HOME=<tmp>, ON3_NO_AGENT=1,
  // --user-data-dir=<tmp>, ON3_KEEP_FILE=<tmp file>, ON3_KEEP_FACTS='{"packaged":true,"inApplications":false,"loginOn":false}'
  // and ON3_KEEP_ANSWERS='move=no,login=yes,dock=yes'. The questions are answered from that list and nothing is moved or
  // registered (keepDid lists what would have been). The Dock is real: it is this process's own icon. Writes keep.json + PNGs.
  if (process.env.ON3_KEEP_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_KEEP_SHOT; mkdirSync(dir, { recursive: true });
    const out = { version: app.getVersion(), platform: process.platform, dock: {} };
    const dockNow = () => (app.dock ? app.dock.isVisible() : null);
    try {
      for (let i = 0; i < 40 && keepBusy; i++) await pause(100);
      out.fileAfterFirstRun = JSON.parse(readFileSync(KEEP_FILE, 'utf8'));
      out.dock.afterQuestions = dockNow();
      togglePanel(true); await pause(2200);
      out.dock.afterBubbleAndPanel = dockNow(); // A10: setVisibleOnAllWorkspaces must not take the Dock icon away
      const js = (c) => panel.webContents.executeJavaScript(c);
      await js("document.querySelector('[data-p=set]').click(); 1"); await pause(900);
      writeFileSync(join(dir, '1-settings-dock-yes.png'), (await panel.webContents.capturePage()).toPNG());
      out.settingsText = await js("document.getElementById('keep').innerText");
      out.afterNo = await keepSet('dock', 'no'); await pause(500); out.dock.afterSettingsNo = dockNow();
      openFull(); await pause(1800); out.dock.whileFullOpen = dockNow();
      closeFull(); await pause(900); out.dock.afterFullClosed = dockNow();
      openFull(); await pause(300); closeFull(); await pause(200); out.dock.quickCloseAt200ms = dockNow(); await pause(1500); out.dock.quickCloseAfterRetry = dockNow(); // macOS ignores a hide within 1 s of a show; dockPolicy looks again
      await keepSet('dock', 'yes'); await pause(500); out.dock.afterSettingsYes = dockNow();
      openFull(); await pause(1500); closeFull(); await pause(900); out.dock.yesAfterFullClosed = dockNow();
      await js("document.querySelector('[data-p=set]').click(); 1"); await pause(700);
      writeFileSync(join(dir, '2-settings-after.png'), (await panel.webContents.capturePage()).toPNG());
      await keepSet('again'); for (let i = 0; i < 60 && (keepBusy || !keepAsked.some((x, j) => j > 2 && x.id)); i++) await pause(100); await pause(300);
      out.asked = keepAsked; out.wouldHaveDone = keepDid; out.fileAtEnd = JSON.parse(readFileSync(KEEP_FILE, 'utf8'));
      out.view = keepView();
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    writeFileSync(join(dir, 'keep.json'), JSON.stringify(out, null, 2));
    app.quit();
  }, 2500);
  // ON3_FULL_SHOT=<dir>: prove the full window, Sessions and Projects. Run with HOME=<tmp> (a .0n/desk.json there makes Sessions
  // live with that key; none shows the signed-out card), ON3_NO_AGENT=1, --user-data-dir=<tmp>. Captures every rail page, full
  // screen, the 0n3.app view (and what it can reach), the small window's Sessions tab, and any button whose label overflows.
  if (process.env.ON3_FULL_SHOT) setTimeout(async () => {
    const dir = process.env.ON3_FULL_SHOT; mkdirSync(dir, { recursive: true });
    const out = { version: app.getVersion(), platform: process.platform, pages: {} };
    // a button whose label spills out, runs off the window, or has a single word broken across lines
    const overflow = (wc) => wc.executeJavaScript(`[...document.querySelectorAll('button')].filter((b) => {
      if (!b.offsetParent) return false;
      if (b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > document.documentElement.clientWidth + 1) return true;
      const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let n; // a single word split across two lines
      while ((n = w.nextNode())) { const t = n.textContent.trim(); if (t.length < 2 || /\\s/.test(t)) continue; const r = document.createRange(); r.selectNodeContents(n); if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) return true; }
      return false;
    }).map((b) => (b.id || b.className || '') + ': ' + b.textContent.trim().slice(0, 40))`);
    try {
      out.dockBefore = app.dock ? app.dock.isVisible() : null;
      // the corner panel shrunk to its small bar first (its own – button), then the full window: the bar must not follow it
      const pj = (c) => panel.webContents.executeJavaScript(c);
      togglePanel(true); await pause(2500); await pj("document.getElementById('mini').click(); 1"); await pause(900);
      out.miniBeforeFull = { main: !!miniFrom, page: await pj("document.body.classList.contains('mini')"), panelHeight: panel.getBounds().height };
      openFull(); await pause(2500);
      out.dockWhileOpen = app.dock ? app.dock.isVisible() : null;
      const fj = (c) => fullWin.webContents.executeJavaScript(c);
      out.fullWithPanelMini = { bodyMini: await fj("document.body.classList.contains('mini')"), railShown: await fj("(() => { const r = document.querySelector('.rail'); return !!r && r.offsetParent !== null && r.getBoundingClientRect().width > 0; })()"), panesShown: await fj("[...document.querySelectorAll('.pane.on')].filter((p) => p.offsetParent !== null).length") };
      await fj("document.getElementById('mini').click(); 1"); await pause(500); // the hidden – in the full window changes nothing
      out.fullMiniClick = { bodyMini: await fj("document.body.classList.contains('mini')"), panelStillSmall: !!miniFrom };
      writeFileSync(join(dir, 'full-with-panel-mini.png'), (await fullWin.webContents.capturePage()).toPNG());
      out.menu = Menu.getApplicationMenu()?.items.map((m) => ({ label: m.label, items: (m.submenu?.items || []).filter((x) => x.label).map((x) => x.label) }));
      const js = (c) => fullWin.webContents.executeJavaScript(c);
      for (const r of ['term', 'sess', 'proj', 'hist', 'cmds', 'set']) {
        await js(`document.querySelector('.rail [data-r=${r}]').click(); 1`); await pause(r === 'sess' || r === 'proj' ? 4500 : 900);
        writeFileSync(join(dir, `full-${r}.png`), (await fullWin.webContents.capturePage()).toPNG());
        out.pages[r] = { title: await js("document.getElementById('ptitle').textContent"), text: (await js(`(document.querySelector('.pane.on') || document.body).innerText`)).slice(0, 2500), overflow: await overflow(fullWin.webContents) };
      }
      for (const r of ['jobs', 'leftoff']) {
        await js(`document.querySelector('.rail [data-r=${r}]').click(); 1`); await pause(5000);
        const v = fullView; const b = v ? v.getBounds() : null;
        out.pages[r] = { view: b, url: v ? v.webContents.getURL() : null, visible: fullViewOn,
          reach: v ? await v.webContents.executeJavaScript("({ on3window: JSON.stringify(window.on3window || null), on3desktop: typeof window.on3desktop, on3term: typeof window.on3term, on3sessions: typeof window.on3sessions, require: typeof window.require, process: typeof window.process })") : null };
        if (v) { try { writeFileSync(join(dir, `full-${r}-view.png`), (await v.webContents.capturePage()).toPNG()); } catch (e) { out.pages[r].capture = e.message; } }
        // No macOS screencapture here: run from a terminal it asks the user to give that terminal Screen Recording (2026-12-13). capturePage above is enough.
      }
      await js("document.querySelector('.rail [data-r=sess]').click(); 1"); await pause(600);
      out.viewHiddenAgain = fullView ? !fullViewOn : null;
      const entered = new Promise((r) => fullWin.once('enter-full-screen', r));
      await js("document.getElementById('rfs').click(); 1"); await Promise.race([entered, pause(4000)]); await pause(1200);
      out.fullScreen = { on: fullWin.isFullScreen(), button: await js("document.getElementById('rfs').textContent") };
      writeFileSync(join(dir, 'full-screen.png'), (await fullWin.webContents.capturePage()).toPNG());
      const left = new Promise((r) => fullWin.once('leave-full-screen', r)); fullWin.setFullScreen(false); await Promise.race([left, pause(4000)]); await pause(800);
      await js("document.getElementById('rsmall').click(); 1"); await pause(2500);
      out.afterSmall = { full: !!fullWin, panel: !!(panel && panel.isVisible()), dock: app.dock ? app.dock.isVisible() : null, panelStillSmall: !!miniFrom };
      if (miniFrom) { await pj("document.getElementById('mini').click(); 1"); await pause(900); } // back to the panel's full size, by its own button
      out.panelBackFromSmall = { main: !!miniFrom, page: await pj("document.body.classList.contains('mini')"), panelHeight: panel.getBounds().height };
      await pj("document.querySelector('.tab[data-p=sess]').click(); 1"); await pause(4000);
      writeFileSync(join(dir, 'panel-sessions.png'), (await panel.webContents.capturePage()).toPNG());
      out.panelSessions = { text: (await pj("document.getElementById('sess').innerText")).slice(0, 2500), overflow: await overflow(panel.webContents) };
      panel.setSize(340, 600); await pause(700);
      await pj("document.querySelector('.tab[data-p=term]').click(); 1"); await pause(500);
      writeFileSync(join(dir, 'panel-narrow.png'), (await panel.webContents.capturePage()).toPNG());
      out.panelNarrowOverflow = await overflow(panel.webContents);
      out.sessionsRaw = await sessionsList().then((d) => ({ ok: d.ok, why: d.why || null, status: d.status || null, tokenIdKnown: !!d.me?.tokenId, sessions: d.server?.sessions?.length ?? null, kinds: d.server?.sessions?.map((x) => x.kind) || null, projects: d.server?.projects?.length ?? null, pages: d.pages?.length ?? null, local: { machine: !!d.local?.machine, engine: d.local?.engine } }));
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    writeFileSync(join(dir, 'full.json'), JSON.stringify(out, null, 2));
    app.quit();
  }, 2000);
  // ON3_SMOKE=<dir>: prove the shell from a script — capture the bubble and the panel, dump window state, quit.
  if (process.env.ON3_SMOKE) setTimeout(async () => {
    const dir = process.env.ON3_SMOKE; mkdirSync(dir, { recursive: true });
    try {
      togglePanel(true); await new Promise((r) => setTimeout(r, 6000));
      writeFileSync(join(dir, 'bubble.png'), (await bubble.webContents.capturePage()).toPNG());
      writeFileSync(join(dir, 'panel.png'), (await panel.webContents.capturePage()).toPNG());
      const windows = BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), url: w.webContents.getURL(), bounds: w.getBounds(), visible: w.isVisible(), alwaysOnTop: w.isAlwaysOnTop() }));
      // the setup path, end to end on this machine: what is found, and one settings-file write (Cursor's file, under this HOME)
      const found = await detect();
      const wrote = await connect('cursor', { token: '0n_smoketest', mcp: `${ON3}/mcp` }).catch((e) => ({ ok: false, error: e.message }));
      // the loopback door from a "browser": the right origin without a token is 401, a wrong origin is 403, no origin is 403
      const probe = async (headers) => { const r = await fetch(`http://127.0.0.1:${LOOP_PORT}/status`, { headers }); return r.status; };
      const loop = { noToken: await probe({ Origin: ON3 }), wrongOrigin: await probe({ Origin: 'https://evil.example', 'x-0n3-token': '0n_x' }), preflight: (await fetch(`http://127.0.0.1:${LOOP_PORT}/detect`, { method: 'OPTIONS', headers: { Origin: ON3 } })).status };
      writeFileSync(join(dir, 'status.json'), JSON.stringify({ windows, agentState, shim: SHIM, pkg: PKG, runner: RUNNER, status: await status(), detect: found.clients.filter((c) => c.found).map((c) => `${c.key} via ${c.via}${c.connectable ? ' → connectable' : ''}`), connectCursor: wrote, loopback: loop, cursorFile: wrote.file && existsSync(wrote.file) ? readFileSync(wrote.file, 'utf8') : null }, null, 2));
    } catch (e) { writeFileSync(join(dir, 'error.txt'), String(e.stack || e)); }
    app.quit();
  }, 1500);
});
