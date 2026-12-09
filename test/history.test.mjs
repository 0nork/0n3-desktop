import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { History, newId, titleOf } from '../history.mjs';

test('history: kept after a message, listed newest first, reopened with its Claude session, forgotten', async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'hist-')); const h = new History(dir);
  const a = newId(), b = newId();
  assert.equal(h.save(a, { events: [{ t: 'note', s: 'hello' }], term: {} }), false, 'nothing said yet → not kept');
  assert.ok(h.save(a, { events: [{ t: 'turn', s: '  Fix the   spa email\nplease ' }, { t: 'text', s: 'Done.' }, { t: 'done', ms: 5 }], term: { engine: 'claude', sid: '11111111-2222-3333-4444-555555555555', cwd: '/tmp' } }));
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(h.save(b, { events: [{ t: 'shell', s: 'ls' }, { t: 'shelldone', code: 0, ms: 3 }], term: { engine: 'gemini' } }));
  const list = h.list(); assert.deepEqual(list.map((c) => [c.id, c.title, c.turns, c.resumable]), [[b, '$ ls', 1, false], [a, 'Fix the spa email please', 1, true]]);
  const started = h.get(a).started; await new Promise((r) => setTimeout(r, 5));
  h.save(a, { events: [{ t: 'turn', s: 'Fix the spa email' }, { t: 'turn', s: 'and the post' }], term: { engine: 'claude', sid: '11111111-2222-3333-4444-555555555555' } });
  assert.equal(h.get(a).started, started, 'first-saved time kept'); assert.equal(h.list()[0].id, a, 'carried on → newest');
  assert.equal(h.get(a).events.length, 2); assert.equal(h.get(a).sid, '11111111-2222-3333-4444-555555555555');
  assert.equal((statSync(join(dir, `${a}.json`)).mode & 0o777).toString(8), '600');
  assert.equal(h.save('../../etc/x', { events: [{ t: 'turn', s: 'x' }] }), false, 'no path tricks'); assert.equal(h.get('../x'), null);
  assert.ok(h.remove(b)); assert.deepEqual(readdirSync(dir), [`${a}.json`]); assert.equal(titleOf([]), '');
});

test('history: re-saving a conversation that was only looked at leaves its time and place alone', async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'hist-')); const h = new History(dir); const ev = [{ t: 'turn', s: 'hi' }, { t: 'done', ms: 1 }];
  h.save('t-aaaaaa', { events: ev, term: { engine: 'claude', sid: null } }); const at = h.get('t-aaaaaa').at;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.save('t-aaaaaa', { events: ev.map((e) => ({ ...e })), term: { engine: 'claude', sid: null } }), false); assert.equal(h.get('t-aaaaaa').at, at);
  assert.equal(h.save('t-aaaaaa', { events: [...ev, { t: 'turn', s: 'more' }], term: { engine: 'claude' } }), true);
});
