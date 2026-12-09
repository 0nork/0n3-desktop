import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// The packaged app holds ONLY what package.json build.files lists. 0.11.0 nearly shipped without history.mjs, which
// main.js imports: the app would not have started. Every local file the app loads must be in that list.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
test('every local file the app imports is packaged', () => {
  const files = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).build.files;
  const seen = new Set(); const todo = ['main.js', 'preload.cjs'];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f);
    const src = readFileSync(join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/(?:from\s+|import\(\s*|require\(\s*)['"]\.\/([^'"]+)['"]/g)) todo.push(m[1]);
  }
  const missing = [...seen].filter((f) => !files.includes(f));
  assert.deepEqual(missing, [], `not in build.files: ${missing.join(', ')}`);
});
