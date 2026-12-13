/**
 * THE LOOPBACK DOOR'S RULES (2026-12-13). main.js runs the door (127.0.0.1:7473); the decisions live here so a plain
 * `node --test` proves them without starting Electron.
 *
 *   loopOrigins   which pages may talk to the door. The Vite dev pages (localhost:5173) only when the app runs from its
 *                 source folder: 5173 is every Vite project's default port, so in the downloaded app any local dev page
 *                 could reach the door.
 *   mcpUrl        the 0n3 address written into an AI program's settings beside the person's 0n key. Only ever 0n3's own,
 *                 whatever the caller asks for: the key must never be pointed at another server.
 *   loginDecision whether a page may sign this computer in. The new key must belong to the same account as the page;
 *                 a computer signed in as someone else is never switched; a computer not signed in yet asks the person
 *                 at the computer first.
 */

export const DEV_ORIGINS = Object.freeze(['http://localhost:5173', 'http://127.0.0.1:5173']);
export function loopOrigins(on3, { packaged }) {
  const set = new Set([on3, on3.replace('://', '://www.')]);
  if (!packaged) for (const o of DEV_ORIGINS) set.add(o);
  return set;
}

export function mcpUrl(asked, on3) {
  const own = `${on3}/mcp`;
  if (!asked) return own;
  try {
    const u = new URL(String(asked)); const o = new URL(on3);
    if (u.origin !== o.origin || u.username || u.password) return own;
    return `${u.origin}${u.pathname}`;
  } catch { return own; }
}

/**
 * @param {{ signedIn: boolean, same: boolean, pageEmail: string|null, nextEmail: string|null }} s
 * @returns {'refuse-key'|'refuse-other'|'ask'|'go'}
 *   refuse-key    the new key is not a working 0n3 key, or it belongs to a different account than the page
 *   refuse-other  this computer is signed in as a different person
 *   ask           not signed in yet: the person at the computer says yes first
 *   go            same person, signing in again
 */
export function loginDecision({ signedIn, same, pageEmail, nextEmail }) {
  if (!pageEmail || !nextEmail || pageEmail !== nextEmail) return 'refuse-key';
  if (signedIn && !same) return 'refuse-other';
  if (!signedIn) return 'ask';
  return 'go';
}
