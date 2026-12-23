'use strict';
// 🔧 Maintenance › Machine tickets: the machine issues register (src/maintenance.js). Each issue gets a permanent ID
// (MNT-0001) for the paper form, and goes restore production → find root cause → correct & prevent → verify
// effectiveness. The tiles and the stage bar count the open ones; click a stage to see only those.

let maintOpenId = null; // an issue to open once the tab is drawn (#/maint/12, e.g. from a ✉ message)
const MT_STAGE_COL = { restore: 'var(--danger)', root_cause: 'var(--warn)', correct: 'var(--brand-2)', verify: '#0e7490', done: 'var(--ok)' };

// 🔧 The Maintenance page: Machine tickets and Inventory (inventory.js). #/maintenance/tickets/12 opens a ticket,
// #/maintenance/inventory/INV-00012 an item.
const MT_TABS = [['tickets', 'Machine tickets'], ['reports', 'Ticket reports'], ['inventory', 'Inventory']];
const mtTabsHtml = (on) => `<div class="pl-halves page-tabs">${MT_TABS.map(([k, l]) => `<div class="pl-half ${on === k ? 'on' : ''}"><a href="#/maintenance/${k}" class="button">${l}</a></div>`).join('')}</div>`;
async function renderMaintModule(tab, sub) {
  if (tab === 'inventory') return renderInventory(sub);
  if (tab === 'reports') return renderMaintReports();
  if (tab !== 'tickets') { location.replace('#/maintenance/tickets'); return; }
  if (sub) maintOpenId = sub;
  return renderMaintenance();
}
async function renderMaintenance() {
  const d = await api.get('/prod/maint');
  const f = { show: store.get('mtShow', 'open'), machine: store.get('mtMachine', ''), q: store.get('mtQ', ''), stage: store.get('mtStage', '') };
  const open = d.items.filter((x) => x.status !== 'closed');
  const count = (fn) => open.filter(fn).length;
  const list = d.items.filter((x) => (f.show === 'open' ? x.status !== 'closed' : f.show === 'closed' ? x.status === 'closed' : true)
    && (!f.machine || String(x.machine || '').toLowerCase() === f.machine.toLowerCase()) && (!f.stage || (x.status !== 'closed' && x.stage === f.stage))
    && (!f.q || [x.ref, x.description, x.machine, x.area, x.owner, x.impact, x.root_cause, x.next_action].some((v) => String(v || '').toLowerCase().includes(f.q.toLowerCase()))));
  const late = (x) => x.status !== 'closed' && x.target_date && x.target_date < d.today;
  const nextDate = (x) => (x.next_action_date && x.status !== 'closed' && (!x.target_date || x.next_action_date < x.target_date) ? x.next_action_date : x.target_date);
  const qs = () => new URLSearchParams({ status: f.show, ...(f.machine ? { machine: f.machine } : {}), ...(f.q ? { q: f.q } : {}) }).toString();
  const row = (x) => `<tr data-mt="${x.id}" class="${late(x) ? 'mt-late' : ''}">
      <td><span class="mt-ref">${esc(x.ref)}</span><div class="mt-mach">${esc(x.machine || '—')}</div>${x.area ? `<div class="small muted">${esc(x.area)}</div>` : ''}</td>
      <td><b class="mt-desc">${esc(String(x.description).split('\n')[0])}</b>${x.impact ? `<div class="small muted mt-clip">${esc(x.impact)}</div>` : ''}${x.next_action && x.status !== 'closed' ? `<div class="small mt-clip">Next: ${esc(x.next_action)}</div>` : ''}</td>
      <td><span class="pill prio-${x.priority}">${esc(d.priorities[x.priority])}</span></td>
      <td>${x.owner ? `${personDot(x.owner)} ${esc(x.owner)}` : '<span class="muted">Unassigned</span>'}</td>
      <td class="nowrap">${nextDate(x) ? `<span class="${late(x) ? 'pl-late' : ''}">${esc(fmtDate(nextDate(x)))}</span>${x.target_date && nextDate(x) !== x.target_date ? '<div class="small muted">next action</div>' : ''}` : '<span class="muted">No date</span>'}
        <div class="small muted">${x.age_days ?? 0} day${x.age_days === 1 ? '' : 's'} old</div></td>
      <td class="nowrap"><div class="mt-bar"><div style="width:${x.progress || 0}%"></div></div><span class="small">${x.progress || 0}%</span></td>
      <td class="nowrap">${x.status === 'closed' ? '<span class="pill mt-closed">Closed</span>' : `<span class="pill" style="color:${MT_STAGE_COL[x.stage]}">${esc(d.stages[x.stage])}</span>${x.status !== 'open' ? `<div class="small muted">${esc(d.statuses[x.status])}</div>` : ''}`}</td>
    </tr>`;
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Maintenance</h1>${mtTabsHtml('tickets')}</div>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0 10px"><div><h2 style="margin:0">Maintenance issues</h2>
      <div class="small muted">Machine condition, recovery, root cause and prevention in one register. Use the issue ID on the paper form.</div></div>
      <span class="spacer"></span>${d.form ? `<button type="button" id="mt-form-print" title="The paper ticket form, ${d.form.pages === 2 ? 'its two sides' : `${d.form.pages} page${d.form.pages === 1 ? '' : 's'}`}: straight to the printer (choose print on both sides)">Print form</button>` : ''}
      ${d.form_admin ? `<button type="button" id="mt-formadmin" data-nl-more="Paper ticket form: upload or replace" title="The paper ticket form everyone prints: upload the Excel workbook, see it, replace or remove it">${d.form ? 'Ticket form' : 'Upload ticket form'}</button>` : ''}
      <a class="button" href="api/prod/maint/export.xlsx?${qs()}" download title="These issues, every field">Excel</a><a class="button" href="api/prod/maint/list.pdf?${qs()}" target="_blank" title="These issues as a list to print">PDF</a>
      <button class="primary" id="mt-new">＋ New issue</button></div>
    <div class="kdb-tiles">
      ${[['Open issues', open.length, 'var(--brand-2)', ''], ['Temporary fix / restored', count((x) => x.restored_date), 'var(--ok)', 'production restored, cause still open'], ['Root cause to investigate', count((x) => !String(x.root_cause || '').trim()), 'var(--warn)', ''],
        ['Overdue', count(late), 'var(--danger)', 'past their target date'], ['Closed', d.items.length - open.length, 'var(--muted)', '']].map(([l, n, col, s]) => `<div class="kdb-tile cx-tile" style="border-top-color:${col}"><div class="kdb-tile-l">${l}</div><div class="kdb-tile-v">${n}</div>${s ? `<div class="kdb-tile-s">${s}</div>` : ''}</div>`).join('')}
    </div>
    <div class="mt-flow">${['restore', 'root_cause', 'correct', 'verify'].map((k, i) => `${i ? '<span class="mt-arrow">→</span>' : ''}<button type="button" data-mt-stage="${k}" class="${f.stage === k ? 'on' : ''}" title="The open issues at this stage">
      <span class="mt-dot" style="background:${MT_STAGE_COL[k]}"></span>${esc(d.stages[k])} <b>${count((x) => x.stage === k)}</b></button>`).join('')}
      ${f.stage ? '<button type="button" class="link small" data-mt-stage="">Show every stage</button>' : ''}</div>
    <div class="row" style="gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0">
      <div class="seg">${[['open', 'Open'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button type="button" data-mt-show="${k}" class="${f.show === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="spacer"></span><input type="search" id="mt-q" placeholder="Search issues…" value="${esc(f.q)}" style="max-width:240px">
      <select id="mt-machine" style="width:auto"><option value="">All machines</option>${[...new Set([...d.machines, ...d.items.map((x) => x.machine).filter(Boolean)])].map((m) => `<option ${m.toLowerCase() === f.machine.toLowerCase() ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <span class="small muted">${list.length} shown</span></div>
    ${list.length ? `<div class="kdb-scroll"><table class="log mt-table"><thead><tr><th>Issue ID · machine · module</th><th>Issue · impact</th><th>Priority</th><th>Owner</th><th>Target / next date</th><th>Progress</th><th>Stage</th></tr></thead>
      <tbody>${list.map(row).join('')}</tbody></table></div>` : `<div class="empty">${d.items.length ? 'No issues match.' : 'No maintenance issues yet. ＋ New issue to record the first one.'}</div>`}`;
  const set = (k, v) => { store.set(k, v); renderMaintenance(); };
  main().onclick = (e) => {
    const sh = e.target.closest('[data-mt-show]'); if (sh) { set('mtShow', sh.dataset.mtShow); return; }
    const sg = e.target.closest('[data-mt-stage]'); if (sg) { store.set('mtStage', sg.dataset.mtStage); if (sg.dataset.mtStage) store.set('mtShow', 'open'); renderMaintenance(); return; }
    if (e.target.closest('#mt-new')) { maintForm(null, d); return; }
    if (e.target.closest('#mt-form-print')) { mtFormPrint(); return; }
    if (e.target.closest('#mt-formadmin')) { mtFormDialog(d); return; }
    const tr = e.target.closest('tr[data-mt]'); if (tr && !e.target.closest('a')) maintForm(d.items.find((x) => String(x.id) === tr.dataset.mt), d);
  };
  $('#mt-machine').onchange = (e) => set('mtMachine', e.target.value);
  let qt = null; $('#mt-q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { store.set('mtQ', e.target.value); renderMaintenance().then(() => { const i = $('#mt-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
  if (maintOpenId) { const x = d.items.find((y) => String(y.id) === String(maintOpenId)); maintOpenId = null; if (x) maintForm(x, d); }
}

// ---- the paper ticket form: uploaded by an admin as an Excel workbook, printed from its pages as drawn -----------
// (the workbook itself is never sent out: only its pages, so it can be printed but not opened or changed)
const MT_PAGE = { w: 730, h: 1055 }; // A4 inside 8 mm margins, in CSS pixels
function mtFormPageHtml(pg, i, scale) {
  const W = pg.x[pg.x.length - 1]; const H = pg.y[pg.y.length - 1];
  const [aw, ah] = pg.landscape ? [MT_PAGE.h, MT_PAGE.w] : [MT_PAGE.w, MT_PAGE.h];
  const k = (scale || 1) * Math.min(1, aw / W, ah / H);
  return `<div class="mtf-pg${pg.landscape ? ' land' : ''}" style="width:${Math.ceil(W * k)}px;height:${Math.ceil(H * k)}px"><div id="mtf${i}" style="transform:scale(${k});transform-origin:0 0;width:${W}px">${sheetViewHtml(pg, `mtf${i}`)}</div></div>`;
}
async function mtFormPrint() {
  let d; try { d = await api.get('/prod/maint/form/pages'); } catch (err) { toast(err.message, 'error'); return; }
  const xcss = `.xsheet{position:relative;background:#fff;color:#000;font-family:Calibri,Arial,sans-serif}.xc{position:absolute;box-sizing:border-box;display:flex;overflow:visible;padding:0 2px;line-height:1.15}
    .xc.xt{z-index:1}.xc.xw{overflow:hidden}.xc.xw>span{min-width:0;width:100%}.xi{position:absolute;z-index:2}.xc .xface{height:.9em;width:.9em;flex:none;display:block}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.name)}</title><style>
    @page { size: A4; margin: 8mm; } @page land { size: A4 landscape; margin: 8mm; } body { margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .mtf-pg { overflow: hidden; break-after: page; } .mtf-pg:last-child { break-after: auto; } .mtf-pg.land { page: land; } ${xcss}
  </style></head><body>${d.pages.map((pg, i) => mtFormPageHtml(pg, i)).join('')}</body></html>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.append(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  toast(d.pages.length === 2 ? 'Ticket form sent to print: choose print on both sides for its two sides' : `Ticket form sent to print (${d.pages.length} page${d.pages.length === 1 ? '' : 's'})`);
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } finally { setTimeout(() => f.remove(), 60000); } }, 400);
}
function mtFormRangeRow(x, i, sheets) {
  const many = sheets.length > 1;
  return `<div class="mtf-range"><span class="mtf-range-n">${i === 0 ? 'Front' : i === 1 ? 'Back' : `Page ${i + 1}`}</span>
    ${many ? `<select name="sheet" aria-label="Page ${i + 1}: sheet">${sheets.map((s) => `<option ${s.name === x.sheet ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}
    <input type="text" name="ref" value="${esc(x.ref || '')}" placeholder="e.g. A1:K45" aria-label="Page ${i + 1}: cells" autocomplete="off" spellcheck="false">
    <button type="button" class="icon small" data-mtf-del="${i}" title="Take this page out" aria-label="Take page ${i + 1} out">✕</button></div>`;
}
async function mtFormDialog(d) {
  let p = null; if (d.form) { try { p = await api.get('/prod/maint/form/pages'); } catch { p = null; } }
  openModal(`<div class="modal-head"><h2 style="margin:0">Paper ticket form</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">The form people print from Machine tickets (Print form). Upload it as an Excel workbook: each visible sheet is a page (its print area, if it has one, and split at its page breaks), so a front and a back sheet print as the form's two sides. Or set the pages by cells below: each range prints on a page of its own. The workbook stays on the server: people can print it but not open or change it.</p>
    ${p ? `<form class="mtf-layout" id="mtf-layout"><div class="mtf-layout-h"><b>Pages</b> <span class="small muted">${p.layout ? 'set by cells: each range prints on its own page' : 'as the workbook has them (each sheet, its print area and page breaks)'}${(p.sheets || []).length ? ` · ${p.sheets.map((s) => `${esc(s.name)} uses ${esc(s.ref || 'nothing')}`).join(' · ')}` : ''}</span></div>
        <div id="mtf-rows">${(p.layout || p.pages.map((x) => ({ sheet: x.sheet, ref: x.ref }))).map((x, i) => mtFormRangeRow(x, i, p.sheets || [])).join('')}</div>
        <div class="row" style="gap:6px;margin-top:6px"><button type="button" class="small" id="mtf-add">+ Add a page</button>${p.layout ? '<button type="button" class="small" id="mtf-auto" title="Forget the ranges: each sheet prints as the workbook has it">Use the workbook\'s pages</button>' : ''}<span class="spacer"></span>
          <button type="submit" class="small primary">Save pages</button></div></form>
      <div class="mtf-meta"><b>${esc(p.name)}</b> · ${p.pages.length} page${p.pages.length === 1 ? '' : 's'}${p.pages.length ? ` (${p.pages.map((x) => esc(new Set(p.pages.map((y) => y.sheet)).size > 1 ? `${x.sheet} ${x.ref}` : x.ref)).join(', ')})` : ''} · uploaded ${esc(fmtDateTime(p.uploaded_at))}${p.by ? ` by ${esc(p.by)}` : ''}</div>
      <div class="mtf-prev">${p.pages.map((pg, i) => `<figure><figcaption class="small muted">${(() => { const l = p.pages.length === 2 ? (i ? 'Back' : 'Front') : `Page ${i + 1}`; return l.toLowerCase() === String(pg.sheet).toLowerCase() ? l : `${l} · ${esc(pg.sheet)}`; })()}</figcaption>${mtFormPageHtml(pg, `p${i}`, 0.42)}</figure>`).join('')}</div>`
    : '<p class="muted">No form uploaded yet.</p>'}
    <div class="section row"><button type="button" class="small danger" id="mtf-del" ${p ? '' : 'hidden'}>Remove the form</button><div class="spacer"></div>
      <button type="button" data-action="close-modal">Close</button>${p ? '<button type="button" id="mtf-print">Print</button>' : ''}<button type="button" class="primary" id="mtf-up">${p ? 'Replace…' : 'Upload…'}</button></div>`, { wide: true });
  const again = async () => { const nd = await api.get('/prod/maint'); renderMaintenance(); mtFormDialog(nd); };
  $('#mtf-up').onclick = () => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    i.onchange = async () => { const file = i.files[0]; if (!file) return;
      try { const r = await fetch(`api/prod/maint/form?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
        const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `It couldn't be read (${r.status})`);
        toast(`Ticket form uploaded: ${j.pages} page${j.pages === 1 ? '' : 's'}`); await again(); } catch (err) { toast(err.message, 'error'); } };
    i.click();
  };
  if ($('#mtf-print')) $('#mtf-print').onclick = () => mtFormPrint();
  // the pages by cells: a range per page (and its sheet, when there's more than one)
  const lf = $('#mtf-layout');
  if (lf) {
    const rows = () => [...$$('.mtf-range', lf)].map((r) => ({ sheet: r.querySelector('[name=sheet]')?.value || null, ref: r.querySelector('[name=ref]').value }));
    const redraw = (list) => { $('#mtf-rows').innerHTML = list.map((x, i) => mtFormRangeRow(x, i, p.sheets || [])).join(''); };
    $('#mtf-add').onclick = () => { const list = rows(); list.push({ sheet: list[list.length - 1]?.sheet || null, ref: '' }); redraw(list); $$('.mtf-range [name=ref]', lf).pop().focus(); };
    lf.addEventListener('click', (e) => { const x = e.target.closest('[data-mtf-del]'); if (!x) return; const list = rows(); list.splice(Number(x.dataset.mtfDel), 1); redraw(list); });
    const save = async (layout) => { try { await api.put('/prod/maint/form/layout', { layout }); toast(layout ? `Pages set: ${layout.length}` : 'Pages: as the workbook has them'); modalFormDirty = false; await again(); } catch (err) { toast(err.message, 'error'); } };
    lf.onsubmit = (e) => { e.preventDefault(); const list = rows().filter((x) => x.ref.trim()); if (!list.length) { toast('Give each page its cells, like A1:K45', 'error'); return; } save(list); };
    if ($('#mtf-auto')) $('#mtf-auto').onclick = () => save(null);
  }
  $('#mtf-del').onclick = async () => { if (!confirm('Remove the ticket form? Nobody can print it until a new one is uploaded.')) return;
    try { await api.del('/prod/maint/form'); toast('Ticket form removed'); await again(); } catch (err) { toast(err.message, 'error'); } };
}

// one issue: what happened, recovery, root cause and the permanent fix, follow-up
function maintForm(x, d) {
  const isNew = !x; x = x || { reported_date: d.today, priority: 2, status: 'open' };
  const v = (k) => esc(x[k] ?? '');
  const area = (k, label, hint = '', rows = 3) => `<label class="f full"><span class="f-l">${label}${hint ? ` <span class="small muted">${hint}</span>` : ''}</span><textarea name="${k}" rows="${rows}">${v(k)}</textarea></label>`;
  const date = (k, label) => `<label class="f"><span class="f-l">${label}</span><input type="date" name="${k}" value="${v(k)}"></label>`;
  const opts = (o, cur) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${String(k) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  openModal(`
    <div class="modal-head"><div><h2 style="margin:0">${isNew ? 'Capture a machine issue' : `${esc(x.ref)} — ${esc(String(x.description).split('\n')[0].slice(0, 80))}`}</h2>
      <div class="small muted">Restore production, investigate and prevent recurrence.</div></div><button class="icon" data-action="close-modal">✕</button></div>
    <form id="mt-form" class="form-grid">
      <div class="full mt-idbox"><span class="mt-id">${isNew ? 'Assigned on save' : esc(x.ref)}</span><span class="small muted">Permanent issue ID · use this number on the paper form</span>
        ${isNew ? '' : `<span class="spacer"></span><span class="pill" style="color:${MT_STAGE_COL[x.stage]}">${esc(d.stages[x.stage])}</span>`}</div>
      ${area('description', 'Issue description <span class="req">*</span>', '', 3)}
      <label class="f">Machine<input type="text" name="machine" list="mt-machines" value="${v('machine')}" placeholder="Pick or type"><datalist id="mt-machines">${d.machines.map((m) => `<option value="${esc(m)}">`).join('')}</datalist></label>
      <label class="f">Area / module<input type="text" name="area" list="mt-areas" value="${v('area')}"><datalist id="mt-areas">${d.areas.map((m) => `<option value="${esc(m)}">`).join('')}</datalist></label>
      <label class="f" title="What kind of fault it was: for the Pareto in Ticket reports">Fault type<input type="text" name="fault_type" list="mt-faults" value="${v('fault_type')}" placeholder="Pick or type"><datalist id="mt-faults">${(d.fault_types || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist></label>
      ${date('reported_date', 'Reported date <span class="req">*</span>')}
      <div class="f"><span class="f-l">Reported by</span><div id="mt-reporter"></div></div>
      <label class="f">Priority<select name="priority">${opts(d.priorities, x.priority || 2)}</select></label>
      <div class="f"><span class="f-l">Issue owner</span><div id="mt-owner"></div></div>
      ${date('target_date', 'Target resolution date')}
      <label class="f">Issue status<select name="status">${opts(d.statuses, x.status || 'open')}</select></label>
      <label class="f" title="The stage follows what's filled in below; set it by hand only if that doesn't fit">Stage override<select name="stage_override"><option value="">No override</option>${opts(d.stages, x.stage_override)}</select></label>
      <label class="f">Progress (%)<input type="number" name="progress" min="0" max="100" step="5" value="${v('progress')}"></label>
      <label class="f" title="Read as hours in Ticket reports: 4 h, 45 min, 1h30, a shift (8 h), 2 days">Downtime impact<input type="text" name="downtime" value="${v('downtime')}" placeholder="e.g. 4 h, 45 min, a shift"></label>
      <div class="f small muted" style="align-self:end">${isNew ? '' : `Issue age: ${x.age_days ?? 0} calendar day${x.age_days === 1 ? '' : 's'}.`}</div>
      <div class="full cx-sec">Recovery</div>
      ${area('impact', 'Production / quality / customer impact')}
      ${area('immediate_action', 'Immediate / short-term action')}
      ${date('restored_date', 'Production restored date')}
      <div class="full cx-sec">Root cause & permanent improvement</div>
      ${area('root_cause', 'Root cause', '— can stay empty during recovery')}
      ${area('corrective', 'Corrective measures / permanent solution')}
      ${area('prevention', 'Prevention of recurrence')}
      ${area('verification', 'Effectiveness verification / evidence')}
      <div class="full cx-sec">Follow-up</div>
      ${area('next_action', 'Next action', '', 2)}
      ${date('next_action_date', 'Next action date')}${date('completion_date', 'Completion date')}
      <label class="f full">Linked improvement project<select name="project_id"><option value="">No link</option>${state.projects.map((p) => `<option value="${p.id}" ${p.id === x.project_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      ${area('progress_notes', 'Progress notes')}
      <div class="full row mt-foot">${isNew ? '' : '<button type="button" class="danger" id="mt-del">Delete…</button>'}<span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button class="primary" type="submit">Save issue</button></div>
    </form>`, { wide: true });
  const people = { reported_by: x.reported_by || (isNew && typeof ACCT !== 'undefined' ? ACCT.account?.person || '' : ''), owner: x.owner || '' };
  ownerOptions(null).then((groups) => {
    ownerPicker($('#mt-reporter'), { value: people.reported_by, groups, placeholder: 'Who reported it?', bookTitle: 'Reported by', single: true, onChange: (n) => { people.reported_by = n || ''; modalFormDirty = true; } });
    ownerPicker($('#mt-owner'), { value: people.owner, groups, placeholder: 'Who owns it?', bookTitle: 'Issue owner', single: true, onChange: (n) => { people.owner = n || ''; modalFormDirty = true; } });
  }).catch(() => {});
  $('#mt-form').onsubmit = async (e) => {
    e.preventDefault();
    const body = { ...Object.fromEntries(new FormData(e.target)), ...people };
    if (!String(body.description || '').trim()) { toast('Describe the issue first', 'error'); $('#mt-form [name=description]').focus(); return; }
    try {
      const r = isNew ? await api.post('/prod/maint', body) : await api.patch(`/prod/maint/${x.id}`, body);
      modalFormDirty = false; closeModal(); toast(isNew ? `Saved as ${r.ref}: write it on the paper form` : 'Saved'); renderMaintenance();
    } catch (err) { toast(err.message, 'error'); }
  };
  const del = $('#mt-del'); if (del) del.onclick = async () => { if (!confirm(`Delete ${x.ref}? Closing it keeps its history; deleting removes it (the activity log keeps a record).`)) return; try { await api.del(`/prod/maint/${x.id}`); modalFormDirty = false; closeModal(); renderMaintenance(); } catch (err) { toast(err.message, 'error'); } };
  if (isNew) $('#mt-form [name=description]').focus();
}

// ---- 📊 Ticket reports: the trend, Paretos and each machine's record, over a period (src/maintreport.js) -------------
const MR_PERIODS = [[3, '3 months'], [6, '6 months'], [12, '12 months'], [24, '24 months'], [0, 'All']];
const MR_COL = { raised: '#c0392b', closed: '#16a085', backlog: 'var(--accent)', bar: '#7382e6' };
const mrMonth = (mk) => new Date(`${mk}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'short' });
const mrHours = (v) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString('en-GB', { maximumFractionDigits: 1 })} h`);
const mrDays = (v) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString('en-GB', { maximumFractionDigits: 1 })} d`);

// a small chart: months along the bottom; bars side by side (series kind 'bar') and lines ('line'), each { key, label, color }
function mrChart(rows, series, { h = 190, label = '' } = {}) {
  if (!rows.length) return '<p class="small muted">No months in the period.</p>';
  const W = 640; const L = 30; const B = 22; const T = 8; const plotW = W - L - 6; const plotH = h - B - T;
  const max = Math.max(1, ...rows.flatMap((r) => series.map((x) => Number(r[x.key]) || 0)));
  const nice = max <= 5 ? 5 : max <= 10 ? 10 : Math.ceil(max / 5) * 5;
  const y = (v) => T + plotH - (v / nice) * plotH; const step = plotW / rows.length;
  const bars = series.filter((x) => x.kind === 'bar'); const bw = Math.max(2, Math.min(18, (step - 6) / Math.max(1, bars.length)));
  const ticks = [0, nice / 2, nice];
  const every = Math.ceil(rows.length / 14); // a label every so many months, when there are many
  return `<svg class="mr-chart" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(label)}">
    ${ticks.map((t) => `<line x1="${L}" x2="${W - 4}" y1="${y(t)}" y2="${y(t)}" class="abc-grid"/><text x="${L - 4}" y="${y(t) + 3}" class="abc-ax" text-anchor="end">${t}</text>`).join('')}
    ${rows.map((r, i) => { const x0 = L + i * step + (step - bw * bars.length) / 2;
      return `${bars.map((b, k) => { const v = Number(r[b.key]) || 0; return `<rect x="${x0 + k * bw}" y="${y(v)}" width="${bw - 1}" height="${Math.max(0, T + plotH - y(v))}" fill="${b.color}"><title>${esc(r.month)} · ${esc(b.label)}: ${v}</title></rect>`; }).join('')}
        ${i % every === 0 ? `<text x="${L + i * step + step / 2}" y="${h - 6}" class="abc-ax" text-anchor="middle">${esc(mrMonth(r.month))}${r.month.endsWith('-01') || i === 0 ? ` ${r.month.slice(2, 4)}` : ''}</text>` : ''}`; }).join('')}
    ${series.filter((x) => x.kind === 'line').map((ln) => { const pts = rows.map((r, i) => [L + i * step + step / 2, r[ln.key]]).filter(([, v]) => v !== null && v !== undefined);
      return `<polyline fill="none" stroke="${ln.color}" stroke-width="2" points="${pts.map(([x, v]) => `${x},${y(v)}`).join(' ')}"/>${pts.map(([x, v], k) => `<circle cx="${x}" cy="${y(v)}" r="2.5" fill="${ln.color}"><title>${esc(rows[k]?.month || '')} · ${esc(ln.label)}: ${v}</title></circle>`).join('')}`; }).join('')}
  </svg><div class="mr-legend small">${series.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join('')}</div>`;
}

// a Pareto: biggest first; bars to scale, the running total as a line, 80% marked; each bar opens the register on it
function mrPareto(p, by, measure) {
  const rows = p.rows.slice(0, 15); if (!rows.length) return `<p class="small muted">${measure === 'downtime' ? 'No downtime recorded (or none that could be read) in the period.' : 'No tickets in the period.'}</p>`;
  const W = 640; const H = 230; const L = 34; const B = 62; const T = 10; const plotW = W - L - 30; const plotH = H - B - T;
  const max = rows[0].value; const step = plotW / rows.length; const bw = Math.min(40, step - 6);
  const yv = (v) => T + plotH - (v / max) * plotH; const yc = (c) => T + plotH - c * plotH;
  return `<svg class="mr-chart mr-pareto" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pareto by ${esc(by)}">
    <line x1="${L}" x2="${W - 30}" y1="${yc(0.8)}" y2="${yc(0.8)}" class="abc-cut"/><text x="${W - 28}" y="${yc(0.8) + 3}" class="abc-ax">80%</text>
    <text x="${W - 28}" y="${yc(1) + 3}" class="abc-ax">100%</text><line x1="${L}" x2="${W - 30}" y1="${T + plotH}" y2="${T + plotH}" class="abc-grid"/>
    <text x="${L - 4}" y="${T + 6}" class="abc-ax" text-anchor="end">${measure === 'downtime' ? Math.round(max) : max}</text>
    ${rows.map((r, i) => { const x = L + i * step + (step - bw) / 2; const nm = r.name.length > 14 ? `${r.name.slice(0, 13)}…` : r.name;
      return `<g class="mr-pbar" data-mr-go="${esc(r.name)}" tabindex="0" role="button" aria-label="${esc(r.name)}: ${measure === 'downtime' ? mrHours(r.value) : `${r.n} tickets`}, open these in the register">
        <rect x="${x}" y="${yv(r.value)}" width="${bw}" height="${T + plotH - yv(r.value)}" fill="${r.cum - r.share < 0.8 ? MR_COL.raised : MR_COL.bar}"><title>${esc(r.name)}: ${measure === 'downtime' ? mrHours(r.value) : `${r.n} ticket${r.n === 1 ? '' : 's'}`} · ${Math.round(r.share * 100)}% · ${Math.round(r.cum * 100)}% so far</title></rect>
        <text x="${x + bw / 2}" y="${T + plotH + 10}" class="abc-ax" text-anchor="end" transform="rotate(-35 ${x + bw / 2} ${T + plotH + 10})">${esc(nm)}</text></g>`; }).join('')}
    <polyline fill="none" stroke="${MR_COL.backlog}" stroke-width="2" points="${rows.map((r, i) => `${L + i * step + step / 2},${yc(r.cum)}`).join(' ')}"/>
  </svg><div class="small muted">${rows.length < p.rows.length ? `The first ${rows.length} of ${p.rows.length}. ` : ''}Red: what makes up the first 80%. Click a bar to see those tickets in the register.</div>`;
}

async function renderMaintReports() {
  const f = { months: Number(store.get('mrMonths', 12)), machine: store.get('mrMachine', ''), by: store.get('mrBy', 'machine'), measure: store.get('mrMeasure', 'tickets') };
  const qs = new URLSearchParams({ months: f.months, ...(f.machine ? { machine: f.machine } : {}) }).toString();
  let r; let d; try { [r, d] = await Promise.all([api.get(`/prod/maint/report?${qs}`), api.get('/prod/maint')]); } catch (err) { main().innerHTML = `<div class="card">${esc(err.message)}</div>`; return; }
  const K = r.kpis; const pf = (v) => fmtDate(`${v}T12:00:00`);
  const tile = (l, v, s = '', cls = '') => `<div class="kdb-tile cx-tile ${cls}"><div class="kdb-tile-l">${l}</div><div class="kdb-tile-v">${v}</div>${s ? `<div class="kdb-tile-s">${s}</div>` : ''}</div>`;
  const byL = { machine: 'Machine', area: 'Area / module', fault_type: 'Fault type' };
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Maintenance</h1>${mtTabsHtml('reports')}</div>
    <div class="mr-bar"><div class="seg" role="group" aria-label="Period">${MR_PERIODS.map(([m, l]) => `<button type="button" data-mr-months="${m}" class="${f.months === m ? 'on' : ''}">${l}</button>`).join('')}</div>
      <select id="mr-machine" aria-label="Machine"><option value="">All machines</option>${d.machines.map((m) => `<option ${m === f.machine ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <span class="small muted">${esc(pf(r.period.from))} to ${esc(pf(r.period.to))}</span><span class="spacer"></span>
      <a class="button" href="api/prod/maint/report.xlsx?${qs}" download title="This report in Excel: summary, trend (with a chart), Paretos, machines and every ticket">Excel</a></div>
    <div class="kdb-tiles mr-tiles">
      ${tile('Raised', K.raised, `${K.critical ? `${K.critical} critical` : 'in the period'}`)}${tile('Closed', K.closed, 'in the period')}
      ${tile('Open now', K.open, K.overdue ? `${K.overdue} overdue` : 'none overdue', K.overdue ? 'warn' : '')}
      ${tile('Days to restore', mrDays(K.days_to_restore), 'reported → production restored, on average')}${tile('Days to close', mrDays(K.days_to_close), 'reported → closed, on average')}
      ${tile('Downtime', mrHours(K.downtime_h), 'from the tickets raised')}${tile('Repeats', K.repeats, 'same machine and area within 30 days', K.repeats ? 'warn' : '')}</div>
    ${r.unread.length ? `<p class="small abc-note">${r.unread.length} ticket${r.unread.length === 1 ? '\'s downtime' : 's\' downtime'} couldn't be read as hours, so ${r.unread.length === 1 ? 'it\'s' : 'they\'re'} left out of the hours: ${r.unread.slice(0, 8).map((x) => `<a href="#/maintenance/tickets/${x.id}">${esc(x.ref)}</a> (“${esc(x.downtime)}”)`).join(', ')}${r.unread.length > 8 ? '…' : ''}. Write it as 4 h, 45 min, 1h30, a shift or 2 days.</p>` : ''}
    <div class="mr-grid">
      <section class="card"><h3>Trend</h3>${mrChart(r.trend, [{ key: 'raised', label: 'Raised', color: MR_COL.raised, kind: 'bar' }, { key: 'closed', label: 'Closed', color: MR_COL.closed, kind: 'bar' }, { key: 'backlog', label: 'Open at month end', color: MR_COL.backlog, kind: 'line' }], { label: 'Tickets raised and closed each month, and the open backlog' })}
        <h3 style="margin-top:12px">Downtime per month</h3>${mrChart(r.trend, [{ key: 'downtime_h', label: 'Downtime (hours) of the tickets raised that month', color: '#5d6d7e', kind: 'bar' }], { h: 150, label: 'Downtime each month' })}</section>
      <section class="card"><div class="row mr-phead"><h3 style="margin:0">Pareto</h3><span class="spacer"></span>
          <div class="seg" role="group" aria-label="Pareto by">${Object.entries(byL).map(([k, l]) => `<button type="button" data-mr-by="${k}" class="${f.by === k ? 'on' : ''}">${l}</button>`).join('')}</div>
          <div class="seg" role="group" aria-label="Counted in">${[['tickets', 'Tickets'], ['downtime', 'Downtime']].map(([k, l]) => `<button type="button" data-mr-measure="${k}" class="${f.measure === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        ${mrPareto(r.pareto[f.by][f.measure], f.by, f.measure)}
        <h3 style="margin-top:12px">Days to close</h3>${mrChart(r.trend, [{ key: 'days_to_close', label: 'Average days from reported to closed, of those closed that month', color: '#d4a017', kind: 'line' }], { h: 150, label: 'Average days to close each month' })}</section>
    </div>
    <section class="card mr-machines"><h3>Machines <span class="small muted">${r.machines.length} · click one for its history</span></h3>
      ${r.machines.length ? `<div class="kdb-scroll"><table class="log"><thead><tr><th>Machine</th><th class="num">Raised</th><th class="num">Open</th><th class="num">Days to close</th><th class="num">Downtime</th><th class="num">Repeats</th><th>Most often</th><th>Last ticket</th><th class="num">Parts used</th></tr></thead><tbody>
        ${r.machines.map((x) => `<tr data-mr-hist="${esc(x.machine)}" tabindex="0"><td><b>${esc(x.machine)}</b></td><td class="num">${x.raised}</td><td class="num">${x.open || ''}</td><td class="num">${mrDays(x.days_to_close)}</td><td class="num">${x.downtime_h ? mrHours(x.downtime_h) : ''}</td>
          <td class="num ${x.repeats ? 'mr-warn' : ''}">${x.repeats || ''}</td><td class="small">${esc(x.top_area || '')}</td><td class="small nowrap">${x.last ? esc(fmtDate(`${x.last}T12:00:00`)) : ''}</td>
          <td class="num small">${x.parts_units ? `${x.parts_units}${x.parts_value ? ` · ${money(x.parts_value)}` : ''}` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">No tickets in the period.</p>'}</section>`;
  const set = (k, v) => { store.set(k, v); renderMaintReports(); };
  const pg = main();
  $$('[data-mr-months]', pg).forEach((b) => b.addEventListener('click', () => set('mrMonths', Number(b.dataset.mrMonths))));
  $$('[data-mr-by]', pg).forEach((b) => b.addEventListener('click', () => set('mrBy', b.dataset.mrBy)));
  $$('[data-mr-measure]', pg).forEach((b) => b.addEventListener('click', () => set('mrMeasure', b.dataset.mrMeasure)));
  $('#mr-machine', pg).addEventListener('change', (e) => set('mrMachine', e.target.value));
  // a Pareto bar: the register, all tickets, on that machine (or searched for that area or fault type)
  const go = (name) => { store.set('mtShow', 'all'); store.set('mtStage', ''); if (f.by === 'machine') { store.set('mtMachine', name === 'Not given' ? '' : name); store.set('mtQ', ''); } else { store.set('mtMachine', f.machine); store.set('mtQ', name === 'Not given' ? '' : name); } location.hash = '#/maintenance/tickets'; };
  $$('[data-mr-go]', pg).forEach((g) => { g.addEventListener('click', () => go(g.dataset.mrGo)); g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(g.dataset.mrGo); } }); });
  $$('[data-mr-hist]', pg).forEach((tr) => { tr.addEventListener('click', () => maintHistoryDialog(tr.dataset.mrHist)); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') maintHistoryDialog(tr.dataset.mrHist); }); });
}

// one machine: every ticket on it (newest first), what was found and done, and the spare parts used on it
async function maintHistoryDialog(machine) {
  let h; try { h = await api.get(`/prod/maint/history?machine=${encodeURIComponent(machine)}`); } catch (err) { toast(err.message, 'error'); return; }
  const K = h.kpis; const st = { open: 'Open', in_progress: 'In progress', on_hold: 'On hold', closed: 'Closed' };
  const line = (l, v) => (v ? `<div class="mr-hl"><span class="small muted">${l}</span> ${esc(v)}</div>` : '');
  openModal(`<div class="modal-head"><h2 style="margin:0">${esc(h.machine)} <span class="small muted">history</span></h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="kdb-tiles mr-tiles">${[['Tickets', K.tickets, K.first ? `since ${fmtDate(`${K.first}T12:00:00`)}` : ''], ['Open', K.open, ''], ['Days to close', mrDays(K.days_to_close), 'on average'], ['Downtime', mrHours(K.downtime_h), 'in all'], ['Repeats', K.repeats, 'same area within 30 days']]
      .map(([l, v, s]) => `<div class="kdb-tile cx-tile"><div class="kdb-tile-l">${l}</div><div class="kdb-tile-v">${v}</div>${s ? `<div class="kdb-tile-s">${esc(s)}</div>` : ''}</div>`).join('')}</div>
    <div class="mr-hist-grid"><section><h3>Tickets</h3>${h.tickets.length ? `<ol class="mr-timeline">${h.tickets.map((x) => `<li class="${x.status === 'closed' ? 'closed' : ''}">
        <div class="mr-tl-head"><span class="small nowrap">${esc(fmtDate(`${x.reported_date}T12:00:00`))}</span> <a href="#/maintenance/tickets/${x.id}" data-action="close-modal-go"><b>${esc(x.ref)}</b></a>
          <span class="pill ${x.status === 'closed' ? 'mt-closed' : ''}">${esc(st[x.status] || x.status)}</span>${x.repeat ? `<span class="pill mr-rep" title="Same area as ${esc(x.repeat_of)}, within 30 days">Repeat of ${esc(x.repeat_of)}</span>` : ''}</div>
        <div><b>${esc(String(x.description).split('\n')[0])}</b></div>
        <div class="small muted">${[x.area, x.fault_type, x.downtime && `down ${x.downtime}`, x.to_close !== null ? `closed in ${x.to_close} day${x.to_close === 1 ? '' : 's'}` : x.to_restore !== null ? `restored in ${x.to_restore} day${x.to_restore === 1 ? '' : 's'}` : ''].filter(Boolean).map(esc).join(' · ')}</div>
        ${line('Root cause', x.root_cause)}${line('Fix', x.corrective)}${line('Prevention', x.prevention)}</li>`).join('')}</ol>` : '<p class="small muted">No tickets.</p>'}</section>
      <section><h3>Spare parts used on it</h3>${h.parts.length ? `<table class="log small"><thead><tr><th>Part</th><th class="num">Used</th><th>Last</th></tr></thead><tbody>${h.parts.map((p) => `<tr><td><a href="#/maintenance/inventory/${esc(p.urn)}" data-action="close-modal-go">${esc(p.urn)}</a> ${esc(p.name)}</td><td class="num">${p.units}${p.value ? `<div class="muted">${money(p.value)}</div>` : ''}</td><td class="nowrap">${p.last ? esc(fmtDate(`${p.last}T12:00:00`)) : ''}</td></tr>`).join('')}</tbody></table>`
    : '<p class="small muted">None booked out to this machine in the Inventory.</p>'}</section></div>`, { wide: true });
}
