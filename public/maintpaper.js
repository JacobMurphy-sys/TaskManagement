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
// 🎯 a value matched to a list as SITHUB writes it (as the server does: src/maintpaper.js canon)
const mpSquash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function mpLev(a, b) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
function mpCanon(list, v) {
  const s = String(v ?? '').trim(); if (!s) return null;
  const q = mpSquash(s); const same = list.find((x) => mpSquash(x) === q); if (same) return { value: same, known: true, corrected: same !== s };
  let best = null; let bd = 99;
  for (const x of list) { const k = mpSquash(x); if (!k || !q) continue; const dd = k.startsWith(q) || q.startsWith(k) ? Math.abs(k.length - q.length) * 0.5 : mpLev(q, k); if (dd < bd) { bd = dd; best = x; } }
  return { value: s, known: false, suggest: best && bd <= Math.max(1, Math.min(2, Math.floor(q.length / 3))) ? best : null };
}
// downtime as hours, as Ticket reports read it (src/maintreport.js downtimeHours)
function mpHours(text) {
  const r1 = (n) => Math.round(n * 10) / 10; const s = String(text ?? '').trim().toLowerCase().replace(',', '.'); if (!s) return null;
  if (/^(none|no|nil|0|-|no downtime)$/.test(s)) return 0;
  let m = s.match(/^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(\d+)\s*(?:m(?:in(?:ute)?s?)?)?$/); if (m) return r1(+m[1] + +m[2] / 60);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)$/); if (m) return r1(+m[1]);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)$/); if (m) return r1(+m[1] / 60);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(d|day|days)$/); if (m) return r1(+m[1] * 24);
  m = s.match(/^(?:(\d+(?:\.\d+)?)|an?|one)\s*shifts?$/); if (m) return r1((m[1] ? +m[1] : 1) * 8);
  if (/^half an? shift$/.test(s)) return 4; if (/^half an? hour$/.test(s)) return 0.5;
  return undefined;
}
const MP_BACK = ['root_cause', 'corrective', 'prevention', 'verification', 'owner', 'status', 'completion_date', 'progress_notes'];
function mpType(code = null) {
  const d = MP.lists; MP.sheet = null; MP.issue = null; MP.files = []; MP.queue = MP.queue || [];
  const hint = (k) => `<small class="mp-hint" data-hint="${k}"></small>`;
  $('#mp-body').innerHTML = `
    <div class="mp-scanrow"><input type="search" id="mp-scan" placeholder="Scan the sheet's QR code, or type its number (PT-00042)" autocomplete="off" spellcheck="false">
      <button type="button" class="link small" id="mp-nonum" title="An old sheet, printed before the numbers: it's typed in without one">No number on it</button>
      <label class="button small" title="Photos of several sheets, taken in one go: each is shown in turn to scan or type its number, then typed in with its photo kept">Photos of several sheets…<input type="file" id="mp-many" accept="image/*,application/pdf" multiple hidden></label>
      <span class="spacer"></span><span class="small muted" id="mp-count"></span></div>
    <div id="mp-state" class="mp-state small muted">Scan a sheet to start: its number is beside the QR code, top right. Or choose the photos of several sheets, and go through them one by one.</div>
    <div id="mp-pre" class="mp-pre" hidden></div>
    <div class="mp-work" id="mp-work" hidden>
      <form id="mp-form" class="form-grid mp-form" autocomplete="off" novalidate>
        <div class="full mp-sec">Front of the sheet</div>
        ${mpField('machine', 'Machine <span class="req">*</span>', `<input type="text" name="machine" list="mp-machine-l" placeholder="Pick or type" autocomplete="off"><datalist id="mp-machine-l">${d.machines.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>${hint('machine')}`)}
        ${mpText('area', 'Area / module', d.areas)}
        ${mpField('fault_type', 'Fault type', `<input type="text" name="fault_type" list="mp-fault-l" placeholder="Pick or type" autocomplete="off"><datalist id="mp-fault-l">${d.fault_types.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>${hint('fault_type')}`)}
        ${mpField('reported_date', 'Reported date', `<input type="date" name="reported_date" max="${d.today}">${hint('reported_date')}`)}
        ${mpField('reported_by', 'Reported by', '<input type="text" name="reported_by" list="mp-people" autocomplete="off"><datalist id="mp-people"></datalist>')}
        ${mpField('priority', 'Priority', `<select name="priority"><option value="">—</option>${Object.entries(d.priorities).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>`)}
        ${mpArea('description', 'Issue description <span class="req">*</span>', 3)}
        <div class="full mp-similar" id="mp-similar" hidden></div>
        ${mpField('downtime', 'Downtime impact', `<input type="text" name="downtime" placeholder="e.g. 4 h, 45 min, 1h30, a shift" autocomplete="off">${hint('downtime')}`)}
        ${mpField('restored_date', 'Production restored', `<input type="date" name="restored_date" max="${d.today}">${hint('restored_date')}`)}
        <span></span>
        ${mpArea('impact', 'Production / quality / customer impact')}${mpArea('immediate_action', 'Immediate / short-term action')}
        <details class="full mp-back" id="mp-back"><summary><b>Back of the sheet</b> <span class="small muted">root cause, the fix, its check and sign-off: when it's filled in</span></summary>
          <div class="form-grid mp-form mp-form-in">
            ${mpArea('root_cause', 'Root cause')}${mpArea('corrective', 'Corrective measures / permanent solution')}${mpArea('prevention', 'Prevention of recurrence')}${mpArea('verification', 'Effectiveness verification / evidence')}
            ${mpField('owner', 'Issue owner', '<input type="text" name="owner" list="mp-people" autocomplete="off">')}
            ${mpField('status', 'Status', `<select name="status"><option value="">—</option>${Object.entries(d.statuses).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>`)}
            ${mpField('completion_date', 'Completion date', `<input type="date" name="completion_date" max="${d.today}">${hint('completion_date')}`)}
            ${mpArea('progress_notes', 'Anything else on the sheet', 2)}</div></details>
        <div class="full row mp-foot"><span class="small muted">Ctrl+Enter saves and goes to the next sheet</span><span class="spacer"></span><button type="button" id="mp-clear">Start again</button><button type="submit" class="primary" id="mp-save">Save</button></div>
      </form>
      <aside class="mp-side"><div class="mp-photo-h"><b>Photo of the sheet</b><label class="button small mp-add">+ Photo<input type="file" id="mp-file" accept="image/*,application/pdf" capture="environment" multiple hidden></label></div>
        <div class="mp-drop" id="mp-drop"><span class="small muted">Drop a photo or scan of the sheet here, or + Photo: it's kept with the ticket, and shown large here to type from.</span></div>
        <div class="mp-thumbs" id="mp-thumbs"></div></aside>
    </div>`;
  const scan = $('#mp-scan');
  const go = async (v) => {
    v = String(v || '').trim(); if (!v) return;
    let s; try { s = await api.get(`/prod/maint/sheets/${encodeURIComponent(v)}`); } catch (err) { toast(err.message, 'error'); scan.select(); return; }
    MP.sheet = s.code; MP.issue = s.issue ? (await api.get('/prod/maint')).items.find((x) => x.id === s.issue.id) || null : null;
    mpOpenWork();
  };
  MP.go = go;
  scan.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(scan.value); } };
  $('#mp-nonum').onclick = () => { MP.sheet = null; MP.issue = null; mpOpenWork(); };
  const form = $('#mp-form');
  form.onsubmit = (e) => { e.preventDefault(); mpSave(); };
  $('#mp-clear').onclick = () => mpType();
  const add = (list) => { for (const f of list) if (/^image\/|application\/pdf/.test(f.type)) MP.files.push({ file: f, url: URL.createObjectURL(f) }); mpThumbs(); };
  $('#mp-file').onchange = (e) => { add([...e.target.files]); e.target.value = ''; };
  // 📷 photos of several sheets: each in turn, to scan (or read its QR code from the photo, where the browser can) and type in
  $('#mp-many').onchange = (e) => { for (const f of e.target.files) if (/^image\/|application\/pdf/.test(f.type)) MP.queue.push({ file: f, url: URL.createObjectURL(f) }); e.target.value = ''; if (!MP.cur) mpNextPhoto(); else mpQueueNote(); };
  const drop = $('#mp-drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); };
  // a photo pasted (a screenshot, or copied from the phone's photos)
  form.closest('.mp-work').addEventListener('paste', (e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); add(fs); } });
  // ✔ what's typed, checked as it's typed: the machine and fault type as SITHUB writes them, downtime as hours, the dates
  form.addEventListener('input', (e) => mpCheck(e.target.name)); form.addEventListener('change', (e) => { mpCheck(e.target.name, true); if (e.target.name === 'machine' || e.target.name === 'reported_date') mpSimilar(); });
  if (!MP.people) api.get('/prod/maint/people').then((ps) => { MP.people = ps; mpPeople(); }).catch(() => {}); else mpPeople();
  mpCount();
  if (code) { scan.value = code; go(code); } else if (MP.queue.length && !MP.cur) mpNextPhoto(); else scan.focus();
}
function mpCount() { const c = $('#mp-count'); if (c) c.textContent = MP.count ? `${MP.count} sheet${MP.count === 1 ? '' : 's'} saved` : ''; }
function mpPeople() { const dl = $('#mp-people'); if (dl && MP.people) dl.innerHTML = MP.people.map((x) => `<option value="${esc(x)}">`).join(''); }
// the next photo of several: shown large to read its number from; its QR code read from it where the browser can
function mpNextPhoto() {
  const pre = $('#mp-pre'); if (!pre) return;
  MP.cur = MP.queue.shift() || null;
  if (!MP.cur) { pre.hidden = true; pre.innerHTML = ''; $('#mp-scan')?.focus(); return; }
  pre.hidden = false;
  pre.innerHTML = `<div class="mp-pre-h"><b>Photo ${esc(MP.cur.file.name || '')}</b><span class="small muted" id="mp-qnote"></span><span class="spacer"></span><button type="button" class="small" id="mp-skip" title="Leave this photo for now: it goes to the end">Later</button><button type="button" class="small" id="mp-drop1" title="Not a sheet: take it out">Not a sheet</button></div>
    ${MP.cur.file.type === 'application/pdf' ? `<a href="${esc(MP.cur.url)}" target="_blank" rel="noopener">Open the PDF to read its number</a>` : `<img src="${esc(MP.cur.url)}" alt="The sheet" class="mp-pre-img">`}`;
  mpQueueNote();
  $('#mp-skip').onclick = () => { MP.queue.push(MP.cur); MP.cur = null; mpNextPhoto(); };
  $('#mp-drop1').onclick = () => { URL.revokeObjectURL(MP.cur.url); MP.cur = null; mpNextPhoto(); };
  const st = $('#mp-state'); st.className = 'mp-state small'; st.innerHTML = 'Scan or type the number on this sheet (top right, beside its QR code), or <b>No number on it</b>.';
  const scan = $('#mp-scan'); scan.value = ''; scan.focus();
  // (Chrome on a Mac, Android and ChromeOS can read a QR code from a picture; elsewhere the number is scanned or typed)
  if ('BarcodeDetector' in window && MP.cur.file.type !== 'application/pdf') {
    const cur = MP.cur;
    (async () => { try { const det = new window.BarcodeDetector({ formats: ['qr_code'] }); const bmp = await createImageBitmap(cur.file); const found = await det.detect(bmp);
      const code = found.map((x) => x.rawValue).find((v) => /^PT-?\d+$/i.test(String(v).trim()));
      if (code && MP.cur === cur && !scan.value) { scan.value = code; toast(`Read from the photo: ${code}`); MP.go(code); } } catch { /* scanned or typed instead */ } })();
  }
}
function mpQueueNote() { const n = $('#mp-qnote'); if (n) n.textContent = MP.queue.length ? ` · ${MP.queue.length} more to go` : ' · the last one'; }
function mpOpenWork() {
  const form = $('#mp-form'); form.reset(); $('#mp-work').hidden = false; MP.files = [];
  // the photo being worked through goes with this sheet
  if (MP.cur) { MP.files.push(MP.cur); MP.cur = null; const pre = $('#mp-pre'); pre.hidden = true; pre.innerHTML = ''; }
  mpThumbs(); mpStateLine();
  const x = MP.issue;
  if (x) for (const el of form.elements) if (el.name && x[el.name] !== undefined && x[el.name] !== null) el.value = x[el.name];
  if (!x) form.reported_date.value = MP.lists.today;
  $('#mp-back').open = !!x && MP_BACK.some((k) => x[k] !== null && x[k] !== undefined && String(x[k]) !== '' && !(k === 'status' && x[k] === 'open'));
  if (x) api.get(`/prod/maint/${x.id}/photos`).then((ps) => { MP.saved = ps; mpThumbs(); }).catch(() => {}); else MP.saved = [];
  $$('.mp-hint').forEach((h) => { h.textContent = ''; h.className = 'mp-hint'; }); $('#mp-similar').hidden = true;
  ['machine', 'fault_type', 'downtime'].forEach((k) => mpCheck(k, true));
  form.machine.focus();
}
function mpStateLine() {
  const st = $('#mp-state'); const x = MP.issue;
  st.className = `mp-state ${x ? 'mp-upd' : 'mp-new'}`;
  st.innerHTML = MP.sheet ? (x ? `<b>${esc(MP.sheet)}</b> is in already, as <b>${esc(x.ref)}</b>: what's typed here updates it (its boxes as they are now). <button type="button" class="link" data-mp-open="${x.id}">Open ${esc(x.ref)}</button>` : `<b>${esc(MP.sheet)}</b>: a new ticket. Type what's on the sheet.`)
    : x ? `No sheet number: what's typed here updates <b>${esc(x.ref)}</b>.` : 'No sheet number: a new ticket.';
  $('[data-mp-open]', st)?.addEventListener('click', (e) => { const id = Number(e.target.dataset.mpOpen); closeModal(); maintOpenId = id; location.hash = '#/maintenance/tickets'; renderMaintenance(); });
}
// one box checked: what it says beside it (ok, read as, did you mean, can't be read, out of order)
function mpCheck(name, done = false) {
  const form = $('#mp-form'); if (!form) return; const d = MP.lists;
  const say = (k, text, cls = '', html = '') => { const h = $(`.mp-hint[data-hint="${k}"]`); if (h) { h.className = `mp-hint ${cls}`; h.innerHTML = html || esc(text); } };
  if (name === 'machine' || name === 'fault_type') {
    const list = name === 'machine' ? d.machines : d.fault_types; const v = form[name].value; const c = mpCanon(list, v);
    if (!c) say(name, '');
    else if (c.known) { if (c.corrected && done) { form[name].value = c.value; } say(name, c.corrected ? `As SITHUB writes it: ${c.value}` : '', 'ok'); }
    else if (c.suggest) say(name, '', 'warn', `Not one SITHUB knows: <button type="button" class="link" data-mp-use="${name}" data-v="${esc(c.suggest)}">${esc(c.suggest)}?</button>`);
    else say(name, name === 'machine' ? 'Not one SITHUB knows: kept as typed (a building, a utility…)' : 'Not in the list: kept as typed', 'warn');
    $$(`[data-mp-use="${name}"]`).forEach((b) => { b.onclick = () => { form[name].value = b.dataset.v; mpCheck(name, true); if (name === 'machine') mpSimilar(); }; });
  }
  if (name === 'downtime') { const v = form.downtime.value; const h = mpHours(v);
    say('downtime', !v.trim() ? '' : h === undefined ? 'Can\'t be read as hours: Ticket reports leave it out (4 h, 45 min, 1h30, a shift)' : `= ${h} h in Ticket reports`, h === undefined && v.trim() ? 'warn' : 'ok'); }
  if (['reported_date', 'restored_date', 'completion_date'].includes(name)) {
    const rep = form.reported_date.value;
    say('reported_date', rep && rep > d.today ? 'In the future' : '', 'bad');
    for (const k of ['restored_date', 'completion_date']) { const v = form[k].value; say(k, rep && v && v < rep ? `Before it was reported (${fmtDate(rep)})` : '', 'bad'); }
  }
}
// open tickets that may be this one: on the same machine, around the same day; "It's that one" updates it instead
async function mpSimilar() {
  const box = $('#mp-similar'); const form = $('#mp-form'); if (!box || MP.issue) { if (box) box.hidden = true; return; }
  const m = form.machine.value.trim(); if (!m) { box.hidden = true; return; }
  let list = []; try { list = await api.get(`/prod/maint/similar?machine=${encodeURIComponent(m)}&day=${encodeURIComponent(form.reported_date.value || '')}`); } catch { list = []; }
  if (MP.issue || !list.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<b>Maybe already in:</b> open on ${esc(list[0] ? m : '')} around then${list.map((s) => `<div class="mp-sim"><span><b>${esc(s.ref)}</b>${s.paper_no ? ` (${esc(s.paper_no)})` : ''} · ${esc(fmtDate(s.reported_date))} · ${esc(s.description)}</span>${s.paper_no && MP.sheet ? '' : `<button type="button" class="small" data-mp-same="${s.id}" title="This sheet is that ticket: what's typed updates it${MP.sheet ? `, and it gets this sheet's number` : ''}">It's that one</button>`}</div>`).join('')}`;
  $$('[data-mp-same]', box).forEach((b) => { b.onclick = async () => {
    const all = (await api.get('/prod/maint')).items; const x = all.find((y) => y.id === Number(b.dataset.mpSame)); if (!x) return;
    MP.issue = x; mpStateLine(); box.hidden = true;
    for (const el of form.elements) if (el.name && !String(el.value).trim() && x[el.name] !== null && x[el.name] !== undefined) el.value = x[el.name]; // (what's typed stays; the rest from the ticket)
    toast(`Updating ${x.ref}`); form.description.focus();
  }; });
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
  const form = $('#mp-form'); const body = {}; const d = MP.lists;
  for (const el of form.elements) if (el.name) { const v = el.value.trim(); if (v !== '' || (MP.issue && String(MP.issue[el.name] ?? '') !== '')) body[el.name] = v; }
  const stop = (msg, el) => { toast(msg, 'error'); if (el) { if (el.closest('details')) el.closest('details').open = true; el.focus(); } };
  if (!MP.issue && !body.description) return stop('The issue description: what went wrong', form.description);
  if (!MP.issue && !body.machine) return stop('The machine it happened on (or what it\'s on: a building, a utility)', form.machine);
  for (const k of ['machine', 'fault_type']) if (body[k]) { const c = mpCanon(k === 'machine' ? d.machines : d.fault_types, body[k]); if (c?.known) body[k] = c.value; }
  const rep = body.reported_date || MP.issue?.reported_date;
  if (rep && rep > d.today) return stop('The reported date is in the future', form.reported_date);
  for (const k of ['restored_date', 'completion_date']) if (body[k] && rep && body[k] < rep) return stop(`${k === 'restored_date' ? 'Production restored' : 'The completion date'} is before it was reported`, form[k]);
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
    const n = MP.count; const more = MP.queue.length; mpType(); MP.count = n; mpCount();
    if (!more) $('#mp-state').innerHTML = `Saved <b>${esc(r.ref)}</b>. Scan the next sheet.`;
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
          <td class="small">${x.errors.map((m) => `<div class="mp-err">${esc(m)}</div>`).join('')}${x.warnings.map((m) => `<div class="mp-warn">${esc(m)}</div>`).join('')}
            ${x.errors.length || x.warnings.length ? `<button type="button" class="link small" data-mp-typein="${x.row}" title="Type this sheet in instead, from what the file says: its boxes filled in to put right, beside the photo">Type it in instead</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      <div class="row" style="margin-top:8px"><button type="button" id="mp-imp-again">Choose another file</button><span class="spacer"></span><button type="button" class="primary" id="mp-imp-go" ${n('new') + n('update') ? '' : 'disabled'}>Bring in ${n('new') + n('update')} ticket${n('new') + n('update') === 1 ? '' : 's'}</button></div>`;
    $$('[data-mp-row]').forEach((c) => { c.onchange = () => { const k = Number(c.dataset.mpRow); if (c.checked) out.delete(k); else out.add(k); draw(); }; });
    $$('[data-mp-typein]').forEach((bt) => { bt.onclick = () => { const x = r.rows.find((y) => y.row === Number(bt.dataset.mpTypein)); out.add(x.row); mpTypeIn(x); }; });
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

// a row of the import typed in instead: the Type in a sheet tab, its sheet (if it has one) and its boxes from the file
async function mpTypeIn(x) {
  $$('[data-mp-tab]').forEach((b) => b.classList.toggle('on', b.dataset.mpTab === 'type'));
  mpType();
  if (x.sheet) { try { const s = await api.get(`/prod/maint/sheets/${encodeURIComponent(x.sheet)}`); MP.sheet = s.code; MP.issue = s.issue ? (await api.get('/prod/maint')).items.find((y) => y.id === s.issue.id) || null : null; } catch { MP.sheet = null; } }
  else if (x.issue) MP.issue = (await api.get('/prod/maint')).items.find((y) => y.id === x.issue.id) || null;
  mpOpenWork();
  const form = $('#mp-form');
  for (const [k, v] of Object.entries(x.fields || {})) if (form[k] && v !== null && v !== undefined && v !== '') form[k].value = v;
  if (Object.keys(x.fields || {}).some((k) => MP_BACK.includes(k))) $('#mp-back').open = true;
  ['machine', 'fault_type', 'downtime', 'reported_date'].forEach((k) => mpCheck(k)); mpSimilar();
  toast(`Row ${x.row}: put it right and save (it's left out of the import)`);
}

// Ctrl+Enter anywhere while a sheet is being typed in (even with the cursor nowhere in particular): saved, and the next one
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
  const w = document.getElementById('mp-work'); if (!w || w.hidden || !document.getElementById('modal')?.open) return;
  e.preventDefault(); e.stopPropagation(); mpSave();
}, true);
