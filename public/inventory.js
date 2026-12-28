'use strict';
// 🔧 Maintenance › Inventory: the spare parts kept for the machines (src/api.js › /maint/inv). Each part has a permanent
// number (INV-0012) printed on its shelf card as a QR code (qr.js); scanning it anywhere in SITHUB opens the part, to take
// some out or put some in. Parts are shown by category; a new one is added in a few clicks, from buttons for the
// machine group, where it comes from and its category (Maintenance › Inventory › Config).
// Blank cards and Config carry data-nl-more: the new layout puts them in its page head's ⋯ menu (less used).
// ABC: each part's class from its use and price (A: the parts making up most of the spend), beside its criticality
// (V vital, E essential, D desirable); prices come in through a controlled price sheet (src/api.js › /maint/inv/prices).

let INV = null; // the last list read, for the search box and the scanner
let invMachines = null; // machine names offered when taking a part out (from the machine tickets' list)
let invChanged = false; // stock saved in a part's window: the page is drawn again when it closes
const invLeave = () => !modalFormDirty || confirm('Close without saving? The changes in this window won\'t be recorded.');
// Esc in a part's window with a stock change not saved: asked first (other windows as they were)
document.getElementById('modal')?.addEventListener('cancel', (e) => { if (!document.getElementById('inv-pending')) return; if (!invLeave()) e.preventDefault(); else modalFormDirty = false; });
document.getElementById('modal')?.addEventListener('close', () => { if (invChanged) { invChanged = false; if (/^#\/maintenance\/inventory/.test(location.hash)) renderInventory(); } });

async function renderInventory(sub) {
  let d; let wk; const wkFrom = invEntryWeek();
  try { [d, wk] = await Promise.all([api.get('/maint/inv'), api.get(`/maint/inv/report?from=${wkFrom}&to=${invYmd(invDay(wkFrom, 6))}`).catch(() => null)]); } catch (err) { main().innerHTML = `<div class="card">${esc(err.message)}</div>`; return; }
  INV = d;
  const f = { cat: store.get('invCat', ''), group: store.get('invGroup', ''), source: store.get('invSource', ''), low: store.get('invLow', false), abc: store.get('invAbc', ''), crit: store.get('invCrit', ''), price: store.get('invPrice', '') };
  const n = (v) => Number(v || 0).toLocaleString('en-GB');
  // a category: a compact chip (its name, how many parts, low and empty ones); what's on the shelves in its tooltip
  const catCard = (c) => `<button type="button" class="inv-cat ${f.cat === c.name ? 'on' : ''} ${c.parts ? '' : 'empty'}" data-inv-cat="${esc(c.name)}" aria-pressed="${f.cat === c.name}"
      title="${esc(c.name)}: ${n(c.parts)} part${c.parts === 1 ? '' : 's'}, ${n(c.units)} on the shelves${c.low ? `, ${c.low} low` : ''}${c.empty ? `, ${c.empty} empty` : ''} · only these parts">
      <span class="inv-cat-name">${esc(c.name)}</span><span class="inv-cat-n">${n(c.parts)}</span>${c.low ? `<span class="inv-low-tag" aria-label="${c.low} low">${c.low} low</span>` : ''}${c.empty ? `<span class="inv-low-tag inv-tag-none">${c.empty} empty</span>` : ''}</button>`;
  // list: values, or [value, label, title]
  const chips = (key, list, label) => `<div class="inv-filter"><span class="small muted">${label}</span><div class="seg">${['', ...list].map((x) => { const [v, l, t] = Array.isArray(x) ? x : [x, x];
    return `<button type="button" data-inv-f="${key}" data-v="${esc(v)}" class="${f[key] === v ? 'on' : ''}"${t ? ` title="${esc(t)}"` : ''}>${esc(l || v || 'All')}</button>`; }).join('')}</div></div>`;
  const reason = (r) => esc(d.reasons[r] || r);
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Maintenance</h1>${mtTabsHtml('inventory')}<div class="spacer"></div>
      <button type="button" class="small inv-bk-btn" id="inv-basket" data-nl-tabs-end title="The basket: scan parts as you take them, then take them all out" aria-label="Basket${invBasketCount() ? `, ${invBasketCount()} in it` : ''}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9h18l-2 10.2a1.5 1.5 0 0 1-1.5 1.3h-11A1.5 1.5 0 0 1 5 19.2Z"/><path d="m8 9 3-5M16 9l-3-5"/><path d="M9 13v4M12 13v4M15 13v4"/></svg><span class="inv-bk-count" id="inv-bk-count" ${invBasketCount() ? '' : 'hidden'}>${invBasketCount()}</span></button>
      <button type="button" class="small" id="inv-prints" title="The 3D prints catalogue: every part with a print code, its material and the name its print file is saved under">3D prints</button>
      <button type="button" class="small" id="inv-report" title="Stock changes between any two days, one category or all: on screen, as a one-page PDF or in Excel">Report</button>
      <button type="button" class="primary" id="inv-add" title="A new part: its number is given and its label can be printed">+ Add a part</button>
      ${ddMenu('⋯', `<button type="button" id="inv-import" title="Bring in the stores system's stock list (Excel): new parts added, the ones already here found by their part code; you see what it does first">Import the stock list…</button>
        <button type="button" id="inv-abc" title="ABC analysis: which parts make up most of the spend, beside how critical each is; the price sheet; parts not used">ABC analysis…</button><hr>
        <button type="button" id="inv-binlabels" title="Bin labels (name, where it's kept, QR code; no day boxes) for the parts in the list as it's filtered">Bin labels…</button>
        <button type="button" id="inv-blank" title="Shelf cards with nothing on them, to fill in by hand: e.g. the first set, to get going before the parts are in SITHUB">Blank shelf cards…</button><hr>
        <button type="button" id="inv-lists" title="The machine groups, companies and categories offered as buttons when adding a part">Config: groups, companies and categories…</button>`, { title: 'More: import the stock list, ABC analysis, bin labels, blank shelf cards, Config', cls: 'inv-more' })}</div>
    <div class="inv-scan"><input type="search" id="inv-q" placeholder="Scan a label, or search by name, number, machine group, company or where it's kept…" autocomplete="off" spellcheck="false" value="${esc(store.get('invQ', ''))}">
      <span class="small muted">A scanned label opens its part, here or anywhere in SITHUB.</span></div>
    ${(() => { const rl = d.items.filter(invNeedsLabel).length; const t = wk?.totals; const cards = new Set((wk?.moves || []).filter((m) => m.week_of === wkFrom).map((m) => m.part_id)).size; const wd = (x) => invDay(x).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      // one slim band: the week (its figures and its two steps) and the stock now; low, empty and no price list those parts
      const T = d.totals; const fig = (v, l, cls = '', go = '') => (go ? `<button type="button" class="inv-fig ${cls}" ${go}><b>${v}</b> ${l}</button>` : `<span class="inv-fig ${cls}"><b>${v}</b> ${l}</span>`);
      return `<div class="inv-band card">
        <div class="inv-band-part"><div class="inv-band-l">${[1, 2].includes(new Date().getDay()) ? 'Last week' : 'This week'} · ${esc(wd(wkFrom))} to ${esc(wd(invYmd(invDay(wkFrom, 6))))}</div>
          <div class="inv-band-figs">${t ? `${fig(t.out, 'taken out')}${fig(t.in, 'put in')}${fig(t.parts, `part${t.parts === 1 ? '' : 's'} changed`)}` : '<span class="muted small">No figures</span>'}<span class="inv-fig ${rl ? 'warn' : ''}"><b id="inv-relabel-n">${rl}</b> shelf card${rl === 1 ? '' : 's'} to print</span></div></div>
        <div class="inv-band-part inv-band-stock"><div class="inv-band-l">Stock now</div>
          <div class="inv-band-figs">${fig(n(T.parts), `part${T.parts === 1 ? '' : 's'}`)}${fig(n(T.units), 'on the shelves')}
            ${fig(n(T.low), 'low', T.low ? 'warn' : '', T.low ? 'data-inv-lowonly title="List the parts that are low or empty"' : '')}${fig(n(T.empty), 'empty', T.empty ? 'warn' : '', T.empty ? 'data-inv-lowonly title="List the parts that are low or empty"' : '')}
            ${fig(n(T.no_price), 'no price', T.no_price ? 'warn' : '', T.no_price ? 'data-inv-f="price" data-v="none" title="List the parts with no price yet"' : '')}</div></div>
        <div class="inv-week-steps">
          <button type="button" class="${cards ? '' : 'primary'} inv-week-btn" id="inv-week" title="Take parts out with the basket (scan each one as you take it), or enter the week's shelf cards: the switch at the top of the window"><span class="inv-step">1</span>Change stock<small>${cards ? `${cards} entered` : 'none entered yet'}<span id="inv-bk-badge">${invBasketBadge()}</span></small></button>
          <span class="inv-week-arrow" aria-hidden="true">→</span>
          <button type="button" class="${cards ? 'primary' : ''} inv-week-btn" id="inv-review" title="The week's stock changes, as a one-page PDF or in Excel, then new shelf cards for what changed"><span class="inv-step">2</span>Review week<small>export, print cards</small></button></div></div>`; })()}
    <div class="inv-cats" role="group" aria-label="Categories"><button type="button" class="inv-cat inv-cat-all ${f.cat ? '' : 'on'}" data-inv-cat="" aria-pressed="${!f.cat}" title="Every category"><span class="inv-cat-name">All categories</span><span class="inv-cat-n">${n(d.totals.parts)}</span></button>
      ${d.categories.filter((c) => c.parts || f.cat === c.name).map(catCard).join('')}</div>
    <div class="inv-filters">${chips('group', d.lists.groups, 'Machine group')}${chips('source', d.lists.sources, 'From')}
      ${chips('abc', [['A', 'A', `A: the parts making up the first ${d.abc.cfg.a}% of the spend`], ['B', 'B', `B: up to ${d.abc.cfg.b}%`], ['C', 'C', 'C: the rest, and parts not used']], 'Class')}
      ${chips('crit', [['V', 'Vital', 'A machine stops without it'], ['E', 'Essential'], ['D', 'Desirable'], ['-', 'Not set']], 'Criticality')}
      ${chips('price', [['none', `No price${d.totals.no_price ? ` (${n(d.totals.no_price)})` : ''}`, 'The parts with no unit price yet: to fill in (ABC › Export price sheet, the ones with no price)']], 'Price')}
      <label class="small muted row" style="gap:4px"><input type="checkbox" id="inv-low" ${f.low ? 'checked' : ''}> low or empty only</label></div>
    <div class="inv-body">
      <section class="card inv-list"><div id="inv-table"></div></section>
      <section class="card inv-recent"><h3 style="margin:0 0 6px">Latest stock changes</h3>
        ${d.recent.length ? `<ul class="inv-moves">${d.recent.map((m) => `<li><a href="#/maintenance/inventory/${esc(m.urn)}"><b>${esc(m.name)}</b></a> <span class="inv-chg ${m.change < 0 ? 'out' : 'in'}">${m.change > 0 ? '+' : ''}${m.change}</span>
          <div class="small muted">${reason(m.reason)}${m.machine ? ` · ${esc(m.machine)}` : ''} · ${esc(fmtDateTime(m.created_at))}${m.by_person ? ` · ${esc(m.by_person)}` : ''}</div></li>`).join('')}</ul>` : '<div class="small muted">None yet.</div>'}</section>
    </div>`;
  invDrawTable();
  const q = $('#inv-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  q.addEventListener('input', () => { store.set('invQ', q.value); invDrawTable(); });
  q.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return; e.preventDefault();
    const v = q.value.trim(); if (!v) return;
    const hit = invByLabel(v) || (invShown().length === 1 ? invShown()[0] : null);
    if (hit) { q.value = ''; store.set('invQ', ''); invDrawTable(); invOpen(hit.urn); }
  });
  main().onclick = (e) => {
    const c = e.target.closest('[data-inv-cat]'); if (c) { store.set('invCat', c.dataset.invCat); renderInventory(); return; }
    if (e.target.closest('[data-inv-lowonly]')) { store.set('invLow', true); renderInventory(); return; }
    const fb = e.target.closest('[data-inv-f]'); if (fb) { store.set({ group: 'invGroup', source: 'invSource', abc: 'invAbc', crit: 'invCrit', price: 'invPrice' }[fb.dataset.invF], fb.dataset.v); renderInventory(); return; }
    const row = e.target.closest('[data-inv-open]'); if (row && !e.target.closest('[data-inv-q]')) { invOpen(row.dataset.invOpen); return; }
    const qb = e.target.closest('[data-inv-q]'); if (qb) { e.stopPropagation(); invOpen(qb.dataset.invQ, { change: Number(qb.dataset.n) }); }
  };
  $('#inv-low').onchange = (e) => { store.set('invLow', e.target.checked); renderInventory(); };
  $('#inv-add').onclick = () => invAddDialog();
  $('#inv-lists').onclick = () => invListsDialog();
  $('#inv-blank').onclick = () => invBlankDialog();
  $('#inv-binlabels').onclick = () => invBinLabelsDialog();
  $('#inv-review').onclick = () => invReportDialog('week');
  $('#inv-report').onclick = () => invReportDialog('range');
  $('#inv-prints').onclick = () => invPrintsDialog();
  $('#inv-abc').onclick = () => invAbcDialog();
  $('#inv-import').onclick = () => invImportPick();
  $('#inv-basket').onclick = () => { store.set('invChangeMode', 'basket'); invBasketDialog(); };
  // (the basket first, unless the shelf cards were the way used last)
  $('#inv-week').onclick = () => (store.get('invChangeMode', 'basket') === 'cards' ? invWeekDialog() : invBasketDialog());
  if (sub) invOpen(sub);
}
// a part as read off its label (INV-0012, inv-12)
const invByLabel = (v) => { const m = String(v).trim().match(/^INV-?0*(\d+)$/i); return m && INV ? INV.items.find((p) => p.id === Number(m[1])) || { urn: v } : null; };
function invShown() {
  if (!INV) return [];
  const f = { cat: store.get('invCat', ''), group: store.get('invGroup', ''), source: store.get('invSource', ''), low: store.get('invLow', false), q: String(store.get('invQ', '')).trim().toLowerCase(), abc: store.get('invAbc', ''), crit: store.get('invCrit', ''), price: store.get('invPrice', '') };
  return INV.items.filter((p) => (!f.cat || (p.category || 'Not sorted') === f.cat) && (!f.group || p.machine_group === f.group) && (!f.source || p.source === f.source)
    && (!f.abc || p.abc === f.abc) && (!f.crit || (p.criticality || '-') === f.crit) && (f.price !== 'none' || p.unit_cost === null || p.unit_cost === undefined)
    && (!f.low || p.low || !p.quantity) && (!f.q || [p.urn, p.name, p.category, p.machine_group, p.source, p.location, p.supplier_ref, p.part_code, p.print_material, p.print_file].some((v) => String(v || '').toLowerCase().includes(f.q))));
}
function invDrawTable() {
  const list = invShown(); const box = $('#inv-table'); if (!box) return;
  const state = (p) => (!p.quantity ? '<span class="pill inv-empty">Empty</span>' : p.low ? '<span class="pill inv-lowpill">Low</span>' : '');
  box.innerHTML = list.length ? `<div class="kdb-scroll"><table class="log inv-t"><thead><tr><th>Number</th><th title="ABC class and criticality">Class</th><th>Part</th><th>Category</th><th>Machines</th><th>From</th><th>Kept</th><th class="num">In stock</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr data-inv-open="${esc(p.urn)}" class="${!p.quantity ? 'inv-row-empty' : p.low ? 'inv-row-low' : ''}"><td class="nowrap"><b class="inv-urn">${esc(p.urn)}</b></td><td class="nowrap">${invAbcBadges(p)}</td><td><b>${esc(p.name)}</b>${p.print_verified ? ` <span class="pill inv-3dpill" title="3D print verified${p.print_material ? `: ${esc(p.print_material)}` : ''}${p.print_file ? ` · ${esc(p.print_file)}` : ''}">3D</span>` : ''}${p.part_code || p.supplier_ref ? `<div class="small muted">${[p.part_code && `Code ${p.part_code}`, p.supplier_ref].filter(Boolean).map(esc).join(' · ')}</div>` : ''}</td>
      <td class="small">${esc(p.category || '')}</td><td class="small">${esc(p.machine_group || '')}</td><td class="small">${esc(p.source || '')}</td><td class="small">${esc(p.location || '')}</td>
      <td class="num nowrap"><b class="inv-qty-n">${p.quantity}</b>${p.min_qty !== null && p.min_qty !== undefined ? `<div class="small muted">reorder at ${p.min_qty}</div>` : ''}</td>
      <td class="nowrap">${state(p)} <button type="button" class="small inv-q" data-inv-q="${esc(p.urn)}" data-n="-1" title="Take one out: opens it, ready to save" ${p.quantity ? '' : 'disabled'}>−1</button><button type="button" class="small inv-q" data-inv-q="${esc(p.urn)}" data-n="1" title="Put one in: opens it, ready to save">+1</button></td></tr>`).join('')}
    </tbody></table></div><div class="small muted" style="margin-top:6px">${list.length} of ${INV.items.length} part${INV.items.length === 1 ? '' : 's'} · click a part to change its stock, details or print its label</div>`
    : `<div class="empty">${INV.items.length ? 'No part matches.' : 'No parts yet — + Add a part to start.'}</div>`;
}

// ---- one part: its stock, taken out or put in; its details; its label ---------------------------------------
// pending: a change to start with, not yet saved ({ change } or { set })
async function invOpen(key, pending = null) {
  let p; try { p = await api.get(`/maint/inv/${encodeURIComponent(key)}`); } catch (err) { toast(err.message, 'error'); return; }
  if (!invMachines) { try { invMachines = (await api.get('/prod/maint')).machines || []; } catch { invMachines = []; } }
  const L = INV?.lists || { groups: [], sources: [], categories: [] }; const R = INV?.reasons || {};
  const opt = (list, v) => `<option value="">—</option>${[...new Set([...list, ...(v ? [v] : [])])].map((x) => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  openModal(`<div class="modal-head"><h2 style="margin:0"><span class="inv-urn">${esc(p.urn)}</span> ${esc(p.name)}${p.location ? `<span class="inv-loc">Kept at <b>${esc(p.location)}</b></span>` : ''}</h2>
      <div class="row" style="gap:6px"><button type="button" class="small" id="inv-weekcard" title="Change stock from its shelf card: what was taken out each day, and any put in">Adjust stock</button><button type="button" class="small" id="inv-label">Print shelf card</button><button type="button" class="small" id="inv-binlabel" title="A label for the bin: its name, where it's kept and its QR code, big (no day boxes)">Print bin label</button><button class="icon" id="inv-close" title="Close">✕</button></div></div>
    <div class="inv-item">
      <div class="inv-col">
      <div class="inv-stock card">
        <div class="inv-big"><span id="inv-qty">${p.quantity}</span><span class="inv-to" id="inv-to" hidden></span><span class="small muted">in stock${p.min_qty !== null && p.min_qty !== undefined ? ` · reorder at ${p.min_qty}` : ''}</span>${!p.quantity ? '<span class="pill inv-empty">Empty</span>' : p.low ? '<span class="pill inv-lowpill">Low</span>' : ''}</div>
        <div class="small inv-abc-line">${invAbcBadges(p)} ${esc(invAbcWhy(p))}</div>
        <div class="inv-presets"><span class="small muted">Take out</span>${[1, 2, 5].map((k) => `<button type="button" class="inv-pre out" data-inv-chg="${-k}">−${k}</button>`).join('')}
          <span class="small muted" style="margin-left:8px">Put in</span>${[1, 5, 10].map((k) => `<button type="button" class="inv-pre in" data-inv-chg="${k}">+${k}</button>`).join('')}</div>
        <div class="row inv-custom"><input type="number" id="inv-n" min="0" step="1" placeholder="How many" style="width:110px">
          <button type="button" data-inv-do="out">Take out</button><button type="button" data-inv-do="in">Put in</button><button type="button" data-inv-do="set" title="Set the number counted on the shelf">Set count</button></div>
        <div class="inv-pending" id="inv-pending" hidden><span id="inv-pend-what"></span><span class="spacer"></span>
          <button type="button" class="small" id="inv-pend-undo" title="Forget it: nothing is saved">Undo</button></div>
        <div class="row inv-why"><input type="text" id="inv-machine" list="inv-mlist" placeholder="Machine (needed to take out)" title="The machine it was used on: needed when taking out"><datalist id="inv-mlist">${(invMachines || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
          <input type="text" id="inv-note" placeholder="Note (optional): ticket, delivery…">
          <label class="row inv-on" title="The day it happened: today, or earlier for a delivery or use booked in later">Date <input type="date" id="inv-on" value="${invYmd(new Date())}" max="${invYmd(new Date())}"></label></div>
      </div>
      <div class="card inv-hist"><h3 style="margin:0 0 6px">Stock changes <span class="small muted">${p.moves.length}</span></h3>
        ${p.moves.length ? `<table class="log small"><tbody>${p.moves.map((m) => `<tr><td class="nowrap">${m.used_on ? `${esc(fmtDate(m.used_on + 'T12:00:00'))}<div class="muted">entered ${esc(fmtDate(m.created_at))}</div>` : esc(fmtDateTime(m.created_at))}</td><td class="num"><b class="inv-chg ${m.change < 0 ? 'out' : 'in'}">${m.change > 0 ? '+' : ''}${m.change}</b></td><td class="num">${m.qty_after}</td>
          <td>${esc(R[m.reason] || m.reason)}${m.machine ? ` · ${esc(m.machine)}` : ''}${m.note ? `<div class="muted">${esc(m.note)}</div>` : ''}</td><td class="muted">${esc(m.by_person || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="small muted">None yet.</div>'}</div>
      </div>
      <form class="card inv-edit" id="inv-edit"><h3 style="margin:0 0 6px">Details</h3>
        <div class="form-grid">
          <label class="f inv-name-f">Part name<input type="text" name="name" value="${esc(p.name)}" required></label>
          <label class="f">Category<select name="category">${opt(L.categories, p.category)}</select></label>
          <label class="f">Machine group<select name="machine_group">${opt(L.groups, p.machine_group)}</select></label>
          <label class="f">From<select name="source">${opt(L.sources, p.source)}</select></label>
          <label class="f" title="The supplier's own part number">Their part no.<input type="text" name="supplier_ref" value="${esc(p.supplier_ref || '')}"></label>
          <label class="f" title="The stores system's own number for it: how the stock list import finds it again">Part code<input type="text" name="part_code" value="${esc(p.part_code || '')}"></label>
          <label class="f">Condition<input type="text" name="condition" value="${esc(p.condition || '')}" placeholder="—"></label>
          <label class="f">Kept where<input type="text" name="location" value="${esc(p.location || '')}" placeholder="Shelf, bin…"></label>
          <label class="f" title="Low once the stock is down to this">Reorder at<input type="number" name="min_qty" min="0" step="1" value="${p.min_qty ?? ''}" placeholder="—"></label>
          <div class="f inv-cost-f"><label for="inv-cost">Unit price</label><div class="inv-cost"><input type="text" id="inv-cost" name="unit_cost" inputmode="decimal" value="${p.unit_cost ?? ''}" placeholder="—" title="The price of one: for the ABC analysis (not on the label)">${invCurSelect(p.currency)}</div>
            ${p.cost_app !== undefined && p.cost_app !== null ? `<div class="small muted" title="At the rate in Settings › exchange rates: the ABC counts it so">about ${esc(money(p.cost_app))}</div>` : ''}</div>
          <label class="f">Criticality<select name="criticality" title="How much it matters if there's none: V vital, a machine stops without it"><option value="">—</option>${Object.entries(INV?.crit || { V: 'Vital', E: 'Essential', D: 'Desirable' }).map(([k, l]) => `<option value="${k}" ${p.criticality === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
          <label class="f full">Notes<textarea name="notes" rows="2" placeholder="Anything worth knowing: fits which models, how to fit it…">${esc(p.notes || '')}</textarea></label>
          <div class="f full inv-3d"><input type="hidden" name="print_verified" value="0">
            <label class="row inv-3d-tick" title="It can be 3D printed: a print was checked and found good"><input type="checkbox" name="print_verified" value="1" id="inv-3d" ${p.print_verified ? 'checked' : ''}> <b>3D print verified</b>
              ${p.print_verified && p.print_verified_at ? `<span class="small muted">marked ${esc(fmtDate(p.print_verified_at))}${p.print_verified_by ? ` by ${esc(p.print_verified_by)}` : ''}</span>` : '<span class="small muted">a print was checked and found good</span>'}</label>
            <div class="form-grid inv-3d-more" id="inv-3d-more" ${p.print_verified ? '' : 'hidden'}>
              <label class="f">Material<input type="text" name="print_material" list="inv-3d-mats" value="${esc(p.print_material || '')}" placeholder="PETG, ABS, nylon…"></label>
              <datalist id="inv-3d-mats">${[...new Set([...['PLA', 'PETG', 'ABS', 'ASA', 'Nylon (PA12)', 'Carbon-fibre nylon', 'TPU', 'Polycarbonate', 'Resin'], ...(INV?.items || []).map((x) => x.print_material).filter(Boolean)])].map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
              <div class="f inv-3d-code" title="Given by SITHUB when it's first ticked: 3DP, two letters for the machine group, one or two for the category, then a number (3DP-MXG001, or 3DP-MXBP01 where one letter would be unclear). It stays the same if the part's group or category change later, or if it's unticked">Print code<div class="inv-3d-codev">${p.print_file ? `<b>${esc(p.print_file)}</b>` : '<span class="muted small">given when saved</span>'}</div></div>
              ${p.print_name ? `<div class="f full inv-3d-name">Save the print file as<div class="row"><code id="inv-3d-fname">${esc(p.print_name)}</code><button type="button" class="small" id="inv-3d-copy" title="Copy the file name">Copy</button></div></div>` : ''}
            </div></div>
        </div>
        <button type="submit" hidden tabindex="-1"></button>
      </form>
      <div class="inv-savebar"><button type="button" class="small danger" id="inv-del">Delete the part</button><span class="small muted" id="inv-save-what">Nothing changed yet</span><span class="spacer"></span>
        <button type="button" id="inv-cancel">Close</button><button type="button" class="primary" id="inv-save" disabled>Save</button></div>
    </div>`, { wide: true, cls: 'inv-modal' });
  // the change being made: the buttons add up (−1, −1, +1 is −1), a count replaces it; nothing is saved or logged
  // until Save, so a slip and its correction are never in the history
  let pend = { change: 0, set: null }; let stockOn = false;
  const form = $('#inv-edit'); const snap = () => JSON.stringify([...new FormData(form).entries()]); const start = snap();
  const detailsOn = () => snap() !== start;
  const bar = () => { const det = detailsOn(); const any = stockOn || det; modalFormDirty = any; $('#inv-save').disabled = !any;
    $('#inv-save-what').textContent = any ? `Not saved yet: ${[stockOn ? 'the stock change' : '', det ? 'the details' : ''].filter(Boolean).join(' and ')}` : 'Nothing changed yet';
    $('#inv-save-what').classList.toggle('muted', !any); };
  form.addEventListener('input', () => setTimeout(bar)); form.addEventListener('change', () => setTimeout(bar));
  $('#inv-3d-copy')?.addEventListener('click', () => invCopy(p.print_name, 'File name copied'));
  $('#inv-3d').addEventListener('change', () => { $('#inv-3d-more').hidden = !$('#inv-3d').checked; if ($('#inv-3d').checked) form.querySelector('[name=print_material]').focus(); });
  const after = () => (pend.set !== null ? pend.set : p.quantity + pend.change);
  const show = () => {
    const on = pend.set !== null ? pend.set !== p.quantity : pend.change !== 0; const n = after();
    $('#inv-pending').hidden = !on; $('#inv-to').hidden = !on; stockOn = on; bar();
    $('#inv-machine').classList.toggle('inv-need', on && pend.set === null && pend.change < 0); // taking out: the machine is needed
    $('#inv-to').innerHTML = on ? `→ <b>${n}</b>` : '';
    $('#inv-pend-what').innerHTML = !on ? '' : pend.set !== null ? `Stock count: <b>${pend.set}</b> on the shelf (${n - p.quantity > 0 ? '+' : ''}${n - p.quantity}) · not saved yet`
      : `${pend.change < 0 ? 'Take out' : 'Put in'} <b>${Math.abs(pend.change)}</b>, leaving <b>${n}</b> · not saved yet`;
    $$('[data-inv-chg]').forEach((b) => { b.disabled = after() + Number(b.dataset.invChg) < 0; });
  };
  const add = (k) => { const base = pend.set !== null ? { change: pend.set - p.quantity, set: null } : pend; const c = base.change + k;
    if (p.quantity + c < 0) { toast(`Only ${p.quantity} in stock`, 'error'); return; } pend = { change: c, set: null }; show(); };
  $$('[data-inv-chg]').forEach((b) => { b.onclick = () => add(Number(b.dataset.invChg)); });
  $$('[data-inv-do]').forEach((b) => { b.onclick = () => {
    const k = Number($('#inv-n').value); const how = b.dataset.invDo;
    if (!(Number.isInteger(k) && (k > 0 || (how === 'set' && k === 0)))) { toast('How many? A whole number', 'error'); $('#inv-n').focus(); return; }
    if (how === 'set') { pend = { change: 0, set: k }; show(); } else add(how === 'out' ? -k : k);
    $('#inv-n').value = '';
  }; });
  $('#inv-pend-undo').onclick = () => { pend = { change: 0, set: null }; show(); };
  // Save: the details first (if changed), then the stock change (if any); then the part again
  const saveAll = async () => {
    const det = detailsOn(); if (!stockOn && !det) return;
    if (det && !form.reportValidity()) return;
    const body = !stockOn ? null : pend.set !== null ? { set: pend.set } : { change: pend.change };
    if (body && body.change < 0 && !$('#inv-machine').value.trim()) { toast('Which machine was it used on?', 'error'); $('#inv-machine').focus(); return; }
    $('#inv-save').disabled = true;
    try {
      let urn = p.urn; let msg = 'Saved';
      if (det) { const r = await api.patch(`/maint/inv/${p.id}`, Object.fromEntries(new FormData(form).entries())); urn = r.urn; invChanged = true; }
      if (body) { const on = $('#inv-on').value; const r = await api.post(`/maint/inv/${p.id}/stock`, { ...body, machine: $('#inv-machine').value, note: $('#inv-note').value, ...(on && on !== invYmd(new Date()) ? { on } : {}) });
        urn = r.urn; msg = `${r.name}: ${r.quantity} in stock`; invChanged = true; }
      modalFormDirty = false; toast(msg); invOpen(urn);
    } catch (err) { toast(err.message, 'error'); bar(); }
  };
  $('#inv-save').onclick = saveAll;
  $('#inv-cancel').onclick = () => { if (invLeave()) { modalFormDirty = false; closeModal(); } };
  // closing with a change not saved (✕, Esc or outside the window): asked first
  $('#inv-close').onclick = () => { if (invLeave()) { modalFormDirty = false; closeModal(); } };
  if (pending) { if (pending.set !== undefined && pending.set !== null) pend = { change: 0, set: pending.set }; else add(Number(pending.change) || 0); }
  show();
  form.onsubmit = (e) => { e.preventDefault(); saveAll(); }; // Enter in a detail saves, as the button does
  $('#inv-del').onclick = async () => {
    if (!confirm(`Delete ${p.urn} ${p.name}? Its stock changes go with it (the activity log keeps a record). Its number is never given again.`)) return;
    try { await api.del(`/maint/inv/${p.id}`); closeModal(); toast(`${p.urn} deleted`); if (location.hash.startsWith('#/maintenance/inventory')) { location.hash = '#/maintenance/inventory'; renderInventory(); } } catch (err) { toast(err.message, 'error'); }
  };
  $('#inv-label').onclick = () => invPrintLabels([p]);
  $('#inv-binlabel').onclick = () => invPrintBinLabels([p]);
  $('#inv-weekcard').onclick = () => invWeekDialog(p);
}

// ---- ABC: the class and criticality badges, the ABC window, the price sheet ---------------------------------
const invCritName = (k) => ({ V: 'Vital', E: 'Essential', D: 'Desirable' }[k] || '');
const invMonths = () => INV?.abc?.cfg?.months || 12;
// why a part is in its class, in words
function invAbcWhy(p) {
  const m = invMonths(); const c = INV?.abc?.cfg || { a: 80, b: 95 };
  if (!p.abc) return '';
  if (p.abc_basis === 'none') return `${p.abc}: not used in the last ${m} months`;
  const used = `${p.abc_used} used in the last ${m} months`;
  const band = p.abc === 'A' ? `in the first ${c.a}%` : p.abc === 'B' ? `between ${c.a}% and ${c.b}%` : `after ${c.b}%`;
  return p.abc_basis === 'value' ? `${p.abc}: ${used}, ${money(p.abc_value)} spent: ${band} of the spend` : `${p.abc} by how many are used (no price yet): ${used}, ${band} of the use`;
}
const invAbcBadges = (p) => `${p.abc ? `<span class="abc-b abc-${p.abc} ${p.abc_basis === 'use' ? 'by-use' : ''}" title="${esc(invAbcWhy(p))}">${p.abc}</span>` : ''}${p.criticality ? `<span class="crit-b crit-${p.criticality}" title="${esc(invCritName(p.criticality))}">${p.criticality}</span>` : ''}`;

async function invAbcDialog() {
  if (!INV) return; const A = INV.abc; const by = new Map(INV.items.map((p) => [p.id, p]));
  const pct = (x) => `${Math.round(x * 100)}%`;
  const total = A.classes.A.value + A.classes.B.value + A.classes.C.value;
  const tile = (k) => `<div class="abc-tile abc-t-${k}"><div class="abc-tile-k">${k}</div><div><b>${A.classes[k].parts}</b> part${A.classes[k].parts === 1 ? '' : 's'}</div>
    <div class="small muted">${total ? `${money(A.classes[k].value)} · ${pct(A.classes[k].value / total)} of the spend` : 'no spend priced yet'}</div></div>`;
  const cell = (a, c) => { const v = A.grid[a][c]; return `<td class="num"><button type="button" class="abc-cell ${v ? '' : 'zero'} ${a === 'A' && c === 'V' ? 'hot' : ''}" data-abc-go="${a}|${c}" ${v ? '' : 'disabled'} title="${v ? `Show these ${v} part${v === 1 ? '' : 's'}` : 'None'}">${v}</button></td>`; };
  // the Pareto chart: each part with a price that was used, biggest spend first; bars its share, the line the running total
  const curve = A.curve; const W = 640; const Hh = 180; const bw = curve.length ? Math.max(2, Math.min(28, (W - 40) / curve.length - 2)) : 0;
  const x0 = 34; const y = (v) => 10 + (1 - v) * (Hh - 30); const maxShare = Math.max(0.01, ...curve.map((c) => c.share));
  const chart = curve.length ? `<svg class="abc-pareto" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Pareto chart: the spend per part, biggest first, and the running total">
      ${[0, 0.5, 1].map((v) => `<line x1="${x0}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}" class="abc-grid"/><text x="${x0 - 4}" y="${y(v) + 4}" class="abc-ax" text-anchor="end">${v * 100}%</text>`).join('')}
      ${[A.cfg.a, A.cfg.b].map((v, i) => `<line x1="${x0}" x2="${W - 4}" y1="${y(v / 100)}" y2="${y(v / 100)}" class="abc-cut"/><text x="${W - 6}" y="${y(v / 100) - 3}" class="abc-ax" text-anchor="end">${i ? 'B' : 'A'} to ${v}%</text>`).join('')}
      ${curve.map((c, i) => { const bx = x0 + 4 + i * (bw + 2); const h = (c.share / maxShare) * (Hh - 40); return `<rect x="${bx}" y="${Hh - 20 - h}" width="${bw}" height="${h}" class="abc-bar abc-bar-${c.abc}"><title>${esc(by.get(c.id)?.name || '')}: ${pct(c.share)} of the spend</title></rect>`; }).join('')}
      <polyline class="abc-line" fill="none" points="${curve.map((c, i) => `${x0 + 4 + i * (bw + 2) + bw / 2},${y(c.cum)}`).join(' ')}"/>
    </svg><div class="small muted">Each part with a price that was used, biggest spend first. Bars: its share of the spend (to scale with the largest); the line: the running total.</div>`
    : '<p class="small muted">No part with a price has been used in the period yet: once prices are in (the price sheet, below), the chart shows here.</p>';
  openModal(`<div class="modal-head"><h2 style="margin:0">ABC analysis</h2><span class="small muted">Use since ${esc(fmtDate(`${A.from}T12:00:00`))} (the last ${A.cfg.months} months)</span><button class="icon" data-action="close-modal">✕</button></div>
    <div class="abc-tiles">${['A', 'B', 'C'].map(tile).join('')}
      <div class="abc-tile"><div class="small muted">On the shelves</div><div><b>${money(A.stock_value)}</b></div><div class="small muted">${A.no_price ? `${A.no_price} part${A.no_price === 1 ? '' : 's'} with no price yet` : 'every part priced'}</div></div></div>
    ${A.used_unpriced ? `<p class="small abc-note">${A.used_unpriced} part${A.used_unpriced === 1 ? ' that was' : 's that were'} used ${A.used_unpriced === 1 ? 'has' : 'have'} no price yet: classed by how many are used instead (shown with a dashed edge). Bring the prices in with the price sheet.</p>` : ''}
    <div class="abc-two">
      <section><h3>Class × criticality</h3>
        <table class="log abc-grid-t"><thead><tr><th></th><th class="num" title="A machine stops without it">Vital</th><th class="num">Essential</th><th class="num">Desirable</th><th class="num">Not set</th></tr></thead>
          <tbody>${['A', 'B', 'C'].map((a) => `<tr><th><span class="abc-b abc-${a}">${a}</span></th>${['V', 'E', 'D', '-'].map((c) => cell(a, c)).join('')}</tr>`).join('')}</tbody></table>
        <p class="small muted">Click a number to list those parts. A and Vital: the parts to watch most closely. ${A.no_crit ? `${A.no_crit} part${A.no_crit === 1 ? ' has' : 's have'} no criticality set.` : ''}</p></section>
      <section><h3>Spend by part</h3>${chart}</section>
    </div>
    <div class="abc-two">
      <section><h3>Prices</h3>
        <p class="small" style="margin:0 0 8px">Prices come in through SITHUB's own price sheet: export it, fill in the yellow <b>New price</b> (and <b>New criticality</b>) columns, then import it. You see every change before it's saved.</p>
        <div class="row" style="gap:6px;flex-wrap:wrap"><a class="button" href="api/maint/inv/prices.xlsx" download>Export price sheet</a>
          ${A.no_price ? `<a class="button" href="api/maint/inv/prices.xlsx?missing=1" download title="Only the ${A.no_price} part${A.no_price === 1 ? '' : 's'} with no price yet: the ones to fill in">Only the ${A.no_price} with no price</a>` : ''}
          <label class="button abc-imp">Import price sheet<input type="file" id="abc-file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label></div>
        <h3 style="margin-top:14px">Cut-offs</h3>
        <form id="abc-cfg" class="row abc-cfg"><label>A up to <input type="number" name="a" min="50" max="98" value="${A.cfg.a}" required>%</label><label>B up to <input type="number" name="b" min="51" max="99" value="${A.cfg.b}" required>%</label>
          <label>over <input type="number" name="months" min="1" max="36" value="${A.cfg.months}" required> months</label><button type="submit">Save</button></form>
        <p class="small muted" style="margin:4px 0 0">A: the parts making up the first share of the spend; B: up to the second; C: the rest, and parts not used.</p></section>
      <section><h3>Not used in ${A.cfg.months} months <span class="small muted">${A.dead.length}${A.dead_value ? ` · ${money(A.dead_value)} on the shelf` : ''}</span></h3>
        ${A.dead.length ? `<ul class="abc-dead">${A.dead.slice(0, 12).map((x) => `<li><a href="#/maintenance/inventory/${esc(x.urn)}" data-action="close-modal-go">${esc(x.urn)}</a> ${esc(x.name)} <span class="small muted">${x.quantity} on the shelf${x.stock_value ? ` · ${money(x.stock_value)}` : ''}${x.criticality ? ` · ${esc(invCritName(x.criticality))}` : ''}</span></li>`).join('')}</ul>${A.dead.length > 12 ? `<div class="small muted">and ${A.dead.length - 12} more</div>` : ''}`
    : '<p class="small muted">Every part in stock was used.</p>'}
        <p class="small muted">Candidates to use up or clear from the shelves, unless they're kept for a breakdown (Vital).</p></section>
    </div>`, { wide: true });
  $$('[data-abc-go]').forEach((b) => b.addEventListener('click', () => { const [a, c] = b.dataset.abcGo.split('|');
    store.set('invAbc', a); store.set('invCrit', c); store.set('invCat', ''); closeModal(); renderInventory(); }));
  $('#abc-cfg').addEventListener('submit', async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    if (Number(f.b) <= Number(f.a)) { toast('B\'s cut-off has to be above A\'s', 'error'); return; }
    try { await api.put('/maint/inv/abc', { a: Number(f.a), b: Number(f.b), months: Number(f.months) }); toast('Cut-offs saved: the classes are worked out again'); await renderInventory(); invAbcDialog(); } catch (err) { toast(err.message, 'error'); } });
  $('#abc-file').addEventListener('change', (e) => { const file = e.target.files[0]; if (file) invPriceImport(file); });
}

// a price's currency: SITHUB's (kept empty), €, $ or £, or the one it has
function invCurSelect(cur) {
  const ours = String(state.settings.currency || '').trim(); const list = ['€', '$', '£'].filter((c) => c !== ours);
  if (cur && !list.includes(cur)) list.push(cur);
  return `<select name="currency" aria-label="Currency" title="The currency of this price: the ABC shows it in ${esc(ours)} at the rate in Settings"><option value="">${esc(ours)}</option>${list.map((c) => `<option ${c === cur ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
}
// the price sheet back: what it would change first, then saved
async function invPriceImport(file) {
  const send = async (apply) => { const r = await fetch(`api/maint/inv/prices/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `The sheet couldn't be read (${r.status})`); return j; };
  let d; try { d = await send(false); } catch (err) { toast(err.message, 'error'); return; }
  const v = (x) => (x === null || x === undefined ? '<span class="muted">none</span>' : esc(typeof x === 'number' ? money(x) : invCritName(x) || x));
  openModal(`<div class="modal-head"><h2 style="margin:0">Price sheet: what it changes</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin:0 0 8px">${esc(file.name)}${d.exported_at ? ` · exported ${esc(fmtDateTime(d.exported_at))}` : ''} · ${d.rows} part${d.rows === 1 ? '' : 's'} on it · ${d.changes.length} to change · ${d.unchanged} as they are${d.missing ? ` · ${d.missing} part${d.missing === 1 ? '' : 's'} added since, not on it` : ''}</p>
    ${d.errors.length ? `<div class="abc-errs"><b>${d.errors.length} row${d.errors.length === 1 ? '' : 's'} can't be read: put ${d.errors.length === 1 ? 'it' : 'them'} right in the sheet and import it again. Nothing is saved until then.</b>
      <ul>${d.errors.map((x) => `<li>Row ${x.row}${x.urn ? ` (${esc(x.urn)})` : ''}: ${esc(x.msg)}</li>`).join('')}</ul></div>` : ''}
    ${d.skipped.length ? `<div class="small muted"><ul>${d.skipped.map((x) => `<li>Row ${x.row} (${esc(x.urn)}): ${esc(x.msg)}</li>`).join('')}</ul></div>` : ''}
    ${d.changes.length ? `<div class="kdb-scroll abc-chg"><table class="log"><thead><tr><th>Number</th><th>Part</th><th>Price</th><th>Criticality</th></tr></thead><tbody>
      ${d.changes.map((c) => `<tr><td class="nowrap"><b class="inv-urn">${esc(c.urn)}</b></td><td>${esc(c.name)}</td>
        <td class="nowrap">${c.price ? `${c.price.from === null ? v(null) : esc(money(c.price.from, c.price.cur_from || undefined))} → <b>${c.price.to === null ? v(null) : esc(money(c.price.to, c.price.cur || undefined))}</b>` : '<span class="muted">as it is</span>'}</td><td class="nowrap">${c.crit ? `${v(c.crit.from)} → <b>${v(c.crit.to)}</b>` : '<span class="muted">as it is</span>'}</td></tr>`).join('')}</tbody></table></div>`
    : `<p>${d.errors.length ? '' : 'Nothing to change: the sheet has the same prices and criticality as SITHUB (or the yellow columns are empty).'}</p>`}
    <div class="section row"><div class="spacer"></div><button type="button" data-action="close-modal">${d.changes.length && !d.errors.length ? 'Cancel' : 'Close'}</button>
      ${d.changes.length && !d.errors.length ? `<button type="button" class="primary" id="abc-apply">Save ${d.changes.length} change${d.changes.length === 1 ? '' : 's'}</button>` : ''}</div>`, { wide: true });
  $('#abc-apply')?.addEventListener('click', async (e) => { e.target.disabled = true;
    try { const r = await send(true); toast(`${r.applied} part${r.applied === 1 ? '' : 's'} updated from the price sheet`); closeModal(); await renderInventory(); invAbcDialog(); } catch (err) { toast(err.message, 'error'); e.target.disabled = false; } });
}

// ---- ⬆ the stores system's stock list: what it does first, then done (src/api.js › /maint/inv/import) ------------
function invImportPick() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  i.onchange = () => { if (i.files[0]) invImportDialog(i.files[0]); }; i.click();
}
async function invImportDialog(file, opts = { prices: 'fill', stock: 'new' }) {
  const send = async (apply) => { const q = new URLSearchParams({ ...opts, ...(apply ? { apply: 1 } : {}) }); // (opts.rate_EUR…: the rates as checked)
    const r = await fetch(`api/maint/inv/import?${q}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `The list couldn't be read (${r.status})`); return j; };
  let d; try { d = await send(false); } catch (err) { toast(err.message, 'error'); return; }
  const pr = (v, cur) => (v === null || v === undefined ? '<span class="muted">none</span>' : esc(money(v, cur || undefined)));
  const chg = { location: 'Kept', condition: 'Condition', unit_cost: 'Price', quantity: 'Stock', part_code: 'Part code' };
  const can = !d.errors.length && (d.new.length || d.update.length);
  openModal(`<div class="modal-head"><h2 style="margin:0">Stock list: what it does</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin:0 0 8px">${esc(file.name)} · ${d.rows} row${d.rows === 1 ? '' : 's'} read (${esc(d.sheet)}) · ${d.parts} part${d.parts === 1 ? '' : 's'} · columns: ${esc(d.columns.join(', '))}</p>
    <div class="q-tiles inv-imp-tiles"><div class="q-tile"><div class="q-tile-l">New</div><div class="q-tile-v">${d.new.length}</div><div class="q-tile-s">${d.no_price_new ? `${d.no_price_new} with no price` : 'all priced'}</div></div>
      <div class="q-tile"><div class="q-tile-l">Already here, to update</div><div class="q-tile-v">${d.update.length}</div><div class="q-tile-s">${d.unchanged} as they are</div></div>
      <div class="q-tile ${d.no_price_after ? 'warn' : ''}"><div class="q-tile-l">With no price after</div><div class="q-tile-v">${d.no_price_after}</div><div class="q-tile-s">to fill in later (Price › No price)</div></div></div>
    <form class="inv-imp-opts" id="imp-opts">
      <fieldset><legend class="small muted">Prices of parts already here</legend><label><input type="radio" name="prices" value="fill" ${opts.prices === 'fill' ? 'checked' : ''}> only where SITHUB has none</label><label><input type="radio" name="prices" value="overwrite" ${opts.prices === 'overwrite' ? 'checked' : ''}> the list's price wherever it has one</label></fieldset>
      <fieldset><legend class="small muted">Stock of parts already here</legend><label><input type="radio" name="stock" value="new" ${opts.stock === 'new' ? 'checked' : ''}> leave it (only new parts take the list's)</label><label><input type="radio" name="stock" value="all" ${opts.stock === 'all' ? 'checked' : ''}> count them to the list (a stock count)</label></fieldset></form>
    ${d.fx?.length ? `<form class="inv-imp-fx" id="imp-fx"><span class="small muted">Prices are kept in their own currency; shown in ${esc(state.settings.currency)} at</span>${d.fx.map((x) => `<label title="${x.source === 'settings' ? 'The rate in Settings' : x.source === 'given' ? 'As you set it here' : 'A starting rate: check it'}">1 ${x.code} = <input type="number" name="rate_${x.code}" step="0.0001" min="0" value="${x.rate}" inputmode="decimal"> ${esc(state.settings.currency)}
      <span class="small ${x.source === 'start' ? 'inv-fx-check' : 'muted'}">${x.source === 'settings' ? 'from Settings' : x.source === 'given' ? 'as set here' : 'a starting rate: check it'} · ${x.rows} row${x.rows === 1 ? '' : 's'}</span></label>`).join('')}
      <span class="small muted">The rates are kept in Settings › exchange rates when you import: the ABC uses them.</span></form>` : ''}
    ${d.errors.length ? `<div class="abc-errs"><b>${d.errors.length} row${d.errors.length === 1 ? '' : 's'} can't be read: put ${d.errors.length === 1 ? 'it' : 'them'} right in the list and import it again. Nothing is saved until then.</b><ul>${d.errors.slice(0, 30).map((x) => `<li>Row ${x.row}${x.code ? ` (${esc(x.code)})` : ''}: ${esc(x.msg)}</li>`).join('')}</ul></div>` : ''}
    ${d.warnings.length ? `<ul class="small abc-note inv-imp-warn">${d.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    ${d.update.length ? `<h3>Already here <span class="small muted">${d.update.length}</span></h3><div class="kdb-scroll abc-chg"><table class="log small"><thead><tr><th>Number</th><th>Part</th><th>What changes</th></tr></thead><tbody>
      ${d.update.map((u) => `<tr><td class="nowrap"><b class="inv-urn">${esc(u.urn)}</b></td><td>${esc(u.name)}${u.code ? `<div class="muted">Code ${esc(u.code)}</div>` : ''}</td><td>${Object.entries(u.changes).filter(([k]) => k !== 'currency').map(([k, [a, b]]) => `${chg[k] || k}: ${k === 'unit_cost' ? `${pr(a, u.changes.currency?.[0])} → <b>${pr(b, u.changes.currency?.[1])}</b>` : `${a === null || a === undefined || a === '' ? '<span class="muted">none</span>' : esc(a)} → <b>${esc(b)}</b>`}`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${d.new.length ? `<h3>New <span class="small muted">${d.new.length}${d.new.length > 60 ? ', the first 60 shown' : ''}</span></h3><div class="kdb-scroll abc-chg"><table class="log small"><thead><tr><th>Part code</th><th>Part</th><th>Bin</th><th class="num">Stock</th><th class="num">Price</th><th>Condition</th></tr></thead><tbody>
      ${d.new.slice(0, 60).map((x) => `<tr><td class="nowrap">${esc(x.code || '')}</td><td>${esc(x.name)}</td><td>${esc(x.bin || '')}</td><td class="num">${x.qty}</td><td class="num">${pr(x.price, x.cur)}${x.app !== null && x.app !== undefined ? `<div class="muted small" title="In ${esc(state.settings.currency)}, at the rate above: for reference">about ${esc(money(x.app))}</div>` : ''}</td><td>${esc(x.condition || '')}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">New parts get their INV number and go under <i>Not sorted</i>: give them a category, machine group and where they come from in the Inventory, and print their shelf cards.</p>` : ''}
    ${!d.new.length && !d.update.length && !d.errors.length ? '<p>Nothing to change: every part on the list is here already, as it is.</p>' : ''}
    <div class="section row"><div class="spacer"></div><button type="button" data-action="close-modal">${can ? 'Cancel' : 'Close'}</button>
      ${can ? `<button type="button" class="primary" id="imp-apply">Import: ${[d.new.length && `add ${d.new.length}`, d.update.length && `update ${d.update.length}`].filter(Boolean).join(', ')}</button>` : ''}</div>`, { wide: true });
  const rates = () => Object.fromEntries([...new FormData($('#imp-fx') || document.createElement('form'))].filter(([, v]) => Number(v) > 0));
  $('#imp-opts').addEventListener('change', () => { const f = Object.fromEntries(new FormData($('#imp-opts'))); invImportDialog(file, { ...rates(), prices: f.prices, stock: f.stock }); });
  $('#imp-fx')?.addEventListener('change', () => invImportDialog(file, { ...opts, ...rates() })); // a rate changed: the prices again at it
  $('#imp-fx')?.addEventListener('submit', (e) => e.preventDefault());
  $('#imp-apply')?.addEventListener('click', async (e) => { e.target.disabled = true;
    try { const r = await send(true); toast(`Stock list in: ${r.applied.added} added, ${r.applied.updated} updated`); closeModal(); if (r.no_price_after) store.set('invPrice', 'none'); renderInventory(); }
    catch (err) { toast(err.message, 'error'); e.target.disabled = false; } });
}

// ---- adding a part: buttons for what's usual, a name, how many ----------------------------------------------
function invAddDialog(keep = {}) {
  const L = INV?.lists || { groups: [], sources: [], categories: [] };
  const pick = { machine_group: keep.machine_group || '', source: keep.source || '', category: keep.category || '' };
  const chips = (key, list, label) => `<div class="inv-pickrow"><span class="nb-flabel">${label}</span><div class="otd-chips">${list.map((v) => `<button type="button" class="otd-chip inv-chip ${pick[key] === v ? 'on' : ''}" data-pick="${key}" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div></div>`;
  const names = [...new Set((INV?.items || []).map((p) => p.name))];
  openModal(`<div class="modal-head"><h2 style="margin:0">Add a part</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="inv-new" class="inv-new">
      ${chips('machine_group', L.groups, 'Machine group')}${chips('source', L.sources, 'From')}${chips('category', L.categories, 'Category')}
      <label class="f">Part name<input type="text" name="name" list="inv-names" required autocomplete="off" placeholder="e.g. Feeder belt 12 mm"><datalist id="inv-names">${names.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="small inv-dup" id="inv-dup" hidden></div>
      <label class="f">Kept where<input type="text" name="location" list="inv-locs" autocomplete="off" value="${esc(keep.location || '')}" placeholder="Shelf, bin… (printed large on its label)"><datalist id="inv-locs">${[...new Set((INV?.items || []).map((p) => p.location).filter(Boolean))].sort().map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="inv-pickrow"><span class="nb-flabel">Quantity</span><div class="row" style="gap:6px;flex-wrap:wrap"><input type="number" name="quantity" min="0" step="1" value="1" style="width:90px">
        <div class="otd-chips" style="margin:0">${[1, 2, 5, 10, 20, 50].map((k) => `<button type="button" class="otd-chip" data-qty="${k}">${k}</button>`).join('')}</div></div></div>
      <details class="inv-more"><summary class="small">More: their part number, reorder level</summary>
        <div class="form-grid"><label class="f">Their part number<input type="text" name="supplier_ref"></label>
          <label class="f">Reorder at<input type="number" name="min_qty" min="0" step="1" placeholder="—"></label></div></details>
      <div class="row" style="justify-content:flex-end;gap:6px;margin-top:10px"><button type="submit" data-then="open">Add</button><button type="submit" class="primary" data-then="label">Add and print its shelf card</button></div>
    </form>`);
  const form = $('#inv-new'); form.name.focus();
  form.addEventListener('click', (e) => {
    const c = e.target.closest('[data-pick]'); if (c) { const k = c.dataset.pick; pick[k] = pick[k] === c.dataset.v ? '' : c.dataset.v; $$(`[data-pick="${k}"]`).forEach((x) => x.classList.toggle('on', pick[k] === x.dataset.v)); return; }
    const q = e.target.closest('[data-qty]'); if (q) form.quantity.value = q.dataset.qty;
  });
  // the same name already there: offered instead of a second one
  form.name.addEventListener('input', () => {
    const v = form.name.value.trim().toLowerCase(); const hit = v && (INV?.items || []).find((p) => p.name.toLowerCase() === v);
    const box = $('#inv-dup'); box.hidden = !hit;
    if (hit) { box.innerHTML = `Already in the inventory: <a href="#" data-dup="${esc(hit.urn)}">${esc(hit.urn)} ${esc(hit.name)}</a> (${hit.quantity} in stock) — open it to put more in.`; box.querySelector('[data-dup]').onclick = (e) => { e.preventDefault(); invOpen(hit.urn); }; }
  });
  let then = 'open';
  $$('#inv-new [data-then]').forEach((b) => { b.onclick = () => { then = b.dataset.then; }; });
  form.onsubmit = async (e) => {
    e.preventDefault(); const fd = Object.fromEntries(new FormData(form).entries());
    try {
      const p = await api.post('/maint/inv', { ...fd, ...pick });
      api.get('/maint/inv').then((d) => { INV = d; if (location.hash.startsWith('#/maintenance/inventory')) renderInventory(); }).catch(() => {});
      const added = () => { openModal(`<div class="modal-head"><h2 style="margin:0">Added</h2><button class="icon" data-action="close-modal">✕</button></div>
        <div class="inv-added"><div class="inv-urn big">${esc(p.urn)}</div><div><b>${esc(p.name)}</b> · ${p.quantity} in stock</div>${p.location ? `<div class="inv-loc">Kept at <b>${esc(p.location)}</b></div>` : ''}
          <div class="small muted">Its number is on its shelf card as a QR code: scanning it opens the part.</div>
          <div class="row" style="gap:6px;justify-content:center;margin-top:12px"><button type="button" class="primary" id="inv-a-label">Print its shelf card</button><button type="button" id="inv-a-bin" title="Its name, where it's kept and its QR code, big">Bin label</button><button type="button" id="inv-a-open">Open it</button><button type="button" id="inv-a-more">Add another</button></div></div>`);
      $('#inv-a-label').onclick = () => invPrintLabels([p]); $('#inv-a-bin').onclick = () => invPrintBinLabels([p]); $('#inv-a-open').onclick = () => invOpen(p.urn); $('#inv-a-more').onclick = () => invAddDialog({ ...pick, location: p.location }); };
      added();
      if (then === 'label') invPrintLabels([p]);
    } catch (err) { toast(err.message, 'error'); }
  };
}

// ---- the lists offered as buttons ----------------------------------------------------------------------------
async function invListsDialog() {
  const L = INV?.lists || { groups: [], sources: [], categories: [] };
  let P3 = null; try { P3 = await api.get('/maint/inv/print3d'); } catch { /* the lists still open */ }
  const p3row = (kind, x, max) => `<label class="inv-p3-row"><span>${esc(x.name)}</span><input type="text" maxlength="${max}" data-p3="${kind}" data-name="${esc(x.name)}" value="${esc(x.letters)}" data-was="${esc(x.letters)}" spellcheck="false" autocomplete="off" aria-label="${esc(x.name)}: letters in a 3D print code"></label>`;
  const p3 = P3 ? `<details class="full inv-p3" ${P3.groups.length || P3.categories.length ? '' : 'hidden'}><summary><b>3D print codes</b> <span class="small muted">the letters each machine group and category gives a code, e.g. 3DP-<b>OK</b><b>G</b>001</span></summary>
      <p class="small muted" style="margin:6px 0">SITHUB suggests them; change one here. Codes already given keep their letters: a change counts for codes given from now on. A category has one letter, or two where one would be unclear (its number then has two digits). Empty: SITHUB's suggestion.</p>
      <div class="inv-p3-cols"><div><div class="small muted">Machine groups (2)</div>${P3.groups.map((x) => p3row('groups', x, 2)).join('')}</div>
        <div><div class="small muted">Categories (1 or 2)</div>${P3.categories.map((x) => p3row('categories', x, 2)).join('')}</div></div></details>` : '';
  const box = (k, label, hint) => `<label class="f full">${label}<textarea name="${k}" rows="${Math.min(10, Math.max(3, L[k].length + 1))}" placeholder="${hint}">${esc(L[k].join('\n'))}</textarea></label>`;
  openModal(`<div class="modal-head"><h2 style="margin:0">Inventory config</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">What's offered as buttons when adding a part, one per line. Taking one out of a list leaves the parts that have it as they are.</p>
    <form id="inv-lf" class="form-grid">${box('groups', 'Machine groups', 'MX')}${box('sources', 'Where parts come from', 'Entrust')}${box('categories', 'Categories', 'Bearings & bushes')}
      ${p3}
      <div class="full row" style="justify-content:flex-end"><button type="submit" class="primary">Save</button></div></form>`, { wide: true });
  $('#inv-lf').onsubmit = async (e) => {
    e.preventDefault(); const fd = new FormData(e.target); const lines = (k) => String(fd.get(k) || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const ch = { groups: {}, categories: {} }; let any = false;
    $$('#inv-lf [data-p3]').forEach((i) => { const v = i.value.trim().toUpperCase(); if (v !== i.dataset.was) { ch[i.dataset.p3][i.dataset.name] = v; any = true; } });
    try { if (any) await api.put('/maint/inv/print3d', ch);
      await api.put('/maint/inv/lists', { groups: lines('groups'), sources: lines('sources'), categories: lines('categories') }); closeModal(); toast('Saved'); renderInventory(); } catch (err) { toast(err.message, 'error'); }
  };
}

// ---- weeks: a shelf card is for one week, Monday to Sunday ----------------------------------------------------
const invYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const invDay = (ymd, add = 0) => { const [y, m, d] = String(ymd).split('-').map(Number); return new Date(y, m - 1, d + add); };
const invMonday = (d = new Date(), weeks = 0) => invYmd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7) + weeks * 7));
// a card brought back on a Monday or Tuesday is the last week's
const invEntryWeek = () => invMonday(new Date(), [1, 2].includes(new Date().getDay()) ? -1 : 0);
const invWeekLabel = (wk) => invDay(wk).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const INV_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// (anything changed since it was printed: stock in or out, a card entered, any detail)
const invNeedsLabel = (p) => !p.label_printed_at || p.updated_at > p.label_printed_at;

// ---- printing: the shelf card (one each, straight to the printer), then marked up to date ----------------------
// later: marked printed only when the window it was printed from closes (Review week: a print that failed can be
// sent again, the count still showing them)
let invPrintPending = new Set();
async function invPrintLabels(parts, { later = false } = {}) {
  if (!parts.length) return;
  invPrintSheet(parts);
  if (later) { parts.forEach((p) => invPrintPending.add(p.id)); toast(`${parts.length} shelf card${parts.length === 1 ? '' : 's'} sent to print: marked done when you close this window`); return; }
  try { await api.post('/maint/inv/printed', { ids: parts.map((p) => p.id) }); } catch { /* printing still went ahead */ }
  toast(`${parts.length} shelf card${parts.length === 1 ? '' : 's'} sent to print`); invRefresh();
}
document.getElementById('modal')?.addEventListener('close', () => {
  if (!invPrintPending.size) return; const ids = [...invPrintPending]; invPrintPending = new Set();
  api.post('/maint/inv/printed', { ids }).then(() => invRefresh()).catch((err) => toast(err.message, 'error'));
});
// the inventory read again in the background (the page drawn again if it's showing)
function invRefresh() {
  api.get('/maint/inv').then((d) => { INV = d; if (/^#\/maintenance\/inventory\/?$/.test(location.hash) && !$('#modal[open]')) renderInventory(); else if ($('#inv-relabel-n')) $('#inv-relabel-n').textContent = d.items.filter(invNeedsLabel).length; }).catch(() => {});
}
// bin labels: a part's name, where it's kept and its QR code, big; no day boxes, so nothing on them changes week to
// week (they're not counted as shelf cards to print again)
function invPrintBinLabels(parts) {
  if (!parts.length) return;
  invPrintSheet(parts, { kind: 'bin' });
  toast(`${parts.length} bin label${parts.length === 1 ? '' : 's'} sent to print`);
}
// each bin label's name, whole: from 17pt down by half points until every word fits across and all of it fits its
// height (in the browser that prints it, so with that printer's fonts), never cut short
function invFitBinNames(doc) {
  for (const el of doc.querySelectorAll('.bin-nm')) {
    let pt = 17; el.style.fontSize = `${pt}pt`;
    const tall = () => el.scrollHeight > el.clientHeight + 1; const wide = () => el.scrollWidth > el.clientWidth + 1;
    while (pt > 6 && (tall() || wide())) {
      // (one word too long for the line even at 11pt: it's broken over lines from there, rather than made tiny)
      if (wide() && pt <= 11 && el.style.overflowWrap !== 'anywhere') { el.style.overflowWrap = 'anywhere'; continue; }
      pt -= 0.5; el.style.fontSize = `${pt}pt`;
    }
  }
}
function invBinLabelsDialog() {
  const shown = typeof invShown === 'function' ? invShown() : (INV?.items || []); const all = INV?.items || [];
  const sheets = (n) => Math.ceil(n / 12);
  openModal(`<div class="modal-head"><h2 style="margin:0">Print bin labels</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">A label for each bin, the size of the shelf card (8.5 × 4 cm): the part's name, where it's kept in large print and its QR code, big enough to scan from a distance. No day boxes: the shelf cards stay as they are, for the weekly tally.</p>
    <form id="inv-bl-f" class="inv-bl-f">
      <label><input type="radio" name="which" value="shown" checked> The parts shown <span class="muted">(${shown.length}, as the list is filtered now · ${sheets(shown.length)} A4 sheet${sheets(shown.length) === 1 ? '' : 's'})</span></label>
      <label><input type="radio" name="which" value="all"> Every part <span class="muted">(${all.length} · ${sheets(all.length)} A4 sheet${sheets(all.length) === 1 ? '' : 's'})</span></label>
      <div class="row" style="margin-top:10px"><span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">Print</button></div></form>`);
  $('#inv-bl-f').onsubmit = (e) => { e.preventDefault(); const w = new FormData(e.target).get('which'); const list = w === 'all' ? all : shown;
    if (!list.length) { toast('No parts to print', 'error'); return; } closeModal(); invPrintBinLabels(list); };
}
// blank shelf cards, to fill in by hand (the first set, before the parts are in SITHUB): how many, then printed
function invBlankDialog() {
  const last = Number(store.get('invBlankN', 12)) || 12;
  openModal(`<div class="modal-head"><h2 style="margin:0">Print blank shelf cards</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">The same card as a part's (8.5 × 4 cm, for the bins' label slot), with lines to write the part, where it's kept and its number on, and the week's day boxes. No QR code: once the part is in SITHUB, its own card can replace it, or type its number when its card comes back.</p>
    <form id="inv-blank-f" class="row" style="gap:10px;align-items:center;flex-wrap:wrap"><label class="row" style="gap:6px;margin:0">How many <input type="number" id="inv-blank-n" min="1" max="480" step="1" value="${last}" style="width:90px"></label>
      <span class="small muted" id="inv-blank-sheets"></span><span class="spacer"></span><button type="submit" class="primary">Print</button></form>`);
  const n = () => Math.min(480, Math.max(1, Math.round(Number($('#inv-blank-n').value) || 0)));
  const sheets = () => { const k = Math.ceil(n() / 12); $('#inv-blank-sheets').textContent = `${k} A4 sheet${k === 1 ? '' : 's'} (12 to a sheet)`; };
  $('#inv-blank-n').oninput = sheets; sheets();
  $('#inv-blank-f').onsubmit = (e) => { e.preventDefault(); store.set('invBlankN', n()); invPrintSheet(Array.from({ length: n() }, () => null)); closeModal(); toast(`${n()} blank shelf card${n() === 1 ? '' : 's'} sent to print`); };
}
// no dates or stock on them, so they last until something on them changes or a card comes back written on.
// A null in the list is a blank card, with lines to fill in by hand
function invPrintSheet(parts, { kind = 'card' } = {}) {
  const meta = (p) => [p.machine_group, p.source].filter(Boolean).map(esc).join(' · ');
  const card = (p) => `<div class="sc"><div class="sc-row"><div class="sc-id"><div class="nm">${esc(p.name)}</div><div class="loc">${esc(p.location || '—')}</div>
    <div class="meta"><span class="urn-s">${esc(p.urn)}</span>${meta(p) ? ` · ${meta(p)}` : ''}</div></div><div class="qr">${qrSvg(p.urn, { mm: 15 })}</div></div>
    <table class="days"><tr>${INV_DAYS.map((d) => `<th>${d}</th>`).join('')}</tr><tr>${INV_DAYS.map((x, i) => (i ? '<td></td>' : `<td class="start"><span>In stock</span><b>${p.quantity}</b></td>`)).join('')}</tr></table></div>`;
  const blank = () => `<div class="sc bl"><div class="sc-row"><div class="sc-id"><div class="bl-l">Part<i></i></div><div class="bl-l bl-loc">Kept at<i></i></div>
    <div class="bl-l">Number<i></i>Group<i></i></div></div></div>
    <table class="days"><tr>${INV_DAYS.map((d) => `<th>${d}</th>`).join('')}</tr><tr>${INV_DAYS.map((x, i) => (i ? '<td></td>' : '<td class="start"><span>In stock</span></td>')).join('')}</tr></table></div>`;
  // the bins' label slot: 85 × 40 mm (a double-width bin takes the same card, with room either side); 2 across and
  // 6 down on A4, each with its own border to cut along. What's on it keeps about 3 to 4.5 mm in from the edge, where
  // the holder's lip covers the card
  const css = `
    .sheet { display: grid; grid-template-columns: repeat(2, 85mm); grid-auto-rows: 40mm; gap: 3mm 4mm; }
    .sc { width: 85mm; height: 40mm; box-sizing: border-box; border: 0.3mm solid #000; padding: 3.2mm 4.5mm 2.8mm; display: flex; flex-direction: column; gap: 1mm; overflow: hidden; break-inside: avoid; }
    .nm { font-weight: 700; font-size: 8.5pt; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sc-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1.5mm; height: 15.5mm; flex: none; }
    .sc-id { min-width: 0; flex: 1; } .sc-id .nm { margin-bottom: .6mm; } .loc { font-weight: 700; font-size: 14pt; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 6pt; color: #222; margin-top: .5mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .urn-s { font: 700 7.5pt 'Courier New', monospace; color: #000; }
    .qr { flex: none; } .qr svg { display: block; }
    .days { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: auto; } .days th { font-size: 6pt; font-weight: 700; border: 0.25mm solid #000; padding: .2mm 0; background: #eee; line-height: 1.2; }
    .days td { height: 12.2mm; border: 0.25mm solid #000; vertical-align: top; } .days td.start { padding: .5mm .7mm; } .start span { display: block; font-size: 5pt; color: #444; line-height: 1.1; } .start b { font-size: 9pt; }
    .bl .sc-id { display: flex; flex-direction: column; justify-content: space-between; height: 100%; }
    .bl-l { display: flex; align-items: flex-end; gap: 1.2mm; font-size: 6pt; color: #333; white-space: nowrap; } .bl-l i { flex: 1; border-bottom: 0.25mm solid #000; height: 4mm; }
    .bl-loc { font-size: 7pt; font-weight: 700; color: #000; } .bl-loc i { height: 5.5mm; }`;
  // a bin label: where it's kept, the name in large print (up to two lines), its number; the QR code big on the right
  const bin = (p) => `<div class="sc bin"><div class="bin-id"><div class="bin-loc">${esc(p.location || '—')}</div><div class="bin-nm">${esc(p.name)}</div>
    <div class="bin-meta"><span class="urn-s">${esc(p.urn)}</span>${p.part_code ? ` · ${esc(p.part_code)}` : ''}${meta(p) ? ` · ${meta(p)}` : ''}</div></div><div class="bin-qr">${qrSvg(p.urn, { mm: 28 })}</div></div>`;
  const binCss = `
    .sc.bin { flex-direction: row; align-items: center; gap: 2.5mm; padding: 3.2mm 9mm 2.8mm 11mm; } /* (kept in from the bin's edges: the text right up to the QR code) */
    .bin-id { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 1.6mm; height: 100%; }
    .bin-loc { font-weight: 700; font-size: 12pt; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bin-nm { font-weight: 800; font-size: 17pt; line-height: 1.15; padding-bottom: .4mm; letter-spacing: -.2pt; max-height: 20mm; overflow: hidden; overflow-wrap: normal; } /* (sized to fit before printing: invFitBinNames) */
    .bin-meta { font-size: 7pt; color: #222; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .bin-meta .urn-s { font-size: 9pt; }
    .bin-qr { flex: none; } .bin-qr svg { display: block; }`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${kind === 'bin' ? 'Bin labels' : 'Labels'}</title><style>
    @page { size: A4; margin: 8mm; } body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }${css}
  ${kind === 'bin' ? binCss : ''}</style></head><body><div class="sheet">${parts.map((p) => (kind === 'bin' ? bin(p) : p ? card(p) : blank())).join('')}</div></body></html>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  if (kind === 'bin') invFitBinNames(f.contentDocument);
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } }, 250);
}

// ---- Change stock's two ways: the shelf cards (a week's tallies) or a basket (scan as you go) ----------------------
function invModeSwitch(on) {
  const b = (k, l, t) => `<button type="button" class="${on === k ? 'on' : ''}" data-inv-mode="${k}" aria-pressed="${on === k}" title="${t}">${l}</button>`;
  return `<div class="inv-modes seg" role="group" aria-label="How">${b('basket', 'Basket', 'Go round with the scanner: each scan takes one more of that part out')}${b('cards', 'Shelf cards', 'The shelf cards back from the week: what was taken out each day')}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-inv-mode]'); if (!b || b.classList.contains('on')) return;
  const f = document.getElementById('inv-wk'); // a shelf card on screen, typed in but not saved: ask first
  if (f && [...f.querySelectorAll('input')].some((i) => i.type === 'number' && i.value !== '') && !confirm('The card on screen isn\'t saved yet. Leave it?')) return;
  store.set('invChangeMode', b.dataset.invMode); modalFormDirty = false; closeModal();
  if (b.dataset.invMode === 'basket') invBasketDialog(); else invWeekDialog();
});

// ---- the basket: each part scanned is one more of it to take out; each line with its own day, machine and note ----
// Kept in this browser until taken out or emptied, so a walk round can be left and picked up again. The fields under
// the list are what the next scans get (a scan of a part already in the basket for that machine and day adds one to it).
const invBasket = () => { const b = store.get('invBasket', null); const B = b && Array.isArray(b.lines) ? b : { lines: [] };
  const today = invYmd(new Date()); B.next = B.next || { machine: B.machine || '', on: '', note: B.note || '' };
  for (const l of B.lines) { if (l.machine === undefined) l.machine = B.machine || ''; if (l.on === undefined) l.on = today; if (l.note === undefined) l.note = B.note || ''; }
  return B; };
const invBasketCount = () => invBasket().lines.reduce((t, l) => t + l.n, 0);
const invBasketBadge = () => { const n = invBasketCount(); return n ? ` · basket ${n}` : ''; };
// (Change stock and the basket button show how many are in it)
const invBasketSave = (b) => { store.set('invBasket', b); const el = document.getElementById('inv-bk-badge'); if (el) el.textContent = invBasketBadge();
  const n = invBasketCount(); const c = document.getElementById('inv-bk-count'); if (c) { c.textContent = n; c.hidden = !n; c.closest('button')?.setAttribute('aria-label', `Basket${n ? `, ${n} in it` : ''}`); } };
const invBasketEmpty = () => ({ lines: [], next: { machine: '', on: '', note: '' } });
async function invBasketDialog() {
  if (!invMachines) { try { invMachines = (await api.get('/prod/maint')).machines || []; } catch { invMachines = []; } }
  const B = invBasket(); const today = invYmd(new Date());
  openModal(`<div class="modal-head"><h2 style="margin:0">Change stock</h2>${invModeSwitch('basket')}<button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">Go round with the scanner: each label scanned puts one of that part in the basket, and scanning it again adds another. Each line has its own date, machine and note; the next scans get the ones set under the list. Then take them all out together.</p>
    <label class="f" style="margin:0">Scan a label<input type="search" id="inv-bk-scan" class="inv-wk-scan" placeholder="Scan the barcode, or type its INV number or part code" autocomplete="off" spellcheck="false"></label>
    <datalist id="inv-bk-mlist">${(invMachines || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
    <div id="inv-bk-lines" class="inv-bk-lines"></div>
    <form id="inv-bk-form" class="inv-bk-next"><div class="inv-bk-next-h"><b class="small">For the next scans</b>
        <button type="button" class="small" id="inv-bk-all" title="Put this date, machine and note on every line in the basket (empty ones are left as they are)">Set on every line</button></div>
      <div class="inv-bk-form">
        <label class="f">Machine<input type="text" name="machine" list="inv-bk-mlist" value="${esc(B.next.machine || '')}" placeholder="Which machine they're for" autocomplete="off"></label>
        <label class="f">Date<input type="date" name="on" value="${esc(B.next.on || today)}" max="${today}"></label>
        <label class="f inv-bk-note">Note<input type="text" name="note" value="${esc(B.next.note || '')}" placeholder="Optional: the job, the ticket…"></label></div></form>
    <div class="section row"><button type="button" class="small danger" id="inv-bk-empty">Empty the basket</button><div class="spacer"></div>
      <button type="button" data-action="close-modal" title="The basket is kept: carry on later">Close</button><button type="button" class="primary" id="inv-bk-go"></button></div>`, { wide: true });
  const scan = $('#inv-bk-scan'); const form = $('#inv-bk-form'); let tried = false;
  const draw = (hit) => {
    const b = invBasket(); const units = b.lines.reduce((t, l) => t + l.n, 0);
    const per = new Map(); for (const l of b.lines) per.set(l.id, (per.get(l.id) || 0) + l.n); // (one part on several lines: their sum against its stock)
    const isOver = (l) => per.get(l.id) > l.qty; const over = b.lines.filter(isOver); const noMachine = b.lines.filter((l) => !String(l.machine || '').trim());
    $('#inv-bk-lines').innerHTML = b.lines.length ? `<table class="log inv-bk-t"><thead><tr><th>Part</th><th class="num">In stock</th><th class="num">Taking</th><th></th></tr></thead>
      ${b.lines.map((l, i) => `<tbody class="inv-bk-line ${i === hit ? 'inv-bk-hit' : ''} ${isOver(l) ? 'inv-bk-over' : ''}"><tr><td><span class="inv-urn">${esc(l.urn)}</span> <b>${esc(l.name)}</b>${l.location ? `<span class="small muted"> · kept at ${esc(l.location)}</span>` : ''}</td>
        <td class="num">${l.qty}${isOver(l) ? '<div class="small inv-fx-check">not enough</div>' : ''}</td>
        <td class="num nowrap"><div class="inv-bk-n"><button type="button" class="small" data-bk="${i}" data-d="-1" aria-label="One fewer ${esc(l.name)}">−</button><input type="number" min="1" step="1" value="${l.n}" data-bk-f="n" data-i="${i}" aria-label="How many ${esc(l.name)}"><button type="button" class="small" data-bk="${i}" data-d="1" aria-label="One more ${esc(l.name)}">+</button></div></td>
        <td><button type="button" class="icon small" data-bk-del="${i}" title="Take it out of the basket" aria-label="Take ${esc(l.name)} out of the basket">✕</button></td></tr>
        <tr class="inv-bk-why"><td colspan="4"><div class="inv-bk-form">
          <input type="text" list="inv-bk-mlist" value="${esc(l.machine || '')}" data-bk-f="machine" data-i="${i}" placeholder="Machine (needed)" aria-label="${esc(l.name)}: machine" autocomplete="off" class="${tried && !String(l.machine || '').trim() ? 'inv-need' : ''}">
          <input type="date" value="${esc(l.on || today)}" max="${today}" data-bk-f="on" data-i="${i}" aria-label="${esc(l.name)}: date">
          <input type="text" value="${esc(l.note || '')}" data-bk-f="note" data-i="${i}" placeholder="Note" aria-label="${esc(l.name)}: note"></div></td></tr></tbody>`).join('')}</table>`
      : '<p class="muted inv-bk-none">The basket is empty: scan a part\'s label to put one in.</p>';
    const go = $('#inv-bk-go'); go.textContent = units ? `Take out ${units} (${b.lines.length} line${b.lines.length === 1 ? '' : 's'})` : 'Take out'; go.disabled = !units || over.length > 0;
    go.title = over.length ? 'More in the basket than in stock: lower it first' : noMachine.length ? `${noMachine.length} line${noMachine.length === 1 ? ' has' : 's have'} no machine yet` : '';
    $('#inv-bk-empty').hidden = !b.lines.length;
    setTimeout(() => { modalFormDirty = false; }); // (the basket is kept, so closing loses nothing)
    if (hit !== undefined) $('#inv-bk-lines .inv-bk-hit')?.scrollIntoView({ block: 'nearest' });
  };
  const change = (fn) => { const b = invBasket(); fn(b); b.lines = b.lines.filter((l) => l.n > 0); invBasketSave(b); return b; };
  const next = () => { const f = Object.fromEntries(new FormData(form)); return { machine: f.machine.trim(), on: f.on || today, note: f.note.trim() }; };
  const find = async (v) => {
    const k = v.trim().toUpperCase(); const m = k.match(/^INV-?0*(\d+)$/);
    const local = (INV?.items || []).find((p) => String(p.urn).toUpperCase() === k || (m && p.id === Number(m[1])) || (p.part_code && String(p.part_code).toUpperCase() === k));
    return local || api.get(`/maint/inv/${encodeURIComponent(v.trim())}`);
  };
  scan.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return; e.preventDefault(); const v = scan.value.trim(); if (!v) return;
    let p; try { p = await find(v); } catch (err) { toast(err.message, 'error'); scan.select(); return; }
    const nx = next();
    change((b) => { const i = b.lines.findIndex((l) => l.id === p.id && (l.machine || '') === nx.machine && (l.on || today) === nx.on); // the same part, for the same machine and day
      if (i >= 0) { const [l] = b.lines.splice(i, 1); l.n++; l.qty = p.quantity; b.lines.unshift(l); } // (the last scanned on top)
      else b.lines.unshift({ id: p.id, urn: p.urn, name: p.name, location: p.location || '', qty: p.quantity, n: 1, ...nx }); });
    scan.value = ''; draw(0); scan.focus();
  });
  const lines = $('#inv-bk-lines');
  lines.addEventListener('click', (e) => {
    const t = e.target.closest('[data-bk], [data-bk-del]'); if (!t) return;
    change((b) => { if (t.dataset.bkDel !== undefined) b.lines.splice(Number(t.dataset.bkDel), 1); else b.lines[Number(t.dataset.bk)].n += Number(t.dataset.d); }); draw();
  });
  // a line's count, date, machine or note: kept as typed (redrawn only for the count, which can change the totals)
  lines.addEventListener('input', (e) => { const t = e.target.closest('[data-bk-f]'); if (!t || t.dataset.bkF === 'n') return; change((b) => { b.lines[Number(t.dataset.i)][t.dataset.bkF] = t.value; }); if (t.value.trim()) t.classList.remove('inv-need'); setTimeout(() => { modalFormDirty = false; }); });
  lines.addEventListener('change', (e) => {
    const t = e.target.closest('[data-bk-f="n"]'); if (!t) return; const n = Math.max(0, Math.round(Number(t.value) || 0));
    change((b) => { b.lines[Number(t.dataset.i)].n = n; }); draw();
  });
  // a label scanned while in a count box: it goes to the scan box (its letters can't go in a number)
  lines.addEventListener('keydown', (e) => { if (e.target.type === 'number' && e.key.length === 1 && /[a-z]/i.test(e.key) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); scan.value = e.key; scan.focus(); } });
  form.addEventListener('input', () => { const nx = next(); change((b) => { b.next = nx; }); setTimeout(() => { modalFormDirty = false; }); });
  form.addEventListener('submit', (e) => e.preventDefault());
  $('#inv-bk-all').onclick = () => { const nx = next(); change((b) => { for (const l of b.lines) { if (nx.machine) l.machine = nx.machine; if (nx.on) l.on = nx.on; if (nx.note) l.note = nx.note; } }); draw(); };
  $('#inv-bk-empty').onclick = () => { if (!confirm('Empty the basket? Nothing is taken out.')) return; invBasketSave(invBasketEmpty()); form.machine.value = ''; form.note.value = ''; form.on.value = today; draw(); scan.focus(); };
  $('#inv-bk-go').onclick = async (e) => {
    const b = invBasket(); const miss = b.lines.findIndex((l) => !String(l.machine || '').trim());
    if (miss >= 0) { tried = true; draw(); toast('Which machine was each one used on? The lines marked have none yet.', 'error'); lines.querySelector(`[data-bk-f="machine"][data-i="${miss}"]`)?.focus(); return; }
    e.target.disabled = true;
    try {
      const r = await api.post('/maint/inv/basket', { lines: b.lines.map((l) => ({ id: l.id, n: l.n, machine: l.machine, on: l.on, note: l.note })) });
      invBasketSave(invBasketEmpty()); closeModal();
      toast(`Taken out: ${r.taken.reduce((t, x) => t + x.n, 0)} of ${r.taken.length} part${r.taken.length === 1 ? '' : 's'}, for ${r.machines.join(', ')}`);
      await renderInventory();
    } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
  };
  draw(); scan.focus();
}

// ---- shelf cards back in the office: scan each card, type what's written on it ---------------------------------
// part: start on this part (from its window); otherwise scan the first card
function invWeekDialog(part) {
  const done = [];
  const draw = (p) => {
    const wk = $('#inv-wk-week')?.value || store.get('invWeekEntry', '') || invEntryWeek();
    openModal(`<div class="modal-head"><h2 style="margin:0">Change stock</h2>${invModeSwitch('cards')}<button class="icon" data-action="close-modal">✕</button></div>
      <p class="small muted" style="margin-top:0">Scan each part's card (or type its number), then type how many were taken out each day and, if any came in, how many were put in. Scanning the next card saves the one on screen.</p>
      <div class="row" style="gap:10px;align-items:flex-end;flex-wrap:wrap">
        <label class="f" style="margin:0">The cards' week (from Monday)<input type="date" id="inv-wk-week" value="${esc(wk)}"></label>
        <label class="f" style="margin:0;flex:1;min-width:220px">Scan a card<input type="search" id="inv-wk-scan" class="inv-wk-scan" placeholder="Scan the barcode, or type its INV number" autocomplete="off" spellcheck="false"></label></div>
      ${p ? `<form id="inv-wk" class="card inv-wk">
          <div class="row" style="justify-content:space-between;align-items:baseline"><div><span class="inv-urn">${esc(p.urn)}</span> <b>${esc(p.name)}</b>${p.location ? `<span class="inv-loc">Kept at <b>${esc(p.location)}</b></span>` : ''}</div>
            <div class="small muted"><b style="font-size:18px;color:var(--text)">${p.quantity}</b> in stock now</div></div>
          <div class="inv-wk-list"><datalist id="inv-mlist">${(invMachines || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
            <div class="inv-wk-row head"><span>Day</span><span>Taken out</span><span>Machine / date</span><span>Note</span></div>
            ${INV_DAYS.map((dn, i) => `<div class="inv-wk-row"><span class="inv-wk-day">${dn} <span class="muted">${invDay(invMonday(invDay(wk)), i).getDate()}</span></span>
              <input type="number" name="d${i}" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="${dn}: taken out">
              <input type="text" name="m${i}" list="inv-mlist" placeholder="Machine" aria-label="${dn}: machine" autocomplete="off">
              <input type="text" name="n${i}" placeholder="Note" aria-label="${dn}: note" autocomplete="off"></div>`).join('')}
            <div class="inv-wk-row in" title="Put in at the same time: a delivery, restocking, on the day it came in"><span class="inv-wk-day">Put in</span>
              <input type="number" name="received" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="Put in">
              <input type="date" name="received_on" value="${invYmd(new Date())}" max="${invYmd(new Date())}" aria-label="Put in: the day it came in" title="The day it came in">
              <input type="text" name="note" placeholder="Note: delivery, order…" aria-label="Put in: note" autocomplete="off"></div></div>
          <div class="row" style="justify-content:space-between;align-items:center;margin-top:8px"><span class="small muted" id="inv-wk-total">Taken out <b>0</b> · put in <b>0</b> · leaving <b>${p.quantity}</b></span>
            <div class="row" style="gap:6px"><button type="button" id="inv-wk-skip">Skip</button><button type="submit" class="primary">Save, next card</button></div></div>
        </form>` : ''}
      ${done.length ? `<div class="inv-wk-done"><h3 style="margin:10px 0 4px">Entered <span class="small muted">${done.length}</span></h3><ul class="inv-moves">${done.map((x) => `<li><b>${esc(x.urn)}</b> ${esc(x.name)} ${x.total ? `<span class="inv-chg out">−${x.total}</span>` : ''}${x.received ? ` <span class="inv-chg in">+${x.received}</span>` : ''} <span class="small muted">· ${x.quantity} left${x.low ? ' · low' : ''}</span></li>`).join('')}</ul>
        <div class="row" style="justify-content:flex-end;margin-top:6px"><button type="button" id="inv-wk-print">Print their new cards</button></div></div>` : ''}`, { wide: true });
    $('#inv-wk-week').onchange = (e) => { store.set('invWeekEntry', e.target.value); draw(p); };
    const scan = $('#inv-wk-scan'); const form = $('#inv-wk');
    const days = () => INV_DAYS.map((_, i) => Number(form.elements[`d${i}`].value) || 0);
    const total = () => (form ? days().reduce((t, n) => t + n, 0) : 0);
    const putIn = () => (form ? Math.max(0, Number(form.elements.received.value) || 0) : 0);
    // this card saved: true when done (or nothing to save)
    const save = async () => {
      if (!form || (!total() && !putIn())) return true;
      const body = { week: invMonday(invDay($('#inv-wk-week').value)), days: INV_DAYS.map((_, i) => ({ n: days()[i], machine: form.elements[`m${i}`].value, note: form.elements[`n${i}`].value })), received: putIn(), received_on: form.elements.received_on.value || undefined, note: form.elements.note.value };
      let r;
      try { r = await api.post(`/maint/inv/${p.id}/week`, body); } catch (err) {
        if (!/already entered/.test(err.message) || !confirm(`${err.message}. Enter this card as well?`)) { toast(err.message, 'error'); return false; }
        try { r = await api.post(`/maint/inv/${p.id}/week`, { ...body, again: true }); } catch (err2) { toast(err2.message, 'error'); return false; }
      }
      done.unshift(r); invChanged = true; toast(`${r.urn}: ${[r.total ? `${r.total} taken out` : '', r.received ? `${r.received} put in` : ''].filter(Boolean).join(', ')}, ${r.quantity} in stock`); invRefresh(); return true;
    };
    // the next card scanned: the one on screen is saved first
    scan.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return; e.preventDefault(); const v = scan.value.trim(); if (!v) return;
      let next; try { next = await api.get(`/maint/inv/${encodeURIComponent(v)}`); } catch (err) { toast(err.message, 'error'); scan.select(); return; }
      if (await save()) draw(next);
    });
    if ($('#inv-wk-print')) $('#inv-wk-print').onclick = async () => { if (await save()) invPrintLabels(done); };
    if (!form) { scan.focus(); return; }
    // a barcode scanned while in a day's box goes to the scan box (its letters can't go in a number)
    form.addEventListener('keydown', (e) => { if (e.target.type === 'number' && e.key.length === 1 && /[a-z]/i.test(e.key) && !e.ctrlKey && !e.metaKey) { e.preventDefault(); scan.value = e.key; scan.focus(); } });
    form.addEventListener('input', () => { $('#inv-wk-total').innerHTML = `Taken out <b>${total()}</b> · put in <b>${putIn()}</b> · leaving <b>${p.quantity + putIn() - total()}</b>`; });
    form.elements.d0.focus();
    $('#inv-wk-skip').onclick = () => draw(null);
    form.onsubmit = async (e) => { e.preventDefault();
      const caught = [...form.querySelectorAll('input[type=text]')].find((el) => /INV-?\d+$/i.test(el.value.trim()));
      if (caught) { const v = caught.value.trim().match(/INV-?\d+$/i)[0]; caught.value = caught.value.trim().slice(0, -v.length).trim(); scan.value = v; scan.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return; }
      if (!total() && !putIn()) { toast('Nothing typed: Skip if the card is blank', 'error'); return; } if (await save()) draw(null); };
  };
  if (!invMachines) api.get('/prod/maint').then((d) => { invMachines = d.machines || []; }).catch(() => { invMachines = []; });
  draw(part || null);
}

// ---- 📊 the stock report: Review week (then new shelf cards), and Report (any days, any category) ----
// mode 'week': a week (Monday to Sunday) with ‹ › to step through, and the labels to print next; 'range': any two days
async function invReportDialog(mode = 'range', o = {}) {
  const week = mode === 'week';
  const from = o.from || (week ? invEntryWeek() : invYmd(new Date(Date.now() - 27 * 864e5)));
  const to = week ? invYmd(invDay(from, 6)) : (o.to || invYmd(new Date()));
  const cat = o.cat ?? store.get('invRepCat', '');
  const qs = new URLSearchParams({ from, to, ...(cat ? { cat } : {}) }).toString();
  let r; try { r = await api.get(`/maint/inv/report?${qs}`); } catch (err) { toast(err.message, 'error'); return; }
  const cats = [...new Set([...(INV?.lists?.categories || []), ...(INV?.categories || []).map((c) => c.name)])];
  const day = (d) => invDay(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const t = r.totals; const relabel = (INV?.items || []).filter(invNeedsLabel).length;
  const tile = (l, v, warn = false) => `<div class="q-tile ${warn ? 'warn' : ''}"><div class="q-tile-l">${l}</div><div class="q-tile-v">${v}</div></div>`;
  openModal(`<div class="modal-head"><h2 style="margin:0">${week ? 'Review the week' : 'Stock report'}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row inv-rp-bar">
      ${week ? `<button type="button" class="small" id="rp-prev" title="The week before">‹</button><b class="inv-rp-span">${esc(day(from))} to ${esc(day(to))}</b><button type="button" class="small" id="rp-next" title="The week after">›</button>`
        : `<label class="f">From<input type="date" id="rp-from" value="${from}"></label><label class="f">To<input type="date" id="rp-to" value="${to}"></label>`}
      <label class="f">Category<select id="rp-cat"><option value="">All categories</option>${cats.map((c) => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <span class="spacer"></span>
      <a class="button" href="api/maint/inv/report.pdf?${qs}" target="_blank" title="These figures on one page">PDF one-pager</a><a class="button" href="api/maint/inv/report.xlsx?${qs}" download title="Every part that changed, and every stock change">Excel</a></div>
    <div class="q-tiles inv-rp-tiles">${tile('Parts changed', t.parts)}${tile('Taken out', t.out)}${tile('Put in', t.in)}${tile('Stock counts', `${t.counted > 0 ? '+' : ''}${t.counted}`)}${tile('Low now', t.low, t.low > 0)}${tile('Empty now', t.empty, t.empty > 0)}</div>
    ${r.rows.length ? `<div class="inv-rp-table"><table class="table small"><thead><tr><th>Number</th><th>Part</th><th>Kept where</th><th class="num">Start</th><th class="num">Out</th><th class="num">In</th><th class="num">Count</th><th class="num">End</th><th></th><th>Used on</th></tr></thead><tbody>
      ${r.rows.map((x) => `<tr><td class="nowrap"><a href="#/maintenance/inventory/${esc(x.urn)}" class="inv-urn">${esc(x.urn)}</a></td><td><b>${esc(x.name)}</b><div class="muted">${esc(x.category)}</div></td><td>${esc(x.location || '')}</td>
        <td class="num">${x.start}</td><td class="num">${x.out ? `<b class="inv-chg out">${x.out}</b>` : '<span class="muted">–</span>'}</td><td class="num">${x.in ? `<b class="inv-chg in">${x.in}</b>` : '<span class="muted">–</span>'}</td><td class="num">${x.counted ? `${x.counted > 0 ? '+' : ''}${x.counted}` : '<span class="muted">–</span>'}</td>
        <td class="num"><b>${x.end}</b></td><td>${x.empty ? '<span class="pill inv-empty">Empty</span>' : x.low ? '<span class="pill inv-lowpill">Low</span>' : ''}</td><td class="muted">${esc(x.machines || '')}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty small">No stock changed ${week ? 'that week' : 'in those days'}${cat ? ` in ${esc(cat)}` : ''}.</div>`}
    ${week ? `<div class="inv-rp-next"><div><b>Next: new shelf cards</b><div class="small muted">${relabel ? `${relabel} part${relabel === 1 ? '' : 's'} changed since ${relabel === 1 ? 'its' : 'their'} label was printed: print new cards to replace the old.` : 'Every shelf card is up to date.'}</div></div>
      <button type="button" class="primary" id="rp-relabel" ${relabel ? '' : 'disabled'}>Print the shelf cards (${relabel})</button></div>` : ''}`, { wide: true });
  const again = (x) => invReportDialog(mode, { from, to, cat, ...x });
  $('#rp-cat').onchange = (e) => { store.set('invRepCat', e.target.value); again({ cat: e.target.value }); };
  if (week) {
    $('#rp-prev').onclick = () => again({ from: invYmd(invDay(from, -7)) }); $('#rp-next').onclick = () => again({ from: invYmd(invDay(from, 7)) });
    $('#rp-relabel').onclick = async () => {
      try { const d = await api.get('/maint/inv'); const due = d.items.filter(invNeedsLabel); await invPrintLabels(due, { later: true });
        $('#rp-relabel').textContent = `Print again (${due.length})`; } catch (err) { toast(err.message, 'error'); } };
  } else {
    const go = () => { const f = $('#rp-from').value; const tt = $('#rp-to').value; if (f && tt) again({ from: f, to: tt }); };
    $('#rp-from').onchange = go; $('#rp-to').onchange = go;
  }
}

// ---- the scanner: a barcode scanned anywhere opens what it's for --------------------------------------------
// A barcode scanner types the code fast and ends with Enter. Keys arriving that fast and ending in Enter, outside a text
// box, are a scan: a part's label (INV-0012) opens the part (Maintenance); anything else is looked up as a work order
// (its paperwork's barcode: the work order, or one of its jobs) and opens it (Planning). In a box, the box has it.
(() => {
  let buf = ''; let last = 0; let fast = 0;
  document.addEventListener('keydown', (e) => {
    const now = Date.now(); const gap = now - last; last = now;
    if (gap > 80) { buf = ''; fast = 0; } else fast++;
    if (e.key === 'Enter') {
      const v = buf.trim(); buf = '';
      const inBox = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
      if (fast < 5 || !v) return;
      // a search box (pages put the cursor in one): a scan there is a scan, its code taken back out of the box. Other
      // boxes keep what's scanned into them (Change stock's scan box and Planning's search handle their own)
      if (inBox) {
        if (!inBox.matches('input[type=search]') || inBox.id === 'inv-wk-scan' || inBox.id === 'inv-bk-scan' || inBox.id === 'mp-scan' || inBox.closest('#pf-bar')) return;
        if (!/^(INV|PT)-?\d+$/i.test(v) && !(v.length >= 6 && (typeof modOk !== 'function' || modOk('planning')))) return;
        const val = inBox.value; if (val.toUpperCase().endsWith(v.toUpperCase())) { inBox.value = val.slice(0, val.length - v.length); inBox.dispatchEvent(new Event('input', { bubbles: true })); }
        e.stopImmediatePropagation();
      }
      const may = (m) => typeof modOk !== 'function' || modOk(m);
      // 📄 a paper ticket sheet's QR code (PT-00042): Paper tickets in, with that sheet (its scan box, when it's open)
      if (/^PT-?\d+$/i.test(v)) {
        if (!may('maint') || typeof mtPaperIn !== 'function') return;
        e.preventDefault(); const box = document.getElementById('mp-scan');
        if (box) { box.value = v; box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return; }
        mtPaperIn(v.toUpperCase()); return;
      }
      if (/^INV-?\d+$/i.test(v)) {
        if (!may('maint')) return;
        // shelf cards being entered: the scan goes to their scan box, so the card on screen is saved, not lost
        const wk = document.getElementById('inv-wk-scan') || document.getElementById('inv-bk-scan'); // (or the basket's)
        if (wk) { e.preventDefault(); wk.value = v; wk.focus(); wk.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return; }
        e.preventDefault(); location.hash = `#/maintenance/inventory/${v.toUpperCase()}`; if (location.hash === `#/maintenance/inventory/${v.toUpperCase()}`) invOpen(v);
        return;
      }
      // a work order's barcode
      if (v.length >= 6 && may('planning') && typeof pfOpen === 'function') {
        e.preventDefault();
        // to Production, with the work order open (as a part's label goes to the part)
        api.get(`/plan/find/scan?code=${encodeURIComponent(v)}`).then((r) => {
          const to = `#/planning/wo/${encodeURIComponent(r.wo)}`;
          if (location.hash === to) { pfBack.length = 0; pfCurrent = null; pfOpen('wo', r.wo); } else location.hash = to;
        }).catch((err) => toast(err.message, 'error'));
      }
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      buf = (buf + e.key).slice(-60);
      // a scan under way (keys faster than anyone types), outside a box: its characters aren't the keyboard shortcuts
      // (/ search, N note, T task, [ sidebar, F Planning's search), which would take the rest of the code elsewhere
      if (gap <= 50 && !e.target.closest?.('input, textarea, select, [contenteditable="true"]')) { e.preventDefault(); e.stopImmediatePropagation(); }
    }
  }, true);
})();

// ---- 🖨 the 3D prints catalogue: every part with a print code (SITHUB gives it when the part is first ticked
// 3D print verified), its material, who verified it and the name its print file is saved under -----------------------
function invCopy(text, msg) {
  const done = () => toast(msg);
  try { navigator.clipboard.writeText(text).then(done, () => { prompt('Copy:', text); }); } catch { prompt('Copy:', text); }
}
async function invPrintsDialog() {
  let d; try { d = await api.get('/maint/inv'); INV = d; } catch (err) { toast(err.message, 'error'); return; }
  const all = d.items.filter((x) => x.print_file).sort((a, b) => String(a.print_file).localeCompare(String(b.print_file), undefined, { numeric: true }));
  const mats = [...new Set(all.map((x) => x.print_material).filter(Boolean))].sort();
  let mat = ''; let q = ''; let off = false;
  openModal(`<div class="modal-head"><h2 style="margin:0">3D prints <span class="small muted">${all.filter((x) => x.print_verified).length} verified</span></h2><button class="icon" data-action="close-modal" title="Close">✕</button></div>
    <p class="small muted" style="margin:0 0 8px">A part ticked <b>3D print verified</b> (in its window, under Details) gets a print code from SITHUB: 3DP, its machine group (two letters), its category (one letter, or two where one would be unclear) and a number, e.g. <b>3DP-OKG001</b> or <b>3DP-MXBP01</b>; the letters can be changed in ⋯ › Config. Save its print file under the name shown, so it's found from here.</p>
    <div class="row inv-pr-tools"><input type="search" id="inv-pr-q" placeholder="Find by code, part or material…" autocomplete="off">
      ${mats.length > 1 ? `<div class="seg" id="inv-pr-mat"><button type="button" class="on" data-v="">All</button>${mats.map((m) => `<button type="button" data-v="${esc(m)}">${esc(m)}</button>`).join('')}</div>` : ''}
      ${all.some((x) => !x.print_verified) ? '<label class="row small" style="gap:6px"><input type="checkbox" id="inv-pr-off"> Also no longer verified</label>' : ''}</div>
    <div id="inv-pr-list"></div>`, { wide: true });
  const draw = () => {
    const ql = q.trim().toLowerCase();
    const list = all.filter((x) => (off || x.print_verified) && (!mat || x.print_material === mat) && (!ql || [x.print_file, x.name, x.urn, x.print_material].some((v) => String(v || '').toLowerCase().includes(ql))));
    $('#inv-pr-list').innerHTML = list.length ? `<div class="kdb-scroll"><table class="log inv-pr-t"><thead><tr><th>Code</th><th>Part</th><th>Material</th><th>Print file name</th><th>Verified</th><th class="num">In stock</th></tr></thead><tbody>
      ${list.map((x) => `<tr data-inv-pr="${esc(x.urn)}" class="${x.print_verified ? '' : 'inv-pr-off'}"><td class="nowrap"><b>${esc(x.print_file)}</b></td><td><b>${esc(x.name)}</b><div class="small muted">${esc(x.urn)}${x.category ? ` · ${esc(x.category)}` : ''}</div></td>
        <td>${esc(x.print_material || '—')}</td><td><span class="inv-pr-fname">${esc(x.print_name)}</span> <button type="button" class="small" data-inv-pr-copy="${esc(x.print_name)}" title="Copy the file name">Copy</button></td>
        <td class="small nowrap">${x.print_verified ? `${esc(fmtDate(x.print_verified_at))}${x.print_verified_by ? `<div class="muted">${esc(x.print_verified_by)}</div>` : ''}` : '<span class="muted">no longer</span>'}</td><td class="num">${x.quantity}</td></tr>`).join('')}</tbody></table></div>
      <div class="small muted" style="margin-top:6px">${list.length} of ${all.length} · click a part to open it</div>`
      : `<div class="empty">${all.length ? 'Nothing matches.' : 'No 3D prints yet: tick 3D print verified in a part\'s window, under Details.'}</div>`;
    $$('[data-inv-pr-copy]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); invCopy(b.dataset.invPrCopy, 'File name copied'); }; });
    $$('[data-inv-pr]').forEach((r) => { r.onclick = () => invOpen(r.dataset.invPr); });
  };
  $('#inv-pr-q').oninput = (e) => { q = e.target.value; draw(); };
  $$('#inv-pr-mat [data-v]').forEach((b) => { b.onclick = () => { mat = b.dataset.v; $$('#inv-pr-mat [data-v]').forEach((x) => x.classList.toggle('on', x === b)); draw(); }; });
  if ($('#inv-pr-off')) $('#inv-pr-off').onchange = (e) => { off = e.target.checked; draw(); };
  draw(); $('#inv-pr-q').focus();
}
