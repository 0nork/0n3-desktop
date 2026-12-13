#!/usr/bin/env node
/**
 * Release guard: every way into this app says who may use it, and checks it (2026-12-13).
 *
 * The desktop app has no web API routes. Its ways in are:
 *   loopback   the door on 127.0.0.1:7473 that 0n3.app in a browser talks to   `url.pathname === '/x' && req.method === 'M'`
 *   ipc        what a page inside the app's windows may ask main for          `ipcMain.handle('name', …)`
 *   app        events from the system (the on3:// link, a second start)       `app.on('open-url' | 'second-instance', …)`
 *
 * Fails (exit 1) when:
 *   1. a way in is not listed in security/routes.json (a new one cannot ship until someone writes down who may use it)
 *   2. a listed way in is not "public" and its code carries none of the markers that prove a check happens
 *   3. a "public" way in has no written reason
 *   4. security/routes.json lists a way in that main.js no longer has (the list must stay true)
 *   5. the door's own rules are broken: it must listen on 127.0.0.1 only, refuse any Origin not in LOOP_ORIGINS, require
 *      a 0n token, run the same-account check before any listed "user" door, and take its origins from door.mjs (no
 *      dev-only origin such as :5173 written into main.js)
 *   6. a window is made without contextIsolation: true, sandbox: true and nodeIntegration: false
 *
 * security/routes.json:
 *   { "markers": { "user": ["fromOurPage\\(e\\)", …] },
 *     "routes": { "ipc desk:login": { "access": "user", "why": "…" }, "loopback GET /status": { "access": "public", "why": "…" } } }
 * access ∈ user | public
 *
 * Run: node scripts/check-route-auth.mjs        (npm test runs it too, and every dist script runs it before building)
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_MARKERS = {
  // ipc: the sender is checked (the 0n3.app page or the app's own windows); loopback: the door's same-account check or
  // the sign-in rules (door.mjs loginDecision)
  user: ['fromOurPage\\(e\\)', 'fromApp\\(e\\)', 'new URL\\(ON3\\)\\.origin', 'loginDecision\\('],
};

/** Everything after `start` up to and including the end of the statement that begins there. */
function statementAt(src, start) {
  const lines = src.slice(start).split('\n'); const out = [lines[0]];
  if (/\);\s*(\/\/.*)?$/.test(lines[0]) && !/=>\s*\{\s*$/.test(lines[0])) return out.join('\n');
  for (const l of lines.slice(1)) { out.push(l); if (/^\}\);?/.test(l)) break; if (!/^\s/.test(l)) break; }
  return out.join('\n');
}

export function check(root) {
  const problems = [];
  const mainPath = join(root, 'main.js');
  const src = readFileSync(mainPath, 'utf8');

  // ── what main.js actually has ──
  const found = new Map(); // key → { code, at }
  const doorStart = src.indexOf('function startLoopback(');
  const doorEnd = src.indexOf("return send(res, 404", doorStart);
  for (const m of src.matchAll(/url\.pathname === '(\/[^']*)' && req\.method === '([A-Z]+)'/g)) {
    const next = src.slice(m.index + m[0].length).search(/url\.pathname === '|return send\(res, 404/);
    found.set(`loopback ${m[2]} ${m[1]}`, { code: src.slice(m.index, m.index + m[0].length + (next < 0 ? 0 : next)), at: m.index });
  }
  for (const m of src.matchAll(/ipcMain\.(?:handle|handleOnce|on|once)\(\s*'([^']+)'/g)) found.set(`ipc ${m[1]}`, { code: statementAt(src, m.index), at: m.index });
  for (const m of src.matchAll(/app\.on\(\s*'(open-url|second-instance)'/g)) found.set(`app ${m[1]}`, { code: statementAt(src, m.index), at: m.index });
  if (/ipcMain\.(?:handle|handleOnce|on|once)\(\s*[^'\s]/.test(src)) problems.push('main.js: an ipcMain handler is registered with a name that is not a plain string — list it by name');

  // ── the inventory ──
  const invPath = join(root, 'security/routes.json');
  if (!existsSync(invPath)) { problems.push('security/routes.json is missing — every way into the app must be listed with who may use it'); return problems; }
  const inv = JSON.parse(readFileSync(invPath, 'utf8'));
  const routes = inv.routes || {};
  const markers = { ...DEFAULT_MARKERS, ...(inv.markers || {}) };
  const allowed = new Set(['user', 'public']);

  // where the door's same-account gates sit: every "user" door must come after both
  const gateSigned = src.indexOf('if (!acct.signedIn) return send(res, 409', doorStart);
  const gateOther = src.indexOf('if (acct.signedIn && !acct.same) return send(res, 403', doorStart);

  for (const [key, { code, at }] of found) {
    const entry = routes[key];
    if (!entry) { problems.push(`${key}: not in security/routes.json — say who may use it`); continue; }
    if (!allowed.has(entry.access)) { problems.push(`${key}: access "${entry.access}" is not one of ${[...allowed].join(' | ')}`); continue; }
    if (!entry.why || String(entry.why).trim().length < 12) problems.push(`${key}: write why it has the access it has`);
    if (entry.access === 'public') continue;
    const list = markers[entry.access] || [];
    const marked = list.some((p) => new RegExp(p).test(code));
    const afterGates = key.startsWith('loopback ') && gateSigned > 0 && gateOther > 0 && at > gateSigned && at > gateOther;
    if (!marked && !afterGates) problems.push(`${key}: listed as "${entry.access}" but its code has no check (${list.join(', ')}${key.startsWith('loopback ') ? ', or sit after the same-account gates' : ''})`);
  }
  for (const key of Object.keys(routes)) if (!found.has(key)) problems.push(`${key}: in security/routes.json but main.js no longer has it — take it out of the list`);

  // ── the door's own rules ──
  const door = doorStart >= 0 && doorEnd > doorStart ? src.slice(doorStart, doorEnd) : '';
  if (!door) problems.push('main.js: the loopback door (function startLoopback) was not found — update this guard with it');
  else {
    if (!/server\.listen\(LOOP_PORT, '127\.0\.0\.1'/.test(src)) problems.push("main.js: the loopback door must listen on '127.0.0.1' only");
    if (!/if \(!LOOP_ORIGINS\.has\(origin\)\) return send\(res, 403/.test(door)) problems.push('main.js: the loopback door must refuse any Origin not in LOOP_ORIGINS');
    if (!/if \(!\/\^0n_\/\.test\(token\)\) return send\(res, 401/.test(door)) problems.push('main.js: the loopback door must require a 0n token');
    if (!/await sameAccount\(token\)/.test(door) || gateSigned < 0 || gateOther < 0) problems.push('main.js: the loopback door lost its same-account check');
  }
  if (!/const LOOP_ORIGINS = loopOrigins\(ON3, \{ packaged: app\.isPackaged \}\)/.test(src)) problems.push('main.js: LOOP_ORIGINS must come from door.mjs loopOrigins(ON3, { packaged: app.isPackaged })');
  if (/:5173/.test(src)) problems.push('main.js: a dev origin (:5173) is written into main.js — dev origins live in door.mjs, for runs from source only');
  if (!/mcpUrl\(mcp, ON3\)/.test(src)) problems.push("main.js: connect() must write 0n3's own MCP address (door.mjs mcpUrl), never the caller's");

  // ── every window ──
  for (const m of src.matchAll(/new BrowserWindow\(/g)) {
    const line = src.slice(m.index, src.indexOf('\n', m.index));
    for (const need of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false']) if (!line.includes(need)) problems.push(`main.js: a window (offset ${m.index}) is made without ${need}`);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = check(root);
  if (problems.length) { console.error(`check-route-auth: ${problems.length} problem(s)\n  - ${problems.join('\n  - ')}`); process.exit(1); }
  console.log('check-route-auth: every way into the app is listed and checked');
}
