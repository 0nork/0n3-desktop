import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The packaged app holds ONLY what package.json build.files lists. 0.11.0 nearly shipped without history.mjs, which
// main.js imports: the app would not have started. Every local file the app loads must be in that list: what main.js and the
// preloads import or require, every file main.js names beside itself (join(HERE, '…'): the web-view preload, the pages), and
// every script a page loads (<script src="…">).
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).build.files;

function loaded() {
  const seen = new Set(); const todo = ['main.js', 'preload.cjs'];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
    const src = readFileSync(join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"]\.\/([^'"]+)['"]/g)) todo.push(m[1]);
    if (f === 'main.js') for (const m of src.matchAll(/join\(HERE,\s*'([^'/]+\.(?:html|cjs|mjs|js))'\)/g)) todo.push(m[1]);
    if (f.endsWith('.html')) for (const m of src.matchAll(/<script\s+src="([^"/:]+\.js)"/g)) todo.push(m[1]);
  }
  return seen;
}

test('every local file the app imports, names or loads is packaged', () => {
  const seen = loaded();
  for (const must of ['view-preload.cjs', 'app.html', 'sessions-view.js', 'keep.mjs', 'looks.js']) assert.ok(seen.has(must), `the walk should reach ${must}`);
  const missing = [...seen].filter((f) => !files.includes(f));
  assert.deepEqual(missing, [], `not in build.files: ${missing.join(', ')}`);
  for (const f of seen) assert.ok(existsSync(join(ROOT, f)), `${f} is loaded but does not exist`);
});
