'use strict';
// 🔧 Maintenance › Inventory: the spare parts kept for the machines (src/api.js › /maint/inv). Each part has a permanent
// number (INV-0012) printed on its shelf card as a QR code (qr.js); scanning it anywhere in SITHUB opens the part, to take
// some out or put some in. Parts are shown by category; a new one is added in a few clicks, from buttons for the
// machine group, where it comes from and its category (Maintenance › Inventory › Lists).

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
  const f = { cat: store.get('invCat', ''), group: store.get('invGroup', ''), source: store.get('invSource', ''), low: store.get('invLow', false) };
  const n = (v) => Number(v || 0).toLocaleString('en-GB');
  const tile = (l, v, s = '', cls = '') => `<div class="q-tile ${cls}"><div class="q-tile-l">${l}</div><div class="q-tile-v">${v}</div>${s ? `<div class="q-tile-s">${s}</div>` : ''}</div>`;
  const maxUnits = Math.max(1, ...d.categories.map((c) => c.units));
  const catCard = (c) => `<button type="button" class="inv-cat ${f.cat === c.name ? 'on' : ''} ${c.parts ? '' : 'empty'}" data-inv-cat="${esc(c.name)}" title="${esc(c.name)}: only these parts">
      <span class="inv-cat-top"><span class="inv-cat-name">${esc(c.name)}</span>${c.low ? `<span class="inv-low-tag">${c.low} low</span>` : ''}${c.empty ? `<span class="inv-low-tag inv-tag-none">${c.empty} empty</span>` : ''}</span><span class="inv-cat-n"><b>${n(c.parts)}</b> part${c.parts === 1 ? '' : 's'} · ${n(c.units)} on the shelf</span>
      <span class="inv-cat-bar"><i style="width:${Math.round((c.units / maxUnits) * 100)}%"></i></span></button>`;
  const chips = (key, list, label) => `<div class="inv-filter"><span class="small muted">${label}</span><div class="seg">${['', ...list].map((v) => `<button type="button" data-inv-f="${key}" data-v="${esc(v)}" class="${f[key] === v ? 'on' : ''}">${esc(v || 'All')}</button>`).join('')}</div></div>`;
  const reason = (r) => esc(d.reasons[r] || r);
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Maintenance</h1>${mtTabsHtml('inventory')}<div class="spacer"></div>
      <button type="button" class="small" id="inv-blank" title="Shelf cards with nothing on them, to fill in by hand: e.g. the first set, to get going before the parts are in SITHUB">Blank cards</button>
      <button type="button" class="small" id="inv-lists" title="The machine groups, companies and categories offered as buttons">Lists</button>
      <button type="button" class="small" id="inv-report" title="Stock changes between any two days, one category or all: on screen, as a one-page PDF or in Excel">Report</button>
      <button type="button" class="primary" id="inv-add" title="A new part: its number is given and its label can be printed">+ Add a part</button></div>
    <div class="inv-scan"><input type="search" id="inv-q" placeholder="Scan a label, or search by name, number, machine group, company or where it's kept…" autocomplete="off" spellcheck="false" value="${esc(store.get('invQ', ''))}">
      <span class="small muted">A scanned label opens its part, here or anywhere in SITHUB.</span></div>
    ${(() => { const rl = d.items.filter(invNeedsLabel).length; const t = wk?.totals; const cards = new Set((wk?.moves || []).filter((m) => m.week_of === wkFrom).map((m) => m.part_id)).size; const wd = (x) => invDay(x).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      return `<div class="inv-week card"><div class="inv-week-txt"><div class="small muted">${[1, 2].includes(new Date().getDay()) ? 'Last week' : 'This week'} · ${esc(wd(wkFrom))} to ${esc(wd(invYmd(invDay(wkFrom, 6))))}</div>
        <div class="inv-week-figs">${t ? `<span><b>${t.out}</b> taken out</span><span><b>${t.in}</b> put in</span><span><b>${t.parts}</b> part${t.parts === 1 ? '' : 's'} changed</span>${t.low + t.empty ? `<span class="warn"><b>${t.low + t.empty}</b> low or empty</span>` : ''}` : '<span class="muted">No figures</span>'}<span class="${rl ? 'warn' : ''}"><b id="inv-relabel-n">${rl}</b> shelf card${rl === 1 ? '' : 's'} to print</span></div></div>
        <div class="inv-week-steps">
          <button type="button" class="${cards ? '' : 'primary'} inv-week-btn" id="inv-week" title="The shelf cards back from the week: scan each one and type what was taken out each day"><span class="inv-step">1</span>Change stock<small>from the shelf cards · ${cards ? `${cards} entered for this week` : 'none entered yet'}</small></button>
          <span class="inv-week-arrow" aria-hidden="true">→</span>
          <button type="button" class="${cards ? 'primary' : ''} inv-week-btn" id="inv-review" title="The week's stock changes, as a one-page PDF or in Excel, then new shelf cards for what changed"><span class="inv-step">2</span>Review week<small>export, then print new cards</small></button></div></div>`; })()}
    <div class="q-tiles inv-tiles">${tile('Parts', n(d.totals.parts))}${tile('On the shelves', n(d.totals.units), 'units in all')}
      ${tile('Low', n(d.totals.low), 'at or under their reorder level', d.totals.low ? 'warn' : '')}${tile('Empty', n(d.totals.empty), 'none left', d.totals.empty ? 'warn' : '')}</div>
    <div class="inv-cats"><button type="button" class="inv-cat inv-cat-all ${f.cat ? '' : 'on'}" data-inv-cat=""><span class="inv-cat-name">All categories</span><span class="inv-cat-n"><b>${n(d.totals.parts)}</b> parts</span></button>
      ${d.categories.map(catCard).join('')}</div>
    <div class="inv-filters">${chips('group', d.lists.groups, 'Machine group')}${chips('source', d.lists.sources, 'From')}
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
    const fb = e.target.closest('[data-inv-f]'); if (fb) { store.set(fb.dataset.invF === 'group' ? 'invGroup' : 'invSource', fb.dataset.v); renderInventory(); return; }
    const row = e.target.closest('[data-inv-open]'); if (row && !e.target.closest('[data-inv-q]')) { invOpen(row.dataset.invOpen); return; }
    const qb = e.target.closest('[data-inv-q]'); if (qb) { e.stopPropagation(); invOpen(qb.dataset.invQ, { change: Number(qb.dataset.n) }); }
  };
  $('#inv-low').onchange = (e) => { store.set('invLow', e.target.checked); renderInventory(); };
  $('#inv-add').onclick = () => invAddDialog();
  $('#inv-lists').onclick = () => invListsDialog();
  $('#inv-blank').onclick = () => invBlankDialog();
  $('#inv-review').onclick = () => invReportDialog('week');
  $('#inv-report').onclick = () => invReportDialog('range');
  $('#inv-week').onclick = () => invWeekDialog();
  if (sub) invOpen(sub);
}
// a part as read off its label (INV-0012, inv-12)
const invByLabel = (v) => { const m = String(v).trim().match(/^INV-?0*(\d+)$/i); return m && INV ? INV.items.find((p) => p.id === Number(m[1])) || { urn: v } : null; };
function invShown() {
  if (!INV) return [];
  const f = { cat: store.get('invCat', ''), group: store.get('invGroup', ''), source: store.get('invSource', ''), low: store.get('invLow', false), q: String(store.get('invQ', '')).trim().toLowerCase() };
  return INV.items.filter((p) => (!f.cat || (p.category || 'Not sorted') === f.cat) && (!f.group || p.machine_group === f.group) && (!f.source || p.source === f.source)
    && (!f.low || p.low || !p.quantity) && (!f.q || [p.urn, p.name, p.category, p.machine_group, p.source, p.location, p.supplier_ref].some((v) => String(v || '').toLowerCase().includes(f.q))));
}
function invDrawTable() {
  const list = invShown(); const box = $('#inv-table'); if (!box) return;
  const state = (p) => (!p.quantity ? '<span class="pill inv-empty">Empty</span>' : p.low ? '<span class="pill inv-lowpill">Low</span>' : '');
  box.innerHTML = list.length ? `<div class="kdb-scroll"><table class="log inv-t"><thead><tr><th>Number</th><th>Part</th><th>Category</th><th>Machines</th><th>From</th><th>Kept</th><th class="num">In stock</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr data-inv-open="${esc(p.urn)}" class="${!p.quantity ? 'inv-row-empty' : p.low ? 'inv-row-low' : ''}"><td class="nowrap"><b class="inv-urn">${esc(p.urn)}</b></td><td><b>${esc(p.name)}</b>${p.supplier_ref ? `<div class="small muted">${esc(p.supplier_ref)}</div>` : ''}</td>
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
      <div class="row" style="gap:6px"><button type="button" class="small" id="inv-weekcard" title="Change stock from its shelf card: what was taken out each day, and any put in">Adjust stock</button><button type="button" class="small" id="inv-label">Print shelf card</button><button class="icon" id="inv-close" title="Close">✕</button></div></div>
    <div class="inv-item">
      <div class="inv-stock card">
        <div class="inv-big"><span id="inv-qty">${p.quantity}</span><span class="inv-to" id="inv-to" hidden></span><span class="small muted">in stock${p.min_qty !== null && p.min_qty !== undefined ? ` · reorder at ${p.min_qty}` : ''}</span>${!p.quantity ? '<span class="pill inv-empty">Empty</span>' : p.low ? '<span class="pill inv-lowpill">Low</span>' : ''}</div>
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
      <form class="card inv-edit" id="inv-edit"><h3 style="margin:0 0 6px">Details</h3>
        <div class="form-grid">
          <label class="f full">Part name<input type="text" name="name" value="${esc(p.name)}" required></label>
          <label class="f">Category<select name="category">${opt(L.categories, p.category)}</select></label>
          <label class="f">Machine group<select name="machine_group">${opt(L.groups, p.machine_group)}</select></label>
          <label class="f">From<select name="source">${opt(L.sources, p.source)}</select></label>
          <label class="f">Their part number<input type="text" name="supplier_ref" value="${esc(p.supplier_ref || '')}"></label>
          <label class="f">Kept where<input type="text" name="location" value="${esc(p.location || '')}" placeholder="Shelf, bin…"></label>
          <label class="f">Reorder at<input type="number" name="min_qty" min="0" step="1" value="${p.min_qty ?? ''}" placeholder="—"></label>
          <label class="f full">Notes<textarea name="notes" rows="2">${esc(p.notes || '')}</textarea></label>
        </div>
        <div class="row" style="margin-top:6px"><button type="button" class="small danger" id="inv-del">Delete the part</button><button type="submit" hidden tabindex="-1"></button></div>
      </form>
      <div class="inv-savebar"><span class="small muted" id="inv-save-what">Nothing changed yet</span><span class="spacer"></span>
        <button type="button" id="inv-cancel">Close</button><button type="button" class="primary" id="inv-save" disabled>Save</button></div>
      <div class="card inv-hist"><h3 style="margin:0 0 6px">Stock changes <span class="small muted">${p.moves.length}</span></h3>
        ${p.moves.length ? `<table class="log small"><tbody>${p.moves.map((m) => `<tr><td class="nowrap">${m.used_on ? `${esc(fmtDate(m.used_on + 'T12:00:00'))}<div class="muted">entered ${esc(fmtDate(m.created_at))}</div>` : esc(fmtDateTime(m.created_at))}</td><td class="num"><b class="inv-chg ${m.change < 0 ? 'out' : 'in'}">${m.change > 0 ? '+' : ''}${m.change}</b></td><td class="num">${m.qty_after}</td>
          <td>${esc(R[m.reason] || m.reason)}${m.machine ? ` · ${esc(m.machine)}` : ''}${m.note ? `<div class="muted">${esc(m.note)}</div>` : ''}</td><td class="muted">${esc(m.by_person || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="small muted">None yet.</div>'}</div>
    </div>`, { wide: true });
  // the change being made: the buttons add up (−1, −1, +1 is −1), a count replaces it; nothing is saved or logged
  // until Save, so a slip and its correction are never in the history
  let pend = { change: 0, set: null }; let stockOn = false;
  const form = $('#inv-edit'); const snap = () => JSON.stringify([...new FormData(form).entries()]); const start = snap();
  const detailsOn = () => snap() !== start;
  const bar = () => { const det = detailsOn(); const any = stockOn || det; modalFormDirty = any; $('#inv-save').disabled = !any;
    $('#inv-save-what').textContent = any ? `Not saved yet: ${[stockOn ? 'the stock change' : '', det ? 'the details' : ''].filter(Boolean).join(' and ')}` : 'Nothing changed yet';
    $('#inv-save-what').classList.toggle('muted', !any); };
  form.addEventListener('input', () => setTimeout(bar)); form.addEventListener('change', () => setTimeout(bar));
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
  $('#inv-weekcard').onclick = () => invWeekDialog(p);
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
          <div class="row" style="gap:6px;justify-content:center;margin-top:12px"><button type="button" class="primary" id="inv-a-label">Print its shelf card</button><button type="button" id="inv-a-open">Open it</button><button type="button" id="inv-a-more">Add another</button></div></div>`);
      $('#inv-a-label').onclick = () => invPrintLabels([p]); $('#inv-a-open').onclick = () => invOpen(p.urn); $('#inv-a-more').onclick = () => invAddDialog({ ...pick, location: p.location }); };
      added();
      if (then === 'label') invPrintLabels([p]);
    } catch (err) { toast(err.message, 'error'); }
  };
}

// ---- the lists offered as buttons ----------------------------------------------------------------------------
function invListsDialog() {
  const L = INV?.lists || { groups: [], sources: [], categories: [] };
  const box = (k, label, hint) => `<label class="f full">${label}<textarea name="${k}" rows="${Math.min(10, Math.max(3, L[k].length + 1))}" placeholder="${hint}">${esc(L[k].join('\n'))}</textarea></label>`;
  openModal(`<div class="modal-head"><h2 style="margin:0">Inventory lists</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">What's offered as buttons when adding a part, one per line. Taking one out of a list leaves the parts that have it as they are.</p>
    <form id="inv-lf" class="form-grid">${box('groups', 'Machine groups', 'MX')}${box('sources', 'Where parts come from', 'Entrust')}${box('categories', 'Categories', 'Bearings & bushes')}
      <div class="full row" style="justify-content:flex-end"><button type="submit" class="primary">Save</button></div></form>`, { wide: true });
  $('#inv-lf').onsubmit = async (e) => {
    e.preventDefault(); const fd = new FormData(e.target); const lines = (k) => String(fd.get(k) || '').split('\n').map((x) => x.trim()).filter(Boolean);
    try { await api.put('/maint/inv/lists', { groups: lines('groups'), sources: lines('sources'), categories: lines('categories') }); closeModal(); toast('Lists saved'); renderInventory(); } catch (err) { toast(err.message, 'error'); }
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
function invPrintSheet(parts) {
  const meta = (p) => [p.machine_group, p.source].filter(Boolean).map(esc).join(' · ');
  const card = (p) => `<div class="sc"><div class="sc-row"><div class="sc-id"><div class="nm">${esc(p.name)}</div><div class="loc">${esc(p.location || '—')}</div>
    <div class="meta"><span class="urn-s">${esc(p.urn)}</span>${meta(p) ? ` · ${meta(p)}` : ''}</div></div><div class="qr">${qrSvg(p.urn, { mm: 15 })}</div></div>
    <table class="days"><tr>${INV_DAYS.map((d) => `<th>${d}</th>`).join('')}</tr><tr>${INV_DAYS.map((x, i) => (i ? '<td></td>' : `<td class="start"><span>In stock</span><b>${p.quantity}</b></td>`)).join('')}</tr></table></div>`;
  const blank = () => `<div class="sc bl"><div class="sc-row"><div class="sc-id"><div class="bl-l">Part<i></i></div><div class="bl-l bl-loc">Kept at<i></i></div>
    <div class="bl-l">Number<i></i>Group<i></i></div></div></div>
    <table class="days"><tr>${INV_DAYS.map((d) => `<th>${d}</th>`).join('')}</tr><tr>${INV_DAYS.map((x, i) => (i ? '<td></td>' : '<td class="start"><span>In stock</span></td>')).join('')}</tr></table></div>`;
  // the bins' label slot: 85 × 40 mm (a double-width bin takes the same card, with room either side); 2 across and
  // 6 down on A4, each with its own border to cut along
  const css = `
    .sheet { display: grid; grid-template-columns: repeat(2, 85mm); grid-auto-rows: 40mm; gap: 3mm 4mm; }
    .sc { width: 85mm; height: 40mm; box-sizing: border-box; border: 0.3mm solid #000; padding: 1.8mm 2.2mm; display: flex; flex-direction: column; gap: 1mm; overflow: hidden; break-inside: avoid; }
    .nm { font-weight: 700; font-size: 8.5pt; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sc-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1.5mm; height: 15.5mm; flex: none; }
    .sc-id { min-width: 0; flex: 1; } .sc-id .nm { margin-bottom: .6mm; } .loc { font-weight: 700; font-size: 14pt; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 6pt; color: #222; margin-top: .5mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .urn-s { font: 700 7.5pt 'Courier New', monospace; color: #000; }
    .qr { flex: none; margin: -.5mm -.6mm 0 0; } .qr svg { display: block; }
    .days { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: auto; } .days th { font-size: 6pt; font-weight: 700; border: 0.25mm solid #000; padding: .2mm 0; background: #eee; line-height: 1.2; }
    .days td { height: 14mm; border: 0.25mm solid #000; vertical-align: top; } .days td.start { padding: .5mm .7mm; } .start span { display: block; font-size: 5pt; color: #444; line-height: 1.1; } .start b { font-size: 9pt; }
    .bl .sc-id { display: flex; flex-direction: column; justify-content: space-between; height: 100%; }
    .bl-l { display: flex; align-items: flex-end; gap: 1.2mm; font-size: 6pt; color: #333; white-space: nowrap; } .bl-l i { flex: 1; border-bottom: 0.25mm solid #000; height: 4mm; }
    .bl-loc { font-size: 7pt; font-weight: 700; color: #000; } .bl-loc i { height: 5.5mm; }`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>
    @page { size: A4; margin: 8mm; } body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }${css}
  </style></head><body><div class="sheet">${parts.map((p) => (p ? card(p) : blank())).join('')}</div></body></html>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } }, 250);
}

// ---- shelf cards back in the office: scan each card, type what's written on it ---------------------------------
// part: start on this part (from its window); otherwise scan the first card
function invWeekDialog(part) {
  const done = [];
  const draw = (p) => {
    const wk = $('#inv-wk-week')?.value || store.get('invWeekEntry', '') || invEntryWeek();
    openModal(`<div class="modal-head"><h2 style="margin:0">Change stock from the shelf cards</h2><button class="icon" data-action="close-modal">✕</button></div>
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
        if (!inBox.matches('input[type=search]') || inBox.id === 'inv-wk-scan' || inBox.closest('#pf-bar')) return;
        if (!/^INV-?\d+$/i.test(v) && !(v.length >= 6 && (typeof modOk !== 'function' || modOk('planning')))) return;
        const val = inBox.value; if (val.toUpperCase().endsWith(v.toUpperCase())) { inBox.value = val.slice(0, val.length - v.length); inBox.dispatchEvent(new Event('input', { bubbles: true })); }
        e.stopImmediatePropagation();
      }
      const may = (m) => typeof modOk !== 'function' || modOk(m);
      if (/^INV-?\d+$/i.test(v)) {
        if (!may('maint')) return;
        // shelf cards being entered: the scan goes to their scan box, so the card on screen is saved, not lost
        const wk = document.getElementById('inv-wk-scan');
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
