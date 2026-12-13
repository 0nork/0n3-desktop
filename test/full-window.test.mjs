import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Static guards for 0.12.0 (security review A10 + A11, the installer change). The behaviour itself is proven by the
// ON3_KEEP_SHOT and ON3_FULL_SHOT runs; these keep a later edit from quietly undoing the rules.
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const MAIN = read('main.js'); const VIEW = read('view-preload.cjs'); const PKG = JSON.parse(read('package.json'));

test('A11: the 0n3.app pages in the full window get no bridge into the app', () => {
  assert.doesNotMatch(VIEW, /ipcRenderer/, 'view-preload.cjs must not reach main');
  assert.equal([...VIEW.matchAll(/exposeInMainWorld\(/g)].length, 1);
  assert.match(VIEW, /exposeInMainWorld\('on3window', Object\.freeze\(\{ full: true \}\)\)/);
  // the view is made with that preload, sandboxed, and only ever loads a fixed list of 0n3.app pages
  assert.match(MAIN, /new WebContentsView\(\{ webPreferences: \{ preload: VIEW_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false \} \}\)/);
  assert.match(MAIN, /const WEB_PAGES = \{ chat: '\/chat\?embed=1', leftoff: '\/left-off\?embed=1' \};/);
  assert.match(MAIN, /Object\.hasOwn\(WEB_PAGES, o\.page\)/);
  // the app's own page is trusted only in its two exact windows, from a file URL
  assert.match(MAIN, /const fromApp = \(e\) => \(e\.sender === panel\?\.webContents \|\| e\.sender === fullWin\?\.webContents\) && isAppUrl\(/);
  assert.match(MAIN, /ipcMain\.handle\('full:web', \(e, o\) => \(fromApp\(e\) && e\.sender === fullWin\?\.webContents \?/);
});

test('A10: the Dock has one owner and the windows never take it away', () => {
  const calls = [...MAIN.matchAll(/setVisibleOnAllWorkspaces\(([^)]*\))/g)].map((m) => m[1]);
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c, /skipTransformProcessType: true/, `setVisibleOnAllWorkspaces(${c}`);
  const hides = [...MAIN.matchAll(/app\.dock(?:\?)?\.hide\(\)/g)];
  assert.equal(hides.length, 1, 'only dockPolicy() hides the Dock');
  assert.match(MAIN, /function dockPolicy\(again = true\) \{[\s\S]{0,500}app\.dock\.hide\(\)/);
  assert.doesNotMatch(MAIN, /openAsHidden/, 'openAsHidden is gone on macOS 13+ and removed in Electron 45');
});

test('Windows: the installer no longer makes a desktop shortcut without asking; the Start menu entry stays', () => {
  assert.equal(PKG.build.nsis.createDesktopShortcut, false);
  assert.equal(PKG.build.nsis.createStartMenuShortcut, true);
  assert.equal(PKG.build.artifactName, '0n3-${os}-${arch}.${ext}', 'the download links on 0n3.app and the updater depend on these names');
});

test('the keep questions are never asked by a run from the source folder, and change nothing there', () => {
  assert.match(MAIN, /if \(keepBusy \|\| \(!app\.isPackaged && !PROOF\)\) return;/);
  assert.match(MAIN, /const keepSide = \(what, fn\) => \{ if \(PROOF \|\| !app\.isPackaged\)/);
});

// Review fixes before commit (2026-12-13).
const APP = read('app.js');
test('the full window never takes the corner panel\'s small bar (it would hide the rail and every page)', () => {
  assert.match(APP, /if \(T\.mini && !FULL\) T\.mini\('get'\)/);
  assert.match(APP, /const showMini = \(on\) => \{ if \(FULL\) return;/);
  assert.match(MAIN, /ipcMain\.handle\('panel:mini', \(e, what\) => \(fromOurPage\(e\) && e\.sender === panel\?\.webContents \?/);
});

test('the folder picker hangs off the window that asked, never a hidden one', () => {
  const pick = /ipcMain\.handle\('term:pick'[\s\S]{0,700}?\n\}\);/.exec(MAIN)?.[0] || '';
  assert.match(pick, /BrowserWindow\.fromWebContents\(e\.sender\)/);
  assert.match(pick, /parent\.isVisible\(\)/);
  assert.doesNotMatch(pick, /showOpenDialog\(panel/);
});

test('keep questions: Return picks the safe button, and only the move may take the keyboard', () => {
  assert.match(MAIN, /defaultId: q\.how \? 0 : 1, cancelId: q\.how \? 0 : 1/);
  assert.match(MAIN, /app\.focus\(id === 'move' \? \{ steal: true \} : undefined\)/);
  assert.match(MAIN, /if \(!ourWindowFocused\(\)\) \{ keepWait = \{ only, skip \}; return; \}/);
  assert.match(MAIN, /panel\.on\('focus', keepOnFocus\)/); assert.match(MAIN, /win\.on\('focus', keepOnFocus\)/);
});

test('a move that did not happen leaves no "moved itself" note; one that did stops this copy before it starts anything', () => {
  assert.match(MAIN, /if \(!ok \|\| conflict === 'existsAndRunning'\) \{ if \(saved\) \{ try \{ unlinkSync\(RESUME_FILE\); \}/);
  assert.match(MAIN, /if \(movingAway\) return 'moving';/);
  assert.match(MAIN, /await keepQuestions\(\{ only: \['move'\] \}\)[^\n]*=== 'moving'\) return;/);
  // the resume file is read before the move question, so a move carries the conversation on instead of an empty one
  assert.ok(MAIN.indexOf('const back = (process.env.ON3_LOOK_SHOT') < MAIN.indexOf("await keepQuestions({ only: ['move'] })"));
});

test('Windows: login off removes every entry for this exe, and the app id is set before any login call', () => {
  assert.match(MAIN, /app\.setLoginItemSettings\(keep\.loginOptions\(answer === 'yes'\)\); dropOtherLoginEntries\(\);/);
  const ready = MAIN.indexOf('app.whenReady().then(async () => {');
  assert.ok(MAIN.indexOf("app.setAppUserModelId(keep.APP_ID)", ready) < MAIN.indexOf('loginSettings()', ready));
});

test('the Dock is looked at again after the second in which macOS ignores a hide', () => {
  assert.match(MAIN, /if \(!want && again\) dockT = setTimeout\([\s\S]{0,120}dockPolicy\(false\)/);
});

test('Windows: with no installer desktop shortcut, the uninstaller still removes $DESKTOP\\0n3.lnk (never on an update)', () => {
  assert.equal(PKG.build.nsis.include, 'build/installer.nsh');
  const nsh = read(PKG.build.nsis.include);
  assert.match(nsh, /!macro customUnInstall[\s\S]*\$\{ifNot\} \$\{isKeepShortcuts\}[\s\S]*Delete "\$newDesktopLink"[\s\S]*!macroend/);
  assert.equal(PKG.build.nsis.shortcutName, '0n3', 'the app makes Desktop\\0n3.lnk (keep.shortcutPath); the installer\'s link name must match');
});
