'use strict';
// 🔧 Maintenance › Machine tickets: the machine issues register (src/maintenance.js). Each issue gets a permanent ID
// (MNT-0001) for the paper form, and goes restore production → find root cause → correct & prevent → verify
// effectiveness. The tiles and the stage bar count the open ones; click a stage to see only those.

let maintOpenId = null; // an issue to open once the tab is drawn (#/maint/12, e.g. from a ✉ message)
const MT_STAGE_COL = { restore: 'var(--danger)', root_cause: 'var(--warn)', correct: 'var(--brand-2)', verify: '#0e7490', done: 'var(--ok)' };

// 🔧 The Maintenance page: Machine tickets and Inventory (inventory.js). #/maintenance/tickets/12 opens a ticket,
// #/maintenance/inventory/INV-00012 an item.
const MT_TABS = [['tickets', 'Machine tickets'], ['inventory', 'Inventory']];
const mtTabsHtml = (on) => `<div class="pl-halves page-tabs">${MT_TABS.map(([k, l]) => `<div class="pl-half ${on === k ? 'on' : ''}"><a href="#/maintenance/${k}" class="button">${l}</a></div>`).join('')}</div>`;
async function renderMaintModule(tab, sub) {
  if (tab === 'inventory') return renderInventory(sub);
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
      <span class="spacer"></span><a class="button" href="api/prod/maint/export.xlsx?${qs()}" download title="These issues, every field">Excel</a><a class="button" href="api/prod/maint/list.pdf?${qs()}" target="_blank" title="These issues as a list to print">PDF</a>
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
    const tr = e.target.closest('tr[data-mt]'); if (tr && !e.target.closest('a')) maintForm(d.items.find((x) => String(x.id) === tr.dataset.mt), d);
  };
  $('#mt-machine').onchange = (e) => set('mtMachine', e.target.value);
  let qt = null; $('#mt-q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { store.set('mtQ', e.target.value); renderMaintenance().then(() => { const i = $('#mt-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
  if (maintOpenId) { const x = d.items.find((y) => String(y.id) === String(maintOpenId)); maintOpenId = null; if (x) maintForm(x, d); }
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
      ${date('reported_date', 'Reported date <span class="req">*</span>')}
      <div class="f"><span class="f-l">Reported by</span><div id="mt-reporter"></div></div>
      <label class="f">Priority<select name="priority">${opts(d.priorities, x.priority || 2)}</select></label>
      <div class="f"><span class="f-l">Issue owner</span><div id="mt-owner"></div></div>
      ${date('target_date', 'Target resolution date')}
      <label class="f">Issue status<select name="status">${opts(d.statuses, x.status || 'open')}</select></label>
      <label class="f" title="The stage follows what's filled in below; set it by hand only if that doesn't fit">Stage override<select name="stage_override"><option value="">No override</option>${opts(d.stages, x.stage_override)}</select></label>
      <label class="f">Progress (%)<input type="number" name="progress" min="0" max="100" step="5" value="${v('progress')}"></label>
      <label class="f">Downtime impact<input type="text" name="downtime" value="${v('downtime')}" placeholder="e.g. 4 h, a shift"></label>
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
