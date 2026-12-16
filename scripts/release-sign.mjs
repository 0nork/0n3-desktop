#!/usr/bin/env node
/**
 * RELEASE CHECKSUMS — what an installed 0n3 app checks before it replaces itself (0.12.1, review desk-6-desktop).
 *
 *   node scripts/release-sign.mjs sums <x.y.z> [dist]   writes <dist>/0n3-checksums.json: the sha256 and size of every
 *                                                       0n3-mac-*.zip / 0n3-win-*.exe in <dist> (default dist/), signed
 *                                                       with the key in $DESKTOP_RELEASE_SIGNING_KEY or the file named by
 *                                                       $DESKTOP_RELEASE_SIGNING_KEY_FILE. Refuses to write an unsigned
 *                                                       file once updater.mjs UPDATE_KEYS pins a key. Upload it with the
 *                                                       release: gh release upload v<x.y.z> dist/0n3-checksums.json
 *   node scripts/release-sign.mjs verify <x.y.z> [file] runs the app's OWN check (updater.mjs verifyChecksums) on a
 *                                                       checksums file, local or the published release's; exits 1 if an
 *                                                       installed app would refuse it.
 *   node scripts/release-sign.mjs keygen <file>         the OWNER's step, once: makes the Ed25519 release key, writes the
 *                                                       private half to <file> (0600, never overwritten) and prints the
 *                                                       public half to pin in updater.mjs UPDATE_KEYS. Keep <file> off
 *                                                       this repo and off any shared folder. Nothing here runs it.
 *
 * Never prints a private key.
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { UPDATE_KEYS, CHECKSUMS_ASSET, REPO, keyId, sumsSigned, verifyChecksums, sha256File } from '../updater.mjs';

const [cmd, arg, arg2] = process.argv.slice(2);
const die = (m) => { process.stderr.write(`${m}\n`); process.exit(1); };
const okVersion = (v) => /^\d+\.\d+\.\d+$/.test(String(v || ''));
const signingKey = () => {
  const pem = process.env.DESKTOP_RELEASE_SIGNING_KEY || (process.env.DESKTOP_RELEASE_SIGNING_KEY_FILE ? readFileSync(process.env.DESKTOP_RELEASE_SIGNING_KEY_FILE, 'utf8') : '');
  return pem ? createPrivateKey(pem.replace(/\\n/g, '\n')) : null;
};

if (cmd === 'sums') {
  if (!okVersion(arg)) die('usage: release-sign.mjs sums <x.y.z> [dist]');
  const dist = arg2 || 'dist';
  const names = readdirSync(dist).filter((n) => /^0n3-(mac-(arm64|x64)\.zip|win-x64\.exe)$/.test(n)).sort();
  if (!names.length) die(`no 0n3-mac-*.zip or 0n3-win-*.exe in ${dist}`);
  const files = {};
  for (const n of names) { const f = join(dist, n); files[n] = { sha256: await sha256File(f), size: readFileSync(f).length }; }
  const body = { name: '0n3-desktop', version: arg, files };
  const doc = { v: 1, body };
  const priv = signingKey();
  if (priv) {
    const x = createPublicKey(priv).export({ format: 'jwk' }).x; const kid = keyId(x);
    doc.sig = { kid, sig: sign(null, sumsSigned(body), priv).toString('base64url') };
    if (!verifyChecksums(doc, { version: arg, keys: [{ kid, x }] }).ok) die('the signature just made does not verify');
    if (UPDATE_KEYS.length && !UPDATE_KEYS.some((k) => k.kid === kid)) die(`the signing key (kid ${kid}) is not one updater.mjs UPDATE_KEYS pins — installed apps would refuse this release`);
    process.stderr.write(`signed with release key ${kid}\n`);
  } else if (UPDATE_KEYS.length) die('updater.mjs pins a release key but no signing key is set — installed apps would refuse an unsigned release');
  else process.stderr.write('WARNING: no release key yet — 0n3-checksums.json is NOT signed (it catches a broken or swapped download, not a forged release)\n');
  const out = join(dist, CHECKSUMS_ASSET); writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${out}: ${names.join(', ')}`);
} else if (cmd === 'verify') {
  if (!okVersion(arg)) die('usage: release-sign.mjs verify <x.y.z> [file]');
  const doc = arg2 && existsSync(arg2) ? JSON.parse(readFileSync(arg2, 'utf8'))
    : await (await fetch(`https://github.com/${REPO}/releases/download/v${arg}/${CHECKSUMS_ASSET}`, { redirect: 'follow', signal: AbortSignal.timeout(20000) })).json();
  const v = verifyChecksums(doc, { version: arg });
  if (!v.ok) die(`an installed app would refuse it: ${v.why}`);
  console.log(`${CHECKSUMS_ASSET} ${arg}: ${Object.keys(v.files).join(', ')}${v.signed ? `, signed by ${doc.sig.kid}` : ' (NOT signed: no release key pinned yet)'}`);
} else if (cmd === 'keygen') {
  const out = String(arg || ''); if (!out) die('usage: release-sign.mjs keygen <file for the private key>');
  if (existsSync(out)) die(`${out} exists; not overwritten`);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  const x = publicKey.export({ format: 'jwk' }).x;
  console.log(`private key written to ${out} (0600). Pin this in updater.mjs UPDATE_KEYS:\n  { kid: '${keyId(x)}', x: '${x}' }\nand from then on sign each release: DESKTOP_RELEASE_SIGNING_KEY_FILE=${out} node scripts/release-sign.mjs sums <x.y.z>`);
} else die('usage: release-sign.mjs sums <x.y.z> [dist] | verify <x.y.z> [file] | keygen <file>');
