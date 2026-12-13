import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// sessions-view.js is a plain page script (app.html loads it before app.js); here it runs in a bare context, as in the page.
const src = readFileSync(new URL('../sessions-view.js', import.meta.url), 'utf8');
const ctx = vm.createContext({}); vm.runInContext(src, ctx);
const V = ctx.SESSV;
const plain = (x) => JSON.parse(JSON.stringify(x)); // values made inside the page context, compared here
const T0 = Date.parse('2026-12-12T18:00:00Z');
const ago = (ms) => new Date(T0 - ms).toISOString();
const TID = '11111111-2222-3333-4444-555555555555';

test('this computer\'s own rows are the ones keyed on its own key; everything else is the rest of the account', () => {
  const rows = [
    { key: `key:${TID}:0n3-desktop`, kind: 'desktop_app' }, { key: `key:${TID}:claude-code`, kind: 'claude_code' }, { key: `key:${TID}:node`, kind: 'desk' },
    { key: 'key:99999999-2222-3333-4444-555555555555:claude-code', kind: 'claude_code' }, { key: 'oauth:abc', kind: 'claude_ai' }, { key: 'own:browser:mac', kind: 'web' },
  ];
  const { ours, others } = V.splitOurs(rows, TID);
  assert.deepEqual(plain(ours.map((s) => V.ourLabel(s))), ['This app', 'Terminal · Claude Code', 'Desk helper']);
  assert.equal(others.length, 3);
  // no key id known (or a junk one): nothing is claimed as this computer
  assert.equal(V.splitOurs(rows, null).ours.length, 0);
  assert.equal(V.splitOurs(rows, 'key:').ours.length, 0);
  assert.equal(V.splitOurs(null, TID).others.length, 0);
});

test('groups: active now, the last day, before that — newest first', () => {
  const g = V.groupSessions([
    { key: 'a', active_now: true, last_at: ago(60_000) }, { key: 'b', last_at: ago(5 * 3600_000) }, { key: 'c', last_at: ago(3 * 86400_000) },
    { key: 'd', last_at: ago(3600_000) },
  ], T0);
  assert.deepEqual(plain(g.map((x) => x.title)), ['Active now', 'In the last day', 'Before that']);
  assert.deepEqual(plain(g[1].items.map((s) => s.key)), ['d', 'b']);
  assert.deepEqual(plain(V.groupSessions([], T0)), []);
});

test('names: an OAuth app is Claude only when 0n3 proved it; a bare row stays bare; a claim is marked as a claim', () => {
  assert.equal(V.titleOf({ verified: { auth: 'oauth' }, kind: 'claude_ai', label: 'Claude' }), 'Claude');
  assert.equal(V.titleOf({ verified: { auth: 'oauth' }, kind: 'other', label: 'Claude' }), 'An app that calls itself "Claude"');
  assert.equal(V.titleOf({ own_connection: false, verified: { auth: 'oauth' } }), 'An app you connected');
  assert.equal(V.titleOf({ verified: { auth: 'key' }, label: 'My laptop key', kind: 'claude_code' }), 'My laptop key');
  assert.equal(V.titleOf({ kind: 'desk' }), 'Desk helper');
  assert.equal(V.whereText({ device: 'Mac', claimed: { said: 'Claude Duet · CarPlay' } }), 'Mac · says "Claude Duet · CarPlay" (not checked)');
  assert.equal(V.reportedText({ reported: { client: 'claude-code/2.1', device: 'Mac' } }), 'claude-code/2.1 · Mac (reported)');
  assert.deepEqual(JSON.parse(JSON.stringify(V.keyState({ verified: { key: 'revoked' } }))), { key: 'revoked', text: 'Disconnected', tone: 'off' });
  assert.equal(V.keyState({ verified: {} }), null);
  assert.equal(V.kindName('nope'), 'Other app');
});

test('times in words', () => {
  assert.equal(V.agoText(ago(10_000), T0), 'just now');
  assert.equal(V.agoText(ago(5 * 60_000), T0), '5 min ago');
  assert.equal(V.agoText(ago(3 * 3600_000), T0), '3 h ago');
  assert.equal(V.agoText(ago(30 * 3600_000), T0), 'yesterday');
  assert.equal(V.agoText('not a date', T0), '');
  assert.equal(V.agoText(null, T0), '');
});

test('one project list: 0n3\'s projects, the left-off pages and this computer\'s conversations, joined by name', () => {
  const list = V.mergeProjects(
    [{ name: 'ATLO', from: ['workspace', 'memory'], updated: '2026-12-10T00:00:00Z', sessions: ['Claude Code', 'Claude'] }, { name: '0n3', from: ['client'], updated: '2026-12-01T00:00:00Z', sessions: [] }],
    [{ name: 'atlo', updated_at: '2026-12-11T11:13:00Z', updated_by: 'claude_code@mac', chars: 900 }, { name: 'CardMods', updated_at: '2026-12-09T00:00:00Z', chars: 10 }],
    [{ id: 'c1', title: 'Solver run', at: 1, cwd: '/Users/x/Github/atlo/' }, { id: 'c2', title: 'other', at: 2, cwd: '/Users/x/elsewhere' }],
  );
  assert.deepEqual(plain(list.map((p) => p.name)), ['ATLO', 'CardMods', '0n3']); // newest first; the first spelling wins
  const atlo = list[0];
  assert.deepEqual(plain(atlo.from), ['workspace', 'memory', 'page']);
  assert.equal(atlo.updated, '2026-12-11T11:13:00Z');
  assert.equal(atlo.page.updated_by, 'claude_code@mac');
  assert.deepEqual(plain(atlo.here.map((c) => c.id)), ['c1']);
  assert.equal(V.fromWords(['page', 'client']), 'Where we left off · Client profile');
  assert.deepEqual(plain(V.mergeProjects(null, null, null)), []);
});

test('a key typed into the terminal is never drawn', () => {
  const said = 'deploy with sk_live_51Habcdefghijklmnop and token: 0n_abcdef123456 then Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig and pit-0a1b2c3d-0000-4000-8000 password=hunter22';
  const m = V.mask(said, 500);
  for (const bad of ['sk_live_51H', '0n_abcdef', 'eyJhbGci', 'pit-0a1b2c3d', 'hunter22']) assert.ok(!m.includes(bad), `${bad} leaked: ${m}`);
  assert.match(m, /^deploy with \[hidden\]/);
  assert.equal(V.mask('word '.repeat(80), 200).length, 200); // clipped, with an ellipsis
  assert.equal(V.mask('a'.repeat(300)), '[hidden]'); // one long unbroken run is treated as a key
  assert.equal(V.mask('  check   my\n\nsites  '), 'check my sites');
});

test('this computer in words, and the summary line', () => {
  const l = V.localLines({ machine: 'rocketopps-macbook-air', engine: 'claude', busy: true, folder: '/Users/x/Github/0n3', lastRequest: 'Check the sites', helper: { state: 'background', background: { version: '1.6.0' } } });
  assert.equal(l.title, 'This computer · rocketopps-macbook-air');
  assert.equal(l.terminal, 'Claude · working now · folder 0n3');
  assert.equal(l.helper, 'Desk helper 1.6.0 runs your jobs');
  assert.equal(V.localLines(null), null);
  assert.equal(V.localLines({ engine: 'bot', helper: { state: 'running' } }).helper, 'This app runs your jobs (no background helper)');
  assert.equal(V.summaryText({ summary: { sessions: 4, active_now: 1, desks_online: 1 } }, { busy: false }), '4 sessions · 1 active now · 1 desk online');
});
