'use strict';
// ✨ The new layout (trial), phase 2: the pieces every page is built from, so each page has the same three rows
// (header · view tabs · toolbar) and the same cards, tables, figures, period control and ⋯ menu. Only used while
// the trial is on. A page draws with one set of parts per render:
//
//   const k = nlParts();
//   main().innerHTML = `<div class="nl-page">${k.header({ … })}${k.tabs({ … })}${k.toolbar({ … })}${k.kpis([…])}…</div>`;
//   k.wire(main());
//
// Every callback (onChange, run…) is kept by the parts and called from one listener on the page, so a page that
// draws itself again simply makes new parts. Text passed as `html` is used as it is (the page escapes it);
// everything else is escaped here.

const nlDay = (d) => { const x = d instanceof Date ? new Date(d) : new Date(`${d}T12:00:00`); x.setHours(12, 0, 0, 0); return x; };
const nlIso = (d) => { const x = nlDay(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const nlAddDays = (d, n) => { const x = nlDay(d); x.setDate(x.getDate() + n); return nlIso(x); };
const NL_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NL_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// a range in words: "Tue 15 Dec 2026", "14 – 20 Dec 2026", "28 Nov – 4 Dec 2026", "December 2026"
function nlRangeLabel({ from, to }) {
  const a = nlDay(from); const b = nlDay(to || from);
  if (nlIso(a) === nlIso(b)) return `${NL_DOW[a.getDay()]} ${a.getDate()} ${NL_MON[a.getMonth()]} ${a.getFullYear()}`;
  const monthEnd = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate();
  if (a.getDate() === 1 && b.getDate() === monthEnd && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.toLocaleString('en-GB', { month: 'long' })} ${a.getFullYear()}`;
  if (a.getFullYear() !== b.getFullYear()) return `${a.getDate()} ${NL_MON[a.getMonth()]} ${a.getFullYear()} – ${b.getDate()} ${NL_MON[b.getMonth()]} ${b.getFullYear()}`;
  if (a.getMonth() !== b.getMonth()) return `${a.getDate()} ${NL_MON[a.getMonth()]} – ${b.getDate()} ${NL_MON[b.getMonth()]} ${b.getFullYear()}`;
  return `${a.getDate()} – ${b.getDate()} ${NL_MON[b.getMonth()]} ${b.getFullYear()}`;
}
// the range before or after: a whole month moves by a month, anything else by its own length
function nlRangeStep({ from, to }, dir) {
  const a = nlDay(from); const b = nlDay(to || from);
  const monthEnd = (y, m) => new Date(y, m + 1, 0).getDate();
  if (a.getDate() === 1 && b.getDate() === monthEnd(b.getFullYear(), b.getMonth())) {
    const months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
    const s = new Date(a.getFullYear(), a.getMonth() + dir * months, 1, 12); const e = new Date(s.getFullYear(), s.getMonth() + months, 0, 12);
    return { from: nlIso(s), to: nlIso(e) };
  }
  const days = Math.round((b - a) / 86400000) + 1;
  return { from: nlAddDays(a, dir * days), to: nlAddDays(b, dir * days) };
}
// presets most pages want (a page can pass its own)
function nlPresets(today = new Date()) {
  const t = nlIso(today); const d = nlDay(today); const dow = (d.getDay() + 6) % 7; // Monday first
  const mon = nlAddDays(t, -dow);
  return [
    { label: 'Today', from: t, to: t },
    { label: 'This week', from: mon, to: nlAddDays(mon, 6) },
    { label: 'Last week', from: nlAddDays(mon, -7), to: nlAddDays(mon, -1) },
    { label: 'Last 4 weeks', from: nlAddDays(mon, -28), to: nlAddDays(mon, -1) },
    { label: 'This month', from: nlIso(new Date(d.getFullYear(), d.getMonth(), 1)), to: nlIso(new Date(d.getFullYear(), d.getMonth() + 1, 0)) },
    { label: 'Last month', from: nlIso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), to: nlIso(new Date(d.getFullYear(), d.getMonth(), 0)) },
  ];
}

const NL_SYM = { // state is never colour alone: a symbol with it
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', warn: 'M12 4l9 16H3zM12 10v4M12 17v.5', ok: 'M5 12l4 4 10-10', bad: 'M12 4l9 16H3zM12 10v4M12 17v.5', info: 'M12 8v.5M12 11v6',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19 12l2-1-1-3-2 .2-1.3-1.3.2-2-3-1-1 2h-1.8l-1-2-3 1 .2 2L5.8 7.2 3.8 7 3 10l2 1v1.9l-2 1 .8 3 2-.2 1.3 1.3-.2 2 3 1 1-2h1.8l1 2 3-1-.2-2 1.3-1.3 2 .2 1-3-2-1z',
  more: 'M5 12h.01M12 12h.01M19 12h.01', prev: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6', refresh: 'M20 11a8 8 0 10-2.3 5.7M20 5v6h-6', x: 'M6 6l12 12M18 6L6 18', cal: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
};
const nlSym = (k, cls = '') => `<svg class="nl-sym ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${NL_SYM[k] || NL_SYM.info}"/></svg>`;

function nlParts() {
  const fns = []; const reg = (f) => (typeof f === 'function' ? fns.push(f) - 1 : -1);
  const on = (f) => (f ? ` data-nlk="${reg(f)}"` : '');
  const parts = {
    // a segmented choice (stream, report, mode): role=radiogroup, ←/→ move
    seg({ items, value, onChange, label = '', cls = '' }) {
      const go = reg((el) => { if (el.dataset.v !== String(value)) onChange?.(el.dataset.v); });
      return `<div class="nl-seg ${cls}" role="radiogroup"${label ? ` aria-label="${esc(label)}"` : ''}>${items.map(([k, l, extra]) => `<button type="button" role="radio" aria-checked="${String(k) === String(value)}" tabindex="${String(k) === String(value) ? 0 : -1}" data-nlk="${go}" data-v="${esc(k)}">${esc(l)}${extra != null ? ` <span class="nl-seg-n">${esc(extra)}</span>` : ''}</button>`).join('')}</div>`;
    },
    // row 1: title, stream, one context control · freshness, Refresh, the one primary action, the gear, ⋯
    // side: a button apart (or several), e.g. Production's Insights and Personnel
    header({ title, stream, context = '', fresh, side, refresh, primary, gear, more }) {
      return `<header class="nl-head">
        <div class="nl-head-l"><h1>${esc(title)}</h1>${stream ? parts.seg({ ...stream, label: stream.label || 'Stream', cls: 'nl-stream' }) : ''}${context}</div>
        <div class="nl-head-r">
          ${fresh ? `<span class="nl-fresh ${fresh.warn ? 'warn' : ''}"${fresh.tip ? ` title="${esc(fresh.tip)}"` : ''}>${fresh.warn ? nlSym('warn') : ''}${esc(fresh.text)}</span>` : ''}
          ${[].concat(side || []).map((sd) => `<button type="button" class="nl-btn nl-side-btn"${on(sd.run)} aria-pressed="${!!sd.pressed}"${sd.title ? ` title="${esc(sd.title)}"` : ''}>${esc(sd.label)}</button>`).join('')}
          ${refresh ? `<button type="button" class="nl-btn"${on(refresh.run || refresh)}${refresh.disabled ? ' disabled' : ''}>${nlSym('refresh')}${esc(refresh.label || 'Refresh')}</button>` : ''}
          ${primary ? `<button type="button" class="nl-btn nl-primary"${on(primary.run)}>${esc(primary.label)}</button>` : ''}
          ${gear ? `<button type="button" class="nl-btn nl-icon"${on(gear.run || gear)} aria-label="${esc(gear.title || `${title} settings`)}" title="${esc(gear.title || `${title} settings`)}">${nlSym('gear')}</button>` : ''}
          ${more !== false ? parts.more(more || []) : ''}
        </div></header>`;
    },
    // the ⋯ menu: the page's export first, then its secondary actions, then Copy link and Print (always)
    more(items = []) {
      const std = [{ label: 'Copy link to this view', run: () => { navigator.clipboard?.writeText(location.href).then(() => toast('Link copied'), () => toast(location.href)); } }, { label: 'Print', run: () => window.print() }];
      const all = [...items, ...(items.length ? ['sep'] : []), ...std];
      const tog = reg((el) => { const p = el.nextElementSibling; const open = p.hidden; nlKitCloseAll(); p.hidden = !open; el.setAttribute('aria-expanded', String(open)); if (open) p.querySelector('button, a')?.focus(); });
      return `<div class="nl-more"><button type="button" class="nl-btn nl-icon" data-nlk="${tog}" aria-haspopup="menu" aria-expanded="false" aria-label="More for this view" title="More">${nlSym('more')}</button>
        <div class="nl-pop nl-menu" role="menu" hidden>${all.map((it) => (it === 'sep' ? '<hr>' : it.heading ? `<div class="nl-menu-h" role="presentation">${esc(it.heading)}</div>`
          : it.checked !== undefined ? `<button type="button" role="menuitemradio" aria-checked="${!!it.checked}" class="nl-menu-radio" data-nlk="${reg(() => { nlKitCloseAll(); if (!it.checked) it.run(); })}"><span class="nl-menu-tick" aria-hidden="true">${it.checked ? '✓' : ''}</span>${esc(it.label)}${it.sub ? `<span class="nl-menu-sub">${esc(it.sub)}</span>` : ''}</button>`
          : it.href
          ? `<a role="menuitem" href="${esc(it.href)}"${it.download ? ' download' : ''} data-nlk="${reg(() => nlKitCloseAll())}">${esc(it.label)}</a>`
          : `<button type="button" role="menuitem"${it.disabled ? ' disabled' : ''} data-nlk="${reg(() => { nlKitCloseAll(); it.run(); })}">${esc(it.label)}</button>`)).join('')}</div></div>`;
    },
    // row 2: underlined view tabs (one row), something on the right (Production: the scan field)
    tabs({ items, value, onChange, right = '', label = 'Views' }) {
      const go = reg((el) => { if (el.dataset.v !== String(value)) onChange?.(el.dataset.v); });
      return `<div class="nl-tabs-row"><div class="nl-tabs" role="tablist" aria-label="${esc(label)}">${items.map(([k, l, n]) => `<button type="button" role="tab" aria-selected="${String(k) === String(value)}" tabindex="${String(k) === String(value) ? 0 : -1}" data-nlk="${go}" data-v="${esc(k)}">${esc(l)}${n != null ? ` <span class="nl-tab-n">${esc(n)}</span>` : ''}</button>`).join('')}</div>${right ? `<div class="nl-tabs-r">${right}</div>` : ''}</div>`;
    },
    // row 3 (only when the view needs it): a mode switch on the left, the period on the right
    toolbar({ left = '', right = '' }) { return `<div class="nl-toolbar"><div class="nl-tb-l">${left}</div><div class="nl-tb-r">${right}</div></div>`; },
    // one period control everywhere: ‹ the range (presets and a custom range) ›
    period({ value, onChange, presets = nlPresets(), step, custom = true, label, arrows = true }) {
      const move = (dir) => reg(() => onChange(step ? step(value, dir) : nlRangeStep(value, dir)));
      const tog = reg((el) => { const p = el.nextElementSibling; const open = p.hidden; nlKitCloseAll(); p.hidden = !open; el.setAttribute('aria-expanded', String(open)); if (open) p.querySelector('button')?.focus(); });
      const pick = reg((el) => { nlKitCloseAll(); const pr = presets[Number(el.dataset.i)]; onChange({ from: pr.from, to: pr.to }); });
      const apply = reg((el) => { const box = el.closest('.nl-pop'); const f = $('[data-nl-from]', box).value; const t = $('[data-nl-to]', box).value || f; if (!f) return; nlKitCloseAll(); onChange(f <= t ? { from: f, to: t } : { from: t, to: f }); });
      const cur = presets.findIndex((p) => p.from === value.from && p.to === value.to);
      return `<div class="nl-period" role="group" aria-label="Period">
        ${arrows ? `<button type="button" class="nl-btn nl-icon" data-nlk="${move(-1)}" aria-label="Previous period">${nlSym('prev')}</button>` : ''}
        <div class="nl-period-mid"><button type="button" class="nl-btn nl-range" data-nlk="${tog}" aria-haspopup="dialog" aria-expanded="false">${nlSym('cal')}<span>${esc(label || nlRangeLabel(value))}</span></button>
          <div class="nl-pop nl-period-pop" role="dialog" aria-label="Choose a period" hidden>
            ${presets.length ? `<div class="nl-presets">${presets.map((p, i) => `<button type="button" data-nlk="${pick}" data-i="${i}" aria-pressed="${i === cur}">${esc(p.label)}</button>`).join('')}</div>` : ''}
            ${custom ? `<div class="nl-custom"><label>From <input type="date" data-nl-from value="${esc(value.from)}"></label><label>To <input type="date" data-nl-to value="${esc(value.to || value.from)}"></label><button type="button" class="nl-btn nl-primary-s" data-nlk="${apply}">Show</button></div>` : ''}
          </div></div>
        ${arrows ? `<button type="button" class="nl-btn nl-icon" data-nlk="${move(1)}" aria-label="Next period">${nlSym('next')}</button>` : ''}</div>`;
    },
    // the KPI strip: one row of tiles, the same place and size on every view of a module; one that needs
    // attention is amber with a mark and says why
    kpis(tiles) {
      return `<div class="nl-kpis" style="--n:${tiles.length}">${tiles.map((t) => {
        const tag = t.run ? 'button' : t.href ? 'a' : 'div';
        return `<${tag} class="nl-kpi ${t.warn ? 'warn' : ''} ${t.ok ? 'ok' : ''}"${t.run ? ` type="button"${on(t.run)}` : ''}${t.href ? ` href="${esc(t.href)}"` : ''}${t.title ? ` title="${esc(t.title)}"` : ''}>
          <span class="nl-kpi-l">${esc(t.label)}</span><span class="nl-kpi-v">${t.warn ? nlSym('warn') : ''}${esc(t.value ?? '—')}</span>${t.sub ? `<span class="nl-kpi-s">${esc(t.sub)}</span>` : ''}</${tag}>`;
      }).join('')}</div>`;
    },
    // a rounded panel with a plain heading
    card({ title, right = '', body = '', id = '', cls = '' }) {
      return `<section class="nl-card ${cls}"${id ? ` id="${esc(id)}"` : ''}>${title || right ? `<div class="nl-card-h">${title ? `<h2>${esc(title)}</h2>` : ''}${right ? `<div class="nl-card-r">${right}</div>` : ''}</div>` : ''}${body}</section>`;
    },
    // a table: text left, numbers right, a muted header; rows read as text. A row with `warn` is amber and says
    // why under its first cell; a row with `run` is selectable (Enter or click) and opens its details.
    table({ cols, rows, empty = 'Nothing here', label = '', selected }) {
      if (!rows.length) return `<p class="nl-empty">${esc(empty)}</p>`;
      return `<div class="nl-table-wrap"><table class="nl-table"${label ? ` aria-label="${esc(label)}"` : ''}><thead><tr>${cols.map((c) => `<th scope="col" class="${c.num ? 'num' : ''}"${c.w ? ` style="width:${esc(c.w)}"` : ''}>${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr class="${r.warn ? 'warn' : ''} ${r.run ? 'sel' : ''} ${selected != null && r.id === selected ? 'on' : ''}"${r.run ? ` tabindex="0"${on(r.run)} aria-selected="${selected != null && r.id === selected}"` : ''}>${r.cells.map((c, i) => `<td class="${cols[i]?.num ? 'num' : ''}">${c}${i === 0 && r.warn && typeof r.warn === 'string' ? `<div class="nl-why">${nlSym('warn')}${esc(r.warn)}</div>` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    },
    // a list with the details of what's selected beside it (below it on a narrow screen), not in a pop-up
    split({ list, detail, onClose, title = 'Details' }) {
      return `<div class="nl-split ${detail ? 'open' : ''}"><div class="nl-split-list">${list}</div>${detail ? `<aside class="nl-detail" aria-label="${esc(title)}"><button type="button" class="nl-btn nl-icon nl-detail-x"${on(onClose)} aria-label="Close the details">${nlSym('x')}</button>${detail}</aside>` : ''}</div>`;
    },
    // a state as words and a mark, never colour alone
    chip(text, tone = '') { return `<span class="nl-chip ${esc(tone)}">${tone === 'warn' || tone === 'bad' ? nlSym('warn') : tone === 'ok' ? nlSym('ok') : ''}${esc(text)}</span>`; },
    wire(root) {
      root.__nlk = fns;
      if (root.__nlkOn) return; root.__nlkOn = true;
      root.addEventListener('click', (e) => { const el = e.target.closest('[data-nlk]'); if (!el || !root.contains(el) || el.disabled) return; const f = root.__nlk?.[Number(el.dataset.nlk)]; if (!f) return; if (el.tagName === 'A' && !el.getAttribute('href')?.startsWith('#')) return void f(el, e); e.preventDefault?.(); f(el, e); });
      root.addEventListener('keydown', (e) => {
        const r = e.target.closest('tr[data-nlk]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); root.__nlk?.[Number(r.dataset.nlk)]?.(r, e); return; }
        // ←/→ along a segmented control or the tabs (and choose), ↑/↓ along a table's rows
        const g = e.target.closest('.nl-seg, .nl-tabs');
        if (g && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { const bs = [...g.querySelectorAll('button')]; const i = bs.indexOf(e.target); const n = bs[(i + (e.key === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length]; if (n) { e.preventDefault(); n.focus(); n.click(); } return; }
        if (r && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { const n = e.key === 'ArrowDown' ? r.nextElementSibling : r.previousElementSibling; if (n?.matches('tr[data-nlk]')) { e.preventDefault(); n.focus(); } }
      });
    },
  };
  return parts;
}
function nlKitCloseAll() { $$('.nl-pop').forEach((p) => { p.hidden = true; }); $$('.nl-more > button, .nl-range').forEach((b) => b.setAttribute('aria-expanded', 'false')); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.nl-pop, .nl-more > button, .nl-range')) nlKitCloseAll(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('.nl-pop:not([hidden])')) { const b = $('.nl-pop:not([hidden])').previousElementSibling; nlKitCloseAll(); b?.focus(); } });

// ---- the preview page (#/nl-kit): every piece, with made-up figures, to review the pattern itself -------
const nlKitState = { stream: 'perso', tab: 'now', mode: 'jobs', period: null, sel: null };
async function nlKitPage() {
  const st = nlKitState; st.period ||= nlPresets()[1];
  const k = nlParts(); const again = () => nlKitPage();
  const rows = [
    { id: 1, cut: '12:00', open: 1450, jobs: 3, done: 900, pct: 38, ship: 'DHL', proj: '11:40' },
    { id: 2, cut: '16:00', open: 2100, jobs: 5, done: 400, pct: 16, ship: 'UPS', proj: '17:05', warn: 'Projected 1 h 5 min after the cut-off' },
    { id: 3, cut: '17:00', open: 600, jobs: 1, done: 600, pct: 50, ship: 'Post', proj: '15:20' },
  ];
  const bar = (p) => `<span class="nl-bar" role="img" aria-label="${p}% done"><span style="width:${p}%"></span></span> ${p}%`;
  const sel = rows.find((r) => r.id === st.sel);
  main().innerHTML = `<div class="nl-page">
    <p class="nl-note">${nlSym('info')}A preview of the pieces the new layout builds pages from, with made-up figures. Nothing here is real data.</p>
    ${k.header({ title: 'Page title', stream: { items: [['perso', 'Perso'], ['otto', 'Matching'], ['disp', 'Dispatch']], value: st.stream, onChange: (v) => { st.stream = v; again(); } },
      context: '<select class="nl-ctx" aria-label="Order"><option>BAU</option><option>FIFO</option></select>',
      fresh: { text: 'Data saved today 10:00', tip: 'the source file\'s name goes here' }, refresh: () => toast('Refresh'), primary: { label: 'Primary action', run: () => toast('The one primary action') },
      gear: { run: () => toast('The settings for this module'), title: 'Settings' },
      more: [{ label: 'Export this view to Excel', run: () => toast('The same file as today') }, { label: 'A secondary action', run: () => toast('Secondary') }] })}
    ${k.tabs({ items: [['now', 'Now'], ['schedule', 'Schedule'], ['history', 'History'], ['insights', 'Insights']], value: st.tab, onChange: (v) => { st.tab = v; again(); },
      right: '<label class="nl-scan"><span class="nl-sr">Scan or type a work order or card</span><input type="text" placeholder="Scan or type a work order or card" disabled><kbd>F</kbd></label>' })}
    ${k.toolbar({ left: k.seg({ items: [['jobs', 'Finished jobs'], ['runs', 'Runs, planned vs actual']], value: st.mode, onChange: (v) => { st.mode = v; again(); }, label: 'Report' }),
      right: k.period({ value: st.period, onChange: (v) => { st.period = v; again(); } }) })}
    ${k.kpis([{ label: 'In progress', value: '4,700', sub: '4 jobs running' }, { label: 'Due today', value: '1,450', sub: '3 jobs' }, { label: 'Due tomorrow', value: '2,100' },
      { label: 'Overdue', value: '600', sub: '2 jobs', warn: true, title: 'Needs attention' }, { label: 'Done today', value: '900', ok: true }, { label: 'Scrap today', value: '0.4%' }])}
    ${k.split({
      list: k.card({ title: 'Cut-offs still open', right: '<button type="button" class="nl-link">Show 2 completed cut-offs</button>', body: k.table({ label: 'Cut-offs',
        cols: [{ label: 'Cut-off' }, { label: 'Open', num: true }, { label: 'Done', num: true }, { label: 'Progress', w: '24%' }, { label: 'Shipper' }, { label: 'Projected', num: true }],
        rows: rows.map((r) => ({ id: r.id, warn: r.warn, run: () => { st.sel = st.sel === r.id ? null : r.id; again(); }, cells: [`<b>${r.cut}</b>`, `${r.open.toLocaleString('en-GB')} <span class="muted small">${r.jobs} job${r.jobs === 1 ? '' : 's'}</span>`, r.done.toLocaleString('en-GB'), bar(r.pct), esc(r.ship), r.warn ? `<span class="nl-amber">${r.proj}</span>` : r.proj] })), selected: st.sel }) }),
      detail: sel ? `<h2>Cut-off ${sel.cut}</h2>${k.chip(sel.warn ? 'Projected late' : 'On time', sel.warn ? 'warn' : 'ok')}<dl class="nl-dl"><dt>Open</dt><dd>${sel.open.toLocaleString('en-GB')} cards in ${sel.jobs} jobs</dd><dt>Done</dt><dd>${sel.done.toLocaleString('en-GB')}</dd><dt>Shipper</dt><dd>${esc(sel.ship)}</dd><dt>Projected finish</dt><dd>${sel.proj}</dd></dl><p class="muted small">The list stays in view beside the details.</p>` : '',
      onClose: () => { st.sel = null; again(); } })}
    <div class="nl-grid2">${k.card({ title: 'States in words and marks', body: `<p>${k.chip('On time', 'ok')} ${k.chip('Within 2 h of cut-off', 'warn')} ${k.chip('Late', 'bad')} ${k.chip('Waiting')}</p>` })}
      ${k.card({ title: 'Empty table', body: k.table({ cols: [{ label: 'Job' }], rows: [], empty: 'No jobs in this period' }) })}</div>
  </div>`;
  k.wire(main());
}
