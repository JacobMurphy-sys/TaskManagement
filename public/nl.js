'use strict';
// ✨ The new layout. Chosen per person (Settings › Appearance › Layout, within the site's rule), kept with the account like the
// theme (or in this browser without accounts). With it off, nothing here draws or listens: the site is
// as it was. With it on, <body> has the class "nl", the top bar gives way to a sidebar on the left,
// Ctrl K opens a palette for searching and jumping, and a "?" in the corner shows the guide for the page.
// The pages themselves are drawn by their own code, unchanged. Loaded after app.js.

const nlPrefs = () => (ACCT.account ? ACCT.account.ui || {} : store.get('nlUi', {}));
const nlOn = () => document.body.classList.contains('nl');
// 🖥 which layout: the site's rule (Settings › Appearance › For everyone, an admin's), then the person's own choice
const NL_POLICY = { choose: 'Each chooses (starts on Current)', choose_new: 'Each chooses (starts on New)', current: 'Everyone on Current', new: 'Everyone on New' };
const nlPolicy = () => { const v = (typeof state !== 'undefined' && state.settings?.ui_layout) || store.get('nlPolicy', 'choose'); return NL_POLICY[v] ? v : 'choose'; };
const nlChoosable = () => !['current', 'new'].includes(nlPolicy());
const nlWanted = () => { const pol = nlPolicy(); if (pol === 'new') return true; if (pol === 'current') return false; const own = nlPrefs().trial; return typeof own === 'boolean' ? own : pol === 'choose_new'; };
const nlIsAdmin = () => typeof acctAdmin !== 'function' || acctAdmin(); // the setup right (Settings is theirs), or no accounts
// the Layout row, in Settings › Appearance (either layout): Current / New for this person, and the rule for everyone (admins)
function nlLayoutHtml() {
  const on = nlOn(); const pol = nlPolicy();
  return `<div class="nl-layout" id="nl-layout"><span class="nl-layout-l">Layout</span>
    ${nlChoosable() ? `<div class="seg nl-layout-seg" role="radiogroup" aria-label="Layout"><button type="button" role="radio" data-nl-layout="0" class="${on ? '' : 'on'}" aria-checked="${!on}">Current</button><button type="button" role="radio" data-nl-layout="1" class="${on ? 'on' : ''}" aria-checked="${on}">New</button></div>
      <p class="small muted">Just for you, kept with your account. The new one has a sidebar, Ctrl K to search or jump to anything, and a guide on every page. Change back any time.</p>`
    : `<p class="small">${pol === 'new' ? 'Everyone is on the <b>new</b> layout' : 'Everyone is on the <b>current</b> layout'} <span class="muted">(set for everyone by an admin)</span>.</p>`}
    ${nlIsAdmin() ? `<label class="f nl-layout-pol">For everyone <span class="small muted">(admins)</span><select id="nl-layout-policy">${Object.entries(NL_POLICY).map(([k, l]) => `<option value="${k}" ${k === pol ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>` : ''}</div>`;
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-nl-layout]'); if (!b || !nlChoosable()) return; const on = b.dataset.nlLayout === '1'; if (on !== nlOn()) nlSet(on); });
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'nl-layout-policy') return;
  try {
    const s = await api.patch('/settings', { ui_layout: e.target.value }); if (typeof state !== 'undefined') state.settings = s; store.set('nlPolicy', s.ui_layout);
    toast(NL_POLICY[s.ui_layout]); nlApply(nlWanted()); route();
  } catch (err) { toast(err.message, 'error'); }
});
async function nlSave(patch) {
  const ui = { ...nlPrefs(), ...patch };
  store.set('nlLast', ui); // drawn this way straight away next time, before the account is known
  if (ACCT.account) {
    try { const a = await api.patch('/auth/prefs', { ui }); ACCT.account.ui = a.ui; } catch (err) { toast(err.message, 'error'); ACCT.account.ui = ui; }
  } else store.set('nlUi', ui);
}

// ---- small line icons (no emoji in the new shell) -----------------------------------------------
const NL_ICO = {
  dashboard: 'M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10',
  mine: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 4-6 8-6s7 2 8 6',
  tasks: 'M4 6l2 2 4-4M4 13l2 2 4-4M13 7h8M13 14h8M4 20h17',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  kanban: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v7h-4z',
  notebook: 'M6 3h12v18H6zM9 3v18M12 8h4M12 12h4',
  ideas: 'M9 18h6M10 21h4M12 3a6 6 0 00-3 11v2h6v-2a6 6 0 00-3-11z',
  capex: 'M4 7h16v12H4zM4 11h16M8 15h3',
  planning: 'M3 20V10l5 3V10l5 3V6h8v14zM15 10h2M15 14h2',
  cpm: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  forecast: 'M4 18l5-6 4 3 7-9M15 6h5v5',
  maintenance: 'M14 6a4 4 0 00-5 5l-6 6 3 3 6-6a4 4 0 005-5l-3 3-3-3z',
  sim: 'M4 10v4h3l6 4V6L7 10zM17 9a4 4 0 010 6',
  kpi: 'M4 20h16M7 17V11M12 17V6M17 17v-4',
  library: 'M5 4h4v16H5zM10 4h4v16h-4zM15 5l4 1-3 15-4-1z',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l5 5',
  note: 'M5 4h10l4 4v12H5zM14 4v5h5M8 13h8M8 17h5',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 20a2 2 0 004 0',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  chat: 'M4 5h16v11H9l-5 4z',
  warn: 'M12 4l9 16H3zM12 10v4M12 17v1',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 4-6 8-6s7 2 8 6',
  go: 'M5 12h14M13 6l6 6-6 6',
  prev: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6',
  railIn: 'M4 4v16M15 7l-5 5 5 5M10 12h10',
  railOut: 'M4 4v16M14 7l5 5-5 5M19 12H9',
  act: 'M13 3L5 14h6l-1 7 8-11h-6z',
  doc: 'M6 3h9l4 4v14H6zM14 3v5h5',
  box: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10',
  team: 'M9 11a3 3 0 100-6 3 3 0 000 6zM17 11a3 3 0 100-6M3 20c.7-3 3-5 6-5s5.3 2 6 5M15 15c3 0 5 2 6 5',
};
const nlIco = (k) => `<svg class="nl-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${NL_ICO[k] || NL_ICO.doc}"/></svg>`;

// ---- the sidebar --------------------------------------------------------------------------------
// The pages come from the top bar's own links, so module rights, pages someone took off the top bar,
// My work (accounts) and a shared planner's link all carry over. Calendar keeps its own place; People
// (as Team) is reached from Tasks and the palette.
const NL_GROUPS = [
  ['My work', ['dashboard', 'mine', 'tasks', 'calendar', 'kanban', 'notebook', 'ideas', 'capex']],
  ['Operations', ['planning', 'cpm', 'forecast', 'maintenance', 'sim', 'kpi']],
];
// a group's pages in the person's own order (Settings › Sidebar pages); none set: the sidebar's own order
function nlGroupOrder(keys) {
  if (typeof navSaved !== 'function' || !navSaved()) return [...keys];
  const order = navArranged(); const at = (k) => { const i = order.indexOf(k); return i < 0 ? 999 : i; };
  return [...keys].sort((a, b) => at(a) - at(b));
}
// an order to save with one sidebar page moved: the sidebar's pages take the places they have in the saved order
// (the top bar's), in the order the sidebar now shows them; the other pages keep theirs
function nlGroupMove(k, to, after) {
  const side = NL_GROUPS.map(([, keys]) => { const ks = nlGroupOrder(keys); if (!ks.includes(k) || !ks.includes(to)) return ks;
    const out = ks.filter((x) => x !== k); out.splice(out.indexOf(to) + (after ? 1 : 0), 0, k); return out; }).flat();
  const order = navArranged(); const slots = order.map((x, i) => (side.includes(x) ? i : -1)).filter((i) => i >= 0);
  const next = [...order]; slots.forEach((at, j) => { next[at] = side[j]; });
  return next;
}
const nlTop = (k) => document.querySelector(`#topnav a[data-nav="${k}"]`);
const nlTopShown = (k) => { const a = nlTop(k); return !!a && !a.hidden && !a.classList.contains('nav-off'); };
const nlLabel = (k) => ({ dashboard: 'Home', kanban: 'Projects', planning: 'Production', cpm: 'Capacity', kpi: 'Reporting', mine: 'My work' }[k] || (nlTop(k) ? ($('.lbl', nlTop(k))?.textContent || navLabel(nlTop(k))).trim() : k));

// ---- collapsed to its icons (button or [), kept in this browser; a hover or the keyboard opens it over the
// page for a moment without moving the page
const nlRailOn = () => !!store.get('nlRail', false);
// the collapse button's icon and words (nothing else in the sidebar is redrawn, so nothing moves)
const nlRailBtn = (rail) => nlIco(rail ? 'next' : 'prev');
function nlRail(on) {
  store.set('nlRail', !!on);
  document.body.classList.toggle('nl-rail', !!on);
  const side = $('#nl-side'); side?.classList.remove('nl-peek');
  const b = $('.nl-rail-btn', side || document);
  if (b) { b.innerHTML = nlRailBtn(!!on); b.setAttribute('aria-pressed', String(!!on)); b.title = on ? 'Keep the sidebar open ( [ )' : 'Collapse the sidebar to its icons ( [ )'; b.setAttribute('aria-label', `${on ? 'Keep the sidebar open' : 'Collapse the sidebar'} ( [ )`); }
}
let nlPeekT = null;
function nlPeek(open) {
  clearTimeout(nlPeekT); const side = $('#nl-side'); if (!side) return;
  if (!document.body.classList.contains('nl-rail')) { side.classList.remove('nl-peek'); return; }
  if (open) nlPeekT = setTimeout(() => side.classList.add('nl-peek'), 180);
  else if (!side.querySelector('.top-menu-panel:not([hidden])')) nlPeekT = setTimeout(() => side.classList.remove('nl-peek'), 220); // stays while one of its menus is open
}

// the existing top bar controls that move into the sidebar while it's on (and back after): their own
// code keeps running them, so every function they had stays
const NL_MOVE = ['#notices', '#bell', '#mail', '#menu-btn'];
const nlHomes = new Map();

function nlSideHtml() {
  const rail = nlRailOn();
  return `<div class="nl-top"><a class="nl-brand" href="#/dashboard" title="Home"><img src="favicon.svg" alt="" class="nl-logo"><span class="brand-name">${brandName()}</span></a></div>
    <button type="button" class="nl-rail-btn" data-nl="rail" aria-keyshortcuts="[" aria-pressed="${rail}" aria-label="${rail ? 'Keep the sidebar open' : 'Collapse the sidebar'} ( [ )" title="${rail ? 'Keep the sidebar open' : 'Collapse the sidebar to its icons'} ( [ )">${nlRailBtn(rail)}</button>
    <button type="button" class="nl-search" data-nl="palette" aria-keyshortcuts="Control+K" title="Search or jump to (Ctrl K)">${nlIco('search')}<span>Search or jump to…</span><kbd>Ctrl K</kbd></button>
    <nav class="nl-nav" aria-label="Pages">${NL_GROUPS.map(([g, keys]) => {
      const shown = nlGroupOrder(keys).filter(nlTopShown);
      return shown.length ? `<div class="nl-group">${esc(g)}</div>${shown.map((k) => { const a = nlTop(k);
        return `<a href="${esc(a.getAttribute('href'))}"${a.target ? ` target="${esc(a.target)}" rel="noopener"` : ''} data-nl-nav="${k}" title="${esc(nlLabel(k))}">${nlIco(k)}<span class="nl-lbl">${esc(nlLabel(k))}</span><span class="nl-count" hidden></span></a>`; }).join('')}` : '';
    }).join('')}</nav>
    <div class="nl-bottom">
      <div class="nl-slot" data-slot="#notices"></div>
      <div class="nl-slot" data-slot="#bell"></div>
      <div class="nl-slot" data-slot="#mail"></div>
      <button type="button" class="nl-row" data-action="quick-note" aria-keyshortcuts="N" title="Quick note (N)">${nlIco('note')}<span class="nl-lbl">Quick note</span><kbd>N</kbd></button>
      <div class="nl-slot nl-user" data-slot="#menu-btn"></div>
    </div>`;
}
function nlBuild() {
  let side = $('#nl-side');
  if (!side) {
    side = document.createElement('aside'); side.id = 'nl-side'; side.setAttribute('aria-label', 'SITHUB'); document.body.prepend(side);
    side.addEventListener('mouseenter', () => nlPeek(true)); side.addEventListener('mouseleave', () => nlPeek(false));
    side.addEventListener('focusin', () => { clearTimeout(nlPeekT); if (document.body.classList.contains('nl-rail')) side.classList.add('nl-peek'); });
    side.addEventListener('focusout', (e) => { if (!side.contains(e.relatedTarget)) nlPeek(false); });
  }
  // the moved controls back home first, so a redraw doesn't lose them
  nlPutBack();
  const top = $('.nl-nav', side)?.scrollTop || 0;
  side.innerHTML = nlSideHtml();
  const nav = $('.nl-nav', side);
  if (nav) { nav.scrollTop = top; nav.addEventListener('scroll', () => nlNavEdges(nav), { passive: true }); }
  for (const sel of NL_MOVE) {
    const el = $(sel); const slot = $(`[data-slot="${sel}"]`, side); if (!el || !slot) continue;
    const holder = sel === '#menu-btn' ? el.closest('.top-menu') : el;
    const mark = document.createComment(`nl:${sel}`); holder.before(mark); nlHomes.set(sel, { mark, holder });
    slot.append(holder);
  }
  // their own code redraws them now and then (counts): the label goes back on
  if (window.MutationObserver) { nlBuild.mo?.disconnect(); nlBuild.mo = new MutationObserver(() => nlLabels()); nlBuild.mo.observe($('.nl-bottom', side), { childList: true, subtree: true }); }
  nlSync();
}
// the bell, messages, notices and ⋯ get an icon and a label in the sidebar (again if their own code redrew them)
function nlLabels() {
  const add = (sel, ico, label, badge = '') => { const el = $(sel); if (el && !$('.nl-lbl', el)) el.insertAdjacentHTML('afterbegin', `${badge || nlIco(ico)}<span class="nl-lbl">${esc(label)}</span>`); };
  add('#bell', 'bell', 'Notifications'); add('#mail-btn', 'mail', 'Messages'); add('#notices-btn', 'warn', 'Notices');
  // the account: a badge with the username's initials (jacob.murphy: JM) in the person's own colour, so it isn't
  // the same picture as My work; with accounts off, the icon
  // (a username in one part, sam, with a name in two, Sam Patel: the name's, SP)
  const parts = (s) => String(s || '').split(/[\s._@-]+/).filter(Boolean).length;
  const u = ACCT.account?.username; const pn = ACCT.account?.person;
  const ini = nlInitials(u && (parts(u) > 1 || parts(pn) < 2) ? u : pn || u);
  add('#menu-btn', 'user', ACCT.account?.person || 'Settings and more',
    ini ? `<span class="nl-ico nl-avatar" aria-hidden="true" style="--av:${esc(typeof personColour === 'function' ? personColour(ACCT.account.person || ACCT.account.username) : 'var(--accent)')}">${esc(ini)}</span>` : '');
}
// two letters for a name: the first of each of its first two parts (jacob.murphy, Jacob Murphy: JM), or the first
// two of a name in one part (sam: SA)
function nlInitials(name) {
  const parts = String(name || '').split(/[\s._@-]+/).filter((p) => /\p{L}|\d/u.test(p));
  if (!parts.length) return '';
  const first = (p) => [...p].find((ch) => /\p{L}|\d/u.test(ch)) || '';
  return (parts.length > 1 ? first(parts[0]) + first(parts[1]) : [...parts[0]].filter((ch) => /\p{L}|\d/u.test(ch)).slice(0, 2).join('')).toUpperCase();
}
function nlPutBack() {
  nlBuild.mo?.disconnect();
  for (const [, { mark, holder }] of nlHomes) { if (mark.parentNode) { mark.before(holder); mark.remove(); } }
  nlHomes.clear();
  $$('#bell .nl-lbl, #bell .nl-ico, #mail-btn .nl-lbl, #mail-btn .nl-ico, #notices-btn .nl-lbl, #notices-btn .nl-ico, #menu-btn .nl-lbl, #menu-btn .nl-ico').forEach((el) => el.remove());
}
// where you are, and the counts the app already has (tasks overdue: the same list the bell reads)
function nlSync() {
  const side = $('#nl-side'); if (!side) return;
  nlLabels();
  const cur0 = $('#topnav a.active')?.dataset.nav || state.view; const cur = cur0 === 'team' ? 'tasks' : cur0; // Team is reached from Tasks
  $$('[data-nl-nav]', side).forEach((a) => { const on = a.dataset.nlNav === cur; a.classList.toggle('on', on); if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  nlNavReveal();
  const over = (typeof lastAlerts !== 'undefined' && lastAlerts?.due_tasks || []).filter((t) => !t.project_id && dayDiff(t.due_at) < 0).length; // Tasks holds the standalone tasks
  const c = $('[data-nl-nav="tasks"] .nl-count', side); if (c) { c.hidden = !over; c.textContent = over; c.title = `${over} standalone task${over === 1 ? '' : 's'} overdue`; }
}

// ---- the page list scrolls on its own when there are more pages than room (the top and the bottom stay put):
// the page you're on is kept in view, and a fade at an edge says there's more that way
function nlNavReveal() {
  const nav = $('#nl-side .nl-nav'); if (!nav) return;
  const on = $('a.on', nav);
  if (on) {
    const n = nav.getBoundingClientRect(); const r = on.getBoundingClientRect(); const pad = 28; // clear of the fade
    if (r.top < n.top + pad) nav.scrollTop -= n.top + pad - r.top;
    else if (r.bottom > n.bottom - pad) nav.scrollTop += r.bottom - (n.bottom - pad);
  }
  nlNavEdges(nav);
}
function nlNavEdges(nav) {
  const more = nav.scrollHeight > nav.clientHeight + 1;
  nav.classList.toggle('nl-more-up', more && nav.scrollTop > 1);
  nav.classList.toggle('nl-more-down', more && nav.scrollTop + nav.clientHeight < nav.scrollHeight - 1);
}
window.addEventListener('resize', () => { const nav = $('#nl-side .nl-nav'); if (nav) nlNavEdges(nav); });

// ---- Mine / Everyone, taken out: someone who had Mine on gets the pages' person filters cleared once, since the
// new layout's Home has no drop-down of its own to clear them with
async function nlScopeGone() {
  if (nlPrefs().scope !== 'mine') return;
  for (const k of ['homePerson', 'boardPerson', 'tasksPerson', 'cxWho']) store.set(k, '');
  try { await nlSave({ scope: null }); } catch { /* tried again next time */ }
}

// ---- the palette (Ctrl K, and / while the trial is on) -------------------------------------------
// Go to: every page and view as "Module › View". Records from the same search as today (/api/search).
// Actions. Guides (the Library). Work orders and cards: a number or a scan jumps straight there.
function nlGoTo() {
  const out = [];
  const page = (k, label, run) => { if (nlTopShown(k) || (nlTop(k) && !nlTop(k).hidden)) out.push({ label, run, ico: k }); };
  const view = (hash, prep) => () => { prep?.(); if (location.hash === hash) route(); else location.hash = hash; };
  for (const [, keys] of NL_GROUPS) for (const k of keys) page(k, nlLabel(k), view(nlTop(k)?.getAttribute('href') || `#/${k}`));
  page('tasks', 'Tasks › My tasks', view('#/tasks', () => store.set('nlTaskView', 'mine')));
  page('tasks', 'Tasks › My lists', view('#/tasks', () => store.set('nlTaskView', 'lists')));
  if (nlTop('team') && !nlTop('team').hidden) out.push({ label: 'Tasks › Team', sub: "what each person still has open", run: view('#/team'), ico: 'team' });
  const pl = (k, l) => page('planning', `Production › ${l}`, view('#/planning', () => store.set('planHalf', k)));
  pl('perso', 'Perso'); pl('otto', 'Matching'); pl('disp', 'Dispatch'); pl('insights', 'Insights');
  for (const [k, l] of [['learn', 'Learned'], ['dplus', 'D+ due out'], ['timing', 'Timing'], ['optimise', 'Optimisation']]) page('planning', `Production › Insights › ${l}`, view('#/planning', () => { store.set('planHalf', 'insights'); store.set('planInsight', k); }));
  if (typeof CPM_TABS !== 'undefined') for (const [k, l] of CPM_TABS) if (k !== 'config') page('cpm', `Capacity › ${l}`, view('#/cpm', () => store.set('cpmTab', k)));
  if (typeof KPI_TABS !== 'undefined') for (const [k, l, , hash] of KPI_TABS) if (k !== 'sources' && kpiTabOk(k)) page('kpi', `Reporting › ${l}`, view(hash));
  if (nlTop('library') && !nlTop('library').hidden) out.push({ label: 'Library', run: view('#/library'), ico: 'library' });
  out.push({ label: 'New layout › Page pieces (preview)', sub: 'the trial\'s building blocks, made-up figures', run: view('#/nl-kit'), ico: 'doc' });
  for (const a of $$('#top-menu a[data-nav]')) if (!a.hidden && !a.closest('#top-menu-hidden')) out.push({ label: a.textContent.trim(), run: view(a.getAttribute('href')), ico: 'go' });
  return out;
}
function nlActions() {
  const run = (name) => () => { const b = document.createElement('button'); b.dataset.action = name; runAction(b); };
  const out = [
    { label: 'Quick note', sub: 'N', run: run('quick-note') },
    { label: 'New task', run: () => { store.set('tasksScope', 'standalone'); const go = () => setTimeout(() => $('#add-task-input')?.focus(), 250); if (location.hash === '#/tasks') { route().then(go); } else { location.hash = '#/tasks'; go(); } } },
  ];
  if (projOk()) out.push({ label: 'New project', run: run('new-project') });
  if (modOk('planning')) { const i = PLACES.findIndex((p) => /^Generate plan/.test(p.label)); if (i >= 0) out.push({ label: 'Generate plan', sub: 'Production', run: () => goPlace(i) }); }
  if (typeof kpiTabOk === 'function' && kpiTabOk('a3')) out.push({ label: 'Prepare this week', sub: 'Reporting', run: () => { location.hash = '#/kpi/prepare'; } });
  out.push({ label: 'Report a bug or ask for something', run: run('ticket') });
  out.push({ label: "What's new", run: run('whats-new') });
  out.push({ label: 'Dark mode on or off', run: run('toggle-theme') });
  if (nlChoosable()) out.push({ label: 'Back to the current layout', sub: 'Settings › Appearance › Layout', run: () => nlSet(false) });
  return out;
}
let nlPal = null; let nlPalSeq = 0; let nlPalItems = []; let nlPalAt = 0; let nlPalTimer = null; let nlPalFrom = null;
function nlPaletteOpen(q = '') {
  if (!nlOn()) return;
  if (nlPal) { $('input', nlPal).focus(); return; }
  nlPalFrom = document.activeElement;
  nlPal = document.createElement('div'); nlPal.id = 'nl-pal'; nlPal.className = 'nl-pal-back';
  nlPal.innerHTML = `<div class="nl-pal" role="dialog" aria-modal="true" aria-label="Search or jump to">
    <div class="nl-pal-in">${nlIco('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="nl-pal-list" aria-autocomplete="list" placeholder="Search, jump to a page, or scan a work order" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
    <div id="nl-pal-list" class="nl-pal-list" role="listbox"></div>
    <div class="nl-pal-foot small"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div></div>`;
  document.body.append(nlPal);
  const input = $('input', nlPal); input.value = q;
  input.addEventListener('input', () => nlPalQuery(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!nlPalItems.length) return; nlPalAt = (nlPalAt + (e.key === 'ArrowDown' ? 1 : -1) + nlPalItems.length) % nlPalItems.length; nlPalMark(); }
    else if (e.key === 'Enter') { e.preventDefault(); nlPalPick(nlPalAt); }
    else if (e.key === 'Escape') { e.preventDefault(); nlPaletteClose(); }
    else if (e.key === 'Tab') e.preventDefault(); // stays in the palette
  });
  nlPal.addEventListener('mousedown', (e) => { if (e.target === nlPal) nlPaletteClose(); });
  $('.nl-pal-list', nlPal).addEventListener('click', (e) => { const r = e.target.closest('[data-pi]'); if (r) nlPalPick(Number(r.dataset.pi)); });
  $('.nl-pal-list', nlPal).addEventListener('mousemove', (e) => { const r = e.target.closest('[data-pi]'); if (r && Number(r.dataset.pi) !== nlPalAt) { nlPalAt = Number(r.dataset.pi); nlPalMark(); } });
  input.focus();
  nlPalQuery(q);
}
function nlPaletteClose() { nlPal?.remove(); nlPal = null; clearTimeout(nlPalTimer); try { nlPalFrom?.focus?.(); } catch { /* gone */ } }
function nlPalPick(i) { const it = nlPalItems[i]; if (!it) return; nlPaletteClose(); try { it.run(); } catch (err) { toast(err.message, 'error'); } }
function nlPalMark() {
  $$('[data-pi]', nlPal).forEach((r) => { const on = Number(r.dataset.pi) === nlPalAt; r.classList.toggle('on', on); r.setAttribute('aria-selected', String(on)); if (on) r.scrollIntoView({ block: 'nearest' }); });
  const r = $(`[data-pi="${nlPalAt}"]`, nlPal); $('input', nlPal).setAttribute('aria-activedescendant', r ? r.id : '');
}
function nlPalDraw(groups) {
  if (!nlPal) return;
  nlPalItems = []; let html = '';
  for (const [title, items] of groups) {
    if (!items.length) continue;
    html += `<div class="nl-pal-g" role="presentation">${esc(title)}</div>`;
    for (const it of items) { const i = nlPalItems.push(it) - 1; html += `<div class="nl-pal-r" role="option" id="nl-pi-${i}" data-pi="${i}" aria-selected="false">${nlIco(it.ico || 'go')}<span class="nl-pal-l">${esc(it.label)}</span>${it.sub ? `<span class="nl-pal-s">${esc(it.sub)}</span>` : ''}</div>`; }
  }
  $('.nl-pal-list', nlPal).innerHTML = html || '<div class="nl-pal-empty">Nothing found</div>';
  nlPalAt = Math.min(nlPalAt, Math.max(0, nlPalItems.length - 1)); nlPalMark();
}
function nlPalQuery(q) {
  q = q.trim(); const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
  const goto = nlGoTo().filter((g) => !words.length || hit(`${g.label} ${g.sub || ''}`));
  const acts = nlActions().map((a) => ({ ...a, ico: 'act' })).filter((a) => !words.length || hit(a.label));
  const places = words.length ? placesFor(q).map((pl) => ({ label: `${pl.where} › ${pl.label}`, run: () => goPlace(PLACES.indexOf(pl)), ico: 'go' })) : [];
  // a number or a scan: straight to the work order or card, as the Production finder does
  const code = /^\S{4,}$/.test(q) && /\d/.test(q) && modOk('planning') ? [{ label: `Open work order or card ${q}`, ico: 'box',
    run: () => api.get(`/plan/find/scan?code=${encodeURIComponent(q)}`).then((r) => pfOpen('wo', r.wo)).catch(() => pfOpen('wo', q)) }] : [];
  nlPalAt = 0;
  const base = [['Work orders and cards', code], ['Go to', [...goto.slice(0, words.length ? 8 : 40), ...places].slice(0, words.length ? 12 : 40)], ['Actions', acts]];
  nlPalDraw(base);
  clearTimeout(nlPalTimer);
  if (q.length < 2) return;
  const seq = ++nlPalSeq;
  nlPalTimer = setTimeout(async () => {
    let r; try { r = await api.get(`/search?q=${encodeURIComponent(q)}`); } catch { return; }
    if (seq !== nlPalSeq || !nlPal) return;
    const wo = (r.production || []).slice(0, 6).map((x) => ({ label: `${x.kind === 'wo' ? 'Work order' : 'Card'} ${x.label}`, sub: [x.open ? 'open' : '', x.sub].filter(Boolean).join(' · '), ico: 'box', run: () => { pfBack.length = 0; pfOpen(x.kind, x.key); } }));
    const rec = [
      ...(projOk() ? r.projects || [] : []).slice(0, 5).map((p) => ({ label: p.name, sub: `Project · ${PSTATUS[p.status] || ''}`, ico: 'kanban', run: () => { location.hash = `#/project/${p.id}`; } })),
      ...(r.tasks || []).slice(0, 6).map((t) => ({ label: t.title, sub: `Task${t.project_name ? ` · ${t.project_name}` : ''}`, ico: 'tasks', run: () => taskModal(t.id) })),
      ...(r.notebook || []).slice(0, 4).map((n) => ({ label: n.title, sub: 'Notebook', ico: 'notebook', run: () => { location.hash = `#/notebook/${n.id}`; } })),
      ...(modOk('ideas') ? r.ideas || [] : []).slice(0, 4).map((i) => ({ label: `${i.ref} ${i.title}`, sub: 'Idea', ico: 'ideas', run: () => { const b = document.createElement('button'); b.dataset.action = 'open-idea'; b.dataset.id = i.id; runAction(b); } })),
      ...(r.meetings || []).slice(0, 3).map((m) => ({ label: m.title, sub: `Meeting · ${fmtDateTime(m.held_at)}`, ico: 'calendar', run: () => { const b = document.createElement('button'); b.dataset.action = 'open-meeting'; b.dataset.id = m.id; runAction(b); } })),
      ...(r.notes || []).slice(0, 3).map((n) => ({ label: n.title || String(n.body || '').replace(/\s+/g, ' ').slice(0, 80), sub: `Note${n.project_name ? ` · ${n.project_name}` : ''}`, ico: 'note', run: () => { location.hash = `#/search/${encodeURIComponent(q)}`; } })),
      ...(modOk('kpi') ? r.reporting || [] : []).slice(0, 3).map((x) => ({ label: `Weekly report ${x.week}`, sub: x.ref ? `A3 box ${x.ref}` : 'notes', ico: 'kpi', run: () => { location.hash = `#/kpi/${x.snap || ''}`; } })),
      ...(modOk('contacts') ? r.contacts || [] : []).slice(0, 3).map((c) => ({ label: c.name, sub: 'Contact', ico: 'user', run: () => { location.hash = '#/contacts'; } })),
    ];
    const guides = (r.library || []).slice(0, 6).map((d) => ({ label: d.title, sub: d.folder || 'Library', ico: 'doc', run: () => { location.hash = `#/library/${d.id}`; } }));
    // Maintenance: machine tickets, and spare parts with where they're kept
    const mst = { open: 'Open', in_progress: 'In progress', on_hold: 'On hold', closed: 'Closed' };
    const maint = !modOk('maint') ? [] : [
      ...(r.maint_tickets || []).slice(0, 4).map((t) => ({ label: `${t.ref} ${t.description}`, sub: ['Machine ticket', t.machine, mst[t.status] || t.status].filter(Boolean).join(' · '), ico: 'maintenance', run: () => { location.hash = `#/maintenance/tickets/${t.id}`; } })),
      ...(r.maint_parts || []).slice(0, 5).map((x) => ({ label: `${x.urn} ${x.name}`, sub: ['Spare part', x.location ? `kept: ${x.location}` : '', `${x.quantity} on the shelf`].filter(Boolean).join(' · '), ico: 'maintenance', run: () => { location.hash = `#/maintenance/inventory/${x.urn}`; } }))];
    const all = [['Work orders and cards', [...code, ...wo]], ['Go to', base[1][1]], ['Tasks, projects and records', rec], ['Maintenance', maint], ['Actions', acts], ['Guides', guides],
      ['', [{ label: `All results for “${q}”`, sub: 'the full search page', ico: 'search', run: () => { location.hash = `#/search/${encodeURIComponent(q)}`; } }]]];
    const keep = nlPalItems[nlPalAt]; nlPalDraw(all);
    const again = nlPalItems.indexOf(keep); if (again >= 0) { nlPalAt = again; nlPalMark(); }
  }, 180);
}

// ---- the guide button ---------------------------------------------------------------------------
// The guide is the Library's numbered pages ("11.1 - Perso", "11 Production planning", …), so each SITHUB
// has its own copy and its own numbering. A page is found by words in its title (the first that matches,
// most specific first), then by the number the brief's guide gives it. Pages with no match say so.
function nlGuideWanted() {
  const v = state.view === 'idea' ? 'ideas' : state.view === 'project' ? 'kanban' : state.view;
  const half = store.get('planHalf', 'perso'); const cpm = store.get('cpmTab', 'overview');
  const kpi = typeof kpiTabOf === 'function' ? kpiTabOf(location.hash.replace(/^#\/kpi\/?/, '').split('/').filter(Boolean)) : 'a3';
  const W = {
    dashboard: [['home and focus'], ['home']], panels: [['home']], mine: [['my work'], ['home']],
    tasks: [['work with tasks'], ['board, list'], ['adding a task'], ['tasks']], team: [['people']],
    calendar: [['calendar']], notebook: [['notes and templates'], ['notebook']], kanban: [['projects board'], ['project']],
    ideas: [['ideas']], library: [['library']], capex: [['adding an investment'], ['capex']],
    kpi: [[{ a3: 'weekly', database: 'database', operations: 'operations', otd: 'otd', quality: 'quality', ehs: 'ehs', vault: 'legacy', sources: 'setup and config' }[kpi] || 'weekly'], ['weekly'], ['report']],
    planning: [[{ perso: 'perso', otto: 'matching', disp: 'dispatch', insights: 'insights', dplus: 'insights', config: 'setup and config' }[half] || 'perso'], ['production']],
    maintenance: [['maintenance']], sim: [['sim']], forecast: [['forecast']],
    cpm: [[{ overview: 'cpm monthly', day: 'cpm daily', site: 'site capacity', headcount: 'headcount', flex: 'flex' }[cpm] || 'scenarios'], ['capacity']],
    settings: [['setup and config'], ['setting']], backups: [['backups']], log: [['setup and config']], contacts: [['management tree and contacts'], ['contacts']],
    cards: [['card database']], tickets: [['help, bugs']], search: [['finding your way']], report: [['projects board and reports'], ['report']],
  }[v] || [];
  const N = { tasks: 3, mine: 3, capex: 9, kpi: 10, planning: 11, cpm: 12 }[v];
  return { words: W, n: N };
}
let nlLib = null; // the Library's list, read once
async function nlGuideDoc() {
  if (!nlLib) { try { nlLib = (await api.get('/library')).docs || []; } catch { nlLib = []; } }
  const { words, n } = nlGuideWanted();
  const guide = nlLib.filter((d) => /^\d{1,2}([.\s_-]|$)/.test(d.title));
  const bare = (d) => d.title.replace(/^[\d.\s_-]+/, '').toLowerCase();
  for (const alt of words) { const hit = guide.find((d) => alt.every((w) => bare(d).includes(w))); if (hit) return hit; }
  return (n && guide.find((d) => Number(d.title.match(/^\d+/)[0]) === n && !/^\d+\.\d/.test(d.title))) || null;
}
async function nlGuideOpen() {
  const btn = $('#nl-guide'); if (!btn) return;
  if ($('#nl-guide-card')) { nlGuideClose(); return; }
  btn.setAttribute('aria-expanded', 'true'); btn.classList.add('open');
  const card = document.createElement('div'); card.id = 'nl-guide-card'; card.className = 'nl-guide-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Guide');
  card.innerHTML = '<p class="muted">Loading…</p>'; document.body.append(card);
  const doc = await nlGuideDoc();
  if (!$('#nl-guide-card')) return;
  if (!doc) {
    card.innerHTML = `<div class="nl-gc-head"><b>Guide</b><button type="button" class="nl-x" data-nl="guide-x" aria-label="Close the guide">✕</button></div>
      <p>${nlLib.length ? 'There is no guide page for this page yet.' : 'The guide isn\'t in this SITHUB yet: it comes in with the Library (Library › Update from vault…).'}</p>
      ${nlTop('library') && !nlTop('library').hidden ? '<p><a href="#/library" data-nl="guide-x">Open the Library</a></p>' : ''}`;
    return;
  }
  let d; try { d = await api.get(`/library/docs/${doc.id}`); } catch (err) { card.innerHTML = `<p>${esc(err.message)}</p>`; return; }
  if (!$('#nl-guide-card')) return;
  const heads = (d.headings || []).filter((h) => h.level === 2 || h.level === 3 || !h.level).slice(0, 8);
  card.innerHTML = `<div class="nl-gc-head"><div><b>${esc(d.title)}</b><div class="small muted">Read only · updated ${esc(fmtDate(d.updated_at || doc.updated_at))}</div></div>
      <button type="button" class="nl-x" data-nl="guide-x" aria-label="Close the guide">✕</button></div>
    ${heads.length ? `<div class="nl-gc-for"><div class="small muted">In this guide</div>${heads.map((h) => `<a href="#" data-nl-head="${esc(h.id || h.slug || '')}">${esc(h.text || h.title || '')}</a>`).join('')}</div>` : ''}
    <div class="nl-gc-body md">${d.html || ''}</div>
    <div class="nl-gc-foot"><a href="#/notebook/guide/${doc.id}" data-nl="guide-x">Open the whole guide in Notebook</a></div>`;
}
function nlGuideClose() { $('#nl-guide-card')?.remove(); const b = $('#nl-guide'); if (b) { b.setAttribute('aria-expanded', 'false'); b.classList.remove('open'); } }

// ---- accessibility, on every page the new layout shows (brief §7) -----------------------------------------------
// A control with no name of its own (a page's filter drop-down, a form's input under its question) is named from
// what it shows: its question, its title or placeholder, a known name, or its first choice. Emoji in what the head
// moved in from a page (its ⋯ menu, a button) are left out: the words say it. Only while the trial is on.
const NL_NAMES = { 'cpm-day-month': 'Month', 'cpm-year': 'Year', 'cpm-m-year': 'Year', 'kpi-week': 'Reporting week', 'cx-cat': 'Category', 'cx-year': 'Year', 'idea-status': 'Status', 'idea-area': 'Area', 'sim-day': 'Day', 'mt-machine': 'Machine', 'cal-project': 'Project' };
const NL_EMOJI = /\p{Extended_Pictographic}\uFE0F?\s*/gu;
function nlA11y() {
  if (!document.body.classList.contains('nl')) return;
  for (const el of document.querySelectorAll('#main select, #main input:not([type=hidden]):not([type=checkbox]):not([type=radio]), #main textarea, #nl-pagehead select, #nl-pagehead input:not([type=hidden])')) {
    if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.labels?.length) continue;
    const q = el.closest('.cxg-q')?.querySelector('.cxg-qt'); const lbl = q ? [...q.childNodes].filter((n) => !n.classList?.contains('cxg-tag')).map((n) => n.textContent).join('').trim() : '';
    const name = NL_NAMES[el.id] || lbl || el.title || el.placeholder || (el.tagName === 'SELECT' ? el.options[0]?.text : '') || (el.type === 'date' ? 'Date' : '');
    if (name) el.setAttribute('aria-label', name.slice(0, 80));
  }
  const head = $('#nl-pagehead'); if (!head) return;
  const w = document.createTreeWalker(head, NodeFilter.SHOW_TEXT); const hits = [];
  while (w.nextNode()) { NL_EMOJI.lastIndex = 0; if (NL_EMOJI.test(w.currentNode.nodeValue)) hits.push(w.currentNode); }
  hits.forEach((n) => { n.nodeValue = n.nodeValue.replace(NL_EMOJI, ''); });
}
let nlA11yObs = null;
function nlA11yWatch() {
  if (nlA11yObs) return;
  let t = null; const run = () => { clearTimeout(t); t = setTimeout(nlA11y, 60); };
  nlA11yObs = new MutationObserver(run);
  for (const el of [$('#main'), document.body]) if (el) nlA11yObs.observe(el === document.body ? el : el, el === document.body ? { childList: true } : { childList: true, subtree: true });
  const h = () => { const ph = $('#nl-pagehead'); if (ph && !ph.__nlA11y) { ph.__nlA11y = true; nlA11yObs.observe(ph, { childList: true, subtree: true }); } };
  h(); new MutationObserver(h).observe($('#page') || document.body, { childList: true });
  run();
}

// ---- on and off ---------------------------------------------------------------------------------
function nlApply(on) {
  on = !!on && state.mode !== 'planner';
  document.body.classList.toggle('nl', on);
  document.body.classList.toggle('nl-rail', on && nlRailOn());
  const sw = $('#nl-toggle'); if (sw) sw.setAttribute('aria-checked', String(on));
  if (on) {
    nlBuild(); nlA11yWatch();
    if (!$('#nl-guide')) document.body.insertAdjacentHTML('beforeend', '<button type="button" id="nl-guide" class="nl-guide" aria-label="Guide for this page" aria-expanded="false" title="Guide for this page">?</button>');
  } else {
    nlPutBack(); $('#nl-side')?.remove(); $('#nl-guide')?.remove(); nlGuideClose(); nlPaletteClose();
    if (typeof nlHeadClear === 'function') nlHeadClear();
  }
  refitTopbar?.();
}
async function nlSet(on) { nlApply(on); await nlSave({ trial: !!on }); route(); }

actions['toggle-nl'] = () => { if (nlChoosable()) nlSet(!nlOn()); };

// keys: Ctrl K anywhere, / outside a box (instead of the old search box), Esc closes the guide
window.addEventListener('keydown', (e) => {
  if (!nlOn()) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopImmediatePropagation(); if (nlPal) nlPaletteClose(); else nlPaletteOpen(); return; }
  if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey && !modal().open && !nlPal) {
    const a = document.activeElement; if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
    e.preventDefault(); e.stopImmediatePropagation(); nlRail(!nlRailOn()); return;
  }
  // (Esc in a window open over the guide, the image viewer, closes that window, not the guide)
  if (e.key === 'Escape' && $('#nl-guide-card') && !nlPal && !$('dialog[open]')) { nlGuideClose(); $('#nl-guide')?.focus(); return; }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !modal().open && !nlPal) {
    const a = document.activeElement; if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;
    e.preventDefault(); e.stopImmediatePropagation(); nlPaletteOpen();
  }
}, true);
document.addEventListener('click', (e) => {
  if (!nlOn()) return;
  const t = e.target.closest('[data-nl], [data-nl-head], #nl-guide');
  // a click outside closes the guide, but not one in a window opened over it (an image made bigger, a pop-up)
  if (!t) { if ($('#nl-guide-card') && !e.target.closest('#nl-guide-card, dialog') && e.target.isConnected) nlGuideClose(); return; }
  if (t.id === 'nl-guide') { nlGuideOpen(); return; }
  if (t.dataset.nl === 'palette') { nlPaletteOpen(); return; }
  if (t.dataset.nl === 'rail') { nlRail(!nlRailOn()); return; }
  if (t.dataset.nl === 'guide-x') { if (t.tagName !== 'A') e.preventDefault(); nlGuideClose(); return; }
  if (t.dataset.nlHead !== undefined) { e.preventDefault(); const id = t.dataset.nlHead; const h = id && $(`#nl-guide-card .nl-gc-body [id="${CSS.escape(id)}"]`); (h || [...$$('#nl-guide-card .nl-gc-body h2, #nl-guide-card .nl-gc-body h3')].find((x) => x.textContent.trim() === t.textContent.trim()))?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
});
// where you are follows the top bar's own highlighting (it's still kept, just hidden)
if (window.MutationObserver && $('#topnav')) new MutationObserver(() => { if (nlOn()) { clearTimeout(nlSync.t); nlSync.t = setTimeout(nlSync, 30); } }).observe($('#topnav'), { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
window.addEventListener('hashchange', () => { if (nlOn()) { nlGuideClose(); setTimeout(nlSync, 60); } });
setInterval(() => { if (nlOn()) nlSync(); }, 30000);

// As last used in this browser straight away; then the account's own once it's known (app.js init).
nlApply((() => { const pol = store.get('nlPolicy', 'choose'); if (pol === 'new') return true; if (pol === 'current') return false; const own = store.get('nlLast', {}).trial; return typeof own === 'boolean' ? own : pol === 'choose_new'; })());
async function nlStart() {
  nlScopeGone();
  if (typeof state !== 'undefined' && !state.settings?.ui_layout) { try { state.settings = { ...(state.settings || {}), ...(await api.get('/settings')) }; } catch { /* the last one known */ } }
  if (state?.settings?.ui_layout) store.set('nlPolicy', state.settings.ui_layout);
  nlApply(nlWanted());
}

// the current layout's Settings page: the Layout row in its Appearance card (the new layout's Settings draws its own)
new MutationObserver(() => {
  if (nlOn()) return; const sel = document.getElementById('theme-choice'); if (!sel || document.getElementById('nl-layout')) return;
  const card = sel.closest('.card'); if (!card) return;
  (sel.closest('label') || sel).insertAdjacentHTML('afterend', nlLayoutHtml());
}).observe(document.documentElement, { childList: true, subtree: true });
