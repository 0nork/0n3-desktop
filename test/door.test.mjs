import test from 'node:test';
import assert from 'node:assert/strict';
import { loopOrigins, mcpUrl, loginDecision } from '../door.mjs';

const ON3 = 'https://0n3.app';

test('the downloaded app lets only 0n3.app pages reach the door', () => {
  assert.deepEqual([...loopOrigins(ON3, { packaged: true })].sort(), ['https://0n3.app', 'https://www.0n3.app']);
});
test('the Vite dev pages are let in only when run from source', () => {
  const dev = loopOrigins(ON3, { packaged: false });
  assert.ok(dev.has('http://localhost:5173') && dev.has('http://127.0.0.1:5173') && dev.has(ON3));
  assert.ok(!loopOrigins(ON3, { packaged: true }).has('http://localhost:5173'));
});

test("the person's key is written beside 0n3's own address only", () => {
  assert.equal(mcpUrl('', ON3), 'https://0n3.app/mcp');
  assert.equal(mcpUrl(undefined, ON3), 'https://0n3.app/mcp');
  assert.equal(mcpUrl('https://0n3.app/mcp', ON3), 'https://0n3.app/mcp');
  for (const other of ['https://example.com/mcp', 'http://0n3.app/mcp', 'https://0n3.app.example.com/mcp', 'https://evil@0n3.app/mcp', 'https://x:y@0n3.app/mcp', 'not a url', 'javascript:alert(1)', 'https://0n3.app:8443/mcp']) {
    assert.equal(mcpUrl(other, ON3), 'https://0n3.app/mcp', other);
  }
  assert.equal(mcpUrl('https://0n3.app/mcp?x=1#y', ON3), 'https://0n3.app/mcp');
});

test('a page signs this computer in only to its own account, and asks first when not signed in', () => {
  const a = 'a@example.com'; const b = 'b@example.com';
  assert.equal(loginDecision({ signedIn: false, same: false, pageEmail: a, nextEmail: a }), 'ask');
  assert.equal(loginDecision({ signedIn: false, same: false, pageEmail: a, nextEmail: b }), 'refuse-key');
  assert.equal(loginDecision({ signedIn: false, same: false, pageEmail: null, nextEmail: null }), 'refuse-key');
  assert.equal(loginDecision({ signedIn: false, same: false, pageEmail: a, nextEmail: null }), 'refuse-key');
  assert.equal(loginDecision({ signedIn: true, same: false, pageEmail: a, nextEmail: a }), 'refuse-other');
  assert.equal(loginDecision({ signedIn: true, same: true, pageEmail: a, nextEmail: b }), 'refuse-key');
  assert.equal(loginDecision({ signedIn: true, same: true, pageEmail: a, nextEmail: a }), 'go');
});
