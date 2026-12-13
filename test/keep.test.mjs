import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as keep from '../keep.mjs';

const MAC = { platform: 'darwin' }; const WIN = { platform: 'win32' };
const fresh = () => keep.clean(null);

test('a Mac that is not in Applications is asked to move first, then login, then the Dock', () => {
  const facts = { packaged: true, inApplications: false, loginOn: false };
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts }), ['move', 'login', 'dock']);
  assert.equal(keep.next(fresh(), { ...MAC, facts }), 'move');
});

test('already in Applications, or run from the source folder: never asked to move', () => {
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts: { packaged: true, inApplications: true } }), ['login', 'dock']);
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts: { packaged: false, inApplications: false } }), ['login', 'dock']);
  // not measured (undefined) is not "outside Applications": no move question on a guess
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts: { packaged: true } }), ['login', 'dock']);
});

test('Windows asks login, the desktop shortcut, then shows how to pin', () => {
  assert.deepEqual(keep.pending(fresh(), { ...WIN, facts: {} }), ['login', 'shortcut', 'taskbar']);
  assert.equal(keep.QUESTIONS.taskbar.how, true);
  assert.match(keep.howTo('taskbar', 'win32'), /right-click it and choose Pin to taskbar/);
  assert.match(keep.howTo('taskbar', 'win32'), /cannot pin themselves/);
  assert.equal(keep.howTo('dock', 'win32'), '');
  assert.deepEqual(keep.pending(fresh(), { platform: 'linux', facts: {} }), []);
});

test('each question is asked once: any answer is remembered and it is not asked again', () => {
  const facts = { packaged: true, inApplications: false };
  let s = keep.record(fresh(), 'move', 'no', { now: new Date('2026-12-12T10:00:00Z') });
  assert.deepEqual(keep.pending(s, { ...MAC, facts }), ['login', 'dock']);
  s = keep.record(s, 'login', 'yes'); s = keep.record(s, 'dock', 'no');
  assert.deepEqual(keep.pending(s, { ...MAC, facts }), []);
  assert.equal(keep.next(s, { ...MAC, facts }), null);
  assert.equal(s.answers.move.at, '2026-12-12T10:00:00.000Z'); assert.equal(s.answers.move.how, 'asked');
});

test('the move is asked on its own before start-up; the rest after (only / skip)', () => {
  const facts = { packaged: true, inApplications: false };
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts, only: ['move'] }), ['move']);
  assert.deepEqual(keep.pending(fresh(), { ...MAC, facts, skip: ['move'] }), ['login', 'dock']);
});

test('something already true is written down, not asked', () => {
  const s = keep.seed(fresh(), { ...MAC, facts: { loginOn: true } });
  assert.equal(s.answers.login.answer, 'yes'); assert.equal(s.answers.login.how, 'already');
  assert.deepEqual(keep.pending(s, { ...MAC, facts: { loginOn: true, packaged: true, inApplications: true } }), ['dock']);
  const w = keep.seed(fresh(), { ...WIN, facts: { shortcutExists: true } });
  assert.equal(w.answers.shortcut.how, 'already');
  // an answer the person gave is never overwritten by a seed
  const no = keep.seed(keep.record(fresh(), 'login', 'no'), { ...MAC, facts: { loginOn: true } });
  assert.equal(no.answers.login.answer, 'no');
});

test('the file survives junk, keeps only known answers, and round-trips', () => {
  const dir = mkdtempSync(join(tmpdir(), 'keep-')); const f = join(dir, 'sub', 'keep.json');
  assert.deepEqual(keep.read(f), { v: 1, answers: {} }); // missing file = nothing answered
  writeFileSync(join(dir, 'bad.json'), '{not json'); assert.deepEqual(keep.read(join(dir, 'bad.json')), { v: 1, answers: {} });
  const dirty = { answers: { move: { answer: 'yes', at: 'yesterday', how: 'hacked' }, dock: { answer: 'maybe' }, evil: { answer: 'yes' }, login: 'yes' } };
  assert.deepEqual(keep.clean(dirty), { v: 1, answers: { move: { answer: 'yes', at: null, how: 'asked' } } });
  const s = keep.record(keep.record(fresh(), 'dock', 'yes'), 'login', 'no', { how: 'settings' });
  assert.equal(keep.save(f, s), true); assert.ok(existsSync(f));
  assert.deepEqual(keep.read(f), s);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).v, 1);
  assert.deepEqual(keep.reset(), { v: 1, answers: {} });
  assert.equal(keep.answerOf(s, 'dock'), 'yes'); assert.equal(keep.answerOf(s, 'move'), null);
});

test('record ignores unknown questions and answers', () => {
  assert.deepEqual(keep.record(fresh(), 'nope', 'yes'), fresh());
  assert.deepEqual(keep.record(fresh(), 'dock', 'sure'), fresh());
});

test('the Dock has one owner: shown for a yes or while the full window is open, never on Windows', () => {
  const yes = keep.record(fresh(), 'dock', 'yes'); const no = keep.record(fresh(), 'dock', 'no');
  assert.equal(keep.dockVisible({ ...MAC, state: yes }), true);
  assert.equal(keep.dockVisible({ ...MAC, state: no }), false);
  assert.equal(keep.dockVisible({ ...MAC, state: fresh() }), false); // unanswered = as before (hidden)
  assert.equal(keep.dockVisible({ ...MAC, state: no, fullOpen: true }), true);
  assert.equal(keep.dockVisible({ ...WIN, state: yes, fullOpen: true }), false);
});

test('a newer 0n3 in Applications is never replaced by an older download', () => {
  assert.equal(keep.moveConflict('exists', { installed: '0.13.0', mine: '0.12.0' }), false);
  assert.equal(keep.moveConflict('exists', { installed: '0.11.0', mine: '0.12.0' }), true);
  assert.equal(keep.moveConflict('exists', { installed: '0.12.0', mine: '0.12.0' }), true);
  assert.equal(keep.moveConflict('exists', { installed: null, mine: '0.12.0' }), true); // unreadable copy: replace it (Electron trashes it)
  assert.equal(keep.moveConflict('existsAndRunning', { installed: '9.9.9', mine: '0.12.0' }), true); // the open copy comes forward, this one quits
  assert.equal(keep.moveConflict('weird'), false);
  assert.equal(keep.versionNewer('0.10.0', '0.9.9'), true); assert.equal(keep.versionNewer('v1.0.0', '1.0.0'), false);
});

test('login: options per platform, and honest words (waiting is never shown as on)', () => {
  assert.deepEqual(keep.loginOptions(true, { platform: 'darwin' }), { openAtLogin: true }); // no openAsHidden: gone on macOS 13+, removed in Electron 45
  // Windows names the run-key value APP_ID every time, so it never depends on when setAppUserModelId ran
  assert.deepEqual(keep.loginOptions(false, { platform: 'win32', execPath: 'C:\\0n3\\0n3.exe' }), { openAtLogin: false, path: 'C:\\0n3\\0n3.exe', args: [keep.LOGIN_ARG], name: 'app.0n3.desktop' });
  assert.equal(keep.loginOptions(true, { platform: 'win32', execPath: 'C:\\x.exe' }).name, keep.APP_ID);
  assert.deepEqual(keep.loginQuery({ platform: 'darwin' }), {});
  assert.equal(keep.loginWords({ status: 'enabled' }, 'darwin').on, true);
  const wait = keep.loginWords({ status: 'requires-approval', openAtLogin: true }, 'darwin');
  assert.equal(wait.waiting, true); assert.match(wait.text, /Login Items/); assert.doesNotMatch(wait.text, /^On/);
  assert.match(keep.loginWords({ status: 'not-found' }, 'darwin').text, /Applications/);
  assert.equal(keep.loginWords({ status: 'not-registered' }, 'darwin').on, false);
  assert.equal(keep.loginWords({ openAtLogin: true, executableWillLaunchAtLogin: false }, 'win32').on, false); // switched off in Task Manager
  assert.equal(keep.loginWords({ executableWillLaunchAtLogin: true }, 'win32').on, true);
  assert.equal(keep.loginIsOn({ status: 'requires-approval' }, 'darwin'), true);
  assert.equal(keep.loginIsOn({ status: 'not-registered', openAtLogin: false }, 'darwin'), false);
  assert.equal(keep.loginIsOn({ executableWillLaunchAtLogin: true }, 'win32'), true);
});

test('a start at login is told apart from a click (no start screen then)', () => {
  assert.equal(keep.openedAtLogin({ wasOpenedAtLogin: true }, { platform: 'darwin' }), true);
  assert.equal(keep.openedAtLogin({}, { platform: 'darwin' }), false);
  assert.equal(keep.openedAtLogin({}, { platform: 'win32', argv: ['0n3.exe', keep.LOGIN_ARG] }), true);
  assert.equal(keep.openedAtLogin({ wasOpenedAtLogin: true }, { platform: 'win32', argv: ['0n3.exe'] }), false);
});

test('the Windows shortcut carries the installer\'s app id, so the taskbar groups it as one app', () => {
  assert.equal(keep.shortcutDetails('C:\\0n3\\0n3.exe').appUserModelId, 'app.0n3.desktop');
  assert.equal(keep.shortcutDetails('C:\\0n3\\0n3.exe').target, 'C:\\0n3\\0n3.exe');
  assert.match(keep.shortcutPath('C:\\Users\\x\\Desktop'), /0n3\.lnk$/);
  assert.equal(keep.APP_ID, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).build.appId);
});

test('every question has the words the dialog needs', () => {
  for (const [id, q] of Object.entries(keep.QUESTIONS)) {
    assert.ok(q.message && q.detail && q.yes, id);
    if (!q.how) assert.ok(q.no, id);
    assert.ok(q.platforms.every((p) => keep.ORDER[p].includes(id)), id);
  }
  assert.match(keep.howTo('dock', 'darwin'), /Options, then Keep in Dock/);
});

test('Windows: an open-at-login entry left by 0.11 (another name) is found, so off really is off', () => {
  const exe = 'C:\\Users\\m\\AppData\\Local\\Programs\\0n3\\0n3.exe';
  // what Electron's getLoginItemSettings({ path }) lists: every run-key entry whose program is this exe, whatever its name
  const settings = { openAtLogin: false, executableWillLaunchAtLogin: true, launchItems: [
    { name: 'electron.app.0n3', path: exe, args: [], scope: 'user', enabled: true }, // written by 0.11's tray toggle
    { name: 'app.0n3.desktop', path: exe, args: [keep.LOGIN_ARG], scope: 'user', enabled: true }, // ours
    { name: 'electron.app.0n3', path: exe.toUpperCase(), args: [], scope: 'machine', enabled: true }, // HKLM: not ours to delete
    { name: 'SomethingElse', path: 'C:\\other\\app.exe', args: [], scope: 'user', enabled: true },
  ] };
  assert.deepEqual(keep.otherLoginEntries(settings, { execPath: exe }).map((it) => it.name), ['electron.app.0n3']);
  // the path is matched without regard to case (Windows paths), and junk never throws
  assert.equal(keep.otherLoginEntries({ launchItems: [{ name: 'electron.app.0n3', path: exe.toLowerCase(), scope: 'user' }] }, { execPath: exe }).length, 1);
  assert.deepEqual(keep.otherLoginEntries(null, { execPath: exe }), []);
  assert.deepEqual(keep.otherLoginEntries({ launchItems: 'nope' }, { execPath: exe }), []);
  assert.deepEqual(keep.otherLoginEntries({ launchItems: [null, { path: exe }, { name: '', path: exe }] }, { execPath: exe }), []);
  assert.deepEqual(keep.otherLoginEntries(settings, { execPath: '' }), []);
  // that legacy entry made loginIsOn say yes; after it is moved over, the words and the switch agree
  assert.equal(keep.loginIsOn(settings, 'win32'), true);
});

test('waiting for the person\'s OK on macOS is never shown as on (tray tick, Turn off button)', () => {
  assert.equal(keep.loginShownOn(keep.loginWords({ status: 'requires-approval', openAtLogin: true }, 'darwin')), false);
  assert.equal(keep.loginShownOn(keep.loginWords({ status: 'enabled' }, 'darwin')), true);
  assert.equal(keep.loginShownOn(keep.loginWords({ executableWillLaunchAtLogin: true }, 'win32')), true);
  assert.equal(keep.loginShownOn(keep.loginWords({ status: 'not-registered' }, 'darwin')), false);
  assert.equal(keep.loginShownOn(null), false);
});

test('the Dock question says what it costs: no corner button over full-screen apps while in the Dock', () => {
  assert.match(keep.QUESTIONS.dock.detail, /do not show over apps that are in full screen/);
  assert.match(keep.DOCK_TRADEOFF, /full screen/);
});
