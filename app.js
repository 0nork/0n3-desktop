// 0n3 desktop: the Terminal, the Commands shelf and the way back to Jobs. Talks to the main process only through
// window.on3term (preload.cjs). No network from this page (CSP connect-src 'none').
const T = window.on3term;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inl = (t) => t.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<code>$1</code>');
const home = (p, h) => String(p || '').replace(h || '', '~');
const MAC = navigator.platform.toLowerCase().includes('mac');
// THE FULL WINDOW (0.12.0): the same page, opened by main with ?view=full — a rail on the left, like 0n3.app
const FULL = new URLSearchParams(location.search).get('view') === 'full';
document.body.classList.toggle('full', FULL); document.body.classList.toggle('mac', MAC);
const F = window.on3full; const S = window.on3sessions; const SV = window.SESSV; const K = window.on3keep;
const el = (tag, cls, text) => { const d = document.createElement(tag); if (cls) d.className = cls; if (text != null) d.textContent = text; return d; };

// ── click-to-run commands. kind: 'ai' = said to the terminal in plain English, 'sh' = a command run as-is ─────────────────
const CMDS = [
  ['Your computer', [
    ['Launch Chrome', 'Opens Google Chrome', 'sh', MAC ? 'open -a "Google Chrome"' : 'start chrome'],
    ['Open this folder', 'In Finder / Explorer', 'sh', MAC ? 'open .' : 'start .'],
    ['What is in this folder', 'A quick look', 'ai', 'Look at this folder and tell me in a few lines what is in it and what it is for.'],
    ['Free up space', 'Shows the plan first', 'ai', 'Find the biggest files and folders in my home folder that are safe to clean up. Show me a list with sizes. Do NOT delete anything.'],
    ['Is my computer healthy?', 'Disk, memory, battery', 'ai', 'Check this computer: free disk space, memory pressure, battery health and anything unusual running. Short report.'],
  ]],
  // 'setup' = the app installs that AI if it is missing and signs it in. Nothing to type, no other window to use.
  ['Your AIs', [
    ['Set up Claude', 'Installs it and signs you in', 'setup', 'claude'],
    ['Set up ChatGPT', 'Installs Codex and signs you in', 'setup', 'codex'],
    ['Set up Gemini', 'Installs it and signs you in', 'setup', 'gemini'],
    ['Use the 0n3 Bot', 'Needs nothing installed', 'setup', 'bot'],
    ['Sign in to Claude with my account', 'Your Claude plan, in the browser', 'signin', 'claude'],
    ['Sign in to ChatGPT with my account', 'Your ChatGPT plan, in the browser', 'signin', 'codex'],
    ['Sign in to Gemini with my account', 'Your Google account, in the browser', 'signin', 'gemini'],
    ['Which AIs do I have?', 'On this computer', 'ais', ''],
  ]],
  ['Your business (0n3 apps)', [
    ['Today\'s briefing', 'Leads, payments, calendar', 'ai', 'Use 0n3 to give me a short briefing for today from my connected apps: new CRM leads, payments, calendar and anything that needs me. Most important first.'],
    ['Newest leads', 'From your CRM', 'ai', 'Use 0n3 to list my 10 newest CRM contacts with name, email, source and when they came in.'],
    ['Sales this week', 'From Stripe', 'ai', 'Use 0n3 to summarize my Stripe payments for the last 7 days: total, count, biggest and any failed.'],
    ['Draft follow-ups', 'Nothing gets sent', 'ai', 'Use 0n3 to find leads from the last 14 days with no reply and draft a short follow-up for each. Do NOT send anything.'],
    ['My apps', 'What is connected', 'ai', 'Use 0n3 to list which apps I have connected, then suggest 3 jobs you could run for me right now.'],
  ]],
  ['Websites & code', [
    ['Check my websites', 'Up? Fast? Broken?', 'ai', 'Check my websites (ask me which if you do not know): are they up, how fast do they load, any broken links or errors? Plain answer.'],
    ['Find what is broken', 'In this folder', 'ai', 'This folder is a project. Find what is broken (build errors, failing tests, obvious bugs) and tell me before changing anything.'],
    ['Git status', 'What changed here', 'sh', 'git status -sb && git log --oneline -5'],
  ]],
  ['0n3 helper', [
    ['Check everything', 'The helper doctor', 'sh', '0n3-desk doctor || ~/.0n/bin/0n3-desk doctor'],
    ['Pair Chrome', 'Show the pairing code', 'ai', 'Read ~/.0n/desk.json and tell me only the Chrome pairing code (browse.code) and the steps: click the 0n extension, Desk browsing, type the code, On.'],
  ]],
];
const MINE_KEY = '0n3.mycmds';
const mine = () => { try { return JSON.parse(localStorage.getItem(MINE_KEY) || '[]'); } catch { return []; } };

function renderCmds() {
  const groups = [...CMDS, ...(mine().length ? [['Yours', mine().map((m) => [m.name, m.kind === 'sh' ? m.text : 'Plain English', m.kind, m.text, true])]] : [])];
  $('cmds').innerHTML = groups.map(([g, list]) => `<div class="grp"><h3>${esc(g)}</h3><div class="grid">${list.map(([n, s, k, q, own]) => `<button class="cmd${own ? ' mine' : ''}" data-k="${k}" data-q="${esc(q)}" title="${esc(q)}"><b>${esc(n)}</b><small>${esc(s)}</small></button>`).join('')}</div></div>`).join('')
    + `<div class="grp"><h3>Add your own</h3><div class="add"><input id="cn" placeholder="Name, e.g. Morning check"><input id="cq" placeholder="What it should do, or $ a command" style="flex:3"><button id="ca">Add</button></div></div>`;
  document.querySelectorAll('.cmd').forEach((b) => (b.onclick = () => { show('term'); const k = b.dataset.k; if (k === 'setup') return pickEngine(b.dataset.q); if (k === 'signin') return T.signin(b.dataset.q).then((r) => r?.info && paintInfo(r.info)); if (k === 'ais') return whichAis(); run(k === 'sh' ? `$ ${b.dataset.q}` : b.dataset.q); }));
  $('ca').onclick = () => { const n = $('cn').value.trim(); const q = $('cq').value.trim(); if (!n || !q) return; const list = mine(); list.push({ name: n, kind: q.startsWith('$') ? 'sh' : 'ai', text: q.replace(/^\$\s*/, '') }); localStorage.setItem(MINE_KEY, JSON.stringify(list)); renderCmds(); renderQuick(); };
}
function renderQuick() {
  const all = CMDS.flatMap(([, l]) => l); const by = (n) => all.find((c) => c[0] === n);
  const q = [by('Launch Chrome'), by('Today\'s briefing'), by('My apps'), by('What is in this folder'), ...mine().slice(0, 2).map((m) => [m.name, '', m.kind, m.text])].filter(Boolean);
  $('quick').innerHTML = q.map(([n, , k, t]) => `<button data-k="${k}" data-q="${esc(t)}">${esc(n)}</button>`).join('');
  $('quick').querySelectorAll('button').forEach((b) => (b.onclick = () => run(b.dataset.k === 'sh' ? `$ ${b.dataset.q}` : b.dataset.q)));
}

// ── the transcript ────────────────────────────────────────────────────────────────────────────────────────────────────
const setups = {};
const log = $('log'); let card = null; let tx = null; let raw = ''; let out = null; let homeDir = ''; const steps = {}; const hist = []; let hi = -1;
const atBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
const down = (force) => { if (force || atBottom()) log.scrollTop = log.scrollHeight; };
const clearEmpty = () => { const e = $('empty'); if (e) e.remove(); };
function bubble(text, cls) { clearEmpty(); const d = document.createElement('div'); d.className = cls; d.textContent = text; log.appendChild(d); down(true); }
function newCard() { card = document.createElement('div'); card.className = 'ai'; log.appendChild(card); tx = null; raw = ''; out = null; return card; }
function ensureText() { if (!tx) { tx = document.createElement('div'); tx.className = 'tx'; card.appendChild(tx); raw = ''; } return tx; }
function busy(on) { $('stop').disabled = !on; $('dot').className = `dot ${on ? 'busy' : 'on'}`; }

// Until the kept transcript has been drawn (below), events that arrive are already inside it: they are not drawn twice.
let replayed = false;
T.onEvent((o) => { if (replayed) onEvent(o); if (['done', 'shelldone', 'reset'].includes(o?.t)) setTimeout(paintHist, 900); });
function onEvent(o) {
  const stick = atBottom();
  if (o.t === 'turn') { bubble(o.s, 'me'); newCard(); ensureText().innerHTML = '<span class="cursor"></span>'; busy(true); }
  else if (o.t === 'msg') { if (card && tx && raw) tx = null; }
  else if (o.t === 'text') { if (!card) newCard(); const t = ensureText(); raw += o.s; t.innerHTML = inl(esc(raw)) + '<span class="cursor"></span>'; }
  else if (o.t === 'step') { if (!card) newCard(); if (tx) { tx.innerHTML = inl(esc(raw)); tx = null; } const s = document.createElement('div'); s.className = 'step'; s.textContent = o.s; card.appendChild(s); steps[o.id] = s; }
  else if (o.t === 'result') { const s = steps[o.id]; if (s) { s.classList.add(o.error ? 'bad' : 'ok'); if (o.error && o.s) s.title = o.s; } }
  else if (o.t === 'done') { if (card) { if (tx) tx.innerHTML = inl(esc(raw)); card.querySelectorAll('.cursor').forEach((c) => c.remove()); const m = document.createElement('div'); m.className = 'meta'; m.textContent = `${o.stopped ? 'stopped' : 'done'} · ${(o.ms / 1000).toFixed(1)}s`; card.appendChild(m); if (o.error) { const e = document.createElement('div'); e.className = 'err'; e.textContent = o.error; card.appendChild(e); } } card = null; busy(false); }
  else if (o.t === 'shell') { bubble(`$ ${o.s}`, 'me cmd'); newCard(); out = document.createElement('pre'); out.className = 'out'; card.appendChild(out); busy(true); }
  else if (o.t === 'out' && o.k) { const u = setups[o.k]; if (u) { u.p.textContent += o.s; u.p.scrollTop = u.p.scrollHeight; } }
  else if (o.t === 'out') { if (!out) { newCard(); out = document.createElement('pre'); out.className = 'out'; card.appendChild(out); } out.textContent += o.s; out.scrollTop = out.scrollHeight; }
  else if (o.t === 'shelldone') { if (card) { const m = document.createElement('div'); m.className = 'meta'; m.textContent = `exit ${o.code} · ${(o.ms / 1000).toFixed(1)}s`; card.appendChild(m); if (out && !out.textContent) out.textContent = '(no output)'; } card = null; out = null; busy(false); }
  else if (o.t === 'error') { if (!card) newCard(); const e = document.createElement('div'); e.className = 'err'; e.textContent = o.s; card.appendChild(e); }
  else if (o.t === 'note') { clearEmpty(); const d = document.createElement('div'); d.className = o.bad ? 'err' : 'note'; d.textContent = o.s; log.appendChild(d); }
  else if (o.t === 'engine') { T.info().then(paintInfo); }
  else if (o.t === 'info') { paintInfo(o.info); }
  // An AI being set up by the app: its OWN card per AI (two can be in line), plain lines, a clear last line. An answer that
  // is still streaming keeps its card.
  else if (o.t === 'setup') { clearEmpty(); const c = document.createElement('div'); c.className = 'ai'; log.appendChild(c); const h = document.createElement('div'); h.className = 'step'; h.textContent = `${o.s}…`; c.appendChild(h); const p = document.createElement('pre'); p.className = 'out'; c.appendChild(p); setups[o.k] = { c, p }; if ($('stop').disabled) $('dot').className = 'dot busy'; }
  else if (o.t === 'setupdone') { const u = setups[o.k]; delete setups[o.k]; if (u) { u.c.querySelector('.step')?.classList.add(o.ok ? 'ok' : 'bad'); if (!u.p.textContent) u.p.remove(); const m = document.createElement('div'); m.className = o.ok ? 'tx' : 'err'; m.textContent = o.s; u.c.appendChild(m); } else bubble(o.s, o.ok ? 'ai' : 'err'); if ($('stop').disabled && !Object.keys(setups).length) $('dot').className = 'dot on'; }
  else if (o.t === 'ready') { $('st').textContent = `live · ${o.model || 'Claude'}${o.tools ? ` · ${o.tools} tools` : ''}${(o.mcp || []).some((m) => /^0n3:connected/.test(m)) ? ' · 0n3 connected' : ''}`; $('dot').className = 'dot on'; }
  else if (o.t === 'cwd') { $('cwd').textContent = home(o.cwd, homeDir); }
  else if (o.t === 'reset') { log.innerHTML = '<div class="empty" id="empty"><b>New conversation.</b><br>Ask anything.</div>'; card = null; busy(false); }
  else if (o.t === 'exit') { if (!$('stop').disabled) busy(false); }
  down(stick);
}

let sending = false;
function run(text) {
  text = String(text || '').trim(); if (!text || sending) return;
  sending = true; setTimeout(() => { sending = false; }, 600);
  hist.unshift(text); hi = -1; T.send(text);
}
// ── attachments: whatever was dropped rides along with the next message as real paths the AI can open ─────────────────
let atts = [];
const GLYPH = { folder: '▣', image: '◩', file: '▤' };
const sizeOf = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);
function renderAtts() {
  const box = $('atts'); box.classList.toggle('on', atts.length > 0);
  box.innerHTML = atts.map((a, i) => `<span class="att" title="${esc(a.path)}"><i>${GLYPH[a.kind] || GLYPH.file}</i><span>${esc(a.name)}</span>${a.size != null ? `<small>${sizeOf(a.size)}</small>` : '<small>folder</small>'}<button type="button" data-i="${i}" title="Remove">×</button></span>`).join('');
  box.querySelectorAll('button').forEach((b) => (b.onclick = () => { atts.splice(Number(b.dataset.i), 1); renderAtts(); $('in').focus(); }));
}
/** The message the AI gets: the kind and the full path of each thing, then what the person typed. */
function withAtts(text) {
  if (!atts.length) return text;
  const list = atts.map((a) => `- ${a.kind}: ${a.path}${a.kind === 'folder' ? '/' : ''}`).join('\n');
  return `Attached (dropped into the app; open them from these paths):\n${list}\n\n${text.trim() || 'Look at what I attached and tell me what it is.'}`;
}
$('f').onsubmit = (e) => {
  e.preventDefault(); const v = $('in').value; const shell = v.trim().startsWith('$');
  if (!v.trim() && !atts.length) return;
  if (sending) return; // run() would drop it: keep the text and the attachments for the next press
  $('in').value = ''; grow();
  if (shell || !atts.length) { run(v); return; }
  run(withAtts(v)); atts = []; renderAtts();
};

// ── the drop screen ───────────────────────────────────────────────────────────────────────────────────────────────────
const drop = $('drop'); const plus = $('plus'); let depth = 0; let raf = 0;
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
const showDrop = (on) => { drop.classList.remove('out'); drop.classList.toggle('on', on); if (!on) { depth = 0; plus.style.setProperty('--rx', '0deg'); plus.style.setProperty('--ry', '0deg'); } };
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth += 1; showDrop(true); });
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  if (!drop.classList.contains('on')) showDrop(true);
  const x = e.clientX; const y = e.clientY;
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; plus.style.setProperty('--ry', `${((x / innerWidth) - 0.5) * 32}deg`); plus.style.setProperty('--rx', `${(0.5 - (y / innerHeight)) * 22}deg`); });
});
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth || e.relatedTarget === null) showDrop(false); });
window.addEventListener('dragend', () => showDrop(false));
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return; e.preventDefault();
  const paths = Array.from(e.dataTransfer.files || []).map((f) => T.pathFor(f)).filter(Boolean);
  showDrop(false); drop.classList.add('out'); // dropped: clear the screen quickly, the slow fade is only for arriving
  if (!paths.length) { bubble('That could not be attached: it has no location on this computer (drag it from Finder or your desktop).', 'err'); return; }
  const got = await T.attach(paths);
  for (const a of got || []) if (!atts.some((x) => x.path === a.path)) atts.push(a);
  if ((got || []).length < paths.length) bubble(`${paths.length - (got || []).length} of ${paths.length} could not be read and were left out.`, 'err');
  show('term'); renderAtts(); $('in').focus();
});
const grow = () => { const t = $('in'); t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 180)}px`; };
$('in').addEventListener('input', grow);
$('in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('f').requestSubmit(); }
  else if (e.key === 'ArrowUp' && !$('in').value.includes('\n') && hist.length) { e.preventDefault(); hi = Math.min(hi + 1, hist.length - 1); $('in').value = hist[hi]; }
  else if (e.key === 'ArrowDown' && hi >= 0) { e.preventDefault(); hi -= 1; $('in').value = hi >= 0 ? hist[hi] : ''; }
  else if (e.key === 'c' && e.ctrlKey) T.stop();
});
$('stop').onclick = () => T.stop();
$('new').onclick = () => T.reset();

// ── HISTORY (0.11.0): past terminal conversations on the right (history.mjs keeps them in ~/.0n/desk/conversations) ──
const HP = $('hist'), HL = $('histlist'); let histSure = '';
function histGroup(ms) {
  const d = new Date(ms), n = new Date(); const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const k = (day(n) - day(d)) / 864e5;
  return k < 1 ? 'Today' : k < 2 ? 'Yesterday' : k < 7 ? 'Previous 7 days' : k < 30 ? 'Previous 30 days' : d.toLocaleString([], { month: 'long', year: 'numeric' });
}
const histWhen = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
async function paintHist() {
  if (!HP.classList.contains('open')) return;
  const r = await T.history().catch(() => null); if (!r) { HL.innerHTML = '<div class="none">History needs the newest 0n3. Restart the app.</div>'; return; }
  HL.innerHTML = ''; let g = '';
  if (!r.list.some((c) => c.id === r.current)) { const d = document.createElement('div'); d.className = 'hi on'; d.innerHTML = '<div class="o"><span class="t">This conversation</span><span class="s">kept after its first answer</span></div>'; HL.appendChild(d); }
  if (!r.list.length) { const d = document.createElement('div'); d.className = 'none'; d.textContent = 'Your conversations will be listed here.'; HL.appendChild(d); }
  for (const c of r.list) {
    const gg = histGroup(c.at); if (gg !== g) { g = gg; const h = document.createElement('div'); h.className = 'hg'; h.textContent = g; HL.appendChild(h); }
    const row = document.createElement('div'); row.className = `hi${c.id === r.current ? ' on' : ''}`;
    const o = document.createElement('button'); o.type = 'button'; o.className = 'o'; o.title = c.title;
    const t = document.createElement('span'); t.className = 't'; t.textContent = c.title;
    const sub = document.createElement('span'); sub.className = 's'; sub.textContent = `${histWhen(c.at)} · ${ENG[c.engine] || c.engine || ''}${c.turns ? ` · ${c.turns} ${c.turns === 1 ? 'message' : 'messages'}` : ''}`;
    o.append(t, sub); o.onclick = () => openConvo(c.id);
    const x = document.createElement('button'); x.type = 'button'; x.className = `d${histSure === c.id ? ' sure' : ''}`; x.textContent = histSure === c.id ? 'Delete' : '×'; x.title = 'Delete this conversation';
    x.onclick = async () => { if (histSure !== c.id) { histSure = c.id; return paintHist(); } histSure = ''; await T.forgetConvo(c.id); paintHist(); };
    row.append(o, x); HL.appendChild(row);
  }
}
const histTop = () => { HP.style.top = `${document.querySelector('#p-term .bar').offsetHeight}px`; }; // under the bar, however many lines it wraps to
window.addEventListener('resize', histTop);
function histOpen(on) { histTop(); HP.classList.toggle('open', on); $('p-term').classList.toggle('hist-on', on); if (!FULL) { try { localStorage.setItem('0n3.hist', on ? '1' : '0'); } catch (e) { /* */ } } histSure = ''; paintHist(); if (FULL && (cur === 'hist' || cur === 'term')) markNav(on ? 'hist' : 'term'); }
$('histbtn').onclick = () => histOpen(!HP.classList.contains('open'));
$('histx').onclick = () => histOpen(false);
$('full').onclick = () => F && F.open('full');
$('histnew').onclick = () => T.reset().then(() => setTimeout(paintHist, 200));
async function openConvo(id) {
  const r = await T.openConvo(id);
  if (!r?.ok) { onEvent({ t: 'note', s: r?.error || 'That conversation could not be opened.', bad: true }); return; }
  if (r.same) return;
  // draw the kept conversation exactly as it was, through the same code as a live one
  log.innerHTML = ''; card = null; tx = null; raw = ''; out = null; busy(false);
  replayed = false; try { for (const o of (await T.replay()) || []) onEvent(o); } finally { replayed = true; }
  if (!r.resumable) onEvent({ t: 'note', s: `${ENG[r.engine] || 'This AI'} keeps no session to pick up, so your next message starts it fresh (the conversation above stays here).` });
  down(true); const i = await T.info(); paintInfo(i); $('cwd').textContent = home(i.cwd, homeDir);
  if (window.innerWidth < 860) histOpen(false); else paintHist();
}
$('cwd').onclick = async () => { const i = await T.pickFolder(); if (i?.cwd) $('cwd').textContent = home(i.cwd, homeDir); };
$('hide').onclick = () => T.hide();
// the small bar: – shrinks the window to its top bar, the same button opens it again (main owns the size, see setMini there)
// The small bar belongs to the corner panel only: the full window never takes it (its rail and pages would all be hidden).
const showMini = (on) => { if (FULL) return; document.body.classList.toggle('mini', !!on); $('mini').textContent = on ? '▢' : '–'; $('mini').title = on ? 'Open the full window' : 'Shrink to a small bar'; };
$('mini').onclick = async () => { if (!FULL) showMini(await T.mini('toggle')); };
if (T.mini && !FULL) T.mini('get').then(showMini, () => {});

// ── tabs ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Panel: Terminal, Sessions, Commands, Jobs & phone (the panel loads 0n3.app/chat), Settings. Full window: the rail — Chat,
// Sessions, Projects, History, Commands, Settings, and two 0n3.app pages shown inside the window (Jobs & phone, Where we left off).
const TITLES = { term: 'Chat', sess: 'Sessions', proj: 'Projects', hist: 'History', cmds: 'Commands', set: 'Settings', jobs: 'Jobs & phone', leftoff: 'Where we left off' };
const WEB = { jobs: 'chat', leftoff: 'leftoff' };
let cur = 'term';
function markNav(p) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.p === (p === 'hist' ? 'term' : p)));
  document.querySelectorAll('.rail .r').forEach((b) => b.classList.toggle('on', b.dataset.r === p));
  $('ptitle').textContent = TITLES[p] || '';
}
function show(p) {
  if (!TITLES[p]) return;
  if (WEB[p] && !FULL) { if (p === 'jobs') T.openJobs(); else if (F) F.open('full'); return; }
  const pane = p === 'hist' ? 'term' : WEB[p] ? 'web' : p;
  cur = p; markNav(p);
  document.querySelectorAll('.pane').forEach((x) => x.classList.toggle('on', x.id === `p-${pane}`));
  if (WEB[p]) webShow(WEB[p]); else webHide();
  if (FULL && (p === 'hist' || p === 'term')) histOpen(p === 'hist');
  if (p === 'sess') loadSessions();
  if (p === 'proj') loadProjects();
  if (p === 'set') paintKeep();
  if (p === 'term' || p === 'hist') $('in').focus();
}
document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => show(t.dataset.p)));
document.querySelectorAll('.rail .r').forEach((b) => (b.onclick = () => show(b.dataset.r)));

// ── the 0n3.app pages inside the full window: main lays a view over this pane; the page says where the pane is ──────────
let webPage = null;
const webRect = () => { const r = $('p-web').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
function webShow(page) { webPage = page; if (F) F.web({ page, rect: webRect() }); }
function webHide() { if (webPage && F) F.web({ page: null }); webPage = null; }
if (FULL && window.ResizeObserver) new ResizeObserver(() => { if (webPage && F) F.web({ page: webPage, rect: webRect() }); }).observe($('p-web'));
if (FULL && F) {
  const fs = (st) => { if (st) $('rfs').textContent = st.screen ? 'Leave full screen' : 'Full screen'; };
  $('rfs').onclick = () => F.open('screen').then(fs); $('rsmall').onclick = () => F.open('small');
  F.onState(fs); F.open('state').then(fs, () => {});
}

// ── SESSIONS (0.12.0): every app and AI on the account — its project, last request and device — plus THIS computer ───────
// main reads 0n3.app/api/sessions with this computer's own key (the page never sees it); sessions-view.js turns it into words.
let sessData = null; let sessBusy = null; let projSel = null; const projPages = {};
const pill = (text, tone) => el('span', `pill${tone ? ` ${tone}` : ''}`, text);
function loadSessions() {
  if (!S || !SV) { $('sess').replaceChildren(el('div', 'note', 'Sessions need the newest 0n3. Restart the app.')); return Promise.resolve(); }
  if (sessBusy) return sessBusy;
  if (!sessData) { $('sess').replaceChildren(el('div', 'note', 'Reading your sessions from 0n3…')); if (FULL) $('proj').replaceChildren(el('div', 'note', 'Reading your projects from 0n3…')); }
  sessBusy = S.list().catch((e) => ({ ok: false, why: 'offline', error: e.message })).then((d) => { sessData = d || { ok: false, why: 'offline' }; sessBusy = null; paintSessions(); if (cur === 'proj') paintProjects(); });
  return sessBusy;
}
setInterval(() => { if ((cur === 'sess' || cur === 'proj') && !document.hidden) loadSessions(); }, 30000);
function errorCard(d) {
  const c = el('div', 'scard serr');
  const say = { signin: ['This computer is not signed in to 0n3.', 'Open Jobs & phone and sign in. Sessions shows here after that.'],
    denied: ['This computer\'s key cannot read sessions.', 'Sign this computer in again from Jobs & phone: a new key can.'],
    offline: ['0n3 could not be reached.', 'Check the internet connection, then press Refresh.'],
    server: [`0n3 answered ${d.status || 'with an error'}.`, 'Press Refresh in a moment.'] }[d.why] || ['Sessions could not be read.', 'Press Refresh.'];
  c.append(el('b', null, say[0]), el('div', 'l', say[1]));
  if (d.error) c.append(el('div', 'l s', `0n3 said: ${SV.mask(d.error, 240)}`));
  return c;
}
function sessCard(s, now) {
  const c = el('div', `scard${s.active_now ? ' live' : ''}`);
  const t = el('div', 't'); t.append(el('span', null, SV.titleOf(s)), pill(SV.kindName(s.kind)));
  const ks = SV.keyState(s); if (ks) t.append(pill(ks.text, ks.tone));
  if (s.active_now) t.append(pill('Active now', 'on'));
  c.append(t);
  const where = SV.whereText(s); if (where) c.append(el('div', 'l', where));
  if (s.project) c.append(el('div', 'l', `Project: ${s.project}`));
  const last = s.last_request || s.last_tool;
  c.append(el('div', 'l', `${last ? 'Last request' : 'Last seen'} ${SV.agoText(s.last_at, now)}${Number.isFinite(s.requests) && s.requests ? ` · ${s.requests} ${s.requests === 1 ? 'request' : 'requests'}` : ''}`));
  if (last) c.append(el('div', 'q', SV.mask(last, 200)));
  if (s.last_run) c.append(el('div', 'l', `Last job: ${s.last_run.state || '?'}${s.last_run.project ? ` · ${s.last_run.project}` : ''} · ${SV.agoText(s.last_run.at, now)}`));
  const rep = SV.reportedText(s); if (rep) c.append(el('div', 'l s', `Reports itself as: ${rep}`));
  const how = SV.authWord(s); if (how) c.append(el('div', 'l s', `Signed in with: ${how}`));
  return c;
}
function paintSessions() {
  const d = sessData || {}; const now = Date.now(); const kids = [];
  const head = el('div', 'shead'); const rb = el('button', 'btn', 'Refresh'); rb.type = 'button'; rb.onclick = () => { rb.disabled = true; loadSessions().finally(() => { rb.disabled = false; }); };
  head.append(el('h2', null, 'Sessions'), el('span', 'grow', d.ok ? SV.summaryText(d.server, d.local) : ''), rb); kids.push(head);
  kids.push(el('p', 'sintro', 'Every app and AI that used your 0n3 account: which project it was on, the last thing it asked and where it was. Read from 0n3.app; what an AI says about itself is marked as said, not checked.'));
  const L = SV.localLines(d.local);
  if (L) {
    const c = el('div', 'scard here'); const t = el('div', 't'); t.append(el('span', null, L.title), pill('This computer', 'on')); c.append(t);
    c.append(el('div', 'l', L.terminal));
    if (L.last) { c.append(el('div', 'l', `Last request${L.lastAt ? ` · ${SV.agoText(L.lastAt, now)}` : ''}`)); c.append(el('div', 'q', L.last)); }
    if (L.helper) c.append(el('div', 'l', L.helper));
    if (d.ok) for (const s of SV.splitOurs(d.server.sessions, d.me && d.me.tokenId).ours) c.append(el('div', 'l s', `On 0n3 as ${SV.ourLabel(s)}: ${s.last_request ? SV.mask(s.last_request, 80) : 'seen'} · ${SV.agoText(s.last_at, now)}${s.project ? ` · ${s.project}` : ''}`));
    kids.push(c);
  }
  if (!d.ok) { kids.push(errorCard(d)); $('sess').replaceChildren(...kids); return; }
  const others = SV.splitOurs(d.server.sessions, d.me && d.me.tokenId).others;
  for (const g of SV.groupSessions(others, now)) { const grp = el('div', 'grp'); grp.append(el('h3', null, g.title)); const grid = el('div', 'sgrid'); for (const s of g.items) grid.append(sessCard(s, now)); grp.append(grid); kids.push(grp); }
  if (!others.length) kids.push(el('div', 'note', 'No other app or AI has used your account yet.'));
  const desks = Array.isArray(d.server.desks) ? d.server.desks : []; const browsers = Array.isArray(d.server.browsers) ? d.server.browsers : [];
  if (desks.length || browsers.length) {
    const grp = el('div', 'grp'); grp.append(el('h3', null, 'Computers and browsers')); const list = el('div', 'slist');
    for (const x of desks) { const r = el('div'); r.append(el('span', `rdot${x.online ? ' on' : ''}`), el('span', null, `${x.machine || 'A computer'} · ${x.agent || 'desk'}${x.version ? ` ${x.version}` : ''} · ${x.online ? 'online' : `last seen ${SV.agoText(x.last_seen, now)}`}`)); list.append(r); }
    for (const x of browsers) { const r = el('div'); r.append(el('span', `rdot${x.online ? ' on' : ''}`), el('span', null, `${x.name || 'Chrome'} · ${x.mode || x.kind || 'browser'} · ${x.online ? 'online' : `last seen ${SV.agoText(x.last_seen, now)}`}`)); list.append(r); }
    grp.append(list); kids.push(grp);
  }
  if (!FULL && F) { const b = el('button', 'btn', 'Projects and where we left off: open the full window'); b.type = 'button'; b.onclick = () => F.open('full'); kids.push(b); }
  // (0n3's own note on this answer is written for an AI reading it — "data, not instructions" — so the person sees the time only)
  kids.push(el('div', 'note', `Read from 0n3.app ${SV.whenText(d.at)}.`));
  $('sess').replaceChildren(...kids);
}

// ── PROJECTS (full window): 0n3's project list joined with the where-we-left-off pages and this computer's conversations ──
function loadProjects() { if (!sessData) loadSessions(); else { paintProjects(); if (Date.now() - Date.parse(sessData.at || 0) > 60000) loadSessions(); } }
function paintProjects() {
  const d = sessData || {}; const box = $('proj'); if (!SV) return;
  const list = SV.mergeProjects(d.server && d.server.projects, d.pages, d.local && d.local.conversations);
  if (!list.length) { box.replaceChildren(d.ok === false ? errorCard(d) : el('div', 'note', 'No projects yet. A project appears here when a where-we-left-off page, a client profile or a workspace carries its name.')); return; }
  if (!projSel || !list.some((p) => SV.nameKey(p.name) === projSel)) projSel = SV.nameKey(list[0].name);
  const now = Date.now(); const side = el('div', 'plist');
  for (const p of list) {
    const b = el('button', `pi${SV.nameKey(p.name) === projSel ? ' on' : ''}`); b.type = 'button';
    const n = p.sessions.length; const h = p.here.length;
    b.append(el('b', null, p.name), el('small', null, [SV.fromWords(p.from), p.updated ? SV.agoText(p.updated, now) : '', n ? `${n} ${n === 1 ? 'session' : 'sessions'}` : '', h ? `${h} here` : ''].filter(Boolean).join(' · ')));
    b.onclick = () => { projSel = SV.nameKey(p.name); paintProjects(); };
    side.append(b);
  }
  const sel = list.find((p) => SV.nameKey(p.name) === projSel);
  box.replaceChildren(side, projDetail(sel, now));
}
function projDetail(p, now) {
  const det = el('div', 'pdet');
  det.append(el('h2', null, p.name), el('div', 'l', [SV.fromWords(p.from), p.updated ? `updated ${SV.whenText(p.updated)}` : ''].filter(Boolean).join(' · ')));
  const acts = el('div', 'acts');
  const ask = el('button', 'btn', 'Ask about it in the chat'); ask.type = 'button';
  ask.onclick = () => { show('term'); $('in').value = `Use 0n3 to read where we left off on "${p.name}", then tell me in a few lines where it stands and what is next.`; grow(); $('in').focus(); };
  const edit = el('button', 'btn', 'Open in 0n3'); edit.type = 'button'; edit.title = 'Where we left off, on 0n3.app, inside this window'; edit.onclick = () => show('leftoff');
  acts.append(ask, edit); det.append(acts);
  const grp = (title, ...nodes) => { const g = el('div', 'grp'); g.append(el('h3', null, title), ...nodes); det.append(g); };
  if (p.sessions.length) grp('Sessions on it', el('div', 'l', p.sessions.join(' · ')));
  if (p.here.length) {
    const l = el('div', 'slist');
    for (const c of p.here.slice(0, 8)) { const b = el('button', 'pi'); b.type = 'button'; b.append(el('b', null, c.title || 'A conversation'), el('small', null, SV.agoText(c.at, now))); b.onclick = () => openConvo(c.id).then(() => show('term')); l.append(b); }
    grp('Conversations on this computer', l);
  }
  const body = el('pre', 'pbody', p.page ? 'Reading the page…' : 'No where-we-left-off page for this project yet. Ask the chat to write one when you stop work on it.');
  grp(p.page && p.page.updated_by ? `Where we left off · by ${p.page.updated_by}` : 'Where we left off', body);
  if (p.page) {
    const key = SV.nameKey(p.name); const have = projPages[key];
    const fill = (r) => { body.textContent = r && r.ok ? (r.page.body || '(empty page)') : `The page could not be read: ${(r && r.error) || 'no answer'}`; };
    if (have && have.at === p.page.updated_at) fill(have.r);
    else S.page(p.name).then((r) => { projPages[key] = { at: p.page.updated_at, r }; fill(r); }, (e) => fill({ ok: false, error: e.message }));
  }
  return det;
}


// ── WHICH AI ANSWERS ──────────────────────────────────────────────────────────────────────────────────────────────────
// 0.8.0 (Mike 2026-11-25): every name is a button that WORKS. An AI that is not on this computer is installed and signed in
// by the app when its name is clicked; the 0n3 Bot needs nothing installed, so the terminal answers from the first minute.
const ENG = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', bot: '0n3 Bot' };
let lastInfo = null;
function statusLine(i) {
  if ((i.setting || []).length) return `Setting up ${i.setting.map((k) => ENG[k]).join(', ')}…`;
  if (!i.signedIn) return 'Sign in to 0n3: open Jobs & phone';
  if (i.engine === 'bot') return 'Ready · 0n3 Bot (click an AI above to work on this computer)';
  return i.installed?.[i.engine] ? `Ready · ${ENG[i.engine]}` : `${ENG[i.engine]}: click its name to set it up`;
}
function paintInfo(i) {
  if (!i) return; lastInfo = i;
  $('eng').innerHTML = Object.keys(ENG).map((k) => { const here = !!i.installed?.[k]; const busyNow = (i.setting || []).includes(k); return `<button data-e="${k}" class="${i.engine === k ? 'on' : ''} ${here ? '' : 'off'}" ${busyNow ? 'disabled' : ''} title="${k === 'bot' ? 'Answers from 0n3 with the AI you connected there. Needs nothing installed; cannot open files on this computer.' : here ? `Talk to ${ENG[k]}` : `Click to set ${ENG[k]} up on this computer: 0n3 installs it and signs you in`}">${busyNow ? `${ENG[k]}…` : ENG[k]}</button>`; }).join('');
  $('eng').querySelectorAll('button').forEach((b) => (b.onclick = () => pickEngine(b.dataset.e)));
  if ($('stop').disabled) { $('st').textContent = statusLine(i); $('dot').className = `dot ${(i.setting || []).length ? 'busy' : 'on'}`; }
}
async function pickEngine(k) {
  if (!ENG[k]) return;
  try { localStorage.setItem('0n3.engine', k); } catch (e) { /* */ }
  if (k === 'bot') { paintInfo(await T.setEngine('bot')); return; }
  // installed and signed in: this returns at once and switches. Otherwise it installs and signs in, shown as a card.
  const r = await T.setup(k);
  if (r?.info) paintInfo(r.info);
}
async function whichAis() {
  const i = await T.info(); paintInfo(i);
  bubble(['claude', 'codex', 'gemini'].map((k) => `${ENG[k]}: ${i.installed?.[k] ? 'on this computer' : 'not set up yet (click its name above)'}`).join('\n') + `\n0n3 Bot: always available${i.signedIn ? '' : ' once you sign in'}`, 'ai');
}
(async () => {
  // The conversation so far, kept by the app: the window may have been reloaded, or the app restarted with new code.
  try { for (const o of (await T.replay()) || []) onEvent(o); } catch (e) { /* an older main process: nothing kept */ }
  replayed = true; down(true);
  let i = await T.info(); homeDir = i.home || '';
  const savedEng = (() => { try { return localStorage.getItem('0n3.engine'); } catch (e) { return null; } })();
  if (savedEng && savedEng !== i.engine && i.installed?.[savedEng]) i = await T.setEngine(savedEng);
  paintInfo(i);
  $('cwd').textContent = home(i.cwd, homeDir);
  renderCmds(); renderQuick(); $('in').focus();
  try { if (!FULL && localStorage.getItem('0n3.hist') === '1') histOpen(true); } catch (e) { /* */ }
  if (FULL && A) A.updateState().then((st) => { $('rver').textContent = `0n3 ${(st && st.current) || ''}`; }).catch(() => {});
})();

// ── UPDATE NOW (0.7.0) ────────────────────────────────────────────────────────────────────────────────────────────────
// The button appears in the top bar when a newer version is out (checked at start and every six hours). Pressing it
// downloads the new version with a progress bar, swaps it in and restarts 0n3; nothing is asked of the person in between.
const A = window.on3app;
if (A) {
  let state = null;
  const paintBtn = () => { const b = $('upd'); if (!state || !state.available) { b.hidden = true; return; } b.hidden = false; b.innerHTML = `Update now<small>${esc(state.version)}</small>`; b.title = state.notes ? `${state.title}: ${state.notes}` : `Download ${state.version} and restart 0n3`; };
  const bar = (pct, text, bad) => { $('ufill').style.width = `${Math.max(3, Math.min(100, pct))}%`; const t = $('utext'); t.textContent = text; t.classList.toggle('uerr', !!bad); };
  const start = async () => {
    if (!$('stop').disabled && !window.confirm('Your AI is in the middle of something. Updating restarts 0n3 and stops it. Update anyway?')) return;
    $('utitle').textContent = `Updating 0n3 to ${state?.version || 'the new version'}`; $('urow').hidden = true; bar(0, 'Starting…'); $('updov').classList.add('on');
    const r = await A.updateInstall();
    if (r && !r.ok) { bar(0, r.error || 'The update did not go through.', true); $('urow').hidden = false; $('uretry').hidden = !!r.manual; }
  };
  A.onUpdate((o) => {
    if (o.t === 'state') { state = o; paintBtn(); }
    else if (o.t === 'progress') bar(o.pct, o.text);
    else if (o.t === 'error') { bar(0, o.text, true); $('urow').hidden = false; $('uretry').hidden = false; }
  });
  $('upd').onclick = start; $('uretry').onclick = start; $('uclose').onclick = () => $('updov').classList.remove('on');
  A.updateState().then((s) => { state = s; paintBtn(); }).catch(() => {});
}

// ── SETTINGS (0.9.0, Mike 2026-11-25): color theme, corner icon, updates ──────────────────────────────────────────────
// The themes and icons are looks.js's lists (the bubble paints from the same file). The choice is kept by the main process
// and sent to both windows, so the corner button changes the moment a card is clicked here.
const LK = window.LOOKS; const KL = window.on3look; let look = LK.read();
function markLook() {
  document.querySelectorAll('.th').forEach((b) => b.classList.toggle('on', b.dataset.theme === look.theme));
  document.querySelectorAll('.ic').forEach((b) => b.classList.toggle('on', b.dataset.icon === look.icon));
}
async function setLook(part) {
  look = LK.apply({ ...look, ...part }); markLook();
  if (KL) { const saved = await KL.set(look).catch(() => null); if (!saved) bubble('That choice could not be saved, so it will not be remembered after a restart.', 'err'); }
}
function sayVersion(s) {
  if (!s) return;
  $('ver').textContent = `0n3 ${s.current || ''}${s.live ? ` · live edit (${s.live})` : ''}`.trim();
  $('verNote').textContent = s.error ? `Could not check for a new version: ${s.error}` : s.available ? `Version ${s.version} is ready. Press Update now at the top.` : 'You have the newest version.';
}
function renderSet() {
  const th = Object.entries(LK.THEMES).map(([id, t]) => `<button class="th" data-theme="${id}" style="--c:${LK.hex(t.rgb)}"><i style="${LK.preview(id)}"></i><span>${esc(t.name)}</span></button>`).join('');
  const ic = Object.entries(LK.ICONS).map(([id, c]) => `<button class="ic" data-icon="${id}" title="Use ${esc(c.name)} as the corner button"><i>${LK.icon(id) || '<img src="assets/bubble.png" alt="">'}</i>${esc(c.name)}</button>`).join('');
  $('set').innerHTML = `<div class="grp"><h3>Color theme</h3><p>The colors of this window and of the corner button.</p><div class="themes">${th}</div></div>`
    + `<div class="grp"><h3>Corner icon</h3><p>The round button that stays on top of your screen.</p><div class="icons">${ic}</div></div>`
    + `<div class="grp"><h3>Keep 0n3 handy</h3><p>Where 0n3 lives on this computer. 0n3 asked once when it was new; change any answer here.</p><div id="keep" class="keeps"></div></div>`
    + `<div class="grp"><h3>This app</h3><div class="row"><div class="grow"><b id="ver">0n3</b><small id="verNote">&nbsp;</small></div><button class="btn" id="chk" type="button">Check for updates</button></div></div>`;
  $('set').querySelectorAll('.th').forEach((b) => (b.onclick = () => setLook({ theme: b.dataset.theme })));
  $('set').querySelectorAll('.ic').forEach((b) => (b.onclick = () => setLook({ icon: b.dataset.icon })));
  $('chk').onclick = async () => { if (!A) return; const b = $('chk'); b.disabled = true; $('verNote').textContent = 'Checking…'; try { sayVersion(await A.updateCheck()); } catch (e) { $('verNote').textContent = `Could not check for a new version: ${e.message}`; } b.disabled = false; };
  markLook();
  if (A) A.updateState().then(sayVersion).catch(() => {});
  paintKeep();
}

// ── KEEP 0n3 HANDY (0.12.0, keep.mjs in main): each answer from the first-run questions, and what is true now ────────────
let keepBusyUi = false;
async function paintKeep() {
  const box = $('keep'); if (!box) return;
  if (!K) { box.replaceChildren(el('div', 'note', 'Needs the newest 0n3. Restart the app.')); return; }
  const v = await K.state().catch(() => null); if (!v) return;
  const ans = (id) => (v.answers && v.answers[id] && v.answers[id].answer) || null;
  const row = (title, text, buttons) => {
    const r = el('div', 'row'); const g = el('div', 'grow'); g.append(el('b', null, title), el('small', null, text)); r.append(g);
    for (const [label, fn] of buttons) {
      const b = el('button', 'btn', label); b.type = 'button';
      b.onclick = async () => { if (keepBusyUi) return; keepBusyUi = true; b.disabled = true; try { await fn(); } catch (e) { /* main logs it */ } keepBusyUi = false; paintKeep(); };
      r.append(b);
    }
    return r;
  };
  const rows = [];
  // "on" only when it really is: while macOS waits for the person's OK in Login Items it says so and offers Turn on again
  const loginOn = !!(v.login.on && !v.login.waiting);
  const login = row('Open at login', v.login.text, [[loginOn ? 'Turn off' : 'Turn on', () => K.set('login', loginOn ? 'no' : 'yes')]]);
  if (v.platform === 'darwin') {
    rows.push(row('Applications folder', v.inApplications ? '0n3 is in your Applications folder.' : v.packaged ? '0n3 is running from where it was downloaded. In Applications it stays on this Mac, opens from Launchpad and can update itself. Moving restarts 0n3 once.' : 'Running from its source folder: nothing to move.', v.inApplications || !v.packaged ? [] : [['Move to Applications', () => K.set('move', 'yes')]]));
    rows.push(login);
    const dockYes = ans('dock') === 'yes';
    const trade = v.dock && v.dock.tradeoff ? ` ${v.dock.tradeoff}` : '';
    rows.push(row('Dock', dockYes ? `0n3 is in your Dock. ${v.dock.how}${trade}` : v.dock && v.dock.shown ? `In the Dock while the full window is open. Choose Show in the Dock to keep it there.${trade}` : `Not in the Dock: 0n3 lives in the corner button and the menu bar.${trade}`, [[dockYes ? 'Take it out of the Dock' : 'Show in the Dock', () => K.set('dock', dockYes ? 'no' : 'yes')]]));
  } else if (v.platform === 'win32') {
    rows.push(login);
    const has = !!(v.shortcut && v.shortcut.exists);
    rows.push(row('Desktop shortcut', has ? 'A 0n3 shortcut is on your desktop.' : 'No desktop shortcut. 0n3 is in the Start menu either way.', [[has ? 'Remove the shortcut' : 'Add the shortcut', () => K.set('shortcut', has ? 'no' : 'yes')]]));
    rows.push(row('Taskbar', v.taskbar, []));
  } else rows.push(el('div', 'note', 'Nothing to set on this computer.'));
  const said = Object.entries(v.questions || {}).map(([id, q]) => { const a = v.answers && v.answers[id]; return a ? `${q} ${a.answer === 'yes' ? 'Yes' : a.answer === 'no' ? 'No' : 'Shown'}${a.how === 'already' ? ' (already so)' : a.how === 'settings' ? ' (changed here)' : ''}` : null; }).filter(Boolean);
  const foot = el('div', 'row'); const fg = el('div', 'grow'); fg.append(el('b', null, 'Your answers'), el('small', null, said.length ? said.join(' · ') : 'Not asked yet. 0n3 asks once, one question at a time, when nothing is running.'));
  const again = el('button', 'btn', 'Ask me these questions again'); again.type = 'button'; again.onclick = async () => { again.disabled = true; await K.set('again', 'yes').catch(() => null); paintKeep(); };
  foot.append(fg, again); rows.push(foot);
  box.replaceChildren(...rows);
}
renderSet();
if (KL) {
  KL.on((l) => { look = LK.apply(l); markLook(); });
  KL.get().then((l) => { if (l) { look = LK.apply(l); markLook(); } }).catch(() => {});
}
