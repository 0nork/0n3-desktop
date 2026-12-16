import test from 'node:test';
import assert from 'node:assert/strict';
import { TermSession } from '../term-session.mjs';
import { outOf } from '../engines.mjs';

const LIMIT = "You've hit your weekly limit · resets Dec 19 at 3pm (America/New_York)";
const tick = () => new Promise((r) => setTimeout(r, 120));
function rig({ codex = 'ok', gemini = 'ok', bot = 'ok' } = {}) {
  const out = []; const got = []; const s = new TermSession((o) => out.push(o));
  s.installed = () => ({ claude: true, codex: true, gemini: true });
  const engine = (name, how) => ({ busy: false, kill() {}, stop() {}, reset() {}, send(msg) { got.push([name, msg]); s.emit({ t: 'turn', s: msg }); if (how === 'ok') { s.emit({ t: 'text', s: `${name} here` }); s.emit({ t: 'done', ms: 1, error: null }); } else s.emit({ t: 'done', ms: 1, error: how }); } });
  s.alt = { codex: engine('codex', codex), gemini: engine('gemini', gemini), bot: engine('bot', bot) };
  const next = s.nextAi.bind(s); s.nextAi = (t) => next(t); s.engine = 'claude';
  return { s, out, got };
}

test('what counts as out, and what does not', () => {
  for (const x of [LIMIT, "You've hit your Fable limit · resets 3pm", 'Gemini says your credits are used up. Top up']) assert.equal(outOf(x), 'limit', x);
  assert.equal(outOf('ChatGPT (Codex) needs you to sign in again. Click its name above'), 'signin');
  for (const x of [null, '', '0n3 could not be reached (fetch failed). Check the internet connection.', 'Codex exited with 1']) assert.equal(outOf(x), null);
});
test('Claude hits its weekly limit: the same message goes to the next AI, shown once, no error card', async () => {
  const { s, out, got } = rig(); s.said = [{ me: 'earlier', ai: 'answer' }];
  s.emit({ t: 'turn', s: 'Add the card step' }); s.emit({ t: 'done', ms: 7, error: LIMIT }); await tick();
  assert.equal(got[0][0], 'codex'); assert.match(got[0][1], /earlier[\s\S]*Now: Add the card step/);
  assert.deepEqual(out.map((o) => o.t), ['turn', 'note', 'engine', 'text', 'done']); assert.match(out[1].s, /Claude is out for now.*ChatGPT is taking over/);
  assert.equal(out.at(-1).error, null); assert.equal(s.snapshot().engine, 'claude', "the person's pick is kept");
});
test('dead sign-in and empty credits are walked past; work already begun is said', async () => {
  const { s, out, got } = rig({ codex: 'ChatGPT (Codex) needs you to sign in again.', gemini: 'Gemini says your credits are used up.' });
  s.nextAi = (t) => ['codex', 'gemini', 'bot'].find((k) => !t.includes(k)) || null;
  s.emit({ t: 'turn', s: 'go' }); s.emit({ t: 'step', id: '1', s: '$ ls' }); s.emit({ t: 'done', ms: 7, error: LIMIT }); await tick(); await tick(); await tick();
  assert.deepEqual(got.map((g) => g[0]), ['codex', 'gemini', 'bot']); assert.match(got[0][1], /Check what is done/);
  assert.equal(out.filter((o) => o.t === 'turn').length, 1); assert.equal(out.at(-1).error, null);
});
test('every AI out: the last error is shown; Stop never hands over', async () => {
  const { s, out, got } = rig(); s.nextAi = () => null;
  s.emit({ t: 'turn', s: 'go' }); s.emit({ t: 'done', ms: 7, error: LIMIT }); await tick(); assert.equal(out.at(-1).error, LIMIT);
  s.emit({ t: 'turn', s: 'go' }); s.emit({ t: 'done', ms: 7, stopped: true }); await tick(); assert.equal(got.length, 0);
});
