import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { newer, assetName, pickAsset, check, installTarget, swapScript, bundleVersion } from '../updater.mjs';

const REL = { tag_name: 'v0.7.0', name: '0n3 0.7.0 — update now', body: 'An Update now button.\n\nA start screen.', html_url: 'https://github.com/0nork/0n3-desktop/releases/tag/v0.7.0',
  assets: ['0n3-mac-arm64.dmg', '0n3-mac-arm64.zip', '0n3-mac-x64.zip', '0n3-win-x64.exe'].map((name) => ({ name, size: 100_000_000, browser_download_url: `https://example.test/${name}` })) };
const feed = (rel, status = 200) => async () => ({ ok: status === 200, status, json: async () => rel });

test('versions compare as numbers, not text', () => {
  assert.equal(newer('0.10.0', '0.9.3'), true); assert.equal(newer('v0.7.0', '0.6.0'), true); assert.equal(newer('1.0.0', '0.99.99'), true);
  assert.equal(newer('0.6.0', '0.6.0'), false); assert.equal(newer('0.5.9', '0.6.0'), false); assert.equal(newer('', '0.6.0'), false);
});

test('each computer gets its own file', () => {
  assert.equal(assetName('darwin', 'arm64'), '0n3-mac-arm64.zip'); assert.equal(assetName('darwin', 'x64'), '0n3-mac-x64.zip'); assert.equal(assetName('win32', 'x64'), '0n3-win-x64.exe'); assert.equal(assetName('linux', 'x64'), null);
  assert.equal(pickAsset(REL, 'darwin', 'arm64').url, 'https://example.test/0n3-mac-arm64.zip');
  assert.equal(pickAsset({ assets: [] }, 'darwin', 'arm64'), null);
});

test('a newer release turns the button on; the same or an older one does not', async () => {
  const up = await check({ current: '0.6.0', fetchImpl: feed(REL), platform: 'darwin', arch: 'arm64' });
  assert.equal(up.available, true); assert.equal(up.version, '0.7.0'); assert.equal(up.asset.name, '0n3-mac-arm64.zip'); assert.match(up.notes, /Update now button/);
  assert.equal((await check({ current: '0.7.0', fetchImpl: feed(REL) })).available, false);
  assert.equal((await check({ current: '0.8.0', fetchImpl: feed(REL) })).available, false);
  assert.equal((await check({ current: '0.6.0', fetchImpl: feed({ ...REL, prerelease: true }) })).available, false);
});

test('no network or a refusal is reported, never shown as "up to date"', async () => {
  const off = await check({ current: '0.6.0', fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(off.available, false); assert.match(off.error, /offline/);
  assert.match((await check({ current: '0.6.0', fetchImpl: feed({}, 403) })).error, /403/);
});

test('the app only replaces itself where it safely can', () => {
  assert.match(installTarget('/Volumes/0n3/0n3.app/Contents/MacOS/0n3', 'darwin').why, /Applications/);
  assert.match(installTarget('/private/var/folders/x/AppTranslocation/ABC/d/0n3.app/Contents/MacOS/0n3', 'darwin').why, /Applications/);
  assert.equal(installTarget('/usr/local/bin/node', 'darwin').ok, false);
  assert.equal(installTarget('C:\\Program Files\\0n3\\0n3.exe', 'win32').kind, 'win');
  const dir = mkdtempSync(join(tmpdir(), 'upd-')); mkdirSync(join(dir, '0n3.app', 'Contents', 'MacOS'), { recursive: true });
  const t = installTarget(join(dir, '0n3.app', 'Contents', 'MacOS', '0n3'), 'darwin');
  assert.equal(t.ok, true); assert.equal(t.bundle, join(dir, '0n3.app'));
});

const fakeApp = (dir, name, version) => { const b = join(dir, name); mkdirSync(join(b, 'Contents', 'MacOS'), { recursive: true }); writeFileSync(join(b, 'Contents', 'Info.plist'), `<plist><dict><key>CFBundleShortVersionString</key>\n<string>${version}</string></dict></plist>`); writeFileSync(join(b, 'Contents', 'MacOS', '0n3'), version); return b; };

test('the swap puts the new app in place and removes the old one', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'swap-')); const apps = join(dir, 'Applications'); const stage = join(dir, 'stage'); mkdirSync(apps); mkdirSync(stage);
  const bundle = fakeApp(apps, '0n3.app', '0.6.0'); const fresh = fakeApp(stage, '0n3.app', '0.7.0'); const log = join(dir, 'app.log');
  const script = join(dir, 'swap.sh'); writeFileSync(script, swapScript({ pid: 999999, bundle, fresh, log, open: false }));
  execFileSync('/bin/sh', [script]);
  assert.equal(bundleVersion(bundle), '0.7.0'); assert.equal(existsSync(`${bundle}.old`), false); assert.equal(existsSync(fresh), false);
  assert.match(readFileSync(log, 'utf8'), /update: installed/);
});

test('a missing download changes nothing: the old app is still there', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'swap-')); const apps = join(dir, 'Applications'); mkdirSync(apps);
  const bundle = fakeApp(apps, '0n3.app', '0.6.0'); const log = join(dir, 'app.log');
  const script = join(dir, 'swap.sh'); writeFileSync(script, swapScript({ pid: 999999, bundle, fresh: join(dir, 'nope', '0n3.app'), log, open: false }));
  assert.throws(() => execFileSync('/bin/sh', [script], { stdio: 'ignore' }));
  assert.equal(bundleVersion(bundle), '0.6.0'); assert.match(readFileSync(log, 'utf8'), /nothing changed/);
});

test('a folder name with spaces and a quote survives the script', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), "sw ap's-")); const apps = join(dir, 'My Apps'); const stage = join(dir, 'st age'); mkdirSync(apps); mkdirSync(stage);
  const bundle = fakeApp(apps, '0n3.app', '0.6.0'); const fresh = fakeApp(stage, '0n3.app', '0.7.0');
  const script = join(dir, 'swap.sh'); writeFileSync(script, swapScript({ pid: 999999, bundle, fresh, log: join(dir, 'l.log'), open: false }));
  execFileSync('/bin/sh', [script]); assert.equal(bundleVersion(bundle), '0.7.0');
});

// ── A CHECKED UPDATE (0.12.1, review desk-6-desktop) ─────────────────────────────────────────────────────────────────
import { generateKeyPairSync, sign as edSign, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import * as U from '../updater.mjs';

const mkKey = () => { const { privateKey, publicKey } = generateKeyPairSync('ed25519'); const x = publicKey.export({ format: 'jwk' }).x; return { priv: privateKey, pin: { kid: U.keyId(x), x } }; };
const sumsDoc = (version, files, key) => { const body = { name: '0n3-desktop', version, files }; const doc = { v: 1, body }; if (key) doc.sig = { kid: key.pin.kid, sig: edSign(null, U.sumsSigned(body), key.priv).toString('base64url') }; return doc; };
const bytesFile = (dir, name, text) => { const f = join(dir, name); writeFileSync(f, text); return { f, sha256: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text) }; };
const textFeed = (doc, status = 200) => async () => ({ ok: status === 200, status, text: async () => JSON.stringify(doc) });

test('the release checksums: required and signed once a key is pinned; checked (but said unsigned) before that', () => {
  const k = mkKey(); const other = mkKey(); const files = { '0n3-mac-arm64.zip': { sha256: 'a'.repeat(64), size: 10 } };
  assert.equal(U.UPDATE_KEYS.length, 0, 'no key is pinned until the owner makes one'); assert.equal(U.MAC_TEAM_ID, null);
  assert.equal(U.updatesSigned(), false); assert.equal(U.updatesSigned([k.pin], null), true); assert.equal(U.updatesSigned([], 'ABCDE12345'), true);
  assert.deepEqual(U.verifyChecksums(sumsDoc('0.13.0', files), { version: '0.13.0', keys: [] }), { ok: true, signed: false, files });
  assert.equal(U.verifyChecksums(sumsDoc('0.13.0', files, k), { version: 'v0.13.0', keys: [k.pin] }).signed, true);
  assert.match(U.verifyChecksums(sumsDoc('0.13.0', files), { version: '0.13.0', keys: [k.pin] }).why, /not signed/);
  assert.match(U.verifyChecksums(sumsDoc('0.13.0', files, other), { version: '0.13.0', keys: [k.pin] }).why, /does not trust/);
  const forged = sumsDoc('0.13.0', files, k); forged.body.files['0n3-mac-arm64.zip'].sha256 = 'b'.repeat(64);
  assert.match(U.verifyChecksums(forged, { version: '0.13.0', keys: [k.pin] }).why, /does not match its signature/);
  assert.match(U.verifyChecksums(sumsDoc('0.12.9', files, k), { version: '0.13.0', keys: [k.pin] }).why, /not 0\.13\.0/, 'an old signed file cannot vouch for a new version');
  assert.match(U.verifyChecksums({ v: 1, body: { name: '0n3-desktop', version: '0.13.0', files: { x: { sha256: 'nope', size: 1 } } } }, { version: '0.13.0', keys: [] }).why, /no usable/);
  assert.match(U.verifyChecksums(sumsDoc('0.13.0', files, k), { version: '0.13.0', keys: [{ kid: k.pin.kid, x: other.pin.x }] }).why, /does not trust/, 'a pinned entry whose kid is not its own key is not trusted');
});

test('the download is checked against the checksums before anything is swapped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upd-sums-')); const k = mkKey();
  const z = bytesFile(dir, '0n3-mac-arm64.zip', 'the real build'); const asset = { name: '0n3-mac-arm64.zip' }; const sums = { url: 'https://example.test/0n3-checksums.json' };
  const files = { [asset.name]: { sha256: z.sha256, size: z.size } };
  // today: no key, no checksums file → goes ahead, out loud
  const bare = await U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums: null, keys: [], teamId: null });
  assert.equal(bare.checked, false); assert.ok(bare.warnings.includes(U.UNSIGNED_UPDATES));
  // a checksums file is checked even before a key is pinned
  const plain = await U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [], teamId: null, fetchImpl: textFeed(sumsDoc('0.13.0', files)) });
  assert.equal(plain.checked, true); assert.equal(plain.signed, false); assert.ok(plain.warnings.some((w) => /NOT signed/.test(w)));
  await assert.rejects(U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [], teamId: null, fetchImpl: textFeed(sumsDoc('0.13.0', { [asset.name]: { sha256: 'c'.repeat(64), size: z.size } })) }), /is not what 0n3-checksums\.json lists\. Nothing was changed/);
  await assert.rejects(U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [], teamId: null, fetchImpl: textFeed(sumsDoc('0.13.0', { 'other.zip': files[asset.name] })) }), /does not list 0n3-mac-arm64\.zip/);
  await assert.rejects(U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [], teamId: null, fetchImpl: textFeed({}, 404) }), /Could not read/);
  // a key pinned: the file must be there and signed
  await assert.rejects(U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums: null, keys: [k.pin] }), /carries no 0n3-checksums\.json/);
  await assert.rejects(U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [k.pin], fetchImpl: textFeed(sumsDoc('0.13.0', files)) }), /not signed/);
  const good = await U.verifyDownload({ file: z.f, asset, version: '0.13.0', sums, keys: [k.pin], teamId: 'ABCDE12345', fetchImpl: textFeed(sumsDoc('0.13.0', files, k)) });
  assert.equal(good.signed, true); assert.deepEqual(good.warnings, []);
});

test('the release feed hands the checksums file to the check', async () => {
  const rel = { ...REL, assets: [...REL.assets, { name: '0n3-checksums.json', size: 400, browser_download_url: 'https://example.test/0n3-checksums.json' }] };
  assert.equal((await check({ current: '0.6.0', fetchImpl: feed(rel), platform: 'darwin', arch: 'arm64' })).sums.url, 'https://example.test/0n3-checksums.json');
  assert.equal((await check({ current: '0.6.0', fetchImpl: feed(REL), platform: 'darwin', arch: 'arm64' })).sums, null);
});

test('a Mac app signed by someone else, or not at all, is not swapped in once a Team ID is set', { skip: process.platform !== 'darwin' }, async () => {
  const say = (verify, team) => async (_c, a) => (a[0] === '--verify' ? verify : { status: 0, stdout: '', stderr: team ? `Executable=/x\nTeamIdentifier=${team}\n` : 'TeamIdentifier=not set\n' });
  assert.match((await U.verifyMacApp('/x/0n3.app', 'ABCDE12345', say({ status: 1, stderr: '0n3.app: code object is not signed at all' }))).why, /does not verify \(0n3\.app: code object is not signed at all\)/);
  assert.match((await U.verifyMacApp('/x/0n3.app', 'ABCDE12345', say({ status: 0 }, 'ZZZZZ99999'))).why, /signed by team ZZZZZ99999, not ABCDE12345/);
  assert.match((await U.verifyMacApp('/x/0n3.app', 'ABCDE12345', say({ status: 0 }, null))).why, /signed by team none, not ABCDE12345/);
  assert.deepEqual(await U.verifyMacApp('/x/0n3.app', 'ABCDE12345', say({ status: 0 }, 'ABCDE12345')), { ok: true, team: 'ABCDE12345' });
  // the real codesign on an unsigned bundle says no
  const dir = mkdtempSync(join(tmpdir(), 'upd-cs-')); const b = fakeApp(dir, '0n3.app', '0.13.0');
  assert.equal((await U.verifyMacApp(b, 'ABCDE12345')).ok, false);
  // install(): refused before any swap script is written; the installed app is untouched
  const apps = join(dir, 'Applications'); mkdirSync(apps); const bundle = fakeApp(apps, '0n3.app', '0.12.0');
  const src = join(dir, 'src'); mkdirSync(src); fakeApp(src, '0n3.app', '0.13.0'); const zip = join(dir, 'up', '0n3-mac-arm64.zip'); mkdirSync(dirname(zip));
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(src, '0n3.app'), zip]);
  await assert.rejects(U.install({ file: zip, version: '0.13.0', target: { ok: true, kind: 'mac', bundle }, pid: 999999, log: join(dir, 'app.log'), teamId: 'ABCDE12345', codesign: say({ status: 0 }, 'ZZZZZ99999') }), /refused: the new app is signed by team ZZZZZ99999/);
  assert.equal(existsSync(join(dir, 'up', 'swap.sh')), false); assert.equal(bundleVersion(bundle), '0.12.0');
});

test('scripts/release-sign.mjs writes a checksums file the app accepts, signed when a key is given', () => {
  const dir = mkdtempSync(join(tmpdir(), 'upd-rel-')); const dist = join(dir, 'dist'); mkdirSync(dist);
  writeFileSync(join(dist, '0n3-mac-arm64.zip'), 'mac'); writeFileSync(join(dist, '0n3-win-x64.exe'), 'win'); writeFileSync(join(dist, 'latest-mac.yml'), 'ignored');
  const script = join(dirname(new URL(import.meta.url).pathname), '..', 'scripts', 'release-sign.mjs');
  const unsigned = spawnSync(process.execPath, [script, 'sums', '0.13.0', dist], { encoding: 'utf8', env: { ...process.env, DESKTOP_RELEASE_SIGNING_KEY: '', DESKTOP_RELEASE_SIGNING_KEY_FILE: '' } });
  assert.equal(unsigned.status, 0, unsigned.stderr); assert.match(unsigned.stderr, /NOT signed/);
  const doc = JSON.parse(readFileSync(join(dist, '0n3-checksums.json'), 'utf8'));
  assert.deepEqual(Object.keys(doc.body.files), ['0n3-mac-arm64.zip', '0n3-win-x64.exe']); assert.equal(doc.sig, undefined);
  const kf = join(dir, 'release.key'); const kg = spawnSync(process.execPath, [script, 'keygen', kf], { encoding: 'utf8' });
  assert.equal(kg.status, 0, kg.stderr); const pin = { kid: /kid: '([0-9a-f]{16})'/.exec(kg.stdout)[1], x: /x: '([A-Za-z0-9_-]{43})'/.exec(kg.stdout)[1] };
  assert.ok(!kg.stdout.includes('PRIVATE'), 'the private key is never printed'); assert.equal(statSync(kf).mode & 0o777, 0o600);
  assert.notEqual(spawnSync(process.execPath, [script, 'keygen', kf], { encoding: 'utf8' }).status, 0, 'never overwritten');
  const signed = spawnSync(process.execPath, [script, 'sums', '0.13.0', dist], { encoding: 'utf8', env: { ...process.env, DESKTOP_RELEASE_SIGNING_KEY_FILE: kf } });
  assert.equal(signed.status, 0, signed.stderr);
  const sdoc = JSON.parse(readFileSync(join(dist, '0n3-checksums.json'), 'utf8'));
  assert.equal(U.verifyChecksums(sdoc, { version: '0.13.0', keys: [pin] }).signed, true);
  const v = spawnSync(process.execPath, [script, 'verify', '0.13.0', join(dist, '0n3-checksums.json')], { encoding: 'utf8' }); assert.equal(v.status, 0, v.stderr);
});
