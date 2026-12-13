import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { check } from '../scripts/check-route-auth.mjs';

// Every way into the app (loopback door, IPC, on3:// links) is in security/routes.json with who may use it, and the
// non-public ones check. A new one that is not listed fails here, before a release is built.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
test('every way into the app is listed and checked', () => { assert.deepEqual(check(ROOT), []); });

const MAIN = readFileSync(join(ROOT, 'main.js'), 'utf8');
function withMain(edit) {
  const dir = mkdtempSync(join(tmpdir(), 'on3-guard-')); mkdirSync(join(dir, 'security'));
  copyFileSync(join(ROOT, 'security/routes.json'), join(dir, 'security/routes.json'));
  writeFileSync(join(dir, 'main.js'), edit(MAIN));
  try { return check(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const has = (problems, re) => assert.ok(problems.some((p) => re.test(p)), `expected ${re} in:\n${problems.join('\n')}`);

test('a new IPC handler that is not listed fails', () => {
  has(withMain((s) => s.replace("ipcMain.handle('desk:status'", "ipcMain.handle('desk:secret', () => 1);\nipcMain.handle('desk:status'")), /ipc desk:secret: not in security\/routes\.json/);
});
test('a listed IPC handler that lost its sender check fails', () => {
  has(withMain((s) => s.replace("ipcMain.handle('term:send', (e, text) => (fromApp(e) ? term.send(String(text || '').slice(0, 20000)) : false));", "ipcMain.handle('term:send', (e, text) => term.send(String(text || '').slice(0, 20000)));")), /ipc term:send: listed as "user" but its code has no check/);
});
test('a new loopback door that is not listed fails, and one placed before the account check fails', () => {
  has(withMain((s) => s.replace("if (url.pathname === '/detect'", "if (url.pathname === '/run' && req.method === 'POST') return send(res, 200, {});\n      if (url.pathname === '/detect'")), /loopback POST \/run: not in security\/routes\.json/);
  has(withMain((s) => s.replace("if (url.pathname === '/detect' && req.method === 'GET') return send(res, 200, await detect());\n", '').replace("if (url.pathname === '/status'", "if (url.pathname === '/detect' && req.method === 'GET') return send(res, 200, await detect());\n      if (url.pathname === '/status'")), /loopback GET \/detect: listed as "user" but its code has no check/);
});
test("the door's own rules are guarded", () => {
  has(withMain((s) => s.replace("server.listen(LOOP_PORT, '127.0.0.1'", 'server.listen(LOOP_PORT, \'0.0.0.0\'')), /listen on '127\.0\.0\.1' only/);
  has(withMain((s) => s.replace('const LOOP_ORIGINS = loopOrigins(ON3, { packaged: app.isPackaged });', "const LOOP_ORIGINS = new Set([ON3, 'http://localhost:5173']);")), /LOOP_ORIGINS must come from door\.mjs|dev origin \(:5173\)/);
  has(withMain((s) => s.replace('const where = mcpUrl(mcp, ON3);', 'const where = mcp;')), /connect\(\) must write 0n3's own MCP address/);
  has(withMain((s) => s.replace('if (!LOOP_ORIGINS.has(origin)) return send(res, 403', 'if (false) return send(res, 403')), /refuse any Origin not in LOOP_ORIGINS/);
});
test('a window without the sandbox fails', () => {
  has(withMain((s) => s.replace('contextIsolation: true, sandbox: true, nodeIntegration: false } });\n  w.webContents', 'contextIsolation: true, sandbox: false, nodeIntegration: false } });\n  w.webContents')), /without sandbox: true/);
});
test('a listed way in that main.js no longer has fails', () => {
  has(withMain((s) => s.replace(/ipcMain\.handle\('term:jobs'[^\n]*\n/, '')), /ipc term:jobs: in security\/routes\.json but main\.js no longer has it/);
});
