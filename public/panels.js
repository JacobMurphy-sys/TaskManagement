'use strict';
// The panel home (being tried out): a grid of boxes, as many columns as the screen is wide and as many rows as it is
// high, each holding a panel chosen from a list: Home's lists (tasks, focus, meetings, notes, reminders, projects), a
// shortcut to a module or one of its tabs, a link, a note of your own, or a glance at a module (the inventory, the
// Notebook). Each account's own (src/api.js › /me/panels); kept per number of columns, so a narrower screen gets its
// own arrangement (the first time, the panels of the widest one, in reading order). It can be made the account's Home.

let PANELS = null; // { home, grids: { "<columns>": [panel or null, …] } }
let panelEdit = false;
let panelSaveT = null;
const panelsLoad = async () => PANELS || (PANELS = await api.get('/me/panels').catch(() => ({ home: false, grids: {} })));
const panelsSave = (now = false) => {
  clearTimeout(panelSaveT);
  const go = () => api.put('/me/panels', PANELS).then((r) => { PANELS = { ...r, grids: PANELS.grids }; }).catch((err) => toast(err.message, 'error'));
  if (now) return go(); panelSaveT = setTimeout(go, 600); return null;
};
const panelCols = () => { const w = main().clientWidth; return w < 640 ? 1 : w < 980 ? 2 : w < 1320 ? 3 : w < 1700 ? 4 : 5; };
// the rows fill the screen's height: as many as fit at 220px or more (at least 3), each as tall as that leaves room for
// (the grid's top is measured on the page; until then, a guess)
const PANEL_MIN_ROW = 220; const PANEL_GAP = 12;
let panelTop = 130;
const panelFit = () => { const avail = window.innerHeight - panelTop - 16;
  const rows = Math.max(3, Math.floor((avail + PANEL_GAP) / (PANEL_MIN_ROW + PANEL_GAP)));
  return { rows, rowH: Math.max(PANEL_MIN_ROW, Math.floor((avail - PANEL_GAP * (rows - 1)) / rows)) }; };
const panelRows = () => panelFit().rows;
const panelId = () => Math.random().toString(36).slice(2, 10);

const PANEL_TASKS = { overdue: 'Overdue', today: 'Due today', week: 'Next 7 days', blocked: 'Blocked', waiting: 'Waiting on others', high_priority: 'High priority' };
const PANEL_KINDS = { focus: { day: 'Today\'s focus', week: 'This week\'s focus' }, meetings: { day: 'Meetings today', week: 'Meetings this week' } };

// where a shortcut can go: the modules in the top bar and the menu, and the tabs inside them (only what this account has)
function panelTargets() {
  const out = []; const icoOf = (nav) => $(`#topnav a[data-nav="${nav}"] .ico`)?.textContent || '';
  $$('#topnav a[data-nav]').forEach((a) => { if (a.hidden || a.dataset.nav === 'dashboard') return; out.push({ key: a.getAttribute('href'), label: a.querySelector('.lbl')?.textContent.trim() || a.textContent.trim(), ico: icoOf(a.dataset.nav), group: 'Modules' }); });
  $$('#top-menu a[data-nav]').forEach((a) => { if (a.hidden || a.closest('[hidden]')) return; out.push({ key: a.getAttribute('href'), label: a.textContent.trim(), ico: '', group: 'Modules' }); });
  const may = (m) => typeof modOk !== 'function' || modOk(m);
  if (may('maint')) { const i = icoOf('maintenance'); out.push({ key: '#/maintenance/tickets', label: 'Maintenance › Machine tickets', ico: i, group: 'Tabs' }, { key: '#/maintenance/inventory', label: 'Maintenance › Inventory', ico: i, group: 'Tabs' }); }
  if (may('planning')) [['perso', 'Perso'], ['otto', 'Matching'], ['disp', 'Dispatch'], ['insights', 'Insights']].forEach(([k, l]) => out.push({ key: `plan:${k}`, label: `Production › ${l}`, ico: icoOf('planning'), group: 'Tabs' }));
  if (typeof KPI_TABS !== 'undefined') KPI_TABS.filter((t) => typeof kpiTabOk !== 'function' || kpiTabOk(t[0])).forEach((t) => out.push({ key: t[3], label: `Reporting › ${t[1]}`, ico: icoOf('kpi'), group: 'Tabs' }));
  if (may('cpm') && typeof CPM_TABS !== 'undefined') CPM_TABS.forEach(([k, l]) => out.push({ key: `#/cpm/${k}`, label: `Capacity › ${l}`, ico: icoOf('cpm'), group: 'Tabs' }));
  return out;
}
// a shortcut panel's places: up to 4 (an older one has a single target)
const panelShorts = (p) => (p.targets && p.targets.length ? p.targets : p.target ? [p.target] : []).slice(0, 4);
const panelGo = (key) => { if (String(key).startsWith('plan:')) { store.set('planHalf', key.slice(5)); if (location.hash === '#/planning') renderPlanning(); else location.hash = '#/planning'; } else location.hash = key; };

// ---- the grid: each panel at the box of its top-left corner, w boxes across and h down ---------------------------
const panelW = (p, i, cols) => Math.max(1, Math.min(p.w || 1, cols - (i % cols)));
const panelH = (p) => Math.max(1, Math.min(p.h || 1, 4));
// the boxes each panel covers (box → the panel's own box), leaving out those given
function panelCover(grid, cols, skip = []) {
  const m = new Map();
  grid.forEach((p, i) => { if (!p || skip.includes(i)) return; const r = Math.floor(i / cols); const c = i % cols;
    for (let dr = 0; dr < panelH(p); dr++) for (let dc = 0; dc < panelW(p, i, cols); dc++) m.set((r + dr) * cols + c + dc, i); });
  return m;
}
// would a panel w × h fit with its corner at box i (the boxes it covers free, but for the panels given)
function panelFits(grid, cols, i, w, h, skip = []) {
  const c = i % cols; if (c + w > cols) return false; const m = panelCover(grid, cols, skip); const r = Math.floor(i / cols);
  for (let dr = 0; dr < h; dr++) for (let dc = 0; dc < w; dc++) if (m.has((r + dr) * cols + c + dc)) return false;
  return true;
}
// panels laid out in turn, each in the first place it fits (a narrower screen: no wider than it, kept in reading order)
function panelPlace(list, cols) {
  const grid = []; let from = 0;
  for (const p0 of list) {
    const p = { ...p0, w: Math.min(p0.w || 1, cols) }; let i = from;
    while (!panelFits(grid, cols, i, p.w, panelH(p))) i++;
    while (grid.length <= i) grid.push(null); grid[i] = p; from = i;
  }
  return grid;
}
// this screen's arrangement: the one kept for its number of columns (overlaps, from older layouts, laid out again),
// else the widest one's panels in reading order
function panelGrid(cols) {
  const G = PANELS.grids;
  if (!G[cols]) {
    const src = Object.entries(G).sort((a, b) => b[1].filter(Boolean).length - a[1].filter(Boolean).length || b[0] - a[0])[0];
    G[cols] = src ? panelPlace(src[1].filter(Boolean).map((p) => ({ ...p })), cols) : [];
  } else {
    const g = G[cols]; const seen = new Map(); let clash = false;
    g.forEach((p, i) => { if (!p) return; const r = Math.floor(i / cols); const c = i % cols;
      for (let dr = 0; dr < panelH(p); dr++) for (let dc = 0; dc < panelW(p, i, cols); dc++) { const k = (r + dr) * cols + c + dc; if (seen.has(k)) clash = true; seen.set(k, i); } });
    if (clash) G[cols] = panelPlace(g.filter(Boolean), cols);
  }
  return G[cols];
}

async function renderPanels() {
  await panelsLoad();
  const cols = panelCols(); const grid = panelGrid(cols);
  const empty = !grid.some(Boolean); if (empty) panelEdit = true;
  const cover = panelCover(grid, cols);
  const lastRow = grid.reduce((n, p, i) => (p ? Math.max(n, Math.floor(i / cols) + panelH(p)) : n), 0);
  const rows = Math.max(panelRows(), lastRow + (panelEdit ? 1 : 0));
  while (grid.length < rows * cols) grid.push(null);
  const at = (i, w = 1, h = 1) => `grid-column:${(i % cols) + 1} / span ${w};grid-row:${Math.floor(i / cols) + 1} / span ${h}`;
  let cells = '';
  for (let i = 0; i < rows * cols; i++) {
    if (grid[i]) cells += panelBox(grid[i], i, at(i, panelW(grid[i], i, cols), panelH(grid[i])));
    else if (!cover.has(i)) cells += `<div class="pn-cell pn-empty" data-cell="${i}" style="${at(i)}">${panelEdit ? `<button type="button" class="pn-add" data-pn-add="${i}" title="Put a panel here">+</button>` : ''}</div>`;
  }
  main().innerHTML = `<div class="pn">
    <div class="kanban-tools"><h1 style="margin:0">Home</h1>
      <div class="seg pn-switch" title="The panel Home is being tried out"><button type="button" data-pn-classic>Classic</button><button type="button" class="on">Panels <span class="pn-beta">trial</span></button></div>
      <span class="spacer"></span>
      <label class="small row pn-home" title="Open the panels when you go to Home (Classic stays one click away)"><input type="checkbox" id="pn-home" ${PANELS.home ? 'checked' : ''}> My Home</label>
      <button type="button" class="${panelEdit ? 'primary' : ''}" id="pn-edit">${panelEdit ? 'Done' : 'Edit layout'}</button></div>
    ${empty ? '<p class="small muted" style="margin:0 0 8px">Click a box to put a panel in it: your lists from Home, a shortcut to a module or a tab, a link, a note. Drag a panel to move it, and its corner to make it bigger.</p>' : ''}
    <div class="pn-grid ${panelEdit ? 'editing' : ''}" data-fit="${panelFit().rows}" style="--cols:${cols};--pn-row:${panelFit().rowH}px;grid-template-rows:repeat(${rows}, var(--pn-row))">${cells}</div></div>`;
  // the grid's real top: if the guess was off enough to change the rows, drawn again to fit
  { const t = Math.round($('.pn-grid').getBoundingClientRect().top + window.scrollY); if (Math.abs(t - panelTop) > 2) { const was = panelFit(); panelTop = t; const now = panelFit();
    if (now.rows !== was.rows) { renderPanels(); return; } $('.pn-grid').dataset.fit = now.rows; $('.pn-grid').style.setProperty('--pn-row', `${now.rowH}px`); } }
  // the panels' contents, each filled in as its data comes
  const needDash = grid.some((p) => p && ['tasks', 'focus', 'meetings', 'notes', 'reminders'].includes(p.type));
  const dash = needDash ? api.get('/dashboard').catch(() => null) : null;
  grid.forEach((p, i) => { if (p) panelFill(p, i, dash); });
  main().onchange = (e) => { const c = e.target.closest('[data-pnfx-done]'); if (c) panelFx(() => api.patch(`/focus-items/${c.dataset.pnfxDone}`, { done: c.checked })); };
  main().onsubmit = (e) => { const f = e.target.closest('[data-pnfx-new]'); if (!f) return; e.preventDefault(); const text = f.querySelector('input').value.trim(); if (!text) return;
    panelFx(() => api.post('/focus-items', { scope: f.dataset.pnfxNew, ...(f.dataset.period ? { period: f.dataset.period } : {}), text })); };
  main().onkeydown = (e) => { const f = e.target.closest('[data-pnfx-new]'); if (f && e.key === 'Escape') { e.target.value = ''; f.hidden = true; } };
  $('#pn-edit').onclick = () => { panelEdit = !panelEdit; if (!panelEdit) panelsSave(true); renderPanels(); };
  $('#pn-home').onchange = (e) => { PANELS.home = e.target.checked; panelsSave(true); toast(e.target.checked ? 'Home opens on the panels (Classic is a click away)' : 'Home opens on Classic'); };
  $('[data-pn-classic]').onclick = () => { location.hash = '#/dashboard/classic'; };
  main().onclick = (e) => {
    const add = e.target.closest('[data-pn-add]'); if (add) { panelPicker(Number(add.dataset.pnAdd)); return; }
    const cell = e.target.closest('.pn-empty[data-cell]'); if (cell && panelEdit) { panelPicker(Number(cell.dataset.cell)); return; }
    const rm = e.target.closest('[data-pn-rm]'); if (rm) { grid[Number(rm.dataset.pnRm)] = null; panelsSave(); renderPanels(); return; }
    const more = e.target.closest('[data-pn-more]'); if (more) { panelShortPicker(Number(more.dataset.pnMore)); return; }
    if (panelFocusClick(e)) return;
    const set = e.target.closest('[data-pn-set]'); if (set) { const i = Number(set.dataset.pnSet); panelSettings(grid[i], i); return; }
    const sc = e.target.closest('[data-pn-go]'); if (sc && !panelEdit) { e.preventDefault(); panelGo(sc.dataset.pnGo); }
  };
  // moving a panel: onto an empty box (its corner goes there) or onto another panel (they swap), if there's room
  let from = null; let resizing = false;
  $$('.pn-cell').forEach((el) => {
    if (panelEdit && el.dataset.panel) {
      el.draggable = true;
      el.addEventListener('dragstart', (e) => { if (resizing) { e.preventDefault(); return; } from = Number(el.dataset.cell); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(from)); } catch { /* old browsers */ } el.classList.add('dragging'); });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); $$('.pn-cell.drop').forEach((x) => x.classList.remove('drop')); });
    }
    el.addEventListener('dragover', (e) => { if (from === null || Number(el.dataset.cell) === from) return; e.preventDefault(); el.classList.add('drop'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      if (from === null) return; e.preventDefault(); const to = Number(el.dataset.cell); const a = grid[from]; const b = grid[to]; const f = from; from = null;
      const wa = Math.min(a.w || 1, cols - (to % cols));
      if (!b) { if (panelFits(grid, cols, to, wa, panelH(a), [f])) { grid[to] = { ...a, w: wa }; grid[f] = null; } else { toast('Not enough room there: make it smaller, or clear the boxes', 'error'); renderPanels(); return; } }
      else {
        const wb = Math.min(b.w || 1, cols - (f % cols)); const tmp = [...grid]; tmp[f] = null; tmp[to] = null;
        if (panelFits(tmp, cols, to, wa, panelH(a)) && (tmp[to] = { ...a, w: wa }, panelFits(tmp, cols, f, wb, panelH(b)))) { grid[to] = { ...a, w: wa }; grid[f] = { ...b, w: wb }; }
        else { toast('They don\'t fit in each other\'s place: make one smaller first', 'error'); renderPanels(); return; }
      }
      panelsSave(); renderPanels();
    });
  });
  // making a panel bigger or smaller: its corner dragged, a box at a time (as far as the boxes are free)
  $$('[data-pn-grip]').forEach((grip) => {
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation(); resizing = true;
      const i = Number(grip.dataset.pnGrip); const p = grid[i]; const el = grip.closest('.pn-cell'); el.draggable = false;
      const g = $('.pn-grid'); const gap = parseFloat(getComputedStyle(g).columnGap) || 12; const colW = (g.clientWidth - gap * (cols - 1)) / cols; const rowH = parseFloat(g.style.getPropertyValue('--pn-row')) || PANEL_MIN_ROW;
      const box = el.getBoundingClientRect(); let w = panelW(p, i, cols); let h = panelH(p); let ok = true;
      const move = (ev) => {
        w = Math.max(1, Math.min(cols - (i % cols), Math.round((ev.clientX - box.left + gap / 2) / (colW + gap) + 0.25)));
        h = Math.max(1, Math.min(4, Math.round((ev.clientY - box.top + gap / 2) / (rowH + gap) + 0.25)));
        ok = panelFits(grid, cols, i, w, h, [i]); el.style.gridColumn = `${(i % cols) + 1} / span ${w}`; el.style.gridRow = `${Math.floor(i / cols) + 1} / span ${h}`; el.classList.toggle('pn-bad', !ok);
        grip.title = `${w} × ${h}`; grip.dataset.size = `${w} × ${h}`;
      };
      const up = () => {
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); resizing = false;
        if (ok) { grid[i] = { ...p, w, h }; if (w === 1) delete grid[i].w; if (h === 1) delete grid[i].h; panelsSave(); } else toast('Not enough room: it would cover another panel', 'error');
        renderPanels();
      };
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  });
  // notes of your own: saved as you type
  $$('[data-pn-text]').forEach((ta) => { ta.addEventListener('input', () => { const p = grid[Number(ta.dataset.pnText)]; if (p) { p.body = ta.value; panelsSave(); } }); });
  // a screen resized past a column count: drawn again for it
  clearTimeout(window.__pnResize); window.onresize = () => { clearTimeout(window.__pnResize); window.__pnResize = setTimeout(() => { const g = $('.pn-grid'); if (!g) return; const f = panelFit();
    if (Number(g.style.getPropertyValue('--cols')) !== panelCols() || f.rows !== Number(g.dataset.fit)) renderPanels(); else g.style.setProperty('--pn-row', `${f.rowH}px`); }, 250); };
}

// ---- a panel: its frame (title, the edit buttons), then its body ------------------------------------------------
function panelTitle(p) {
  if (p.type === 'tasks') return p.list === 'all' ? 'Tasks' : PANEL_TASKS[p.list] || 'Tasks';
  if (p.type === 'focus' || p.type === 'meetings') return PANEL_KINDS[p.type][p.when === 'week' ? 'week' : 'day'];
  if (p.type === 'shortcut') return p.label || panelTargets().find((t) => t.key === panelShorts(p)[0])?.label || 'Shortcuts';
  return p.title || { notes: 'Quick notes', reminders: 'Reminders', projects: 'Projects', link: 'Link', text: 'Note', inventory: 'Spare parts', notebook: 'Notebook: latest pages' }[p.type] || 'Panel';
}
const PANEL_MORE = { tasks: '#/tasks', focus: '#/dashboard/classic', meetings: '#/calendar', notes: '#/dashboard/classic', reminders: '#/dashboard/classic', projects: '#/kanban', inventory: '#/maintenance/inventory', notebook: '#/notebook' };
function panelBox(p, i, at = '') {
  const grip = panelEdit ? `<span class="pn-grip" data-pn-grip="${i}" title="Drag to make it bigger or smaller (${p.w || 1} × ${p.h || 1})"></span>` : '';
  const tools = panelEdit ? `<span class="pn-tools">${['link', 'text', 'shortcut'].includes(p.type) ? `<button type="button" class="icon" data-pn-set="${i}" title="Change it">Edit</button>` : ''}<button type="button" class="icon" data-pn-rm="${i}" title="Take it off (the box is kept)">✕</button></span>` : '';
  if (p.type === 'shortcut') {
    const all = panelTargets(); const keys = panelShorts(p); const tOf = (k) => all.find((x) => x.key === k);
    const href = (k) => (String(k).startsWith('#') ? esc(k) : '#');
    // one place, outside Edit layout: one big tile
    if (keys.length === 1 && !panelEdit) {
      const t = tOf(keys[0]);
      return `<a class="pn-cell pn-panel pn-short" style="${at}" data-cell="${i}" data-panel="1" href="${href(keys[0])}" data-pn-go="${esc(keys[0])}">
        <span class="pn-short-ico">${esc(t?.ico || '')}</span><span class="pn-short-l">${esc(p.label || t?.label || 'Shortcut')}</span>${t ? '' : '<span class="small muted">Not available to this account</span>'}</a>`;
    }
    // up to 4: side by side, stacked or 2 × 2 (and, in Edit layout, a + for another while there's room)
    const n = keys.length + (panelEdit && keys.length < 4 ? 1 : 0);
    const layout = n <= 1 ? '' : n === 2 ? ((p.w || 1) >= (p.h || 1) ? 'grid-template-columns:1fr 1fr' : 'grid-template-rows:1fr 1fr') : 'grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr';
    const mini = (k) => { const t = tOf(k); const sub = t ? String(t.label).split(' › ') : [k];
      return `<a class="pn-mini ${t ? '' : 'off'}" href="${href(k)}" data-pn-go="${esc(k)}" title="${esc(t?.label || 'Not available to this account')}"><span class="pn-mini-ico">${esc(t?.ico || '')}</span>
        <span class="pn-mini-l">${sub.length > 1 ? `<span class="small muted">${esc(sub[0])}</span>${esc(sub.slice(1).join(' › '))}` : esc(sub[0])}</span></a>`; };
    return `<section class="pn-cell pn-panel pn-shorts" style="${at}" data-cell="${i}" data-panel="1">${p.label ? `<header class="pn-h"><h3>${esc(p.label)}</h3></header>` : ''}${tools}
      <div class="pn-minis" style="${layout}">${keys.map(mini).join('')}${panelEdit && keys.length < 4 ? `<button type="button" class="pn-mini pn-mini-add" data-pn-more="${i}" title="Add another shortcut (up to 4)">+</button>` : ''}</div>${grip}</section>`;
  }
  const more = PANEL_MORE[p.type];
  if (p.type === 'focus' || p.type === 'meetings') {
    const k = p.when === 'week' ? 'week' : 'day'; const now = new Date(); const mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7)); const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    const dShort = (x) => x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    const kicker = k === 'day' ? now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) : `${dShort(mon)} – ${dShort(sun)}`;
    const meet = p.type === 'meetings';
    return `<section class="pn-cell pn-panel pn-focus ${meet ? 'pn-meetings' : ''} fx-${k}" style="${at}" data-cell="${i}" data-panel="1"><header class="pn-h fx-head"><div><div class="fx-kicker">${esc(kicker)}</div><h3>${esc(panelTitle(p))} <span class="ck-n" data-pn-n="${i}"></span></h3></div>
      ${panelEdit ? tools : meet ? `<span class="pn-hx"><a class="small" href="#/calendar">Calendar</a><button type="button" class="fx-add" data-action="new-meeting" title="Plan a meeting">＋</button></span>` : `<button type="button" class="fx-add" data-pnfx-add="${i}" title="Add to the focus of ${k === 'day' ? 'today' : 'this week'}">＋</button>`}</header>
      <div class="pn-body" data-pn-body="${i}"><div class="small muted">Loading…</div></div>${grip}</section>`;
  }
  return `<section class="pn-cell pn-panel pn-${p.type}" style="${at}" data-cell="${i}" data-panel="1"><header class="pn-h"><h3>${esc(panelTitle(p))} <span class="ck-n" data-pn-n="${i}"></span></h3>${more && !panelEdit ? `<a class="small" href="${more}">Open</a>` : ''}${tools}</header>
    <div class="pn-body" data-pn-body="${i}">${p.type === 'text' ? `<textarea data-pn-text="${i}" placeholder="Type anything to keep in view…">${esc(p.body || '')}</textarea>`
      : p.type === 'link' ? panelLinkHtml(p) : '<div class="small muted">Loading…</div>'}</div>${grip}</section>`;
}
function panelLinkHtml(p) {
  const url = String(p.url || ''); const internal = url.startsWith('#');
  let host = url; try { if (!internal) host = new URL(url).host || url; } catch { /* as typed */ }
  return `<a class="pn-link" href="${esc(url) || '#'}" ${internal ? '' : 'target="_blank" rel="noopener"'}><b>${esc(internal ? 'Open it in SITHUB' : host)} ›</b></a>${p.note ? `<p class="small" style="margin:6px 0 0;white-space:pre-wrap">${esc(p.note)}</p>` : ''}`;
}
async function panelFill(p, i, dashP) {
  const body = $(`[data-pn-body="${i}"]`); const nEl = $(`[data-pn-n="${i}"]`); if (!body || ['text', 'link', 'shortcut'].includes(p.type)) return;
  const put = (html, n = null) => { if (!body.isConnected) return; body.innerHTML = html; if (nEl && n !== null) nEl.textContent = n; };
  const list = (items, max = 8 * (p.h || 1) + (p.h > 1 ? 2 : 0)) => (items.length ? `<ul class="pn-list">${items.slice(0, max).join('')}</ul>${items.length > max ? `<div class="small muted">and ${items.length - max} more</div>` : ''}` : '<div class="small muted pn-none">Nothing here.</div>');
  const when = (iso) => (iso ? `<span class="pn-when ${new Date(iso) < new Date() ? 'late' : ''}">${esc(new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</span>` : '');
  try {
    if (['tasks', 'focus', 'meetings', 'notes', 'reminders'].includes(p.type)) {
      const d = await dashP; if (!d) { put('<div class="small muted">Couldn\'t load it.</div>'); return; }
      if (p.type === 'tasks' && p.list === 'all') {
        // Home's task box: a tab for each list with its count, the rows as on Home; the tab last open is kept
        const tabs = [['overdue', 'Overdue', 'Nothing overdue'], ['today', 'Today', 'Nothing else due today'], ['week', '7 days', 'Nothing due in the next 7 days'],
          ['blocked', 'Blocked', 'Nothing blocked'], ['waiting', 'Waiting', 'Not waiting on anyone'], ['high_priority', 'High', 'No open high-priority tasks']];
        let tab = store.get(`pnTab:${p.id}`, ''); if (!tabs.some(([k]) => k === tab)) tab = (tabs.find(([k]) => (d[k] || []).length) || tabs[0])[0];
        put(`<div class="ck-tabs pn-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-pn-tab="${k}" class="${tab === k ? 'on' : ''} ${(d[k] || []).length ? '' : 'zero'} ${k === 'overdue' || k === 'blocked' ? 'bad' : ''}" aria-selected="${tab === k}">${l} <b>${(d[k] || []).length}</b></button>`).join('')}</div>
          ${tabs.map(([k, , none]) => `<ul class="ck-list" data-pn-list="${k}" ${tab === k ? '' : 'hidden'}>${(d[k] || []).length ? d[k].map((t) => homeTaskRow(t)).join('') : `<li class="ck-empty">${none}</li>`}</ul>`).join('')}`, (d[tab] || []).length);
        body.querySelectorAll('[data-pn-tab]').forEach((b) => { b.onclick = () => { const k = b.dataset.pnTab; store.set(`pnTab:${p.id}`, k);
          body.querySelectorAll('[data-pn-tab]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); });
          body.querySelectorAll('[data-pn-list]').forEach((l) => { l.hidden = l.dataset.pnList !== k; }); if (nEl) nEl.textContent = (d[k] || []).length; }; });
      } else if (p.type === 'tasks') { const ts = d[p.list] || []; put(ts.length ? `<ul class="ck-list">${ts.map((t) => homeTaskRow(t)).join('')}</ul>` : '<div class="small muted pn-none">Nothing here.</div>', ts.length); }
      if (p.type === 'focus') {
        // as on Home: tick when done, ✎ to change, ✕ to take off, ＋ (in the header) to add, ＋ on a suggestion to take it in
        const k = p.when === 'week' ? 'week' : 'day'; const fi = d.focus_items || {}; const xs = fi[k] || [];
        const period = k === 'week' ? fi.monday : fi.today;
        const item = (f) => `<li class="fx-item ${f.done_at ? 'done' : ''}" data-fx-id="${f.id}"><input type="checkbox" data-pnfx-done="${f.id}" ${f.done_at ? 'checked' : ''} title="${f.done_at ? 'Not done after all' : 'Done'}">
          <span class="fx-text" ${f.task_id ? `data-action="open-task" data-id="${f.task_id}" title="Open the task"` : f.project_id ? `data-action="open-project" data-id="${f.project_id}" title="Open the project"` : ''}>${esc(f.text)}</span>
          ${f.carried ? '<span class="fx-carry" title="Set earlier, not done yet">↻</span>' : ''}<button type="button" class="icon fx-edit" data-pnfx-edit="${f.id}" title="Change">✎</button><button type="button" class="icon fx-del" data-pnfx-del="${f.id}" title="Remove from the focus">✕</button></li>`;
        const picked = new Set([...(fi.day || []), ...(fi.week || [])].filter((f) => !f.done_at).map((f) => (f.task_id ? `t${f.task_id}` : f.project_id ? `p${f.project_id}` : '')));
        const left = (d.focus?.[k] || []).filter((x) => !picked.has(`${x.kind === 'project' ? 'p' : 't'}${x.id}`));
        put(`<form class="fx-new" data-pnfx-new="${k}" data-period="${esc(period || '')}" hidden><input type="text" maxlength="300" placeholder="What ${k === 'day' ? 'needs doing today' : 'matters this week'}? (Enter · Esc)" autocomplete="off"></form>
          <ul class="fx-list">${xs.length ? xs.map(item).join('') : `<li class="fx-none">Nothing set yet — ＋ adds what ${k === 'day' ? 'today' : 'this week'} is for.</li>`}</ul>
          ${left.length ? `<details class="fx-sugg"><summary>Suggested <b>${left.length}</b></summary><ul class="fx-slist">${left.map((x) => `<li class="fx-srow"><button type="button" class="icon fx-pick" data-pnfx-pick="${k}" data-kind="${x.kind === 'project' ? 'project' : 'task'}" data-id="${x.id}" title="Add to the focus">＋</button>
            <span class="fx-stitle" data-action="${x.kind === 'project' ? 'open-project' : 'open-task'}" data-id="${x.id}">${esc(x.title)}</span></li>`).join('')}</ul></details>` : ''}`, xs.filter((x) => !x.done_at).length);
      }
      if (p.type === 'meetings') {
        const wk = p.when === 'week'; const ms = (wk ? d.meetings_week : d.meetings_day) || []; const now = new Date();
        const row = (m) => `<li class="fx-mrow ${new Date(m.held_at) < now ? 'past' : ''}"><span class="fx-mwhen">${wk ? `${esc(new Date(m.held_at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }))} · ` : ''}${esc(new Date(m.held_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }))}</span>
          <span class="fx-mt" data-action="open-meeting" data-id="${m.id}" title="Open the meeting">${esc(m.title)}</span>${m.project_name ? `<a class="ck-proj" href="#/project/${m.project_id}">${esc(m.project_name)}</a>` : ''}</li>`;
        put(ms.length ? `<ul class="fx-mlist">${ms.map(row).join('')}</ul>` : `<div class="ck-empty">No meetings planned ${wk ? 'this week' : 'today'}.</div>`, ms.length);
      }
      if (p.type === 'notes') { const ns = d.quick_notes || []; put(list(ns.map((x) => `<li><span>${esc(String(x.body || x.title || '').replace(/\s+/g, ' ').slice(0, 120))}</span></li>`)), ns.length); }
      if (p.type === 'reminders') { const rs = d.reminders || []; put(list(rs.map((x) => `<li>${x.task_id ? `<a href="#" data-action="open-task" data-id="${x.task_id}">${esc(x.message || x.task_title || 'Reminder')}</a>` : esc(x.message || 'Reminder')}${when(x.remind_at)}</li>`)), rs.length); }
      return;
    }
    if (p.type === 'projects') {
      await loadProjects(); const ps = state.projects.filter((x) => x.status === 'active' || x.status === 'on_hold').map((x) => ({ ...x, health: projectHealth(x) }))
        .sort((a, b) => HEALTH_ORDER[a.health.key] - HEALTH_ORDER[b.health.key] || b.priority - a.priority);
      put(list(ps.map((x) => `<li><a href="#/project/${x.id}">${esc(x.name)}</a><i class="pn-dot h-${esc(x.health.key)}" title="${esc(x.health.label || x.health.key)}"></i></li>`)), ps.length); return;
    }
    if (p.type === 'inventory') {
      const v = await api.get('/maint/inv'); const t = v.totals;
      put(`<div class="pn-figs"><span><b>${t.parts}</b> parts</span><span><b>${t.units}</b> on the shelves</span><span class="${t.low ? 'warn' : ''}"><b>${t.low}</b> low</span><span class="${t.empty ? 'bad' : ''}"><b>${t.empty}</b> empty</span></div>
        ${list(v.items.filter((x) => x.low || !x.quantity).map((x) => `<li><a href="#/maintenance/inventory/${esc(x.urn)}">${esc(x.name)}</a><span class="pn-when ${x.quantity ? '' : 'late'}">${x.quantity ? `${x.quantity} left` : 'empty'}</span></li>`), 5)}`); return;
    }
    if (p.type === 'notebook') {
      const nb = await api.get('/notebook'); const ps = [...nb.notes].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      put(list(ps.map((x) => `<li><a href="#/notebook/${x.id}">${esc(x.title)}</a><span class="pn-when">${esc(new Date(x.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</span></li>`), 7)); return;
    }
  } catch (err) { put(`<div class="small muted">${esc(err.message)}</div>`); }
}

// ---- choosing what goes in a box -----------------------------------------------------------------------------
function panelPicker(i) {
  const may = (m) => typeof modOk !== 'function' || modOk(m);
  const choice = (label, what, spec) => `<button type="button" class="pn-choice" data-pn-pick='${esc(JSON.stringify(spec))}'><b>${esc(label)}</b><span class="small muted">${esc(what)}</span></button>`;
  const targets = panelTargets();
  openModal(`<div class="modal-head"><h2 style="margin:0">Put a panel here</h2><button class="icon" data-action="close-modal">✕</button></div>
    <h3 class="pn-pick-h">From Home</h3><div class="pn-choices">
      ${choice('Tasks', 'All your lists, as on Home: overdue, today, 7 days, blocked, waiting, high', { type: 'tasks', list: 'all' })}
      ${Object.entries(PANEL_TASKS).map(([k, l]) => choice(l, 'Your tasks', { type: 'tasks', list: k })).join('')}
      ${choice('Today\'s focus', 'What you set out to do today', { type: 'focus', when: 'day' })}${choice('This week\'s focus', 'What you set out to do this week', { type: 'focus', when: 'week' })}
      ${choice('Meetings today', 'From the calendar', { type: 'meetings', when: 'day' })}${choice('Meetings this week', 'From the calendar', { type: 'meetings', when: 'week' })}
      ${choice('Quick notes', 'Still to sort', { type: 'notes' })}${choice('Reminders', 'Coming up', { type: 'reminders' })}
      ${may('projects') ? choice('Projects', 'Active and on hold, by health', { type: 'projects' }) : ''}</div>
    ${may('maint') || may('notebook') ? `<h3 class="pn-pick-h">Glances</h3><div class="pn-choices">${may('maint') ? choice('Spare parts', 'Low and empty parts, the totals', { type: 'inventory' }) : ''}${choice('Notebook', 'Your latest pages', { type: 'notebook' })}</div>` : ''}
    <h3 class="pn-pick-h">Your own</h3><div class="pn-choices">${choice('Link', 'A page in SITHUB or a website', { type: 'link' })}${choice('Note', 'Text to keep in view', { type: 'text' })}</div>
    <h3 class="pn-pick-h">Shortcuts</h3><input type="search" id="pn-find" placeholder="Find a module or tab…" style="width:100%;margin-bottom:8px">
    <div class="pn-choices" id="pn-shorts">${targets.map((t) => choice(t.label, t.group === 'Tabs' ? 'A tab' : 'A module', { type: 'shortcut', target: t.key })).join('')}</div>`, { wide: true });
  $('#pn-find').oninput = (e) => { const q = e.target.value.trim().toLowerCase(); $$('#pn-shorts .pn-choice').forEach((b) => { b.hidden = q && !b.textContent.toLowerCase().includes(q); }); };
  $$('[data-pn-pick]').forEach((b) => { b.onclick = () => {
    let spec = { id: panelId(), ...JSON.parse(b.dataset.pnPick) }; const grid = panelGrid(panelCols());
    if (spec.type === 'shortcut') { const { target, ...rest } = spec; spec = { ...rest, targets: [target] }; }
    if (spec.type === 'link') { panelSettings(spec, i, true); return; }
    grid[i] = spec; panelsSave(true); closeModal(); renderPanels();
  }; });
}
// a link's or a shortcut's details, or a note's title
function panelSettings(p, i, isNew = false) {
  const grid = panelGrid(panelCols());
  openModal(`<div class="modal-head"><h2 style="margin:0">${isNew ? 'A link' : 'Change it'}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="pn-f" class="form-grid">
      ${p.type === 'link' ? `<label class="f full">Address<input type="text" name="url" value="${esc(p.url || '')}" placeholder="https://… or a SITHUB page (#/…)" required></label>
        <label class="f full">Title<input type="text" name="title" value="${esc(p.title || '')}" placeholder="What it is"></label>
        <label class="f full">Note<textarea name="note" rows="3" placeholder="Optional">${esc(p.note || '')}</textarea></label>`
        : p.type === 'shortcut' ? `<label class="f full">Title (optional)<input type="text" name="label" value="${esc(p.label || '')}" placeholder="None: just the shortcuts"></label>
          <div class="full"><div class="nb-flabel">Shortcuts <span class="muted" id="pn-sc-n"></span></div><input type="search" id="pn-sc-find" placeholder="Find a module or tab…" style="width:100%;margin:4px 0 6px">
            <div class="pn-sc-list">${panelTargets().map((t) => `<label class="pn-sc"><input type="checkbox" data-pn-sc="${esc(t.key)}" ${panelShorts(p).includes(t.key) ? 'checked' : ''}> ${esc(t.ico)} ${esc(t.label)}</label>`).join('')}</div></div>`
          : `<label class="f full">Title<input type="text" name="title" value="${esc(p.title || '')}" placeholder="Note"></label>`}
      <div class="full row" style="justify-content:flex-end"><button type="submit" class="primary">Save</button></div></form>`);
  // the shortcuts ticked, in the order ticked (those already there first), never more than 4
  let order = panelShorts(p).slice();
  const scSync = () => { const n = order.length; if ($('#pn-sc-n')) $('#pn-sc-n').textContent = `${n} of 4`; $$('[data-pn-sc]').forEach((c) => { c.disabled = !c.checked && n >= 4; }); };
  $$('[data-pn-sc]').forEach((c) => { c.onchange = () => { order = order.filter((k) => k !== c.dataset.pnSc); if (c.checked) order.push(c.dataset.pnSc); scSync(); }; });
  if ($('#pn-sc-find')) $('#pn-sc-find').oninput = (e) => { const q = e.target.value.trim().toLowerCase(); $$('.pn-sc').forEach((l) => { l.hidden = q && !l.textContent.toLowerCase().includes(q); }); };
  scSync();
  $('#pn-f').onsubmit = (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target).entries());
    if (p.type === 'shortcut') {
      if (!order.length) { toast('Tick at least one shortcut', 'error'); return; }
      const { target, label, ...rest } = p; grid[i] = { ...rest, targets: order, ...(f.label ? { label: f.label } : {}) };
      panelsSave(true); closeModal(); renderPanels(); return;
    }
    let url = String(f.url || '').trim(); if (p.type === 'link' && url && !/^(https?:\/\/|#|mailto:)/i.test(url)) url = `https://${url}`;
    grid[i] = { ...p, ...f, ...(p.type === 'link' ? { url } : {}) }; panelsSave(true); closeModal(); renderPanels();
  };
}

// one more place for a shortcut panel (while it has fewer than 4)
function panelShortPicker(i) {
  const grid = panelGrid(panelCols()); const p = grid[i]; const have = panelShorts(p);
  openModal(`<div class="modal-head"><h2 style="margin:0">Add a shortcut</h2><button class="icon" data-action="close-modal">✕</button></div>
    <input type="search" id="pn-find" placeholder="Find a module or tab…" style="width:100%;margin-bottom:8px">
    <div class="pn-choices" id="pn-shorts">${panelTargets().filter((t) => !have.includes(t.key)).map((t) => `<button type="button" class="pn-choice" data-pn-add-sc="${esc(t.key)}"><b>${esc(t.label)}</b><span class="small muted">${t.group === 'Tabs' ? 'A tab' : 'A module'}</span></button>`).join('')}</div>`, { wide: true });
  $('#pn-find').oninput = (e) => { const q = e.target.value.trim().toLowerCase(); $$('#pn-shorts .pn-choice').forEach((b) => { b.hidden = q && !b.textContent.toLowerCase().includes(q); }); };
  $('#pn-find').focus();
  $$('[data-pn-add-sc]').forEach((b) => { b.onclick = () => { const { target, ...rest } = p; grid[i] = { ...rest, targets: [...have, b.dataset.pnAddSc].slice(0, 4) }; panelsSave(true); closeModal(); renderPanels(); }; });
}

// the focus panels: a change, then the panels again
async function panelFx(fn) { try { await fn(); renderPanels(); } catch (err) { toast(err.message, 'error'); } }
function panelFocusClick(e) {
  const add = e.target.closest('[data-pnfx-add]');
  if (add) { const f = $(`[data-pn-body="${add.dataset.pnfxAdd}"] [data-pnfx-new]`); if (f) { f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); } return true; }
  const del = e.target.closest('[data-pnfx-del]'); if (del) { panelFx(() => api.del(`/focus-items/${del.dataset.pnfxDel}`)); return true; }
  const ed = e.target.closest('[data-pnfx-edit]');
  if (ed) { const cur = ed.closest('.fx-item')?.querySelector('.fx-text')?.textContent || ''; const text = prompt('Focus on', cur); if (text && text.trim()) panelFx(() => api.patch(`/focus-items/${ed.dataset.pnfxEdit}`, { text: text.trim() })); return true; }
  const pick = e.target.closest('[data-pnfx-pick]');
  if (pick) { panelFx(() => api.post('/focus-items', { scope: pick.dataset.pnfxPick, [pick.dataset.kind === 'project' ? 'project_id' : 'task_id']: Number(pick.dataset.id) })); return true; }
  return false;
}
