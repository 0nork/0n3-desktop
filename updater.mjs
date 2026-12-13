/**
 * UPDATE NOW (0.7.0, 2026-11-25). Mike: "When an update is available for THIS APP that I'm using, how can we have an
 * 'update now' button show up?"
 *
 * The app is not code-signed yet, so the built-in updater (Squirrel on a Mac) refuses it. This does the same job plainly:
 *   check()     GitHub's "latest release" for 0nork/0n3-desktop, compared with the version that is running
 *   download()  the right file for this computer, streamed to a temp folder with progress
 *   install()   Mac: unpack the new app next to the old one, then a tiny script waits for this app to quit, swaps the two
 *               (the old one is kept until the new one is in place, and put back if the swap fails) and opens the new one.
 *               Windows: run the downloaded installer, which replaces the app and reopens it.
 * A file fetched by this app, not by a browser, carries no quarantine mark, so the unsigned app opens without the
 * "right-click → Open" step. When the app cannot replace itself (run from the disk image, or from a folder it may not
 * write to) it says so and opens the download page instead of pretending.
 *
 * Everything that decides something is a pure function here, tested in test/updater.test.mjs.
 */
import { createWriteStream, createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, accessSync, constants, rmSync } from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';
import os from 'node:os';

export const REPO = '0nork/0n3-desktop';
export const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;

/**
 * A CHECKED UPDATE (0.12.1, 2026-12-13, security review desk-6-desktop / critic gap 6). Up to 0.12.0 the app swapped in
 * whatever zip the public repo's "latest release" carried, after checking only its size and the version in Info.plist, so
 * anyone able to write a release (one GitHub token) could have had every installed app run their build. Now, before the
 * swap, and from the release that pins them:
 *   UPDATE_KEYS  Ed25519 keys (JWK x, base64url) trusted to sign the release's 0n3-checksums.json. Pinned → the release must
 *                carry that file, signed by one of these keys, for exactly this version, and the download's sha256 and size
 *                must equal what it says. No key pinned → a checksums file, when present, is still checked (catches a broken
 *                or swapped download, not a forged one) and the update is logged as NOT signed.
 *   MAC_TEAM_ID  the Apple Developer Team ID the app is signed with. Set → the unpacked app must pass
 *                `codesign --verify --deep --strict` and carry that TeamIdentifier, or nothing is swapped. Unset → logged.
 * Both start empty so today's unsigned builds keep updating until the owner makes the key and gets the Apple identity
 * (scripts/release-sign.mjs keygen; package.json mac.identity). A refused update changes nothing on the computer.
 */
export const UPDATE_KEYS = []; // [{ kid, x }]
export const MAC_TEAM_ID = null; // e.g. 'ABCDE12345'
export const CHECKSUMS_ASSET = '0n3-checksums.json';
export const UNSIGNED_UPDATES = 'WARNING: 0n3 app updates are NOT signed. updater.mjs UPDATE_KEYS is empty and MAC_TEAM_ID is not set, so a new version is checked only against what the same GitHub release says about itself: whoever can publish a release can ship this computer new code. The owner makes the release key (node scripts/release-sign.mjs keygen <file>) and sets the Apple Team ID; from then on an unsigned update is refused.';
export const updatesSigned = (keys = UPDATE_KEYS, teamId = MAC_TEAM_ID) => (Array.isArray(keys) && keys.length > 0) || !!teamId;
/** Stable JSON (sorted keys), so the signer and every app hash the same bytes. */
export const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
export const keyId = (x) => createHash('sha256').update(String(x)).digest('hex').slice(0, 16);
/** What a release signature covers: the checksums body, framed so it can never be read as anything else. */
export const sumsSigned = (body) => Buffer.from(canon({ v: 1, kind: '0n3-desktop-release', body }));

/**
 * Is this checksums document one the app may install `version` from? { ok, signed, files } or { ok:false, why }.
 * Shape: { v:1, body: { name:'0n3-desktop', version, files: { <asset>: { sha256, size } } }, sig?: { kid, sig } }.
 */
export function verifyChecksums(doc, { version, keys = UPDATE_KEYS } = {}) {
  const b = doc?.body;
  if (!b || typeof b !== 'object' || b.name !== '0n3-desktop') return { ok: false, why: `${CHECKSUMS_ASSET} is not a 0n3-desktop checksums file` };
  if (String(b.version) !== String(version).replace(/^v/i, '')) return { ok: false, why: `${CHECKSUMS_ASSET} is for ${String(b.version).slice(0, 20)}, not ${version}` };
  const files = b.files && typeof b.files === 'object' ? b.files : null;
  if (!files || !Object.values(files).every((f) => /^[0-9a-f]{64}$/i.test(String(f?.sha256 || '')) && Number.isSafeInteger(Number(f?.size)))) return { ok: false, why: `${CHECKSUMS_ASSET} lists no usable sha256 and size` };
  if (!keys.length) return { ok: true, signed: false, files };
  const s = doc.sig; if (!s?.kid || !s?.sig) return { ok: false, why: `${CHECKSUMS_ASSET} is not signed, and this app installs only signed releases` };
  const k = keys.find((x) => x.kid === s.kid && keyId(x.x) === x.kid); if (!k) return { ok: false, why: `the release was signed by a key this app does not trust (${String(s.kid).slice(0, 20)})` };
  let good = false;
  try { good = verify(null, sumsSigned(b), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' }), Buffer.from(String(s.sig), 'base64url')); } catch { good = false; }
  return good ? { ok: true, signed: true, files } : { ok: false, why: `${CHECKSUMS_ASSET} does not match its signature (changed after it was signed)` };
}
export async function sha256File(file) { const h = createHash('sha256'); for await (const c of createReadStream(file)) h.update(c); return h.digest('hex'); }
/**
 * THE GATE before install(): fetch the release's checksums (when it has one), check it (signature required once a key is
 * pinned) and the downloaded file against it. Returns { signed, checked, warnings } or throws with a reason a person can read.
 */
export async function verifyDownload({ file, asset, version, sums = null, keys = UPDATE_KEYS, teamId = MAC_TEAM_ID, fetchImpl = fetch }) {
  const warnings = [];
  if (!sums?.url) {
    if (keys.length) throw new Error(`The ${version} release carries no ${CHECKSUMS_ASSET}, and this app installs only signed releases. Nothing was changed.`);
    warnings.push(`the ${version} release has no ${CHECKSUMS_ASSET}: the download was checked only by its size`);
  } else {
    let doc; try { const r = await fetchImpl(sums.url, { headers: { 'user-agent': '0n3-desktop' }, redirect: 'follow', signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`answered ${r.status}`); const t = await r.text(); if (t.length > 65536) throw new Error('too large'); doc = JSON.parse(t); }
    catch (e) { throw new Error(`Could not read the release's ${CHECKSUMS_ASSET} (${e.message}). Nothing was changed.`); }
    const v = verifyChecksums(doc, { version, keys }); if (!v.ok) throw new Error(`Update ${version} refused: ${v.why}. Nothing was changed.`);
    const want = v.files[asset.name]; if (!want) throw new Error(`Update ${version} refused: ${CHECKSUMS_ASSET} does not list ${asset.name}. Nothing was changed.`);
    const sha = await sha256File(file); const size = (() => { try { return readFileSync(file).length; } catch { return -1; } })();
    if (sha !== String(want.sha256).toLowerCase() || size !== Number(want.size)) throw new Error(`Update ${version} refused: the download (sha256 ${sha.slice(0, 12)}…, ${size} bytes) is not what ${CHECKSUMS_ASSET} lists. Nothing was changed.`);
    if (!v.signed) warnings.push(`${CHECKSUMS_ASSET} matched but is NOT signed (no release key pinned)`);
    if (!keys.length || !teamId) warnings.push(UNSIGNED_UPDATES);
    return { signed: v.signed, checked: true, sha256: sha, warnings };
  }
  warnings.push(UNSIGNED_UPDATES);
  return { signed: false, checked: false, warnings };
}
/**
 * The unpacked Mac app is signed by the expected developer: `codesign --verify --deep --strict` passes and its
 * TeamIdentifier equals `teamId`. { ok } or { ok:false, why }. `runImpl(cmd, args)` → { status, stdout, stderr } (tests).
 */
export async function verifyMacApp(bundle, teamId, runImpl = runAll) {
  const v = await runImpl('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle]);
  if (v.status !== 0) return { ok: false, why: `the new app's code signature does not verify (${String(v.stderr || v.stdout || '').trim().split('\n').slice(-1)[0] || `exit ${v.status}`})` };
  const d = await runImpl('/usr/bin/codesign', ['-dv', '--verbose=2', bundle]);
  const raw = (/^TeamIdentifier=(.+)$/m.exec(`${d.stderr || ''}\n${d.stdout || ''}`) || [])[1]?.trim() || '';
  const team = /^[A-Z0-9]{10}$/.test(raw) ? raw : null; // ad-hoc signed apps say "TeamIdentifier=not set"
  if (team !== teamId) return { ok: false, why: `the new app is signed by team ${team || 'none'}, not ${teamId}` };
  return { ok: true, team };
}
const runAll = (cmd, args) => new Promise((ok) => execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024 }, (e, so, se) => ok({ status: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(so || ''), stderr: String(se || '') })));

/** "0.10.0" is newer than "0.9.3"; a leading v and anything after the three numbers are ignored. */
export function newer(a, b) {
  const p = (v) => String(v || '').replace(/^v/i, '').split(/[.\-+]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

/** The file this computer installs from. Mac takes the .zip (the app itself); Windows the installer. */
export function assetName(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return `0n3-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
  if (platform === 'win32') return '0n3-win-x64.exe';
  return null;
}
export function pickAsset(release, platform = process.platform, arch = process.arch) {
  const want = assetName(platform, arch); if (!want) return null;
  const a = (release?.assets || []).find((x) => x.name === want);
  return a ? { name: a.name, url: a.browser_download_url, size: Number(a.size) || 0 } : null;
}

/** What the button needs: is there a newer version, what is it called, and can this computer take it by itself. */
export async function check({ current, fetchImpl = fetch, platform = process.platform, arch = process.arch } = {}) {
  let r;
  try { r = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': '0n3-desktop' }, signal: AbortSignal.timeout(8000) }); }
  catch (e) { return { available: false, current, error: `Could not reach the update server: ${e.message}` }; }
  if (!r.ok) return { available: false, current, error: `The update server answered ${r.status}.` };
  const rel = await r.json().catch(() => null);
  const version = String(rel?.tag_name || '').replace(/^v/i, '');
  if (!version) return { available: false, current, error: 'The update server sent no version.' };
  if (rel.draft || rel.prerelease || !newer(version, current)) return { available: false, current, latest: version };
  const asset = pickAsset(rel, platform, arch);
  const s = (rel.assets || []).find((x) => x.name === CHECKSUMS_ASSET);
  const sums = s ? { name: s.name, url: s.browser_download_url, size: Number(s.size) || 0 } : null;
  return { available: true, current, version, title: String(rel.name || `0n3 ${version}`).slice(0, 120), notes: String(rel.body || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 4).join(' ').slice(0, 320), asset, sums, page: rel.html_url || RELEASES_PAGE };
}

/** Where the running app lives, and whether this app may replace it. `exe` = process.execPath. */
export function installTarget(exe = process.execPath, platform = process.platform) {
  if (platform === 'win32') return { ok: true, kind: 'win' };
  if (platform !== 'darwin') return { ok: false, why: 'Updating by itself works on Mac and Windows. Download the new version from the releases page.' };
  const bundle = dirname(dirname(dirname(exe))); // …/0n3.app/Contents/MacOS/0n3
  if (!/\.app$/i.test(bundle)) return { ok: false, why: 'This copy is not running from an installed app.' };
  if (bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) return { ok: false, why: 'This copy is running from the download, not from Applications. Drag 0n3 into Applications, open it from there, then update.' };
  try { accessSync(dirname(bundle), constants.W_OK); accessSync(bundle, constants.W_OK); } catch { return { ok: false, why: `0n3 may not change ${dirname(bundle)} on this computer. Download the new version and drag it in.` }; }
  return { ok: true, kind: 'mac', bundle };
}

/** Stream the file to disk. onProgress({ got, total, pct }) is called as it arrives. */
export async function download(asset, dir, onProgress = () => {}, fetchImpl = fetch) {
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, asset.name);
  const r = await fetchImpl(asset.url, { headers: { 'user-agent': '0n3-desktop' }, redirect: 'follow' });
  if (!r.ok || !r.body) throw new Error(`The download answered ${r.status}.`);
  const total = Number(r.headers.get('content-length')) || asset.size || 0; let got = 0; let last = -1;
  const out = createWriteStream(dest);
  try {
    for await (const chunk of r.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      const pct = total ? Math.min(100, Math.floor((got / total) * 100)) : 0;
      if (pct !== last) { last = pct; onProgress({ got, total, pct }); }
    }
  } finally { await new Promise((ok) => out.end(ok)); }
  if (total && got !== total) throw new Error(`The download stopped early (${got} of ${total} bytes).`);
  if (got < 1_000_000) throw new Error('The download is too small to be the app.');
  return dest;
}

const run = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { maxBuffer: 8 * 1024 * 1024 }, (e, so, se) => (e ? no(new Error(String(se || e.message).trim().split('\n').slice(-2).join(' '))) : ok(String(so)))));

/** The version inside an unpacked Mac app (Info.plist), so a wrong or half-unpacked download is never swapped in. */
export function bundleVersion(bundle) {
  try { const x = readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8'); return (/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(x) || [])[1] || null; } catch { return null; }
}

/**
 * The swap script (Mac). Kept as text so the test can run it against two throwaway folders. It never deletes the old app
 * before the new one is in its place: old → "<app>.old", new → "<app>", and on any failure the old one is moved back.
 */
export function swapScript({ pid, bundle, fresh, log, open = true }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  return `#!/bin/sh
# 0n3 update: wait for the app to quit, swap in the new one, open it.
APP=${q(bundle)}; NEW=${q(fresh)}; LOG=${q(log)}; OLD="$APP.old"
say() { echo "$(date -u +%FT%TZ) update: $1" >> "$LOG"; }
i=0; while kill -0 ${Number(pid) || 0} 2>/dev/null && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done
[ -d "$NEW/Contents" ] || { say "the new app is missing; nothing changed"; ${open ? 'open "$APP"; ' : ''}exit 1; }
rm -rf "$OLD"
mv "$APP" "$OLD" || { say "could not move the old app aside; nothing changed"; ${open ? 'open "$APP"; ' : ''}exit 1; }
if mv "$NEW" "$APP"; then
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null
  rm -rf "$OLD"; say "installed"
else
  mv "$OLD" "$APP"; say "could not move the new app in; the old one was put back"; ${open ? 'open "$APP"; ' : ''}exit 1
fi
${open ? 'open "$APP"' : ':'}
`;
}

/**
 * Install what was downloaded, then the caller quits the app. Returns { ok, restart } or throws with the reason.
 * `quit` is called last, once the swap script (Mac) or the installer (Windows) is already running on its own.
 */
export async function install({ file, version, target, pid = process.pid, log = join(os.homedir(), '.0n', 'desk', 'app.log'), tmp = dirname(file), teamId = MAC_TEAM_ID, codesign = runAll }) {
  if (target.kind === 'win') { spawn(file, [], { detached: true, stdio: 'ignore' }).unref(); return { ok: true, restart: 'installer' }; }
  const stage = join(tmp, 'unpacked'); rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true });
  await run('/usr/bin/ditto', ['-x', '-k', file, stage]); // ditto keeps the app's symlinks and permissions; unzip does not
  const fresh = join(stage, basename(target.bundle));
  const alt = existsSync(fresh) ? fresh : join(stage, '0n3.app');
  const got = bundleVersion(alt);
  if (!got) throw new Error('The download did not unpack into an app.');
  if (version && got !== version) throw new Error(`The download is version ${got}, not ${version}. Nothing was changed.`);
  // 0.12.1: with a Team ID pinned, the new app must be signed by that developer before it replaces this one
  if (teamId) { const c = await verifyMacApp(alt, teamId, codesign); if (!c.ok) { rmSync(stage, { recursive: true, force: true }); throw new Error(`Update ${version} refused: ${c.why}. Nothing was changed.`); } }
  const script = join(tmp, 'swap.sh'); writeFileSync(script, swapScript({ pid, bundle: target.bundle, fresh: alt, log })); chmodSync(script, 0o755);
  spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
  return { ok: true, restart: 'swap' };
}
