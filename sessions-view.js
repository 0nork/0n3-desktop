// SESSIONS AND PROJECTS, IN WORDS (0.12.0, 2026-12-12). Mike: "a sessions view of which sessions are connected to which
// projects and the last request and device each sent". Pure helpers over what main hands the window: GET 0n3.app/api/sessions
// (the ONE store, sessions.js on 0n3: nothing is joined or copied here) plus this computer's own terminal, which main reads
// from the app itself. Loaded by app.html as a plain script (window.SESSV) and by test/sessions-view.test.mjs through vm.
//
// Never mixes the three kinds of fact 0n3 keeps apart:
//   verified  what 0n3 derived itself (how it signed in, the key, whether that key is alive)
//   reported  what the client says about itself (its name, a device read from its User-Agent)
//   claimed   what an AI typed about itself ("Claude Duet · CarPlay") — shown as said, never as fact
(function (root) {
  const KIND_NAMES = {
    claude_code: 'Claude Code', claude_ai: 'Claude', desk: 'Desk helper', desktop_app: 'Desktop app', extension: 'Chrome extension',
    web: '0n3 in a browser', site: 'Site or script', other: 'Other app',
  };
  const kindName = (k) => KIND_NAMES[k] || 'Other app';
  const ENGINES = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', bot: '0n3 Bot' };
  const MIN = 60000; const HOUR = 3600000; const DAY = 86400000;

  /** "just now", "5 min ago", "3 h ago", "yesterday", then the date. '' for no time. */
  function agoText(iso, now) {
    const t = typeof iso === 'number' ? iso : Date.parse(iso || ''); if (!Number.isFinite(t)) return '';
    const d = Math.max(0, (now || Date.now()) - t);
    if (d < MIN) return 'just now';
    if (d < HOUR) return `${Math.round(d / MIN)} min ago`;
    if (d < DAY) return `${Math.round(d / HOUR)} h ago`;
    if (d < 2 * DAY) return 'yesterday';
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function whenText(iso) {
    const t = Date.parse(iso || ''); if (!Number.isFinite(t)) return '';
    try { return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (e) { return new Date(t).toISOString(); }
  }

  /** The rows that are THIS computer: every session 0n3 keyed on this computer's own key ('key:<token id>:<client>'). */
  const ourPrefix = (tokenId) => (tokenId && /^[0-9a-f-]{36}$/i.test(String(tokenId)) ? `key:${tokenId}:` : null);
  function splitOurs(sessions, tokenId) {
    const p = ourPrefix(tokenId); const ours = []; const others = [];
    for (const s of Array.isArray(sessions) ? sessions : []) (p && String(s && s.key || '').startsWith(p) ? ours : others).push(s);
    return { ours, others };
  }
  /** What each of this computer's own sessions is: this app, its terminal (by the AI it ran), or the desk helper. */
  const CLIENT_SUFFIX = { '0n3-desktop': 'This app', 'claude-code': 'Terminal · Claude Code', codex: 'Terminal · ChatGPT (Codex)', gemini: 'Terminal · Gemini', node: 'Desk helper', '0n3-desk': 'Desk helper' };
  function ourLabel(s) {
    const tag = String(s && s.key || '').split(':').slice(2).join(':');
    return CLIENT_SUFFIX[tag] || kindName(s && s.kind);
  }

  /** The list in three groups, newest first inside each: active in the last ten minutes, the last 24 hours, before that. */
  function groupSessions(sessions, now) {
    const t0 = now || Date.now(); const g = { active: [], today: [], earlier: [] };
    for (const s of Array.isArray(sessions) ? sessions : []) {
      const at = Date.parse(s && (s.last_at || s.when) || '');
      (s && s.active_now ? g.active : Number.isFinite(at) && t0 - at < DAY ? g.today : g.earlier).push(s);
    }
    const newest = (a, b) => String(b.last_at || b.when || '').localeCompare(String(a.last_at || a.when || ''));
    return [['Active now', g.active], ['In the last day', g.today], ['Before that', g.earlier]].filter(([, l]) => l.length).map(([title, items]) => ({ title, items: items.sort(newest) }));
  }

  const KEY_STATES = { active: ['Connected', 'on'], idle: ['Connected, idle', ''], revoked: ['Disconnected', 'off'], expired: ['Key expired', 'warn'], 'your own sign-in': ['Your own sign-in', 'on'], unknown: ['Key not on this account', 'off'] };
  function keyState(s) {
    const k = (s && s.verified && s.verified.key) || null; if (!k) return null;
    const [text, tone] = KEY_STATES[k] || [String(k), '']; return { key: k, text, tone };
  }
  function authWord(s) {
    const a = s && s.verified && s.verified.auth;
    return a === 'own' ? 'Your sign-in' : a === 'oauth' ? 'Connected app' : a === 'key' ? 'Key' : '';
  }
  /**
   * The session's name. A key's own name and the person's own sign-in as they are. An OAuth app's name is the one it
   * REGISTERED itself with (anyone can register any name): it is Claude only when 0n3 proved its sign-in returns to claude.ai.
   * A connection that is not the person's own comes as a bare row (0n3 sends no name for it).
   */
  function titleOf(s) {
    if (!s) return '';
    if (s.own_connection === false) return s.who || (authWord(s) === 'Connected app' ? 'An app you connected' : 'A key limited to a few apps');
    const label = String(s.label || '').trim();
    if (s.verified && s.verified.auth === 'oauth') return s.kind === 'claude_ai' ? (label || 'Claude') : `An app that calls itself "${label || 'no name'}"`;
    return label || kindName(s.kind);
  }
  /** Where it is, as 0n3 put it (server-made words: never overstated), and what the AI claimed, marked as a claim. */
  function whereText(s) {
    if (!s) return '';
    const parts = [];
    if (s.device) parts.push(s.device);
    if (s.claimed && s.claimed.said) parts.push(`says "${s.claimed.said}" (not checked)`);
    return parts.join(' · ');
  }
  function reportedText(s) {
    const r = (s && s.reported) || {};
    return [r.client, r.app, r.device ? `${r.device} (reported)` : null].filter(Boolean).join(' · ');
  }

  /**
   * ONE PROJECT LIST: 0n3's (sessions.js projectsFor, already merged by name: left-off pages, client profiles, memory,
   * recent workspaces) with each project's left-off page (GET /api/leftoff heads) and this computer's own conversations
   * whose folder carries the same name. Joined here only for display; 0n3 stays the source.
   */
  const nameKey = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
  const FROM = { page: 'Where we left off', client: 'Client profile', memory: 'Memory', workspace: 'Project' };
  function mergeProjects(serverProjects, pages, convos) {
    const by = new Map();
    const get = (name) => { const k = nameKey(name); if (!k) return null; if (!by.has(k)) by.set(k, { name: String(name).trim(), from: [], updated: null, sessions: [], page: null, here: [] }); return by.get(k); };
    const later = (a, b) => (!a ? b || null : !b ? a : String(a) > String(b) ? a : b);
    for (const p of Array.isArray(serverProjects) ? serverProjects : []) {
      const x = get(p && p.name); if (!x) continue;
      for (const f of p.from || []) if (!x.from.includes(f)) x.from.push(f);
      x.updated = later(x.updated, p.updated); x.sessions = Array.isArray(p.sessions) ? p.sessions.slice(0, 8) : [];
    }
    for (const pg of Array.isArray(pages) ? pages : []) {
      const x = get(pg && pg.name); if (!x) continue;
      if (!x.from.includes('page')) x.from.push('page');
      x.page = { updated_at: pg.updated_at || null, updated_by: pg.updated_by || null, chars: Number(pg.chars) || 0 };
      x.updated = later(x.updated, pg.updated_at);
    }
    for (const c of Array.isArray(convos) ? convos : []) {
      const k = nameKey(baseName(c && c.cwd)); const x = k && by.get(k); if (!x) continue;
      x.here.push({ id: c.id, title: c.title, at: c.at });
    }
    return [...by.values()].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
  }
  const fromWords = (from) => (Array.isArray(from) ? from : []).map((f) => FROM[f] || f).join(' · ');

  /** One line for the top of the pane, from the numbers 0n3 counted. */
  function summaryText(server, local) {
    const s = (server && server.summary) || {};
    const bits = [];
    if (Number.isFinite(s.sessions)) bits.push(`${s.sessions} ${s.sessions === 1 ? 'session' : 'sessions'}`);
    if (s.active_now) bits.push(`${s.active_now} active now`);
    if (Number.isFinite(s.desks_online)) bits.push(`${s.desks_online} ${s.desks_online === 1 ? 'desk' : 'desks'} online`);
    if (local && local.busy) bits.push('this terminal is working');
    return bits.join(' · ');
  }

  /**
   * This computer's terminal, in words. Its last request is the person's own words on their own screen; still, anything
   * shaped like a key is masked before it is drawn (a screenshot of this pane should never carry a secret).
   */
  const SECRET = [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{6,}/g, /\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}/g, /\bwhsec_[A-Za-z0-9+/=_-]{6,}/g, /\bAIza[0-9A-Za-z_-]{16,}/g, /\b0n3?[a-z]?_[A-Za-z0-9_-]{6,}/g, /\bpit-[0-9a-f-]{12,}/gi, /\bgh[pousr]_[A-Za-z0-9]{16,}/g, /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, /\bBearer\s+\S+/gi, /[A-Za-z0-9+/_-]{32,}={0,2}/g];
  function mask(text, max) {
    let t = String(text == null ? '' : text);
    for (const re of SECRET) t = t.replace(re, '[hidden]');
    t = t.replace(/\b(password|passcode|secret|token|api[ _-]?key)(\s*[:=]\s*|\s+is\s+)\S+/gi, '$1$2[hidden]');
    t = t.replace(/\s+/g, ' ').trim();
    const n = max || 200; return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  }
  function localLines(l) {
    if (!l) return null;
    return {
      title: `This computer${l.machine ? ` · ${l.machine}` : ''}`,
      terminal: `${ENGINES[l.engine] || l.engine || 'Terminal'}${l.busy ? ' · working now' : ''} · folder ${baseName(l.folder) || '~'}`,
      last: l.lastRequest ? mask(l.lastRequest) : null,
      lastAt: l.lastAt || null,
      helper: l.helper && l.helper.background ? `Desk helper ${l.helper.background.version || ''} runs your jobs${l.helper.background.busy ? ' (working now)' : ''}`.replace(/\s+/g, ' ')
        : l.helper && l.helper.state === 'running' ? 'This app runs your jobs (no background helper)' : l.helper && l.helper.state ? `Jobs: ${l.helper.state}` : null,
    };
  }

  const api = { KIND_NAMES, kindName, ENGINES, agoText, whenText, splitOurs, ourLabel, groupSessions, keyState, authWord, titleOf, whereText, reportedText, mergeProjects, fromWords, summaryText, mask, localLines, baseName, nameKey };
  root.SESSV = api;
})(typeof window !== 'undefined' ? window : globalThis);
