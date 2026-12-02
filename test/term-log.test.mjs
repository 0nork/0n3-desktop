import test from 'node:test';
import assert from 'node:assert/strict';
import { TermLog, TermSession } from '../term-session.mjs';

test('streamed text is joined, state events are not kept, reset clears', () => {
  const l = new TermLog();
  for (const o of [{ t: 'turn', s: 'hi' }, { t: 'info', info: {} }, { t: 'text', s: 'Hel' }, { t: 'text', s: 'lo' }, { t: 'step', id: 'a', s: '$ ls' }, { t: 'result', id: 'a' }, { t: 'text', s: '!' }, { t: 'done', ms: 5 }]) l.add(o);
  assert.deepEqual(l.all().map((o) => `${o.t}:${o.s ?? ''}`), ['turn:hi', 'text:Hello', 'step:$ ls', 'result:', 'text:!', 'done:']);
  l.add({ t: 'reset' }); assert.equal(l.all().length, 0);
});
test('an unfinished turn is closed only when asked, and the kept list is not changed by it', () => {
  const l = new TermLog(); l.add({ t: 'turn', s: 'go' }); l.add({ t: 'text', s: 'working' });
  assert.equal(l.all().at(-1).t, 'text');
  assert.deepEqual(l.all({ closeOpen: true }).at(-1), { t: 'done', ms: 0, stopped: true });
  assert.equal(l.list.length, 2);
});
test('setup output for two AIs is not mixed together', () => {
  const l = new TermLog(); l.add({ t: 'out', k: 'claude', s: 'a' }); l.add({ t: 'out', k: 'codex', s: 'b' }); l.add({ t: 'out', k: 'codex', s: 'c' });
  assert.deepEqual(l.all().map((o) => `${o.k}:${o.s}`), ['claude:a', 'codex:bc']);
});
test('the cap drops whole turns from the top', () => {
  const l = new TermLog(10);
  for (let i = 0; i < 9; i += 1) { l.add({ t: 'turn', s: `q${i}` }); l.add({ t: 'step', id: String(i), s: 'x' }); l.add({ t: 'done', ms: 1 }); }
  assert.ok(l.list.length <= 10); assert.equal(l.list[0].t, 'turn'); assert.equal(l.list.at(-1).t, 'done');
});
test('load keeps only transcript events; a restart restores the session id and resumes by it', () => {
  const l = new TermLog().load([{ t: 'turn', s: 'a' }, { t: 'bogus' }, null, { t: 'note', s: 'n' }]);
  assert.deepEqual(l.all().map((o) => o.t), ['turn', 'note']);
  const s = new TermSession(() => {});
  assert.equal(s.snapshot().sid, null);
  s.restore({ sid: '99ff0d1a-cd7d-426a-9077-db66b227dca2', cwd: '/definitely/not/here', engine: 'nope' });
  assert.equal(s.sid, '99ff0d1a-cd7d-426a-9077-db66b227dca2'); assert.equal(s.started, true); assert.notEqual(s.cwd, '/definitely/not/here');
  s.restore({ sid: 'rm -rf' }); assert.equal(s.sid, '99ff0d1a-cd7d-426a-9077-db66b227dca2');
  s.sid = null; s.started = false; s.reset(); assert.equal(s.snapshot().sid, null);
});
