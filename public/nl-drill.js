'use strict';
// The new layout (trial): the drill panel (brief 6.13), for every popout that analyses a set of rows. First user:
// Production runs, today's Explode window (planlearn.js). Its state, loading, drilling in and out, comparing and the
// CSV are planlearn.js's own (plx, plxLoad, plxClick, plxChange, plxPush): only the drawing is new, so every figure
// and the CSV are as today.
//   a panel from the right over the dimmed page, one scroll area · title and the drill path as chips · Open as a
//   page, ⋯ (CSV, copy link), ✕ · period, Group by (Customer, Machine, Shift, More), Runs from, Compare · the six
//   tiles · the table (Measure, Columns, a filter box, sortable sticky header, Total, › to look inside a row) beside
//   Over time · one line of definition. "Open as a page": #/runs/<the query>, the same at its own address.
// Only while the trial is on; off, Explode is the window it was.

const ND = { measure: { cards: 'cards', runs: 'runs', hours: 'hours', remade: 'remade' }, extra: [['avg_cards', 'Avg cards'], ['days', 'Days with runs']] };
const ndOn = () => typeof nlOn === 'function' && nlOn();

// the way in: Explode's buttons call pllExplode(); while the trial is on it opens here instead
if (typeof window.pllExplode === 'function') {
  const orig = window.pllExplode;
  window.pllExplode = async function nlDrillOpen(opts = {}, how = {}) {
    if (!ndOn()) return orig(opts, how);
    const { by = 'customer', source = 'perso', share = 'cards', days = 90, filter = {} } = opts;
    const [from, to] = plxRange(String(days));
    plx = { q: { source, from, to, by, filter, share, compare: !!store.get('plxCompare', false) }, sort: null, data: null, hist: [], back: how.back || null, nl: ndUi() };
    const dlg = ndDialog(); if (!dlg.open) dlg.showModal(); plx.nl.root = $('.nd-in', dlg);
    plx.nl.root.innerHTML = '<p class="muted nd-loading">Loading…</p>';
    await plxLoad();
  };
}
if (typeof window.plxDraw === 'function') {
  const orig = window.plxDraw;
  window.plxDraw = function nlDrillDraw() { if (plx?.nl) ndDraw(); else orig(); };
}
const ndUi = () => ({ show: 15, find: '', cols: new Set(store.get('ndCols', [])) });

function ndDialog() {
  let d = $('#nl-drill');
  if (d) return d;
  d = document.createElement('dialog'); d.id = 'nl-drill'; d.className = 'nd-panel'; d.setAttribute('aria-label', 'Production runs');
  d.innerHTML = '<div class="nd-in"></div>';
  document.body.append(d);
  // Esc: an open menu first, then the panel
  d.addEventListener('cancel', (e) => { if ($$('.nl-pop:not([hidden])', d).length) { e.preventDefault(); nlKitCloseAll(); } });
  d.addEventListener('close', () => { if (plx?.nl && !plx.nl.page) plx = null; });
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // the dimmed page
  ndWire(d);
  return d;
}
function ndWire(root) {
  root.addEventListener('click', (e) => {
    if (!plx?.nl) return;
    if (e.target.closest('[data-nd="close"]')) { $('#nl-drill')?.close(); return; }
    if (e.target.closest('[data-nd="more-rows"]')) { plx.nl.show = Infinity; ndDraw(); return; }
    if (e.target.closest('[data-nd="page"]')) { const h = ndHref(); $('#nl-drill')?.close(); location.hash = h; return; }
    if (e.target.closest('[data-nd="back-to"]')) { $('#nl-drill')?.close(); plx?.back?.go?.(); return; }
    const c = e.target.closest('[data-nd-col]');
    if (c) { const k = c.dataset.ndCol; if (plx.nl.cols.has(k)) plx.nl.cols.delete(k); else plx.nl.cols.add(k); store.set('ndCols', [...plx.nl.cols]); ndDraw(); return; }
    // a chip taken off steps back out to how it was before looking inside (the grouping, sort and dates then), from
    // Explode's own step-back history; without one, the filter just comes off
    const out = e.target.closest('[data-plx-unfilter], [data-plx-clear]');
    if (out) {
      const want = { ...plx.q.filter }; if (out.dataset.plxUnfilter) delete want[out.dataset.plxUnfilter]; else for (const key of Object.keys(want)) delete want[key];
      const i = plx.hist.map((h) => JSON.stringify(h.q.filter)).lastIndexOf(JSON.stringify(want));
      if (i >= 0 && JSON.stringify(want) !== JSON.stringify(plx.q.filter)) { const h = plx.hist[i]; plx.hist = plx.hist.slice(0, i); plx.q = h.q; plx.sort = h.sort; plxLoad(); return; }
    }
    if (e.target.closest('[data-plx-row], [data-plx-sort], [data-plx-clear], [data-plx-unfilter], [data-plx-back]')) plxClick(e);
  });
  root.addEventListener('change', (e) => { if (plx?.nl) plxChange(e); });
  root.addEventListener('input', (e) => { const f = e.target.closest('[data-nd="find"]'); if (f && plx?.nl) { plx.nl.find = f.value; ndFilterRows(); } });
  root.addEventListener('keydown', (e) => { const r = e.target.closest('tr[data-nd-row]'); if (r && e.key === 'Enter') { e.preventDefault(); r.querySelector('[data-plx-row]')?.click(); } });
}
const ndQuery = () => { const q = plx.q; return { source: q.source, from: q.from, to: q.to, by: q.by, filter: q.filter, share: q.share, compare: !!q.compare }; };
const ndHref = () => `#/runs/${encodeURIComponent(JSON.stringify(ndQuery()))}`;

// a row that looks like bad data: almost no time for its runs (the "678" case), or far faster than the whole
function ndBad(r, T) {
  if (!r.runs) return '';
  if ((r.hours != null && r.hours < Math.max(0.5, r.runs * 0.05)) || (r.avg_run != null && r.avg_run < 1)) return `${pllN(r.runs)} run${r.runs === 1 ? '' : 's'} in ${pllN(r.hours, 1)} hours: check the source`;
  if (T.per_hour && r.per_hour && r.runs >= 3 && r.per_hour > T.per_hour * 8) return `${pllN(r.per_hour)} an hour, ${pllN(r.per_hour / T.per_hour, 0)}× the whole: check the source`;
  return '';
}
// a figure far from the whole: pace at half or under, or double and over; remakes at 3× the whole and 5% or more
function ndFar(r, T, k) {
  if (r.runs < 10) return false;
  if (k === 'pace' && T.pace && r.pace != null) return r.pace <= T.pace * 0.5 || r.pace >= T.pace * 2;
  if (k === 'remade_pct' && r.remade_pct != null) return r.remade_pct >= 5 && r.remade_pct >= (T.remade_pct || 0) * 3;
  return false;
}

function ndDraw() {
  const P = plx.nl; const root = P.root; if (!root) return;
  const where = JSON.stringify([plx.q.by, plx.q.filter, plx.q.source]); if (P.where !== where) { P.where = where; P.find = ''; P.show = 15; } // a new set of rows: the filter box empty, the first 15
  const D = plx.data; const q = plx.q; const otto = D.source === 'otto'; const T = D.total;
  const k = nlParts();
  const dim = D.dims.find((d) => d.key === D.by);
  const unit = otto ? 'items' : 'cards';
  const share = { cards: 'cards_pct', runs: 'runs_pct', hours: 'hours_pct', remade: 'remade_share' }[q.share] || 'cards_pct';
  if (otto && q.share === 'remade') q.share = 'cards';
  if (!plx.sort) plx.sort = { col: { cards: 'cards', runs: 'runs', hours: 'hours', remade: 'remade' }[q.share] || 'cards', dir: -1 };
  // the columns: the grouped item, cards, the share, runs, hours, cards/h, avg run, pace, remakes; more behind Columns;
  // comparing, the change in cards, cards/h and pace (as today)
  const cmp = D.prev && D.rows.some((r) => r.chg);
  const cols = [['runs', 'Runs'], ['hours', 'Hours', 1], ['per_hour', otto ? 'Items/h' : 'Cards/h'], ['avg_run', 'Avg run'], ...(otto ? [] : [['pace', 'Pace'], ['remade_pct', 'Remakes']]),
    ...ND.extra.filter(([c]) => P.cols.has(c)).map(([c, l]) => [c, c === 'avg_cards' && otto ? 'Avg items' : l]),
    ...(cmp ? ['cards', 'per_hour', ...(otto ? [] : ['pace'])].map((c) => [`chg.${c}`, `${{ cards: otto ? 'Items' : 'Cards', per_hour: otto ? 'Items/h' : 'Cards/h', pace: 'Pace' }[c]} ±`]) : [])];
  const fmt = (r, c) => {
    if (c.startsWith('chg.')) return plxChg(r, c.slice(4));
    const v = r[c]; if (v === null || v === undefined) return '—';
    if (c === 'avg_run') return fmtSpan(v);
    if (c === 'pace' || c === 'remade_pct') return `${pllN(v, c === 'remade_pct' ? 1 : 0)}%`;
    return pllN(v, c === 'hours' ? 1 : 0);
  };
  const cell = (r, c) => { const far = ndFar(r, T, c); return `<td class="num ${far ? 'nd-far' : ''}">${far ? `${nlSym('warn')}<span class="nl-sr">far from the whole: </span>` : ''}${fmt(r, c)}</td>`; };
  const arrow = (c) => (plx.sort?.col === c ? `<span class="nd-sortmark" aria-hidden="true">${plx.sort.dir > 0 ? '▲' : '▼'}</span>` : '');
  const sortAttr = (c) => `data-plx-sort="${c}" aria-sort="${plx.sort?.col === c ? (plx.sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"`;
  const maxShare = Math.max(1, ...D.rows.map((r) => r[share] || 0));
  const rows = plxRowsSorted();
  const shown = P.find ? rows : rows.slice(0, P.show);
  const plural = (dim?.label || 'row').toLowerCase().replace(/y$/, 'ie');
  const sortedBy = plx.sort?.col === 'label' ? 'name' : ({ cards: unit, runs: 'runs', hours: 'hours', remade: 'remakes', remade_pct: 'remakes', per_hour: `${unit} an hour`, pace: 'pace', avg_run: 'average run' }[plx.sort?.col] || plx.sort?.col || unit);

  // the drill path
  const chips = `<button type="button" class="nd-chip ${D.filter_labels.length ? '' : 'on'}" data-plx-clear ${D.filter_labels.length ? 'title="Back out to all runs"' : 'aria-current="true"'}>All runs</button>
    ${D.filter_labels.map((f, i) => `<span class="nd-chev" aria-hidden="true">›</span><span class="nd-chip on">${esc(f.dim_label)}: <b>${esc(f.label)}</b>${f.name ? ` <span class="nd-chip-n">${esc(f.name)}</span>` : ''}
      <button type="button" class="nd-chip-x" data-plx-unfilter="${esc(f.dim)}" aria-label="Step back out of ${esc(f.label)}" title="Step back out">${nlSym('x')}</button></span>`).join('')}`;
  // Group by: Customer, Machine, Shift, the rest under More
  const dims = D.dims.filter((d) => !(d.key in q.filter)).filter((d) => !otto || !['kind', 'card', 'size'].includes(d.key));
  const main3 = ['customer', 'machine', 'shift'].map((key) => dims.find((d) => d.key === key)).filter(Boolean);
  const rest = dims.filter((d) => !main3.includes(d));
  const groupBy = (v) => { plxPush(); q.by = v; plx.sort = null; plxLoad(); };
  const inRest = rest.find((d) => d.key === D.by);
  const moreMenu = rest.length ? `<div class="nl-more nd-more"><button type="button" class="nl-btn ${inRest ? 'on' : ''}" data-nd-moretog aria-haspopup="menu" aria-expanded="false">${inRest ? esc(inRest.label) : 'More'} ${nlSym('down', 'nd-caret')}</button>
      <div class="nl-pop nl-menu" role="menu" hidden>${rest.map((d) => `<button type="button" role="menuitemradio" aria-checked="${d.key === D.by}" data-nd-by="${d.key}">${esc(d.label)}</button>`).join('')}</div></div>` : '';
  const tiles = k.kpis([
    { label: 'Runs', value: pllN(T.runs), sub: `${pllN(T.days)} days with runs` },
    { label: otto ? 'Items' : 'Cards', value: pllN(T.cards), sub: `${pllN(T.avg_cards)} a run` },
    { label: 'Hours', value: pllN(T.hours, 1), sub: T.avg_run ? `${fmtSpan(T.avg_run)} a run` : '' },
    { label: otto ? 'Items an hour' : 'Cards an hour', value: pllN(T.per_hour) },
    ...(otto ? [] : [{ label: 'Pace', value: T.pace === null ? '—' : `${pllN(T.pace)}%`, sub: 'against learned speeds' }, { label: 'Remakes', value: T.remade_pct === null ? '—' : `${pllN(T.remade_pct, 1)}%`, sub: `${pllN(T.remade)} cards` }]),
  ]);
  const tileChg = cmp || T.chg ? `<p class="nd-cmp small">± against the ${D.days} day${D.days === 1 ? '' : 's'} before (${esc(fmtDate(`${D.prev.from}T12:00`))} to ${esc(fmtDate(`${D.prev.to}T12:00`))}): runs ${plxChg(T, 'runs')} · ${unit} ${plxChg(T, 'cards')} · ${unit} an hour ${plxChg(T, 'per_hour')}${otto ? '' : ` · pace ${plxChg(T, 'pace')}`}</p>` : '';
  const period = k.period({ value: { from: q.from, to: q.to }, label: `${nlRangeLabel({ from: q.from, to: q.to })} · ${D.days} day${D.days === 1 ? '' : 's'}`,
    onChange: ({ from, to }) => { plxPush(); q.from = from; q.to = to; plxLoad(); },
    step: (v, dir) => { const n = D.days; return { from: nlAddDays(v.from, dir * n), to: nlAddDays(v.to, dir * n) }; },
    presets: PLX.quick.map(([key, l]) => { const [from, to] = plxRange(key); return { label: l, from, to }; }) });
  const measures = Object.entries({ cards: otto ? 'Items' : 'Cards', runs: 'Runs', hours: 'Hours', ...(otto ? {} : { remade: 'Remakes' }) });
  // a week far above the usual (3× the middle week or more: bad data in it) is marked, and the bars are sized on the others
  const tr = D.trend; const mid = [...tr.map((t) => t.per_hour || 0)].sort((a, b) => a - b)[Math.floor(tr.length / 2)] || 0;
  const odd = (t) => tr.length >= 3 && mid > 0 && (t.per_hour || 0) >= mid * 3;
  const trMax = Math.max(1, ...tr.filter((t) => !odd(t)).map((t) => t.per_hour || 0));
  const trLabel = (l) => `${Number(l.slice(8))}/${Number(l.slice(5, 7))}`;
  const more = k.more([{ label: 'Export this view to CSV', run: () => { const b = document.createElement('button'); b.dataset.plxCsv = ''; plxClick({ target: b }); } },
    { label: 'Copy link to this view', run: () => { const u = `${location.origin}${location.pathname}${ndHref()}`; navigator.clipboard?.writeText(u).then(() => toast('Link copied'), () => toast(u)); } }]);

  root.innerHTML = `
    <header class="nd-head">
      <div class="nd-title"><h2>${otto ? 'Matching' : 'Production'} runs</h2><span class="nd-chev" aria-hidden="true">›</span>${chips}
        <span class="nd-hint">${D.rows.length ? 'select › on a row to look inside it' : ''}</span></div>
      <div class="nd-acts">${plx.back && !P.page ? `<button type="button" class="nl-btn" data-nd="back-to">Back to ${esc(plx.back.label)}</button>` : ''}
        ${P.page ? '' : '<button type="button" class="nl-btn" data-nd="page">Open as a page</button>'}${more}
        ${P.page ? '' : `<button type="button" class="nl-btn nl-icon" data-nd="close" aria-label="Close">${nlSym('x')}</button>`}</div>
    </header>
    <div class="nd-filters">${period}
      <div class="nd-group"><span class="nd-lab">Group by</span>${main3.length ? k.seg({ items: main3.map((d) => [d.key, d.label]), value: inRest ? '' : D.by, onChange: groupBy, label: 'Group by' }) : ''}${moreMenu}</div>
      <label class="nd-src"><span class="nl-sr">Runs from</span><select name="source" class="nl-ctx"><option value="perso" ${otto ? '' : 'selected'}>Runs from: Perso (cards)</option><option value="otto" ${otto ? 'selected' : ''}>Runs from: Matching (items)</option></select></label>
      <label class="nd-cmpbox"><input type="checkbox" name="compare" ${q.compare ? 'checked' : ''}> Compare with the period before</label>
    </div>
    ${tiles}${tileChg}
    <div class="nd-grid">
      <section class="nl-card nd-tablecard">
        <div class="nd-th"><h3>By ${esc((dim?.label || '').toLowerCase())} <span class="nd-sub">sorted by ${esc(sortedBy)}</span></h3>
          <span class="nd-sp"></span>
          <input type="search" class="nd-find" data-nd="find" placeholder="Filter ${esc(plural)}s…" aria-label="Filter the rows" value="${esc(P.find)}">
          <span class="nd-lab">Measure</span>${k.seg({ items: measures, value: q.share, onChange: (v) => { q.share = v; plx.sort = null; ndDraw(); }, label: 'Measure' })}
          <div class="nl-more nd-colsm"><button type="button" class="nl-btn" data-nd-moretog aria-haspopup="menu" aria-expanded="false">Columns ${nlSym('down', 'nd-caret')}</button>
            <div class="nl-pop nl-menu" role="menu" hidden>${ND.extra.map(([c, l]) => `<button type="button" role="menuitemcheckbox" aria-checked="${P.cols.has(c)}" data-nd-col="${c}"><span class="nl-menu-tick" aria-hidden="true">${P.cols.has(c) ? '✓' : ''}</span>${esc(c === 'avg_cards' && otto ? 'Avg items' : l)}</button>`).join('')}</div></div>
        </div>
        ${D.rows.length ? `<div class="nd-tablewrap"><table class="nd-t">
          <thead><tr><th scope="col" ${sortAttr('label')}><button type="button" class="nd-sort">${esc(dim?.label || '')}${arrow('label')}</button></th>
            <th scope="col" class="num" ${sortAttr('cards')}><button type="button" class="nd-sort">${otto ? 'Items' : 'Cards'}${arrow('cards')}</button></th>
            <th scope="col" class="nd-sharecol">Share of ${esc(measures.find(([m]) => m === q.share)?.[1].toLowerCase() || unit)}</th>
            ${cols.map(([c, l]) => `<th scope="col" class="num" ${sortAttr(c)}><button type="button" class="nd-sort">${esc(l)}${arrow(c)}</button></th>`).join('')}<th scope="col"><span class="nl-sr">Look inside</span></th></tr></thead>
          <tbody>${shown.map((r) => { const bad = ndBad(r, T);
            return `<tr data-nd-row="${esc(r.key)}" class="${bad ? 'warn' : ''} ${r.gone ? 'nd-gone' : ''}" data-nd-text="${esc(`${r.label} ${r.name || ''}`.toLowerCase())}">
              <td class="nd-name"><b>${esc(r.label)}</b>${r.name ? ` <span class="nd-nm">${esc(r.name)}</span>` : ''}${r.gone ? ' <span class="nd-nm">none now</span>' : ''}${bad ? `<div class="nl-why">${nlSym('warn')}${esc(bad)}</div>` : ''}</td>
              <td class="num"><b>${pllN(r.cards)}</b></td>
              <td class="nd-share"><span class="nd-bar" aria-hidden="true"><span style="width:${Math.max(0, ((r[share] || 0) / maxShare) * 100)}%"></span></span><span class="nd-pct">${r[share] == null ? '—' : `${pllN(r[share], 1)}%`}</span></td>
              ${cols.map(([c]) => cell(r, c)).join('')}
              <td class="nd-go"><button type="button" class="nl-btn nl-icon" data-plx-row="${esc(r.key)}" aria-label="Look inside ${esc(r.label)}" title="Look inside">›</button></td></tr>`; }).join('')}</tbody>
          <tfoot><tr><td><b>Total</b></td><td class="num"><b>${pllN(T.cards)}</b></td><td></td>${cols.map(([c]) => `<td class="num"><b>${fmt(T, c)}</b></td>`).join('')}<td></td></tr></tfoot>
        </table></div>
        ${!P.find && rows.length > shown.length ? `<button type="button" class="nl-link nd-morerows" data-nd="more-rows">Show all ${pllN(rows.length)} ${esc(plural)}s</button>` : ''}
        <p class="nd-none" hidden>No ${esc(plural)}s match.</p>`
        : `<p class="nl-empty">No runs ${D.window?.runs ? 'match these filters' : 'in these dates'}.</p>`}
      </section>
      <section class="nl-card nd-time">
        <h3>Over time</h3><p class="nd-sub">${unit} an hour by ${esc(D.trend_step)}${otto ? '' : ', then pace'}</p>
        ${tr.length ? `<ul class="nd-weeks">${tr.map((t) => `<li class="${odd(t) ? 'nd-odd' : ''}" ${odd(t) ? 'title="Far above the other weeks: something in it looks like bad data"' : ''}><span class="nd-wk">${esc(trLabel(t.label))}</span><span class="nd-wbar" aria-hidden="true"><span style="width:${Math.min(100, ((t.per_hour || 0) / trMax) * 100)}%"></span></span><b>${odd(t) ? `${nlSym('warn')}<span class="nl-sr">far above the other weeks: </span>` : ''}${pllN(t.per_hour)}</b>${otto ? '' : `<span class="nd-wp">${t.pace == null ? '—' : `${pllN(t.pace)}%`}</span>`}</li>`).join('')}</ul>` : '<p class="nl-empty">No runs.</p>'}
      </section>
    </div>
    <p class="nd-foot">Shares are of the runs shown.${otto ? '' : ' Pace is against the learned speeds.'} Anomalies are left out.</p>`;
  k.wire(root);
  // the two menus here (More, Columns) open and close like the ⋯ menu
  for (const b of $$('[data-nd-moretog]', root)) b.onclick = () => { const p = b.nextElementSibling; const open = p.hidden; nlKitCloseAll(); p.hidden = !open; b.setAttribute('aria-expanded', String(open)); if (open) p.querySelector('button')?.focus(); };
  for (const b of $$('[data-nd-by]', root)) b.onclick = () => { nlKitCloseAll(); groupBy(b.dataset.ndBy); };
  ndFilterRows();
  const dlg = $('#nl-drill'); if (dlg && !P.page) dlg.setAttribute('aria-label', `${otto ? 'Matching' : 'Production'} runs`);
}
// the filter box narrows the rows as you type (the table isn't drawn again, so the box keeps its cursor)
function ndFilterRows() {
  const P = plx?.nl; if (!P?.root) return; const f = P.find.trim().toLowerCase(); let n = 0;
  for (const tr of $$('tbody tr[data-nd-row]', P.root)) { const hit = !f || tr.dataset.ndText.includes(f); tr.hidden = !hit; if (hit) n++; }
  const none = $('.nd-none', P.root); if (none) none.hidden = n > 0;
}

// "Open as a page": #/runs/<query> draws the same in the page, with the header's own title
async function nlDrillPage(arg) {
  let q = {}; try { q = JSON.parse(decodeURIComponent(arg || '')) || {}; } catch { q = {}; }
  const [from, to] = plxRange('90');
  plx = { q: { source: q.source === 'otto' ? 'otto' : 'perso', from: q.from || from, to: q.to || to, by: q.by || 'customer', filter: q.filter || {}, share: q.share || 'cards', compare: !!q.compare }, sort: null, data: null, hist: [], back: null, nl: { ...ndUi(), page: true } };
  const m = main(); m.innerHTML = '<div class="nd-in nd-page"><p class="muted">Loading…</p></div>';
  plx.nl.root = $('.nd-in', m); ndWire(plx.nl.root);
  if (typeof nlPageHead === 'function') { const h = nlPageHead(); h.hidden = true; }
  await plxLoad();
}
