'use strict';
// 📄 Maintenance › Machine tickets › Paper tickets in: the paper ticket sheets brought into SITHUB (src/maintpaper.js).
//   Type in a sheet: scan its QR code (or type its number), type what's on it with its photo beside the boxes, save,
//     and the next one; a sheet already in updates its ticket.
//   Import a file: the template and the rules for whoever (or whatever) reads the sheets, then the file: what it would do
//     first, row by row, then done.
// And a ticket's photos (in its window): of its sheet, or of the fault.

const MP = { lists: null, count: 0, sheet: null, issue: null, files: [] };
const mpField = (k, label, html) => `<label class="f mp-${k}"><span class="f-l">${label}</span>${html}</label>`;
const mpText = (k, label, list = null, ph = '') => mpField(k, label, `<input type="text" name="${k}" ${list ? `list="mp-${k}-l"` : ''} placeholder="${esc(ph)}" autocomplete="off">${list ? `<datalist id="mp-${k}-l">${list.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}`);
const mpArea = (k, label, rows = 2) => `<label class="f full mp-${k}"><span class="f-l">${label}</span><textarea name="${k}" rows="${rows}"></textarea></label>`;
const mpDate = (k, label) => mpField(k, label, `<input type="date" name="${k}">`);

async function mtPaperIn(code = null, tab = 'type') {
  let d; try { d = await api.get('/prod/maint'); } catch (err) { toast(err.message, 'error'); return; }
  MP.lists = d; MP.count = 0;
  openModal(`<div class="modal-head"><h2 style="margin:0">Paper tickets in</h2>
      <div class="seg mp-tabs" role="tablist"><button type="button" data-mp-tab="type" class="${tab === 'type' ? 'on' : ''}">Type in a sheet</button><button type="button" data-mp-tab="import" class="${tab === 'import' ? 'on' : ''}">Import a file</button></div>
      <span class="spacer"></span><button class="icon" data-action="close-modal">✕</button></div>
    <div id="mp-body"></div>`, { wide: true, cls: 'mp-modal' });
  $$('[data-mp-tab]').forEach((b) => { b.onclick = () => { $$('[data-mp-tab]').forEach((x) => x.classList.toggle('on', x === b)); if (b.dataset.mpTab === 'type') mpType(); else mpImport(); }; });
  if (tab === 'import') mpImport(); else mpType(code);
}

// ---- type in a sheet --------------------------------------------------------------------------------------------
function mpType(code = null) {
  const d = MP.lists; MP.sheet = null; MP.issue = null; MP.files = [];
  $('#mp-body').innerHTML = `
    <div class="mp-scanrow"><input type="search" id="mp-scan" placeholder="Scan the sheet's QR code, or type its number (PT-00042)" autocomplete="off" spellcheck="false">
      <button type="button" class="link small" id="mp-nonum" title="An old sheet, printed before the numbers: it's typed in without one">No number on it</button>
      <span class="spacer"></span><span class="small muted" id="mp-count"></span></div>
    <div id="mp-state" class="mp-state small muted">Scan a sheet to start: its number is beside the QR code, top right.</div>
    <div class="mp-work" id="mp-work" hidden>
      <form id="mp-form" class="form-grid mp-form" autocomplete="off">
        ${mpText('machine', 'Machine', d.machines, 'Pick or type')}${mpText('area', 'Area / module', d.areas)}${mpText('fault_type', 'Fault type', d.fault_types, 'Pick or type')}
        ${mpDate('reported_date', 'Reported date')}${mpText('reported_by', 'Reported by', null)}
        ${mpField('priority', 'Priority', `<select name="priority"><option value="">—</option>${Object.entries(d.priorities).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>`)}
        ${mpArea('description', 'Issue description <span class="req">*</span>', 3)}
        ${mpText('downtime', 'Downtime impact', null, 'e.g. 4 h, 45 min, a shift')}${mpDate('restored_date', 'Production restored')}
        ${mpArea('impact', 'Production / quality / customer impact')}${mpArea('immediate_action', 'Immediate / short-term action')}
        ${mpArea('root_cause', 'Root cause')}${mpArea('corrective', 'Corrective measures / permanent solution')}${mpArea('prevention', 'Prevention of recurrence')}${mpArea('verification', 'Effectiveness verification / evidence')}
        ${mpText('owner', 'Issue owner', null)}
        ${mpField('status', 'Status', `<select name="status"><option value="">—</option>${Object.entries(d.statuses).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>`)}
        ${mpDate('completion_date', 'Completion date')}
        ${mpArea('progress_notes', 'Anything else on the sheet', 2)}
        <div class="full row mp-foot"><span class="small muted">Ctrl+Enter saves and goes to the next sheet</span><span class="spacer"></span><button type="button" id="mp-clear">Start again</button><button type="submit" class="primary" id="mp-save">Save</button></div>
      </form>
      <aside class="mp-side"><div class="mp-photo-h"><b>Photo of the sheet</b><label class="button small mp-add">+ Photo<input type="file" id="mp-file" accept="image/*,application/pdf" capture="environment" multiple hidden></label></div>
        <div class="mp-drop" id="mp-drop"><span class="small muted">Drop a photo or scan of the sheet here, or + Photo: it's kept with the ticket, and shown large here to type from.</span></div>
        <div class="mp-thumbs" id="mp-thumbs"></div></aside>
    </div>`;
  const scan = $('#mp-scan'); scan.focus();
  const go = async (v) => {
    v = String(v || '').trim(); if (!v) return;
    let s; try { s = await api.get(`/prod/maint/sheets/${encodeURIComponent(v)}`); } catch (err) { toast(err.message, 'error'); scan.select(); return; }
    MP.sheet = s.code; MP.issue = s.issue ? (await api.get('/prod/maint')).items.find((x) => x.id === s.issue.id) || null : null;
    mpOpenWork();
  };
  scan.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(scan.value); } };
  $('#mp-nonum').onclick = () => { MP.sheet = null; MP.issue = null; mpOpenWork(); };
  const form = $('#mp-form');
  form.onsubmit = (e) => { e.preventDefault(); mpSave(); };
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); mpSave(); } });
  $('#mp-clear').onclick = () => mpType();
  const add = (list) => { for (const f of list) if (/^image\/|application\/pdf/.test(f.type)) MP.files.push({ file: f, url: URL.createObjectURL(f) }); mpThumbs(); };
  $('#mp-file').onchange = (e) => { add([...e.target.files]); e.target.value = ''; };
  const drop = $('#mp-drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); };
  // a photo pasted (a screenshot, or copied from the phone's photos)
  form.closest('.mp-work').addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); add(fs); } });
  mpCount();
  if (code) { scan.value = code; go(code); }
}
function mpCount() { const c = $('#mp-count'); if (c) c.textContent = MP.count ? `${MP.count} sheet${MP.count === 1 ? '' : 's'} saved` : ''; }
function mpOpenWork() {
  const form = $('#mp-form'); form.reset(); $('#mp-work').hidden = false; MP.files = []; mpThumbs();
  const st = $('#mp-state'); const x = MP.issue;
  st.className = `mp-state ${x ? 'mp-upd' : 'mp-new'}`;
  st.innerHTML = MP.sheet ? (x ? `<b>${esc(MP.sheet)}</b> is in already, as <b>${esc(x.ref)}</b>: what's typed here updates it (its boxes as they are now). <button type="button" class="link" data-mp-open="${x.id}">Open ${esc(x.ref)}</button>` : `<b>${esc(MP.sheet)}</b>: a new ticket. Type what's on the sheet.`)
    : 'No sheet number: a new ticket.';
  if (x) for (const el of form.elements) if (el.name && x[el.name] !== undefined && x[el.name] !== null) el.value = x[el.name];
  if (!x) form.reported_date.value = MP.lists.today;
  $('[data-mp-open]', st)?.addEventListener('click', (e) => { const id = Number(e.target.dataset.mpOpen); closeModal(); maintOpenId = id; location.hash = '#/maintenance/tickets'; renderMaintenance(); });
  if (x) api.get(`/prod/maint/${x.id}/photos`).then((ps) => { MP.saved = ps; mpThumbs(); }).catch(() => {}); else MP.saved = [];
  form.machine.focus();
}
function mpThumbs() {
  const box = $('#mp-thumbs'); if (!box) return;
  const saved = (MP.issue && MP.saved) || [];
  const all = [...saved.map((p) => ({ url: `api/prod/maint/${MP.issue.id}/photos/${p.id}`, name: p.name, pdf: p.mime === 'application/pdf', saved: true })), ...MP.files.map((f, i) => ({ url: f.url, name: f.file.name, pdf: f.file.type === 'application/pdf', i }))];
  box.innerHTML = all.map((p, k) => `<button type="button" class="mp-thumb ${k === all.length - 1 ? 'on' : ''}" data-mp-show="${k}" title="${esc(p.name)}${p.saved ? ' (kept with the ticket)' : ' (kept when saved)'}">${p.pdf ? '<span>PDF</span>' : `<img src="${esc(p.url)}" alt="">`}${p.i !== undefined ? `<span class="mp-x" data-mp-drop="${p.i}" title="Not this one">✕</span>` : ''}</button>`).join('');
  const show = (k) => { const p = all[k]; const dz = $('#mp-drop'); if (!p) { dz.innerHTML = '<span class="small muted">Drop a photo or scan of the sheet here, or + Photo: it\'s kept with the ticket, and shown large here to type from.</span>'; dz.classList.remove('has'); return; }
    dz.classList.add('has'); dz.innerHTML = p.pdf ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)} (PDF): open it</a>` : `<img src="${esc(p.url)}" alt="The sheet" class="mp-big" title="Click to see it full size">`;
    $('.mp-big', dz)?.addEventListener('click', () => window.open(p.url, '_blank')); $$('.mp-thumb', box).forEach((b, j) => b.classList.toggle('on', j === k)); };
  box.onclick = (e) => { const x = e.target.closest('[data-mp-drop]'); if (x) { e.stopPropagation(); const i = Number(x.dataset.mpDrop); URL.revokeObjectURL(MP.files[i].url); MP.files.splice(i, 1); mpThumbs(); return; } const b = e.target.closest('[data-mp-show]'); if (b) show(Number(b.dataset.mpShow)); };
  show(all.length - 1);
}
async function mpSave() {
  const form = $('#mp-form'); const body = {};
  for (const el of form.elements) if (el.name) { const v = el.value.trim(); if (v !== '' || (MP.issue && String(MP.issue[el.name] ?? '') !== '')) body[el.name] = v; }
  if (!MP.issue && !body.description) { toast('The issue description: what went wrong', 'error'); form.description.focus(); return; }
  if (MP.sheet) body.paper_no = MP.sheet;
  if (!body.status) delete body.status; if (!body.priority) delete body.priority;
  $('#mp-save').disabled = true;
  try {
    const r = MP.issue ? await api.patch(`/prod/maint/${MP.issue.id}`, body) : await api.post('/prod/maint', body);
    let bad = 0;
    for (const f of MP.files) {
      const res = await fetch(`api/prod/maint/${r.id}/photos?name=${encodeURIComponent(f.file.name || 'Sheet')}`, { method: 'POST', body: f.file, headers: { 'Content-Type': f.file.type || 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
      if (!res.ok) bad++;
    }
    MP.count++; toast(`${MP.issue ? 'Updated' : 'Saved as'} ${r.ref}${MP.sheet ? ` (${MP.sheet})` : ''}${MP.files.length ? ` with ${MP.files.length - bad} photo${MP.files.length - bad === 1 ? '' : 's'}` : ''}${bad ? `: ${bad} photo${bad === 1 ? '' : 's'} not kept` : ''}`, bad ? 'error' : undefined);
    MP.files.forEach((f) => URL.revokeObjectURL(f.url)); MP.files = [];
    if (typeof renderMaintenance === 'function' && location.hash.startsWith('#/maintenance/tickets')) renderMaintenance().catch(() => {});
    const n = MP.count; mpType(); MP.count = n; mpCount(); $('#mp-state').innerHTML = `Saved <b>${esc(r.ref)}</b>. Scan the next sheet.`;
  } catch (err) { toast(err.message, 'error'); } finally { const b = $('#mp-save'); if (b) b.disabled = false; }
}

// ---- import a file -----------------------------------------------------------------------------------------------
function mpImport() {
  $('#mp-body').innerHTML = `
    <div class="mp-imp-steps">
      <div class="mp-step"><span class="inv-step">1</span><div><b>Read the sheets into the file</b>
        <p class="small muted">The <a href="api/prod/maint/import/template.xlsx" download>Excel template</a> (a row per sheet, today's machines and fault types in its Lists sheet), filled in by hand or by any program or AI reading photos of the sheets, by
        <a href="api/prod/maint/import/rules.md" download>the rules for reading the sheets</a>: copy only what's written, never guess, leave what can't be read blank and say so, copy the sheet number exactly. A CSV or JSON with the same headings works too.</p></div></div>
      <div class="mp-step"><span class="inv-step">2</span><div><b>Bring it in</b>
        <p class="small muted">SITHUB shows what it would do first: a new ticket for each new sheet, an update for a sheet already in (only what's written and differs: a blank changes nothing), and what to check. Nothing's saved until you say.</p>
        <label class="button primary">Choose the file…<input type="file" id="mp-imp-file" accept=".xlsx,.csv,.json,.txt" hidden></label></div></div>
    </div><div id="mp-imp-res"></div>`;
  $('#mp-imp-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) mpImportRun(f); };
}
async function mpImportRun(file, skip = null) {
  const q = (apply, sk) => `api/prod/maint/import?name=${encodeURIComponent(file.name)}${apply ? '&apply=1' : ''}${sk && sk.size ? `&skip=${[...sk].join(',')}` : ''}`;
  let r; try { const res = await fetch(q(false), { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }); r = await res.json(); if (!res.ok) throw new Error(r.error || `It couldn't be read (${res.status})`); } catch (err) { toast(err.message, 'error'); return; }
  const out = skip || new Set(r.rows.filter((x) => x.action === 'error').map((x) => x.row)); // rows that can't come in: left out to start with
  const L = { new: 'New ticket', update: 'Update', same: 'No change', error: 'Can\'t' };
  const fmt = (k, v) => (k === 'priority' ? MP.lists.priorities[v] || v : k === 'status' ? MP.lists.statuses[v] || v : v);
  const lab = (k) => ({ paper_no: 'Sheet', description: 'Description', machine: 'Machine', area: 'Area', fault_type: 'Fault type', reported_date: 'Reported', reported_by: 'Reported by', priority: 'Priority', owner: 'Owner', status: 'Status', downtime: 'Downtime', impact: 'Impact', immediate_action: 'Immediate action', restored_date: 'Restored', root_cause: 'Root cause', corrective: 'Corrective', prevention: 'Prevention', verification: 'Verification', next_action: 'Next action', next_action_date: 'Next action date', completion_date: 'Completed', progress_notes: 'Notes' }[k] || k);
  const what = (x) => (x.action === 'update' ? Object.entries(x.changes).map(([k, [a, b]]) => `<div><span class="muted">${esc(lab(k))}:</span> ${a !== null && a !== '' ? `<s>${esc(String(fmt(k, a)).slice(0, 60))}</s> → ` : ''}${esc(String(fmt(k, b)).slice(0, 80))}</div>`).join('')
    : x.action === 'new' ? Object.entries(x.fields).filter(([k]) => k !== 'description').slice(0, 6).map(([k, v]) => `<span class="mp-kv"><span class="muted">${esc(lab(k))}</span> ${esc(String(fmt(k, v)).slice(0, 40))}</span>`).join(' ') : '');
  const draw = () => {
    const n = (a) => r.rows.filter((x) => x.action === a && !out.has(x.row)).length;
    $('#mp-imp-res').innerHTML = `<div class="mp-imp-sum"><b>${esc(file.name)}</b> · ${r.rows.length} row${r.rows.length === 1 ? '' : 's'}: <span class="mp-a-new">${n('new')} new</span> · <span class="mp-a-update">${n('update')} to update</span> · ${r.rows.filter((x) => x.action === 'same').length} no change${r.errors ? ` · <span class="mp-a-error">${r.errors} can't be brought in</span> (left out: put them right in the file, or type those sheets in)` : ''}
        ${r.rows.some((x) => x.warnings.length) ? ` · <span class="mp-warn">${r.rows.filter((x) => x.warnings.length).length} to check</span>` : ''}</div>
      <div class="kdb-scroll mp-imp-tbl"><table class="log"><thead><tr><th title="Bring it in">In</th><th>Row</th><th>Sheet</th><th>What</th><th>Ticket</th><th>To check</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr class="mp-r-${x.action} ${out.has(x.row) ? 'mp-out' : ''}"><td><input type="checkbox" data-mp-row="${x.row}" ${out.has(x.row) ? '' : 'checked'} ${x.action === 'error' || x.action === 'same' ? 'disabled' : ''} aria-label="Bring row ${x.row} in"></td>
          <td>${x.row}</td><td class="nowrap">${esc(x.sheet || '—')}</td><td class="nowrap"><span class="pill mp-p-${x.action}">${L[x.action]}</span>${x.issue ? `<div class="small">${esc(x.issue.ref)}</div>` : ''}</td>
          <td><b>${esc(x.label || '')}</b><div class="small">${what(x)}</div></td>
          <td class="small">${x.errors.map((m) => `<div class="mp-err">${esc(m)}</div>`).join('')}${x.warnings.map((m) => `<div class="mp-warn">${esc(m)}</div>`).join('')}</td></tr>`).join('')}</tbody></table></div>
      <div class="row" style="margin-top:8px"><button type="button" id="mp-imp-again">Choose another file</button><span class="spacer"></span><button type="button" class="primary" id="mp-imp-go" ${n('new') + n('update') ? '' : 'disabled'}>Bring in ${n('new') + n('update')} ticket${n('new') + n('update') === 1 ? '' : 's'}</button></div>`;
    $$('[data-mp-row]').forEach((c) => { c.onchange = () => { const k = Number(c.dataset.mpRow); if (c.checked) out.delete(k); else out.add(k); draw(); }; });
    $('#mp-imp-again').onclick = () => mpImport();
    $('#mp-imp-go').onclick = async () => {
      const sk = new Set([...out, ...r.rows.filter((x) => x.action === 'same').map((x) => x.row)]);
      try { const res = await fetch(q(true, sk), { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }); const j = await res.json(); if (!res.ok) throw new Error(j.error || `Not done (${res.status})`);
        toast(`Brought in: ${j.applied.new} new, ${j.applied.updated} updated`); $('#mp-imp-res').innerHTML = `<div class="mp-imp-done">Done: <b>${j.applied.new}</b> new ticket${j.applied.new === 1 ? '' : 's'} and <b>${j.applied.updated}</b> updated${j.applied.refs.length ? ` (${j.applied.refs.map(esc).join(', ')})` : ''}.</div>`;
        if (location.hash.startsWith('#/maintenance/tickets')) renderMaintenance().catch(() => {});
      } catch (err) { toast(err.message, 'error'); }
    };
  };
  draw();
}

// ---- a ticket's photos (its window) ------------------------------------------------------------------------------
async function mtPhotos(box, id) {
  if (!box) return; let ps = [];
  try { ps = await api.get(`/prod/maint/${id}/photos`); } catch { box.innerHTML = ''; return; }
  box.innerHTML = `${ps.map((p) => `<span class="mt-photo"><a href="api/prod/maint/${id}/photos/${p.id}" target="_blank" rel="noopener" title="${esc(p.name)} · ${esc(fmtDateTime(p.created_at))}${p.added_by ? ` · ${esc(p.added_by)}` : ''}">${p.mime === 'application/pdf' ? '<span class="mt-pdf">PDF</span>' : `<img src="api/prod/maint/${id}/photos/${p.id}" alt="${esc(p.name)}">`}</a><button type="button" class="icon small" data-mt-ph-del="${p.id}" title="Remove this photo">✕</button></span>`).join('')}
    <label class="button small mt-photo-add">+ Photo<input type="file" accept="image/*,application/pdf" capture="environment" multiple hidden></label>`;
  $('input[type=file]', box).onchange = async (e) => {
    for (const f of e.target.files) { const r = await fetch(`api/prod/maint/${id}/photos?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }); if (!r.ok) { const j = await r.json().catch(() => ({})); toast(j.error || 'Not kept', 'error'); } }
    mtPhotos(box, id);
  };
  $$('[data-mt-ph-del]', box).forEach((b) => { b.onclick = async () => { if (!confirm('Remove this photo?')) return; try { await api.del(`/prod/maint/${id}/photos/${b.dataset.mtPhDel}`); mtPhotos(box, id); } catch (err) { toast(err.message, 'error'); } }; });
}
