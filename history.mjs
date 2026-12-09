/**
 * TERMINAL HISTORY (0.11.0, Mike 2026-12-08: "add a history tab just like all other chat apps have... add that on the right
 * side ... to THIS app as well").
 *
 * Every terminal conversation is kept on this computer, one file each in ~/.0n/desk/conversations/<id>.json (0600): what
 * was on the screen (the TermLog events), and which AI, folder and Claude session it was. The History panel lists them,
 * newest first; opening one draws it again and carries it on: Claude resumes the same session (--resume <sid>), so it
 * remembers everything. ChatGPT, Gemini and the 0n3 Bot keep no session to resume: the text is shown, and the next message
 * starts that AI fresh (the panel says so).
 *
 * A conversation is saved after every answer and before "New" or opening another, so nothing on the screen is lost.
 * Only conversations with at least one message are kept. The newest MAX are listed; older files stay on disk.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

export const DIR = process.env.ON3_HISTORY_DIR || join(os.homedir(), '.0n', 'desk', 'conversations');
const ID = /^[a-z0-9][a-z0-9-]{5,59}$/;
const MAX = 200;
export const newId = () => `t-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;
const said = (e) => e && (e.t === 'turn' || e.t === 'shell') && String(e.s || '').trim();
export function titleOf(events = []) {
  const e = events.find(said); if (!e) return '';
  return (e.t === 'shell' ? `$ ${e.s}` : String(e.s)).replace(/\s+/g, ' ').trim().slice(0, 80);
}

export class History {
  constructor(dir = DIR) { this.dir = dir; }
  file(id) { return ID.test(String(id || '')) ? join(this.dir, `${id}.json`) : null; }
  /** Keep a conversation. Nothing is kept until it has a message. Returns true when written. */
  save(id, { events = [], term = {} } = {}) {
    const f = this.file(id); if (!f) return false;
    const turns = events.filter(said).length; if (!turns) return false;
    let started = Date.now(); let was = null; try { was = JSON.parse(readFileSync(f, 'utf8')); started = was.started || started; } catch { /* new */ }
    // only looked at, nothing new said: leave it (and its place in the list) as it was
    if (was && Array.isArray(was.events) && was.events.length === events.length && JSON.stringify(was.events.at(-1)) === JSON.stringify(events.at(-1)) && (was.sid || null) === (term.sid || null)) return false;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(f, JSON.stringify({ id, title: titleOf(events), started, at: Date.now(), turns, engine: term.engine || null, cwd: term.cwd || null, sid: term.sid || null, events }), { mode: 0o600 });
    return true;
  }
  get(id) { const f = this.file(id); if (!f || !existsSync(f)) return null; try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } }
  remove(id) { const f = this.file(id); if (!f || !existsSync(f)) return false; unlinkSync(f); return true; }
  /** Newest first: { id, title, at, started, turns, engine, cwd, resumable } — no events. */
  list() {
    if (!existsSync(this.dir)) return [];
    const files = readdirSync(this.dir).filter((n) => n.endsWith('.json') && ID.test(n.slice(0, -5)))
      .map((n) => { try { return { n, m: statSync(join(this.dir, n)).mtimeMs }; } catch { return null; } }).filter(Boolean)
      .sort((a, b) => b.m - a.m).slice(0, MAX);
    const out = [];
    for (const { n } of files) {
      try { const o = JSON.parse(readFileSync(join(this.dir, n), 'utf8')); out.push({ id: o.id, title: o.title || 'Conversation', at: o.at, started: o.started, turns: o.turns || 0, engine: o.engine, cwd: o.cwd, resumable: !!(o.engine === 'claude' && o.sid) }); } catch { /* a broken file is skipped */ }
    }
    return out.sort((a, b) => (b.at || 0) - (a.at || 0));
  }
}
