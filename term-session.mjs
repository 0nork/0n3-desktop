/**
 * THE 0n3 TERMINAL (Mike, 2026-11-24: "this application should actually be its own terminal … I want it to have this type of
 * speed and response"). Not a job queue: ONE live Claude Code session kept open by the app, spoken to over stream-json.
 *
 * Measured on Mike's Mac (Claude Code 2.1.325): first words 3.8 s after the first message (process start included), then
 * ~1 s to the first word of every later message, streamed token by token — the same feel as Claude Code in a terminal.
 *
 *   start(cwd)   spawn `claude -p --input-format stream-json --output-format stream-json --verbose
 *                --include-partial-messages --permission-mode bypassPermissions --mcp-config <0n3 MCP>` [--continue]
 *   send(text)   one user line into stdin; events stream out: ready · text (delta) · step (tool) · result (tool done)
 *                · done (turn over, ms) · error · exit
 *   stop()       kill the turn; the next send restarts with --resume <this session's id> so the conversation is not lost
 *   reset()      a brand-new conversation
 *   shell(cmd)   a `$` line or a click preset that is a plain command: the login shell, streamed the same way
 * The 0n3 MCP server rides along (desk token from ~/.0n/desk.json, written to a 0600 file, never in argv), so the session can
 * use every app the person connected. Folder: ~/.0n/desk/workspace unless they pick one.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { GeminiEngine, CodexEngine, BotEngine, ownAccountHint, outOf } from './engines.mjs';
import * as ai from './ai-setup.mjs';

const HOME = os.homedir();
const WIN = process.platform === 'win32';
export const WORKSPACE = join(HOME, '.0n', 'desk', 'workspace');
const MCP_FILE = join(HOME, '.0n', 'desk', 'terminal-mcp.json');
// Where each AI is and how it starts: ai-setup.mjs (2026-11-25). `aiCtx` is set by the app with its own runtime + npm.
let aiCtx = ai.context();
export const setAiContext = (o) => { aiCtx = ai.context(o); return aiCtx; };
export const getAiContext = () => aiCtx;
const env = (extra = {}) => ai.envFor(aiCtx, null, extra);
export const findClaude = () => ai.resolve('claude', aiCtx);
const NAMES = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', bot: '0n3 Bot' };
function desk() { try { return JSON.parse(readFileSync(join(HOME, '.0n', 'desk.json'), 'utf8')); } catch { return {}; } }
function mcpFile() {
  const c = desk(); if (!c.token) return null;
  mkdirSync(join(HOME, '.0n', 'desk'), { recursive: true });
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: { '0n3': { type: 'http', url: `${(c.url || 'https://0n3.app').replace(/\/$/, '')}/mcp`, headers: { Authorization: `Bearer ${c.token}`, 'X-0n3-Client': 'claude-code' } } } }), { mode: 0o600 }); // X-0n3-Client: 0n3 files the terminal's Claude under Claude Code (Sessions)
  return MCP_FILE;
}
const HIDDEN = new Set(['ToolSearch', 'TodoWrite']);
const short = (s, n = 140) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
export function stepLabel(name, input = {}) {
  const n = String(name || '');
  if (n.startsWith('mcp__0n3__')) return `0n3 · ${n.slice(10)}${input.service ? ` · ${input.service}${input.endpoint ? `.${input.endpoint}` : ''}` : ''}`;
  if (n === 'Bash') return `$ ${short(input.command)}`;
  if (['Read', 'Write', 'Edit', 'MultiEdit'].includes(n)) return `${n} ${String(input.file_path || '').replace(HOME, '~')}`;
  if (n === 'Glob' || n === 'Grep') return `${n} ${short(input.pattern, 80)}`;
  if (n === 'WebFetch') return `Open ${short(input.url, 100)}`;
  if (n === 'WebSearch') return `Search “${short(input.query, 90)}”`;
  return n;
}

export class TermSession {
  constructor(out) {
    // Every event of a turn passes heard(), which hands the message to the next AI when this one is out (see there).
    const emit = (o) => this.heard(o);
    this.out = out; this.turn = null; this.said = []; this.resting = {};
    this.emit = emit; this.p = null; this.cwd = WORKSPACE; this.started = false; this.sid = null; this.busy = false; this.buf = ''; this.t0 = 0; this.blocks = {}; this.sh = null;
    // which AI answers: claude (this class), gemini or codex (engines.mjs). Default = the desk's chosen AI, else the first installed.
    this.alt = { gemini: new GeminiEngine(emit), codex: new CodexEngine(emit), bot: new BotEngine(emit) };
    this.picked = false; this.setting = {}; this.claudeEnv = null;
    // Which AI answers: whichever is really on this computer; none yet = the 0n3 Bot, which needs nothing installed.
    this.engine = ai.pickEngine({ deskAgent: desk().agent, have: this.installed() });
  }
  /**
   * AN AI THAT IS OUT HANDS OVER BY ITSELF. Claude, ChatGPT, Gemini, then the 0n3 Bot (the person's AIs on 0n3 itself, which
   * needs nothing on this computer): the first that is here, not resting and not tried for this message gets it, with
   * the last of the conversation, because each AI only remembers its own. One line on the screen says who took over and why.
   * The person's pick is kept: the AI that ran out rests an hour, and their next message after that goes back to it.
   */
  heard(o) {
    const t = this.turn;
    if (o.t === 'turn') { if (t?.handing) { t.handing = false; return; } this.turn = { msg: o.s, tried: [], text: '', steps: 0 }; return this.out(o); }
    if (t && o.t === 'text') t.text += o.s; else if (t && o.t === 'step') t.steps += 1; else if (t && o.t === 'error') t.err = o.s;
    if (o.t === 'reset') { this.turn = null; this.said = []; this.home = null; }
    if (o.t !== 'done' || !t) return this.out(o);
    const why = o.stopped ? null : outOf(o.error || (!t.text ? t.err : ''));
    if (!why) { if (!o.error && !o.stopped) this.said = [...this.said, { me: t.msg, ai: t.text }].slice(-6); this.turn = null; return this.out(o); }
    const from = this.engine; t.tried.push(from); this.resting[from] = Date.now() + 3_600_000;
    const next = this.nextAi(t.tried);
    if (!next) { this.turn = null; return this.out(o); }
    const reason = why === 'limit' ? `${NAMES[from]} is out for now (${short(o.error || t.err, 140)})` : `${NAMES[from]} needs you to sign in again`;
    this.out({ t: 'note', s: `${reason}. ${NAMES[next]} is taking over.${next === 'bot' ? ' It reaches your apps, not the files on this computer.' : ''}` });
    const begun = t.steps ? `\n\n${NAMES[from]} had already started on this (${t.steps} steps) before it ran out. Check what is done before doing anything again.${t.text ? ` Its last words: ${t.text.slice(-1500)}` : ''}` : '';
    const past = this.said.map((x) => `Me: ${x.me.slice(0, 1500)}\nAI: ${x.ai.slice(-1500)}`).join('\n\n');
    const msg = `${past ? `Our conversation so far, with another AI:\n\n${past}\n\nNow: ` : ''}${t.msg}${begun}`;
    t.text = ''; t.err = null; t.steps = 0;
    if (!this.home) this.home = { engine: from, sid: from === 'claude' ? this.sid : null };
    setTimeout(() => { // after the AI that ran out has finished closing
      if (this.turn !== t) return; // Stop or New was pressed in between
      this.swap(next); t.handing = true; mkdirSync(this.cwd, { recursive: true });
      if (next === 'bot') { // the Bot takes the past as real history (its message is cut at 8,000 characters)
        this.alt.bot.history = this.said.flatMap((x) => [{ role: 'user', content: x.me.slice(0, 4000) }, { role: 'assistant', content: x.ai.slice(0, 4000) || '(no words)' }]);
        this.alt.bot.send(`${t.msg}${begun}`, this.cwd);
      } else if (next === 'claude') this.send(msg); else this.alt[next].send(msg, this.cwd);
    }, 50);
  }
  nextAi(tried) { const have = this.installed(); return ['claude', 'codex', 'gemini', 'bot'].find((k) => !tried.includes(k) && !(this.resting[k] > Date.now()) && (k === 'bot' ? !!desk().token : have[k])) || null; }
  /** Change who answers without it counting as the person's choice (setEngine is that), and without touching the Jobs helper. */
  swap(name, sid = null) { this.kill(); this.alt.bot.skipFirst = name === 'bot'; this.engine = name; this.sid = sid; this.started = !!sid; this.claudeEnv = null; this.out({ t: 'engine', engine: name }); }
  /** A new message after the rest is over goes back to the AI the person picked, in the conversation it had. */
  goHome() { const h = this.home; if (!h || this.resting[h.engine] > Date.now()) return; this.home = null; if (this.engine !== h.engine && this.installed()[h.engine]) this.swap(h.engine, h.sid); }
  installed() { return ai.installed(aiCtx); }
  /** `byPerson`: they clicked it. The app's own automatic switches never override a person's pick. */
  setEngine(name, byPerson = true) {
    if (!['claude', 'gemini', 'codex', 'bot'].includes(name)) return this.info();
    if (byPerson) { this.picked = true; this.home = null; delete this.resting[name]; this.alt.bot.skipFirst = false; }
    if (name === this.engine) return this.info();
    this.stop(); this.kill(); for (const e of Object.values(this.alt)) e.kill();
    this.engine = name; this.started = false; this.sid = null; this.claudeEnv = null; this.emit({ t: 'engine', engine: name });
    if (name !== 'bot' && ai.AIS[name]) this.rememberAgent(name);
    return this.info();
  }
  /** The Jobs helper works with the same AI the person talks to here. */
  rememberAgent(name) { try { const c = desk(); if (c.token && c.agent !== ai.AIS[name].agent) writeFileSync(join(HOME, '.0n', 'desk.json'), JSON.stringify({ ...c, agent: ai.AIS[name].agent }, null, 2), { mode: 0o600 }); } catch { /* */ } }
  info() { const have = this.installed(); return { claude: have.claude, installed: { ...have, bot: true }, engine: this.engine, picked: this.picked, setting: Object.keys(this.setting), cwd: this.cwd, busy: this.busy || !!this.sh || Object.values(this.alt).some((e) => e.busy), live: !!this.p, signedIn: !!desk().token, home: HOME, platform: process.platform }; }
  get idle() { return !this.busy && !this.sh && !Object.values(this.alt).some((e) => e.busy); }

  /**
   * SET ONE AI UP, start to finish, with nobody opening a terminal: install it if it is missing, sign it in (the key
   * connected on 0n3 when there is one, else its own browser sign-in), tell the Jobs helper. Shown as one card.
   * `quiet`: started by the app itself (start-up, a newly connected AI) — never opens a browser, and stays silent when
   * there was nothing to do.
   */
  async setup(name, { quiet = false, switchTo = !quiet, account = false } = {}) {
    const a = ai.AIS[name]; if (!a) return { ok: false, error: 'Unknown AI.' };
    if (this.setting[name]) return this.setting[name];
    const job = (async () => {
      const was = !!ai.resolve(name, aiCtx);
      const pre = was ? await ai.authStatus(name, aiCtx).catch(() => ({ signedIn: false })) : { signedIn: false };
      if (was && pre.signedIn && !account) { await ai.writeLaunchMap(aiCtx).catch(() => {}); if (switchTo) this.setEngine(name, !quiet); return { ok: true, key: name, installed: true, signedIn: true, already: true }; }
      if (quiet && was && !ai.keyFor(aiCtx, name)) return { ok: false, key: name, installed: true, signedIn: false, needsBrowser: true }; // a browser sign-in is the person's move
      this.emit({ t: 'setup', k: name, s: was ? `Signing in to ${a.name}` : `Setting up ${a.name} on this computer (about a minute)` });
      if (account && this.engine === name) { this.kill(); for (const e of Object.values(this.alt)) e.kill(); this.started = false; this.sid = null; }
      const r = await ai.setup(name, aiCtx, { onLine: (l) => this.emit({ t: 'out', k: name, s: `${l}\n` }), browser: !quiet, account });
      this.claudeEnv = null;
      // Set up by the app on its own (quiet): it never changes who you are talking to — the app picks once, after all of them.
      if (r.ok) { this.emit({ t: 'setupdone', k: name, ok: true, s: `${a.name} is ready.${switchTo ? ` You are talking to ${a.name} now.` : ''}` }); if (switchTo) this.setEngine(name, !quiet); }
      else if (r.needsBrowser) this.emit({ t: 'setupdone', k: name, ok: true, s: `${a.name} is installed. Click ${a.name} above to sign in.` });
      else this.emit({ t: 'setupdone', k: name, ok: false, s: r.error || `${a.name} could not be set up.` });
      this.emit({ t: 'info', info: this.info() });
      return r;
    })().finally(() => { delete this.setting[name]; });
    this.setting[name] = job;
    return job;
  }
  setCwd(dir) { if (!dir || !existsSync(dir)) return this.info(); if (dir !== this.cwd) { this.kill(); for (const e of Object.values(this.alt)) e.kill(); this.started = false; this.sid = null; this.cwd = dir; this.emit({ t: 'cwd', cwd: dir }); } return this.info(); }

  start() {
    if (this.p) return true;
    const l = findClaude();
    if (!l) { this.emit({ t: 'error', s: 'Claude is not set up on this computer yet. Click Claude above and 0n3 sets it up for you.' }); return false; }
    mkdirSync(this.cwd, { recursive: true });
    const mcp = mcpFile();
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'bypassPermissions', ...(mcp ? ['--mcp-config', mcp, '--strict-mcp-config'] : []), ...(this.sid ? ['--resume', this.sid] : this.started ? ['--continue'] : [])];
    this.p = spawn(l.cmd, [...l.pre, ...args], { cwd: this.cwd, env: ai.envFor(aiCtx, l, this.claudeEnv || {}), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.started = true; this.buf = ''; this.inited = false; const p = this.p; const resuming = !!this.sid;
    this.p.stdout.on('data', (d) => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); if (l.trim()) this.line(l); } });
    this.p.stderr.on('data', (d) => { const s = String(d); if (!/no stdin data|Warning:|No conversation found with session ID/i.test(s)) this.emit({ t: 'error', s: short(s, 400) }); });
    this.p.on('error', (e) => this.emit({ t: 'error', s: e.message }));
    this.p.on('close', (code) => {
      if (this.p && this.p !== p) return; // a newer process already took over: this old one closing changes nothing
      // The earlier conversation could not be reopened (its file is gone, or this Claude does not know it): say so and
      // start a new one with the same message, instead of leaving the person with an error and nothing to do.
      if (resuming && !this.inited && code) { this.p = null; this.sid = null; this.started = false; const again = this.busy ? this.last : null; this.emit({ t: 'note', s: 'The earlier conversation could not be reopened, so this is a new one.' }); if (again && this.start()) { this.p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: again } }) + '\n'); return; } }
      this.p = null; if (this.busy) { this.busy = false; this.emit({ t: 'done', ms: Date.now() - this.t0, stopped: true }); } this.emit({ t: 'exit', code });
    });
    return true;
  }
  line(l) {
    let j; try { j = JSON.parse(l); } catch { return; }
    if (j.type === 'system' && j.subtype === 'init') { this.inited = true; if (j.session_id) this.sid = j.session_id; return this.emit({ t: 'ready', model: j.model, tools: (j.tools || []).length, mcp: (j.mcp_servers || []).map((m) => `${m.name}:${m.status}`) }); }
    if (j.type === 'stream_event') {
      const e = j.event || {};
      if (e.type === 'content_block_start') this.blocks[e.index] = e.content_block?.type;
      if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') this.emit({ t: 'text', s: e.delta.text });
      if (e.type === 'message_start') this.emit({ t: 'msg' });
      return;
    }
    if (j.type === 'assistant') { for (const c of j.message?.content || []) if (c.type === 'tool_use' && !HIDDEN.has(c.name)) this.emit({ t: 'step', id: c.id, s: stepLabel(c.name, c.input) }); return; }
    if (j.type === 'user') { for (const c of j.message?.content || []) if (c.type === 'tool_result') this.emit({ t: 'result', id: c.tool_use_id, error: !!c.is_error, s: short(Array.isArray(c.content) ? c.content.map((x) => x.text || '').join(' ') : c.content, 220) }); return; }
    if (j.type === 'result') {
      if (!this.inited && j.is_error && this.sid) return; // a conversation that could not be reopened: the close handler starts a new one
      this.busy = false; let error = j.is_error ? short(j.result, 300) : null;
      // The Anthropic key connected on 0n3 was refused: stop using it (the next start has no key, and Claude's own sign-in takes over).
      if (error && /invalid api key|fix external api key|credit balance is too low/i.test(error)) { const low = /credit balance/i.test(error); if (!low) { ai.refuseKey('claude', aiCtx).catch(() => {}); this.claudeEnv = {}; this.kill(); this.started = false; this.sid = null; } error = low ? `Claude says the key connected on 0n3 has no credit left. ${ownAccountHint('claude')}` : `The Claude key connected on 0n3 was refused, so 0n3 stopped using it. ${ownAccountHint('claude')}`; }
      this.emit({ t: 'done', ms: Date.now() - this.t0, cost: j.total_cost_usd ?? null, error });
    }
  }
  send(text) {
    const msg = String(text || '').trim(); if (!msg) return false;
    if (msg.startsWith('$')) return this.shell(msg.replace(/^\$\s*/, ''));
    if (!this.turn) this.goHome();
    // The chosen AI is not on this computer (a first run, or it was removed): set it up, then say the message.
    if (this.engine !== 'bot' && !ai.resolve(this.engine, aiCtx)) { const k = this.engine; this.setup(k, { switchTo: true }).then((r) => { if (r.ok && this.engine === k) this.send(msg); }); return true; }
    if (this.engine !== 'claude') { mkdirSync(this.cwd, { recursive: true }); this.alt[this.engine].send(msg, this.cwd); return true; }
    // Claude signed in with the key connected on 0n3 (only when it has no sign-in of its own): worked out once per session.
    if (!this.p && this.claudeEnv === null) { this.claudeEnv = {}; ai.signedEnv('claude', aiCtx).then((e) => { this.claudeEnv = e || {}; }).catch(() => {}).finally(() => this.send(msg)); return true; }
    if (this.busy && msg === this.last && Date.now() - this.t0 < 3000) return false; // the same line twice in a blink: one turn
    if (this.busy) { this.emit({ t: 'error', s: 'Still working on the last one. Press Stop, or wait a moment.' }); return false; }
    this.last = msg;
    if (!this.start()) return false;
    this.busy = true; this.t0 = Date.now(); this.emit({ t: 'turn', s: msg });
    this.p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: msg } }) + '\n');
    return true;
  }
  shell(cmd) {
    if (this.sh) { this.emit({ t: 'error', s: 'A command is still running. Press Stop first.' }); return false; }
    const t0 = Date.now(); this.emit({ t: 'shell', s: cmd });
    const sh = WIN ? 'cmd.exe' : (process.env.SHELL || '/bin/zsh');
    mkdirSync(this.cwd, { recursive: true }); // a $ command before any AI message: the workspace folder may not exist yet, and spawn then fails as "spawn /bin/zsh ENOENT"
    this.sh = spawn(sh, WIN ? ['/d', '/s', '/c', cmd] : ['-lc', cmd], { cwd: this.cwd, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
    this.sh.stdout.on('data', (d) => this.emit({ t: 'out', s: String(d) }));
    this.sh.stderr.on('data', (d) => this.emit({ t: 'out', s: String(d) }));
    this.sh.on('error', (e) => this.emit({ t: 'error', s: e.message }));
    this.sh.on('close', (code) => { this.sh = null; this.emit({ t: 'shelldone', code, ms: Date.now() - t0 }); });
    return true;
  }
  stop() { if (this.turn && this.idle) { this.turn = null; this.out({ t: 'done', ms: 0, stopped: true }); } if (this.sh) { try { this.sh.kill(); } catch { /* */ } } if (this.busy) this.kill(); for (const e of Object.values(this.alt)) e.stop(); return true; }
  reset() { this.kill(); for (const e of Object.values(this.alt)) e.reset(); this.started = false; this.sid = null; this.emit({ t: 'reset' }); return true; }
  /** Switch to a kept conversation (history.mjs): stop what runs, then take its AI, folder and Claude session (resumed on the
   *  next message). No 'reset' event: main loads the kept screen into TermLog itself. */
  open(o) { this.kill(); for (const e of Object.values(this.alt)) e.reset(); this.started = false; this.sid = null; this.restore(o || {}); return this.info(); }
  /** What a restart of the app needs to carry the conversation over (an update, or a live edit of the app's own code). */
  snapshot() { const h = this.home; return { sid: h ? h.sid : this.sid, cwd: this.cwd, engine: h ? h.engine : this.engine, picked: this.picked, started: this.started }; }
  restore(o) {
    if (!o || typeof o !== 'object') return false;
    if (typeof o.cwd === 'string' && existsSync(o.cwd)) this.cwd = o.cwd;
    if (['claude', 'gemini', 'codex', 'bot'].includes(o.engine) && (o.engine === 'bot' || this.installed()[o.engine])) { this.engine = o.engine; this.picked = !!o.picked; }
    if (typeof o.sid === 'string' && /^[0-9a-f-]{36}$/i.test(o.sid)) { this.sid = o.sid; this.started = true; }
    return true;
  }
  kill() { if (this.p) { try { this.p.kill(); } catch { /* */ } this.p = null; } }
}

/**
 * WHAT IS ON THE SCREEN, KEPT BY THE APP (2026-11-25). The window only drew events as they arrived, so anything that
 * reloaded it (the Jobs tab and back, a live edit, a restart) showed an empty terminal, and events sent while another page
 * was showing were lost. This keeps the transcript events in order; the window asks for them when it loads and draws them
 * through the same code. Streamed text is joined so a long answer is one entry, not thousands.
 */
const KEEP = new Set(['turn', 'msg', 'text', 'step', 'result', 'done', 'shell', 'out', 'shelldone', 'error', 'setup', 'setupdone', 'note']);
export class TermLog {
  constructor(max = 2500) { this.max = max; this.list = []; }
  add(o) {
    if (!o || typeof o !== 'object') return;
    if (o.t === 'reset') { this.list = []; return; }
    if (!KEEP.has(o.t)) return;
    const last = this.list[this.list.length - 1];
    if (last && (o.t === 'text' || o.t === 'out') && last.t === o.t && last.k === o.k && last.s.length < 60_000) { last.s += o.s; return; }
    this.list.push({ ...o });
    if (this.list.length > this.max) { let cut = this.list.length - this.max; while (cut < this.list.length && !['turn', 'shell', 'setup'].includes(this.list[cut].t)) cut += 1; this.list = this.list.slice(cut < this.list.length ? cut : this.list.length - this.max); }
  }
  /** A copy for the window. A turn that never finished (the app restarted under it) is closed so nothing spins forever. */
  all({ closeOpen = false } = {}) {
    const out = this.list.map((o) => ({ ...o }));
    if (closeOpen) { let open = null; for (const o of out) { if (o.t === 'turn' || o.t === 'shell') open = o.t; else if (o.t === 'done' || o.t === 'shelldone') open = null; } if (open === 'turn') out.push({ t: 'done', ms: 0, stopped: true }); if (open === 'shell') out.push({ t: 'shelldone', code: null, ms: 0 }); }
    return out;
  }
  load(list) { this.list = []; for (const o of Array.isArray(list) ? list : []) if (o && KEEP.has(o.t)) this.list.push({ ...o }); return this; }
}
