/**
 * KEEP 0n3 ON THIS COMPUTER (0.12.0, 2026-12-12). Mike: "on first run ASK (always ask, remember the answer) to keep the app on
 * the device (Applications folder, open at login, Dock/taskbar pin instructions, desktop shortcut)".
 *
 * One question at a time, in a plain system dialog, only while nothing is running in the terminal. Each answer is kept in
 * ~/.0n/desk/keep.json (ON3_KEEP_FILE for proof runs) and that question is never asked by itself again: Settings shows every
 * answer and changes it, and "Ask me again" clears them for the next start.
 *
 *   macOS    move     Move 0n3 into Applications (app.moveToApplicationsFolder). Only when it is not there already; asked
 *                     before anything starts, because a move restarts the app. It also makes "Update now" work, which
 *                     refuses to replace a copy running from the disk image or from Downloads (updater.mjs installTarget).
 *            login    Open 0n3 when you log in (setLoginItemSettings). macOS may hold it for the person's OK in System
 *                     Settings → General → Login Items: that state is shown as it is, never as "on".
 *            dock     Show 0n3 in the Dock. Yes shows the icon and says how to keep it there: an app cannot pin itself.
 *   Windows  login    the same.
 *            shortcut A desktop shortcut, made by the app after a yes (the installer no longer makes one without asking).
 *            taskbar  How to pin 0n3 to the taskbar: an app cannot pin itself (Microsoft's own pinning call needs native code
 *                     and the person's tap in a system dialog), so it says how, once.
 * Something that is already true (opens at login already, a shortcut already on the desktop) is written down as the answer
 * and not asked.
 *
 * Everything that decides something is a pure function here, tested in test/keep.test.mjs; main.js does the asking.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import os from 'node:os';

export const APP_ID = 'app.0n3.desktop'; // package.json build.appId: the installer stamps it on its shortcuts (Windows AUMID)
export const LOGIN_ARG = '--opened-at-login'; // Windows: how a start at login tells itself apart from a click
export const keepFile = (env = process.env) => env.ON3_KEEP_FILE || join(os.homedir(), '.0n', 'desk', 'keep.json');

/** The questions, in the words the person sees. `how` = it only explains (no yes/no). */
export const QUESTIONS = {
  move: {
    platforms: ['darwin'], title: 'Keep 0n3 on this Mac',
    message: 'Move 0n3 to your Applications folder?',
    detail: '0n3 is running from where it was downloaded. In Applications it stays on this Mac, opens from Launchpad and can update itself with Update now.\n\n0n3 restarts once to move. Nothing you have is lost.',
    yes: 'Move to Applications', no: 'Not now',
  },
  login: {
    platforms: ['darwin', 'win32'], title: 'Keep 0n3 handy',
    message: 'Open 0n3 when you log in?',
    detail: 'The 0n3 button is then in the corner of your screen every time you start your computer, ready for a job.\n\nYou can change this any time in 0n3 → Settings.',
    yes: 'Open at login', no: 'Not now',
  },
  dock: {
    platforms: ['darwin'], title: 'Keep 0n3 handy',
    message: 'Show 0n3 in your Dock?',
    detail: 'Today 0n3 lives in the corner button and the menu bar. In the Dock it is one click away, and clicking it opens the full window.\n\nOne thing changes: while 0n3 is in the Dock, its corner button and small window do not show over apps that are in full screen.\n\nYou can change this any time in 0n3 → Settings.',
    yes: 'Show in Dock', no: 'Not now',
  },
  shortcut: {
    platforms: ['win32'], title: 'Keep 0n3 handy',
    message: 'Put a 0n3 shortcut on your desktop?',
    detail: '0n3 stays in the Start menu either way. You can change this any time in 0n3 → Settings.',
    yes: 'Add the shortcut', no: 'Not now',
  },
  taskbar: {
    platforms: ['win32'], title: 'Keep 0n3 handy', how: true,
    message: 'You can pin 0n3 to the taskbar',
    detail: 'Open Start, type 0n3, right-click it and choose Pin to taskbar.\n\nApps cannot pin themselves; only you can. This is shown once.',
    yes: 'OK',
  },
};
/**
 * The Dock's trade-off, said wherever the Dock is offered. macOS lets a window float over another app's full-screen Space only
 * when its app has no Dock icon (Electron hides the icon for that unless told not to; 0n3 tells it not to, so the Dock has one
 * owner, security review A10). So while 0n3 is in the Dock — a yes here, or while the full window is open — the corner button
 * and the small window stay on the normal desktop.
 */
export const DOCK_TRADEOFF = 'While 0n3 is in the Dock, its corner button and small window do not show over apps that are in full screen.';
/** The order they are asked in. The move comes first: it restarts the app, so it is asked before anything else starts. */
export const ORDER = { darwin: ['move', 'login', 'dock'], win32: ['login', 'shortcut', 'taskbar'] };
export const questionsFor = (platform) => ORDER[platform] || [];

/** How to keep it there, for the questions an app cannot finish by itself. */
export function howTo(id, platform = process.platform) {
  if (id === 'dock' && platform === 'darwin') return 'To keep 0n3 in the Dock after you quit it: Control-click (or right-click) the 0n3 icon in the Dock, choose Options, then Keep in Dock. Apps cannot pin themselves; only you can.';
  if (id === 'taskbar' && platform === 'win32') return QUESTIONS.taskbar.detail.split('\n\n')[0] + ' Apps cannot pin themselves; only you can.';
  return '';
}

// ── the file ─────────────────────────────────────────────────────────────────
const ANSWER = new Set(['yes', 'no', 'shown']);
const HOW = new Set(['asked', 'already', 'settings']);
/** A clean copy: unknown questions, answers and junk are dropped, so a hand-edited or old file can never break the app. */
export function clean(o) {
  const answers = {};
  const src = o && typeof o === 'object' && o.answers && typeof o.answers === 'object' ? o.answers : {};
  for (const [id, a] of Object.entries(src)) {
    if (!QUESTIONS[id] || !a || typeof a !== 'object' || !ANSWER.has(a.answer)) continue;
    answers[id] = { answer: a.answer, at: typeof a.at === 'string' && !Number.isNaN(Date.parse(a.at)) ? a.at : null, how: HOW.has(a.how) ? a.how : 'asked' };
  }
  return { v: 1, answers };
}
export function read(file = keepFile()) {
  try { return clean(JSON.parse(readFileSync(file, 'utf8'))); } catch { return clean(null); }
}
/** Written whole and then renamed into place, so a crash mid-write never leaves half a file. */
export function save(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(clean(state), null, 2)}\n`);
  renameSync(tmp, file);
  return existsSync(file);
}
/** The state with one answer written down. */
export function record(state, id, answer, { how = 'asked', now = new Date() } = {}) {
  const s = clean(state);
  if (!QUESTIONS[id] || !ANSWER.has(answer)) return s;
  return { ...s, answers: { ...s.answers, [id]: { answer, at: new Date(now).toISOString(), how: HOW.has(how) ? how : 'asked' } } };
}
/** "Ask me these questions again": every answer is forgotten; the questions come back at the next start. */
export const reset = () => clean(null);
export const answerOf = (state, id) => clean(state).answers[id]?.answer || null;

// ── what to ask ──────────────────────────────────────────────────────────────
/**
 * facts (measured by main.js, never guessed):
 *   packaged        the downloaded app, not a run from the source folder (a source run is never moved or registered)
 *   inApplications  macOS: app.isInApplicationsFolder()
 *   loginOn         it already opens at login (macOS: enabled or waiting for approval; Windows: a run key that launches it)
 *   shortcutExists  Windows: a 0n3 shortcut is on the desktop already
 */
export function seed(state, { platform = process.platform, facts = {}, now = new Date() } = {}) {
  let s = clean(state);
  const ids = questionsFor(platform);
  if (ids.includes('login') && facts.loginOn && !s.answers.login) s = record(s, 'login', 'yes', { how: 'already', now });
  if (ids.includes('shortcut') && facts.shortcutExists && !s.answers.shortcut) s = record(s, 'shortcut', 'yes', { how: 'already', now });
  return s;
}
/** The questions still to ask, in order. `only` / `skip` narrow it (the move is asked on its own, before start-up). */
export function pending(state, { platform = process.platform, facts = {}, only = null, skip = [] } = {}) {
  const s = clean(state);
  return questionsFor(platform).filter((id) => {
    if (only && !only.includes(id)) return false;
    if (skip.includes(id)) return false;
    if (s.answers[id]) return false;
    if (id === 'move') return !!facts.packaged && facts.inApplications === false;
    if (id === 'login') return !facts.loginOn;
    if (id === 'shortcut') return !facts.shortcutExists;
    return true;
  });
}
export const next = (state, o = {}) => pending(state, o)[0] || null;

// ── what each answer means ───────────────────────────────────────────────────
/** One owner for the Dock (security review A10): shown when the person said yes, or while the full window is open. */
export function dockVisible({ platform = process.platform, state, fullOpen = false } = {}) {
  if (platform !== 'darwin') return false;
  return answerOf(state, 'dock') === 'yes' || !!fullOpen;
}

/** A newer 0n3 already in Applications is never replaced by an older download. */
export function versionNewer(a, b) {
  const p = (v) => String(v || '').replace(/^v/i, '').split(/[.\-+]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
/**
 * app.moveToApplicationsFolder's conflictHandler. 'exists': another 0n3 is in Applications — replace it (Electron moves it to
 * the Trash) unless it is NEWER than this copy. 'existsAndRunning': that copy is open — Electron brings it forward and this
 * one quits, which is right either way.
 */
export function moveConflict(type, { installed = null, mine = null } = {}) {
  if (type === 'existsAndRunning') return true;
  if (type === 'exists') return !(installed && mine && versionNewer(installed, mine));
  return false;
}

/** setLoginItemSettings / getLoginItemSettings options. Windows carries LOGIN_ARG so a start at login can tell itself. */
// Windows: the run-key value is named APP_ID, said every time. Left out, Electron names it after the app's AppUserModelID at
// that moment (electron.app.0n3 until setAppUserModelId runs), so the name would depend on call order.
export function loginOptions(on, { platform = process.platform, execPath = process.execPath } = {}) {
  return platform === 'win32' ? { openAtLogin: !!on, path: execPath, args: [LOGIN_ARG], name: APP_ID } : { openAtLogin: !!on };
}
/**
 * Windows: this 0n3's run-key entries under ANOTHER name, in the current user's key (getLoginItemSettings().launchItems lists
 * every entry whose program is this exe, whatever it is called). Up to 0.11 the tray's toggle wrote one named after Electron's
 * default id, electron.app.0n3; 0.12 writes and deletes only APP_ID. Turning it off must remove these too, or 0n3 keeps
 * opening at login and the switch never changes; turning it on removes them so there is one entry, ours.
 */
export function otherLoginEntries(settings, { execPath = process.execPath } = {}) {
  const items = Array.isArray(settings?.launchItems) ? settings.launchItems : [];
  const me = String(execPath || '').toLowerCase(); if (!me) return [];
  return items.filter((it) => it && typeof it.name === 'string' && it.name && it.name !== APP_ID && String(it.path || '').toLowerCase() === me && (it.scope || 'user') === 'user');
}
export const loginQuery = ({ platform = process.platform, execPath = process.execPath } = {}) => (platform === 'win32' ? { path: execPath, args: [LOGIN_ARG] } : {});
/** Does it already open at login? macOS: enabled, or registered and waiting for the person's OK. Windows: any run key for it. */
export function loginIsOn(settings, platform = process.platform) {
  const s = settings || {};
  if (platform === 'win32') return !!(s.executableWillLaunchAtLogin || s.openAtLogin);
  if (s.status) return s.status === 'enabled' || s.status === 'requires-approval';
  return !!s.openAtLogin;
}
/** Was this start a login start (no start screen then)? */
export function openedAtLogin(settings, { platform = process.platform, argv = process.argv } = {}) {
  if (platform === 'win32') return (argv || []).includes(LOGIN_ARG);
  return !!(settings && settings.wasOpenedAtLogin);
}
/** The login state in honest words, for Settings: never "on" when macOS is still waiting for the person. */
export function loginWords(settings, platform = process.platform) {
  const s = settings || {};
  if (platform === 'darwin' && s.status) {
    if (s.status === 'enabled') return { on: true, text: 'On: 0n3 opens when you log in.' };
    if (s.status === 'requires-approval') return { on: true, waiting: true, text: 'Waiting for your OK: open System Settings → General → Login Items and switch 0n3 on.' };
    if (s.status === 'not-found') return { on: false, text: 'macOS could not find this copy of 0n3 to open at login. Move 0n3 to Applications, then turn this on again.' };
    return { on: false, text: 'Off.' };
  }
  if (platform === 'win32') {
    if (s.executableWillLaunchAtLogin) return { on: true, text: 'On: 0n3 opens when you sign in to Windows.' };
    if (s.openAtLogin) return { on: false, text: 'Switched off in Task Manager → Startup apps. Switch 0n3 on there.' };
    return { on: false, text: 'Off.' };
  }
  return s.openAtLogin ? { on: true, text: 'On: 0n3 opens when you log in.' } : { on: false, text: 'Off.' };
}

/** Is it shown as on (a ticked box, a Turn off button)? Not while macOS still waits for the person's OK in Login Items. */
export const loginShownOn = (words) => !!(words && words.on && !words.waiting);

/** Windows: where the desktop shortcut goes, and what it points at (AUMID = the installer's, so the taskbar groups as one). */
export const shortcutPath = (desktopDir) => join(desktopDir, '0n3.lnk');
export const shortcutDetails = (execPath = process.execPath) => ({ target: execPath, appUserModelId: APP_ID, icon: execPath, iconIndex: 0, description: '0n3: your AI, on this computer' });
