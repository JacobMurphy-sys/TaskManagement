'use strict';
// 📓 Notebook (the basic pack): your own notes — a template's form filled in (meeting notes, a day planner, a to-do
// list… or Blank, one box) — with a priority, a category and a pin; linked to other notes, tasks and meetings; and
// tasks made straight from a note (each checklist item, or all the open ones), which are ordinary tasks in the Tasks
// list, linked back to it. Only you see your notes (src/api.js, db.js's views). Saved as you type. The templates and
// their fields are the server's (src/nbtemplates.js).

let NB_TPLS = null;
const nbTemplates = async () => NB_TPLS || (NB_TPLS = await api.get('/notebook/templates'));
const nbTpl = (key) => (NB_TPLS || []).find((t) => t.key === key) || (NB_TPLS || [])[0];
const NB_KIND = { note: 'Notes', task: 'Tasks', meeting: 'Meetings' };
let NB_PEOPLE = null; // the contacts offered for a person's field (as a task's owners)
const nbPeople = async () => NB_PEOPLE || (NB_PEOPLE = await ownerOptions(null).catch(() => []));
let nbSaveTimer = null; let nbSearchTimer = null; let nbFlushNow = null;
// leaving a note with a change not yet saved: saved first (the form is still on the page then)
window.addEventListener('hashchange', () => { const f = nbFlushNow; nbFlushNow = null; if (f && nbSaveTimer) f(); });
const nbLocalDT = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

async function renderNotebook(id, sub) {
  const f = store.get('nbFilter', { q: '', cat: '', prio: '' });
  // #/notebook/person/<name>: a person's overview (Team)
  let who = null; if (id === 'person') { try { who = decodeURIComponent(sub || ''); } catch { who = sub || ''; } id = null; if (!who) { location.hash = '#/notebook'; return; } store.set('nbTab', 'team'); }
  const [list, note, , , team, person] = await Promise.all([api.get('/notebook'), id ? api.get(`/notebook/${id}`).catch(() => null) : null, nbTemplates(), nbPeople(),
    api.get('/notebook/people').catch(() => ({ reports: [], profiles: [] })), who ? api.get(`/notebook/person/${encodeURIComponent(who)}`).catch(() => null) : null]);
  const shown = list.notes.filter((n) => (!f.cat || n.category === f.cat) && (!f.prio || String(n.priority) === f.prio)
    && (!f.q || `${n.title} ${n.snippet} ${n.category || ''} ${n.person || ''} ${n.project_name || ''} ${n.project_code || ''}`.toLowerCase().includes(f.q.toLowerCase())));
  // Notes: the list; Team and Projects: the same notes in folders, by person or by project (a note without one: last)
  const tab = ['notes', 'team', 'projects'].includes(store.get('nbTab', 'notes')) ? store.get('nbTab', 'notes') : 'notes';
  const item = (n) => `<a class="nb-item ${note && note.id === n.id ? 'on' : ''}" href="#/notebook/${n.id}">
      <div class="nb-item-top"><b>${esc(n.title)}</b><span class="spacer"></span>${n.pinned ? '<span class="nb-tag">Pinned</span>' : ''}${n.priority !== 2 ? prioPill(n.priority) : ''}</div>
      <div class="nb-item-sub small muted">${n.category ? `<span class="nb-cat">${esc(n.category)}</span>` : ''}${n.person && tab !== 'team' ? `<span class="nb-who">${esc(n.person)}</span>` : ''}${n.project_ref && tab !== 'projects' ? `<span class="nb-proj">${esc(n.project_code || n.project_name || 'Project')}</span>` : ''}<span>${esc(fmtDateTime(n.updated_at))}</span>${n.tasks_total ? `<span title="Tasks made from it: open / all">Tasks ${n.tasks_open}/${n.tasks_total}</span>` : ''}${n.links ? `<span>${n.links} link${n.links === 1 ? '' : 's'}</span>` : ''}</div>
      ${n.snippet ? `<div class="nb-item-snip small">${esc(n.snippet)}</div>` : ''}</a>`;
  main().innerHTML = `<div class="nb">
    <aside class="nb-side card">
      <div class="row" style="gap:6px;align-items:center"><h2 style="margin:0">Notebook</h2><span class="spacer"></span><button type="button" class="small" id="nb-export" title="Download notes as a PDF or a Word document">Export</button><button type="button" class="primary small" id="nb-new">＋ New note</button></div>
      <input type="search" id="nb-q" placeholder="Search your notes…" value="${esc(f.q)}" style="width:100%;margin:8px 0 6px">
      <div class="row" style="gap:6px"><select id="nb-cat" title="Category"><option value="">All categories</option>${list.categories.map((c) => `<option ${c === f.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select id="nb-prio" title="Priority"><option value="">Any priority</option>${[4, 3, 2, 1].map((p) => `<option value="${p}" ${String(p) === f.prio ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select></div>
      <div class="seg nb-tabs" role="tablist">${[['notes', 'Notes'], ['team', 'Team'], ['projects', 'Projects']].map(([k, l]) => `<button type="button" role="tab" data-nb-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${tab === 'team' ? `<div class="row nb-findp"><input type="search" list="nb-people" id="nb-person" placeholder="Someone's overview…" title="Open the overview of anyone: type or pick a name, then Enter"><datalist id="nb-people">${(NB_PEOPLE || []).map((p) => `<option value="${esc(p.name || p)}">`).join('')}</datalist></div>` : ''}
      <div class="nb-list">${(tab === 'notes' ? shown.map(item).join('') : nbFolders(shown, tab, note, item, !!String(f.q || '').trim(), { team, who: person?.person || who })) || `<div class="empty small">${list.notes.length ? 'No note matches.' : 'No notes yet — ＋ New note, from a template or blank.'}</div>`}</div>
      <p class="small muted" style="margin:6px 0 0">Only you see your notes.</p>
    </aside>
    <section class="nb-main">${person ? nbPersonView(person) : who ? '<div class="card empty">That person couldn\'t be opened.</div>' : note ? nbEditor(note, list.categories) : `<div class="card empty">${id ? 'That note isn\'t there (or isn\'t yours).' : tab === 'team' ? 'Pick a note, or click a person\'s name for their overview: objectives, to-dos with them, next review.' : 'Pick a note, or make one: ＋ New note.'}</div>`}</section></div>`;
  const setF = (k, v) => { store.set('nbFilter', { ...f, [k]: v }); renderNotebook(id); };
  $('#nb-q').oninput = (e) => { clearTimeout(nbSearchTimer); const v = e.target.value; nbSearchTimer = setTimeout(() => { if ($('#nb-q')?.value === v) { store.set('nbFilter', { ...store.get('nbFilter', f), q: v }); renderNotebook(id).then(() => { const q = $('#nb-q'); q.focus(); q.setSelectionRange(v.length, v.length); }); } }, 250); };
  $('#nb-cat').onchange = (e) => setF('cat', e.target.value); $('#nb-prio').onchange = (e) => setF('prio', e.target.value);
  $('#nb-new').onclick = () => nbNewDialog();
  const findP = $('#nb-person'); if (findP) findP.onkeydown = (e) => { if (e.key === 'Enter' && findP.value.trim()) location.hash = `#/notebook/person/${encodeURIComponent(findP.value.trim())}`; };
  $$('[data-nb-tab]').forEach((b) => { b.onclick = () => { store.set('nbTab', b.dataset.nbTab); renderNotebook(id); }; });
  // a folder opened or closed: kept so while you're in the Notebook (it starts closed again next time)
  $$('.nb-folder').forEach((d) => { d.addEventListener('toggle', () => { if (d.open) nbOpenNow.add(d.dataset.key); else nbOpenNow.delete(d.dataset.key); }); });
  $('#nb-export').onclick = () => nbExportDialog(list.notes, note ? [note.id] : []);
  if (note) nbWire(note);
  if (person) nbPersonWire(person);
}

// Team / Projects: the notes in a folder each, by person or by project, A to Z (those without one in a last folder).
// The folders start closed: each is opened by hand, and stays open while you're in the Notebook (opening a note, saving,
// changing a filter). Coming back to the Notebook from elsewhere, they're all closed again. While searching, the folders
// with a match are open (or the matches would be hidden).
const nbOpenNow = new Set();
try { store.set('nbOpen', null); } catch { /* storage unavailable */ } // (they used to be remembered)
window.addEventListener('hashchange', (e) => { if (!/#\/notebook(\/|$)/.test(new URL(e.oldURL).hash)) nbOpenNow.clear(); });
function nbFolders(notes, tab, open, item, searching = false, { team = null, who = null } = {}) {
  const keyOf = (n) => (tab === 'team' ? (n.person ? `p:${n.person.toLowerCase()}` : '') : (n.project_ref ? `j:${n.project_ref}` : ''));
  const groups = new Map();
  for (const n of notes) { const k = keyOf(n); if (!groups.has(k)) groups.set(k, { key: k, label: tab === 'team' ? n.person : (n.project_name || 'A project you can no longer see'), code: tab === 'projects' ? n.project_code : '', notes: [] }); groups.get(k).notes.push(n); }
  const mine = new Set((team?.reports || []).map((p) => p.toLowerCase())); const kept = new Set((team?.profiles || []).map((p) => p.person.toLowerCase()));
  if (tab === 'team' && !searching) for (const p of [...(team?.reports || []), ...(team?.profiles || []).map((x) => x.person)]) { const k = `p:${p.toLowerCase()}`; if (!groups.has(k)) groups.set(k, { key: k, label: p, notes: [] }); }
  const none = groups.get(''); groups.delete('');
  const list = [...groups.values()].sort((a, b) => String(a.label).localeCompare(String(b.label)));
  if (none) list.push({ ...none, label: tab === 'team' ? 'No person' : 'No project', none: true });
  return list.map((g) => { const fk = `${tab}:${g.key || 'none'}`; const isOpen = searching || nbOpenNow.has(fk);
    const pk = String(g.label || '').toLowerCase(); const here = tab === 'team' && !g.none && who && pk === String(who).toLowerCase();
    const name = tab === 'team' && !g.none ? `<a class="nb-pname" href="#/notebook/person/${encodeURIComponent(g.label)}" title="${esc(g.label)}'s overview: objectives, to-dos with them, next review">${esc(g.label)}</a>${mine.has(pk) ? '<span class="nb-tag" title="Reports to you in the org chart">Your team</span>' : ''}${kept.has(pk) ? '<span class="nb-kept" title="You keep an overview of them"></span>' : ''}` : `<b>${esc(g.label)}</b>`;
    return `<details class="nb-folder ${g.none ? 'none' : ''} ${here ? 'here' : ''}" data-key="${esc(fk)}" ${isOpen || here ? 'open' : ''}><summary>${tab === 'team' && !g.none ? personDot(g.label) : ''}${name}${g.code ? ` <span class="small muted">${esc(g.code)}</span>` : ''}<span class="spacer"></span><span class="nb-count">${g.notes.length}</span></summary>
      <div class="nb-folder-in">${g.notes.map(item).join('') || '<div class="small muted" style="padding:4px 6px">No notes about them yet.</div>'}</div></details>`; }).join('');
}

// ---- the form: a field each, as its template has them ----------------------------------------------------------
const nbRow = {
  checklist: (key, it, n, k) => { const t = it.task_id ? n.tasks.find((x) => x.id === it.task_id) : null;
    return `<div class="nb-frow ${it.done ? 'done' : ''}" data-row data-task="${it.task_id || ''}"><input type="checkbox" data-done ${it.done ? 'checked' : ''} title="Done">
      <input type="text" data-li value="${esc(it.text || '')}" placeholder="Something to do…" title="Add !high or a date like @tomorrow, and its task gets them">
      ${it.task_id ? (t ? `<a href="#" class="nb-ftask ${t.status === 'done' ? 'done' : ''}" data-action="open-task" data-id="${t.id}" title="The task made from it — ${esc(t.title)}">Task${t.status === 'done' ? ' (done)' : ''}</a>` : '<span class="small muted" title="The task made from it is gone, or not yours to see">task</span>')
        : `<button type="button" class="small nb-mktask" data-mktask="${key}:${k}" title="Make this a task in your Tasks list, linked to this note">Make task</button>`}
      <button type="button" class="icon" data-rm title="Remove">✕</button></div>`; },
  schedule: (key, r) => `<div class="nb-frow" data-row><input type="time" data-time value="${esc(r.time || '')}"><input type="text" data-what value="${esc(r.what || '')}" placeholder="…"><button type="button" class="icon" data-rm title="Remove">✕</button></div>`,
};
function nbField(fd, v, n) {
  const lab = `<div class="nb-flabel">${esc(fd.label)}</div>`;
  if (fd.kind === 'text') return `<label class="nb-field">${lab}<input type="text" data-f="${fd.key}" value="${esc(v || '')}" placeholder="${esc(fd.placeholder || '')}"></label>`;
  // a box with formatting (the meeting notes' editor) and a person's field (the contacts, as a task's owners): set up by nbWire
  if (fd.kind === 'rich') return `<div class="nb-field nb-wide">${lab}<div class="rt nb-rich" data-rich="${fd.key}" style="--nb-rows:${fd.rows || 4}"></div></div>`;
  if (fd.kind === 'people') return `<div class="nb-field">${lab}<div class="nb-people" data-people="${fd.key}"></div></div>`;
  if (fd.kind === 'date') return `<label class="nb-field">${lab}<input type="date" data-f="${fd.key}" value="${esc(v || '')}"></label>`;
  if (fd.kind === 'datetime') return `<label class="nb-field">${lab}<input type="datetime-local" data-f="${fd.key}" value="${esc(v || '')}"></label>`;
  const rows = (v || []).map((x, k) => nbRow[fd.kind](fd.key, x, n, k)).join('');
  const add = { checklist: '＋ Add an item', schedule: '＋ Add a time' }[fd.kind];
  return `<div class="nb-field nb-wide" data-group="${fd.key}" data-kind="${fd.kind}">${lab}<div class="nb-rows">${rows}</div><button type="button" class="small nb-add" data-add="${fd.key}">${add}</button></div>`;
}
function nbEditor(n, categories) {
  const tpl = nbTpl(n.template); const hasChecks = tpl.fields.some((f) => f.kind === 'checklist');
  const linksOf = (k) => n.links.filter((l) => l.kind === k);
  const linkChip = (l) => { const r = l.ref;
    const open = l.kind === 'note' ? `href="#/notebook/${r.id}"` : l.kind === 'task' ? `href="#" data-action="open-task" data-id="${r.id}"` : `href="#" data-action="open-meeting" data-id="${r.id}"`;
    const sub = l.kind === 'task' ? ` <span class="muted">${esc(r.status === 'done' ? 'done' : r.due_at ? `due ${fmtDate(r.due_at)}` : r.project_name || '')}</span>` : l.kind === 'meeting' ? ` <span class="muted">${esc(fmtDate(r.held_at))}</span>` : '';
    return `<span class="nb-chip ${l.kind === 'task' && r.status === 'done' ? 'done' : ''}"><a ${open}>${esc(r.title)}</a>${sub}<button type="button" class="icon" data-nb-unlink="${l.id}" title="Remove the link">✕</button></span>`; };
  return `<div class="card nb-ed" data-id="${n.id}">
    <div class="row nb-ed-head" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="small nb-pinbtn ${n.pinned ? 'on' : ''}" id="nb-pin" title="${n.pinned ? 'Pinned to the top of the list — click to unpin' : 'Pin it to the top of the list'}">${n.pinned ? 'Pinned' : 'Pin'}</button>
      <input type="text" id="nb-title" class="nb-title" value="${esc(n.title)}" aria-label="Title">
      <span class="spacer"></span><span class="saved-flag" id="nb-saved">✓ Saved</span>
      <button type="button" class="small" id="nb-copy" title="Copy it as text (for an email)">Copy</button>
      <button type="button" class="small" id="nb-del" title="Delete this note (the tasks made from it stay)">Delete</button></div>
    <div class="row small" style="gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0 10px">
      <span class="nb-tplname">${esc(tpl.label)}</span>
      <label class="row" style="gap:4px">Priority <select id="nb-prio-f">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === n.priority ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select></label>
      <label class="row" style="gap:4px">Category <input type="text" id="nb-cat-f" list="nb-cats" value="${esc(n.category || '')}" placeholder="e.g. Meetings" style="width:150px"></label><datalist id="nb-cats">${[...new Set([...categories, ...(NB_TPLS || []).map((t) => t.category).filter(Boolean)])].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="row nb-whowhat" style="gap:4px;align-items:center">Person <div id="nb-person-f" class="nb-person" title="Who it's about: files it under them on the Team tab (optional)"></div></div>
      <label class="row" style="gap:4px" title="The project it's about: files it under it on the Projects tab (optional). The note stays yours only.">Project <select id="nb-proj-f" style="max-width:220px"><option value="">None</option>${(state.projects || []).map((p) => `<option value="${p.id}" ${p.id === n.project_ref ? 'selected' : ''}>${esc(p.project_code ? `${p.project_code} ${p.name}` : p.name)}</option>`).join('')}${n.project_ref && !(state.projects || []).some((p) => p.id === n.project_ref) ? `<option value="${n.project_ref}" selected>${esc(n.project_name || 'A project you can no longer see')}</option>` : ''}</select></label>
      <span class="muted">Made ${esc(fmtDateTime(n.created_at))}</span></div>
    <div class="nb-form" id="nb-form">${tpl.fields.map((fd) => nbField(fd, n.answers[fd.key], n)).join('')}</div>
    </div>
    <div class="nb-panels">
      <div class="card"><h3 class="nb-h">Tasks from this note <span class="small muted">— ordinary tasks in your Tasks list, linked back here</span></h3>
        <ul class="nb-tasks">${n.tasks.map((t) => `<li class="${t.status === 'done' ? 'done' : ''}"><a href="#" data-action="open-task" data-id="${t.id}">${esc(t.title)}</a>${t.status === 'done' ? ' <span class="small muted">(done)</span>' : ''} <span class="small muted">${[t.due_at ? `due ${esc(fmtDate(t.due_at))}` : '', t.owner ? esc(t.owner) : '', t.project_name ? esc(t.project_name) : ''].filter(Boolean).join(' · ')}</span> ${t.priority !== 2 ? prioPill(t.priority) : ''}</li>`).join('') || '<li class="muted small">None yet.</li>'}</ul>
        <form class="row nb-taskform" id="nb-taskform" style="gap:6px;flex-wrap:wrap;align-items:center">
          <input type="text" name="title" placeholder="A task from this note (e.g. Send the minutes !high @tomorrow)" required>
          <input type="date" name="due_at" title="Due"><select name="priority" title="Priority">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === 2 ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select>
          <button type="submit" class="small primary">＋ Task</button></form>
        ${hasChecks ? '<div class="row" style="gap:8px;margin-top:6px;align-items:center"><button type="button" class="small" id="nb-fromcheck" title="Each open checklist item with no task yet becomes one, linked to it">Make tasks from the open checklist items</button><span class="small muted">Or one at a time with its Make task.</span></div>' : ''}</div>
      <div class="card"><h3 class="nb-h">Links <span class="small muted">— to other notes, tasks and meetings</span></h3>
        ${Object.keys(NB_KIND).map((k) => (linksOf(k).length ? `<div class="nb-linkrow"><span class="small muted">${NB_KIND[k]}</span>${linksOf(k).map(linkChip).join('')}</div>` : '')).join('') || '<p class="muted small" style="margin:0 0 6px">None yet.</p>'}
        <div class="row" style="gap:6px">${Object.keys(NB_KIND).map((k) => `<button type="button" class="small" data-nb-link="${k}">＋ ${NB_KIND[k].replace(/s$/, '')}</button>`).join('')}</div>
        ${n.backlinks.length ? `<div class="nb-linkrow" style="margin-top:8px"><span class="small muted">Linked from</span>${n.backlinks.map((b) => `<span class="nb-chip"><a href="#/notebook/${b.id}">${esc(b.title)}</a></span>`).join('')}</div>` : ''}</div>
    </div>`;
}

// the form's answers, as they stand
function nbAnswersNow(tpl) {
  const out = {};
  for (const fd of tpl.fields) {
    if (['text', 'date', 'datetime'].includes(fd.kind)) { out[fd.key] = $(`#nb-form [data-f="${fd.key}"]`)?.value ?? ''; continue; }
    if (fd.kind === 'rich') { out[fd.key] = $(`#nb-form [data-rich="${fd.key}"] .rt-area`)?.innerHTML ?? ''; continue; }
    if (fd.kind === 'people') { out[fd.key] = $(`#nb-form [data-people="${fd.key}"]`)?.dataset.value ?? ''; continue; }
    const rows = $$(`#nb-form [data-group="${fd.key}"] [data-row]`);
    if (fd.kind === 'checklist') out[fd.key] = rows.map((r) => ({ text: r.querySelector('[data-li]').value, done: r.querySelector('[data-done]').checked, task_id: Number(r.dataset.task) || null }));
    else out[fd.key] = rows.map((r) => ({ time: r.querySelector('[data-time]').value, what: r.querySelector('[data-what]').value }));
  }
  return out;
}

function nbWire(n) {
  const tpl = nbTpl(n.template);
  const flag = () => { const s = $('#nb-saved'); if (!s) return; s.classList.add('show'); clearTimeout(s._t); s._t = setTimeout(() => s.classList.remove('show'), 1500); };
  const save = async (fields, redraw = false) => { try { const r = await api.patch(`/notebook/${n.id}`, fields); Object.assign(n, r); flag(); if (redraw) renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  const saveForm = () => save({ fields: nbAnswersNow(tpl) });
  const flush = async () => { if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm(); } };
  const soon = () => { clearTimeout(nbSaveTimer); nbSaveTimer = setTimeout(() => { nbSaveTimer = null; saveForm(); }, 700); };
  $('#nb-title').onchange = (e) => save({ title: e.target.value }, true);
  $('#nb-prio-f').onchange = (e) => save({ priority: Number(e.target.value) }, true);
  $('#nb-cat-f').onchange = (e) => save({ category: e.target.value }, true);
  $('#nb-pin').onclick = () => save({ pinned: !n.pinned }, true);
  $('#nb-proj-f').onchange = (e) => save({ project_ref: e.target.value ? Number(e.target.value) : null }, true);
  ownerPicker($('#nb-person-f'), { value: n.person || '', groups: NB_PEOPLE || [], placeholder: 'Who it\'s about…', bookTitle: 'Who is this note about?', single: true, onChange: (v) => save({ person: v || null }, true) });
  $('#nb-del').onclick = async () => { if (!confirm(`Delete “${n.title}”? The tasks made from it stay in your Tasks list.`)) return; try { await api.del(`/notebook/${n.id}`); toast('Note deleted'); location.hash = '#/notebook'; } catch (err) { toast(err.message, 'error'); } };
  $('#nb-copy').onclick = async () => { await flush(); try { await navigator.clipboard.writeText(`${n.title}\n\n${n.body || ''}`); toast('Copied as text'); } catch { toast('Couldn\'t copy here', 'error'); } };
  // the form: saved as you type; rows added, removed, ticked
  const form = $('#nb-form');
  for (const fd of tpl.fields) {
    if (fd.kind === 'rich') richEditor($(`#nb-form [data-rich="${fd.key}"]`), n.answers[fd.key] || '', () => soon());
    if (fd.kind === 'people') { const el = $(`#nb-form [data-people="${fd.key}"]`); el.dataset.value = n.answers[fd.key] || '';
      ownerPicker(el, { value: el.dataset.value, groups: NB_PEOPLE || [], placeholder: fd.placeholder || 'Add someone…', bookTitle: fd.single ? 'Choose who' : `Choose: ${fd.label.toLowerCase()}`, wholeDepartments: !fd.single, single: !!fd.single,
        onChange: (v) => { el.dataset.value = v || ''; soon(); } }); }
  }
  form.addEventListener('input', soon); form.addEventListener('change', (e) => { if (e.target.matches('[data-done]')) e.target.closest('[data-row]').classList.toggle('done', e.target.checked); soon(); });
  const addRow = (key, after = null) => { const fd = tpl.fields.find((f) => f.key === key); const box = $(`#nb-form [data-group="${key}"] .nb-rows`);
    const html = fd.kind === 'checklist' ? nbRow.checklist(key, { text: '', done: false, task_id: null }, n, box.children.length) : nbRow.schedule(key, { time: '', what: '' });
    if (after) after.insertAdjacentHTML('afterend', html); else box.insertAdjacentHTML('beforeend', html);
    const row = after ? after.nextElementSibling : box.lastElementChild; (row.querySelector('[data-li], [data-time]')).focus(); };
  form.addEventListener('click', async (e) => {
    const add = e.target.closest('[data-add]'); if (add) { addRow(add.dataset.add); soon(); return; }
    const rm = e.target.closest('[data-rm]'); if (rm) { const row = rm.closest('[data-row]'); if (row.dataset.task && !confirm('Remove this item? The task made from it stays in your Tasks list.')) return; row.remove(); soon(); return; }
    const mk = e.target.closest('[data-mktask]'); if (mk) { const [field] = mk.dataset.mktask.split(':'); const row = mk.closest('[data-row]'); const index = [...row.parentElement.children].indexOf(row);
      if (!row.querySelector('[data-li]').value.trim()) { toast('Write the item first', 'error'); return; }
      clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm();
      try { const r = await api.post(`/notebook/${n.id}/tasks`, { item: { field, index } }); toast(`Task made: ${r.made[0].title} — it's in your Tasks list`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }
  });
  // Enter in a list or checklist line: a new line after it
  form.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || !e.target.matches('[data-li], [data-what]')) return; e.preventDefault(); addRow(e.target.closest('[data-group]').dataset.group, e.target.closest('[data-row]')); soon(); });
  $('#nb-taskform').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target); await flush();
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { title: fd.get('title'), due_at: fd.get('due_at') || null, priority: Number(fd.get('priority')) }); toast(`Task made: ${r.made[0].title} — it's in your Tasks list`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  const fc = $('#nb-fromcheck'); if (fc) fc.onclick = async () => { clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm();
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { from_checklist: true }); toast(`${r.made.length} task${r.made.length === 1 ? '' : 's'} made from the checklist`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  $$('[data-nb-unlink]').forEach((b) => { b.onclick = async () => { try { await api.del(`/notebook/${n.id}/links/${b.dataset.nbUnlink}`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }; });
  $$('[data-nb-link]').forEach((b) => { b.onclick = () => nbLinkDialog(n, b.dataset.nbLink); });
  nbFlushNow = flush;
}

// ＋ New note: a template (its form), made at once and opened
// Export: pick one or more notes, PDF or Word — in SITHUB's export style, each note on its own page (src/nbexport.js)
function nbExportDialog(notes, ticked = []) {
  if (!notes.length) { toast('No notes to export yet', 'error'); return; }
  const on = new Set(ticked); let fmt = store.get('nbExportFmt', 'pdf');
  openModal(`<div class="modal-head"><h2 style="margin:0">Export notes</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="seg" role="group" aria-label="Format"><button type="button" data-nbx-fmt="pdf">PDF</button><button type="button" data-nbx-fmt="docx">Word</button></span>
      <input type="search" id="nbx-q" placeholder="Find a note…" style="flex:1;min-width:160px">
      <button type="button" class="small link" id="nbx-all">Select all shown</button><button type="button" class="small link" id="nbx-none">None</button></div>
    <div class="nb-pick nbx-list" id="nbx-list"></div>
    <div class="row" style="gap:8px;align-items:center;margin-top:10px"><span class="small muted" id="nbx-n"></span><span class="spacer"></span>
      <button type="button" data-action="close-modal">Cancel</button><button type="button" class="primary" id="nbx-go">Export</button></div>
    <p class="small muted" style="margin:6px 0 0">Each note starts on its own page, in the order of the list, with the tasks made from it and its links. Parts left empty are left out.</p>`);
  const shown = () => { const q = $('#nbx-q').value.trim().toLowerCase(); return notes.filter((x) => !q || `${x.title} ${x.snippet} ${x.category || ''}`.toLowerCase().includes(q)); };
  const draw = () => {
    $$('[data-nbx-fmt]').forEach((b) => b.classList.toggle('on', b.dataset.nbxFmt === fmt));
    $('#nbx-list').innerHTML = shown().map((x) => `<label class="nb-pick-row nbx-row"><input type="checkbox" data-nbx="${x.id}" ${on.has(x.id) ? 'checked' : ''}>
      <span><b>${esc(x.title)}</b><span class="small muted">${esc([nbTpl(x.template)?.label, x.category, fmtDateTime(x.updated_at)].filter(Boolean).join(' · '))}</span></span></label>`).join('') || '<div class="empty small">No note matches.</div>';
    $('#nbx-n').textContent = on.size ? `${on.size} note${on.size === 1 ? '' : 's'} picked` : 'Pick the notes to export';
    $('#nbx-go').disabled = !on.size; $('#nbx-go').textContent = `Export ${fmt === 'docx' ? 'Word' : 'PDF'}`;
  };
  $('#nbx-list').addEventListener('change', (e) => { const c = e.target.closest('[data-nbx]'); if (!c) return; const id = Number(c.dataset.nbx); if (c.checked) on.add(id); else on.delete(id); draw(); });
  $$('[data-nbx-fmt]').forEach((b) => { b.onclick = () => { fmt = b.dataset.nbxFmt; store.set('nbExportFmt', fmt); draw(); }; });
  $('#nbx-q').oninput = draw;
  $('#nbx-all').onclick = () => { shown().forEach((x) => on.add(x.id)); draw(); };
  $('#nbx-none').onclick = () => { on.clear(); draw(); };
  $('#nbx-go').onclick = async () => {
    if (nbFlushNow && nbSaveTimer) await nbFlushNow(); // (what's being typed in the open note: saved first)
    const ids = notes.filter((x) => on.has(x.id)).map((x) => x.id); // the list's order
    const link = document.createElement('a'); link.href = `api/notebook/export?ids=${ids.join(',')}&format=${fmt}`; link.download = '';
    document.body.append(link); link.click(); link.remove();
    closeModal(); toast(`Exporting ${ids.length} note${ids.length === 1 ? '' : 's'} as ${fmt === 'docx' ? 'Word' : 'PDF'}…`);
  };
  draw(); $('#nbx-q').focus();
}

async function nbNewDialog(given = {}) {
  const T = await nbTemplates();
  openModal(`<div class="modal-head"><h2 style="margin:0">New note</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">${given.person ? `About ${esc(given.person)}. ` : ''}Pick a template: a form with a box for each part. Blank is one box to write in.</p>
    <div class="nb-tpls">${T.map((t) => `<button type="button" class="nb-tpl" data-nb-tpl="${t.key}"><b>${esc(t.label)}</b><span class="small muted">${esc(t.what)}</span></button>`).join('')}</div>`, { wide: true });
  $$('[data-nb-tpl]').forEach((b) => { b.onclick = async () => { const t = T.find((x) => x.key === b.dataset.nbTpl);
    try { const r = await api.post('/notebook', { template: t.key, category: t.category || null, ...given }); closeModal(); location.hash = `#/notebook/${r.id}`; }
    catch (err) { toast(err.message, 'error'); } }; });
}

// ＋ a link: search your notes, your open tasks or the meetings around now, click one
async function nbLinkDialog(n, kind) {
  const label = NB_KIND[kind]; const linked = new Set(n.links.filter((l) => l.kind === kind).map((l) => l.ref.id));
  let items = [];
  try {
    if (kind === 'note') items = (await api.get('/notebook')).notes.filter((x) => x.id !== n.id).map((x) => ({ id: x.id, title: x.title, sub: x.category || '' }));
    else if (kind === 'task') items = (await api.get('/tasks?open=1')).map((t) => ({ id: t.id, title: t.title, sub: [t.project_name, t.owner, t.due_at ? `due ${fmtDate(t.due_at)}` : ''].filter(Boolean).join(' · ') }));
    else { const from = new Date(Date.now() - 120 * 86400000).toISOString(); const to = new Date(Date.now() + 120 * 86400000).toISOString();
      items = (await api.get(`/meetings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).sort((a, b) => String(b.held_at).localeCompare(String(a.held_at))).map((m) => ({ id: m.id, title: m.title, sub: fmtDateTime(m.held_at) })); }
  } catch (err) { toast(err.message, 'error'); return; }
  openModal(`<div class="modal-head"><h2 style="margin:0">Link a ${label.toLowerCase().replace(/s$/, '')}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <input type="search" id="nb-lq" placeholder="Search…" style="width:100%;margin-bottom:8px">
    <div class="nb-pick" id="nb-pick"></div>${kind === 'meeting' ? '<p class="small muted">Meetings from four months back to four months ahead.</p>' : kind === 'task' ? '<p class="small muted">Your open tasks (and those you can see).</p>' : ''}`);
  const draw = () => { const q = $('#nb-lq').value.toLowerCase();
    $('#nb-pick').innerHTML = items.filter((x) => !q || `${x.title} ${x.sub}`.toLowerCase().includes(q)).slice(0, 80).map((x) => `<button type="button" class="nb-pick-row" data-nb-pick="${x.id}" ${linked.has(x.id) ? 'disabled' : ''}><b>${esc(x.title)}</b><span class="small muted">${esc(x.sub)}${linked.has(x.id) ? ' · linked already' : ''}</span></button>`).join('') || '<div class="empty small">Nothing found.</div>';
    $$('[data-nb-pick]').forEach((b) => { b.onclick = async () => { try { await api.post(`/notebook/${n.id}/links`, { kind, ref_id: Number(b.dataset.nbPick) }); closeModal(); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }; }); };
  $('#nb-lq').oninput = draw; draw(); $('#nb-lq').focus();
}

// 📓 from a task or a meeting: pick one of your notes to link it to, or start a new note already linked to it
async function nbPickNote({ heading, kind, refId, exclude = [], newNote, back }) {
  let notes = []; try { notes = (await api.get('/notebook')).notes; } catch (err) { toast(err.message, 'error'); return; }
  const skip = new Set(exclude.map(Number));
  openModal(`<div class="modal-head"><h2 style="margin:0">${esc(heading)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:6px;margin-bottom:8px"><input type="search" id="nb-pq" placeholder="Search your notes…" style="flex:1"><button type="button" class="small primary" id="nb-pnew" title="${esc(`A new note, “${newNote.title}”, linked to it`)}">＋ New note</button></div>
    <div class="nb-pick" id="nb-pl"></div>
    <div class="row" style="margin-top:8px"><span class="small muted">Only you see your notes.</span><span class="spacer"></span>${back ? '<button type="button" id="nb-pback">↑ Back</button>' : ''}</div>`);
  const link = async (id) => { await api.post(`/notebook/${id}/links`, { kind, ref_id: refId }); };
  const draw = () => { const q = $('#nb-pq').value.toLowerCase();
    $('#nb-pl').innerHTML = notes.filter((x) => !q || `${x.title} ${x.snippet} ${x.category || ''}`.toLowerCase().includes(q)).slice(0, 80)
      .map((x) => `<button type="button" class="nb-pick-row" data-nb-pickn="${x.id}" ${skip.has(x.id) ? 'disabled' : ''}><b>${esc(x.title)}</b><span class="small muted">${esc([x.category, fmtDateTime(x.updated_at)].filter(Boolean).join(' · '))}${skip.has(x.id) ? ' · linked already' : ''}</span></button>`).join('')
      || `<div class="empty small">${notes.length ? 'No note matches.' : 'No notes yet — ＋ New note.'}</div>`;
    $$('[data-nb-pickn]').forEach((b) => { b.onclick = async () => { try { await link(Number(b.dataset.nbPickn)); toast('Linked to the note'); if (back) back(); else closeModal(); } catch (err) { toast(err.message, 'error'); } }; }); };
  $('#nb-pq').oninput = draw; draw(); $('#nb-pq').focus();
  $('#nb-pnew').onclick = async () => { try { const r = await api.post('/notebook', newNote); await link(r.id); closeModal(); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } };
  if (back) $('#nb-pback').onclick = back;
}
const nbJson = (s) => { try { return JSON.parse(s || '[]'); } catch { return []; } };
document.addEventListener('click', (e) => {
  // a task's 📓 (its pop-out): link it to a note, or start one about it
  const tb = e.target.closest('[data-nb-task]');
  if (tb) { e.preventDefault(); const id = Number(tb.dataset.nbTask); const title = tb.dataset.title || 'the task';
    nbPickNote({ heading: 'Link this task to a note', kind: 'task', refId: id, exclude: nbJson(tb.dataset.linked), back: () => taskModal(id),
      newNote: { title: `Notes — ${title}`.slice(0, 200), template: 'blank', fields: { notes: `About the task “${title}”.\n\n` } } }); return; }
  // a meeting's 📓 In your Notebook: a new meeting note (the template, filled in), or link one
  const mb = e.target.closest('[data-nb-meeting]');
  if (mb) { e.preventDefault(); const id = Number(mb.dataset.id); const title = mb.dataset.title || 'Meeting';
    const when = mb.dataset.when ? new Date(mb.dataset.when) : new Date(); const day = when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    // (its notes and actions are filled in from the meeting by the server)
    const newNote = { title: `${title} — ${day}`.slice(0, 200), template: 'meeting', category: 'Meetings', fields: { when: nbLocalDT(when), attendees: mb.dataset.who || '' }, from_meeting: id };
    if (mb.dataset.nbMeeting === 'new') { (async () => { try { const r = await api.post('/notebook', newNote); await api.post(`/notebook/${r.id}/links`, { kind: 'meeting', ref_id: id }); closeModal(); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } })(); return; }
    nbPickNote({ heading: `Link a note to “${title}”`, kind: 'meeting', refId: id, exclude: nbJson(mb.dataset.linked), back: () => meetingEditor(id), newNote }); }
});

// a note opened from somewhere else (a task's "from note" link): the pop-up closed first
document.addEventListener('click', (e) => { const a = e.target.closest('[data-nb-open]'); if (!a) return; e.preventDefault(); try { closeModal(); } catch { /* none open */ } location.hash = `#/notebook/${a.dataset.nbOpen}`; });

// ---- 👤 A person's overview (Team) --------------------------------------------------------------------------------
// What SITHUB knows of them (department and role from the contacts, their manager and people from the org chart, their
// open work) and what you keep about them: objectives, to-dos with them, start date, next review, notes. Saved as you
// type; only you see it, as your notes.
const NB_OBJ = { not_started: 'Not started', on_track: 'On track', at_risk: 'At risk', done: 'Done' };
function nbPersonView(p) {
  const s = p.sithub; const pr = p.profile || { fields: {} }; const fl = pr.fields || {};
  const facts = [s.department && `Department: ${s.department}`, s.role && `Role: ${s.role}`, s.manager && `Reports to ${s.manager}`, s.reports.length && (s.reports.length === 1 ? '1 person reports to them' : `${s.reports.length} people report to them`)].filter(Boolean);
  const obj = (o, i) => `<div class="nb-obj ${o.status}" data-i="${i}"><input type="text" class="nb-obj-text" value="${esc(o.text)}" placeholder="What they're to achieve"><input type="date" class="nb-obj-due" value="${esc(o.due || '')}" title="By when">
    <select class="nb-obj-st" title="How it's going">${Object.entries(NB_OBJ).map(([k, l]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button type="button" class="icon" data-nbp-del="objectives" data-i="${i}" title="Remove">✕</button></div>`;
  const todo = (t, i) => `<div class="nb-todo ${t.done ? 'done' : ''}" data-i="${i}"><input type="checkbox" class="nb-todo-done" ${t.done ? 'checked' : ''} ${t.task_id && t.task_status === 'done' ? 'disabled title="Its task is done"' : ''}><input type="text" class="nb-todo-text" value="${esc(t.text)}" placeholder="Something to do with them">
    ${t.task_id ? `<a href="#" class="small" data-action="open-task" data-id="${t.task_id}" title="The task made from it, in your Tasks list">Task${t.task_status === 'done' ? ' (done)' : ''}</a>` : `<button type="button" class="small" data-nbp-task="${i}" title="Make it a task in your Tasks list (ticked here when it's done)">Make task</button>`}<button type="button" class="icon" data-nbp-del="todos" data-i="${i}" title="Remove">✕</button></div>`;
  return `<div class="card nb-person">
    <div class="row" style="align-items:center;gap:10px">${personDot(p.person)}<div style="min-width:0"><h2 style="margin:0">${esc(p.person)}</h2><div class="small muted">${facts.map(esc).join(' · ') || 'Not in SITHUB\'s contacts or org chart: what you write here is all there is.'}</div></div>
      <span class="spacer"></span>${s.reports_to_me ? '<span class="nb-tag">Your team</span>' : ''}<span class="saved-flag" id="nb-saved">✓ Saved</span></div>
    <div class="nb-pfacts small">${s.open_tasks ? `<span><b>${s.open_tasks}</b> open task${s.open_tasks === 1 ? '' : 's'}${s.overdue_tasks ? ` · <b class="bad">${s.overdue_tasks} overdue</b>` : ''}</span>` : '<span class="muted">No open tasks</span>'}${s.account ? '<span>Has a SITHUB account</span>' : ''}${s.reports.length ? `<span>Their people: ${s.reports.map((r) => `<a href="#/notebook/person/${encodeURIComponent(r)}">${esc(r)}</a>`).join(', ')}</span>` : ''}</div>
    <div class="nb-pgrid">
      <label>Department<input type="text" id="nbp-dept" value="${esc(pr.department || '')}" placeholder="${esc(s.department || 'Department')}" title="${s.department ? 'Blank: SITHUB\'s, from the contacts' : ''}"></label>
      <label>Role<input type="text" id="nbp-role" value="${esc(pr.role || '')}" placeholder="${esc(s.role || 'Role')}" title="${s.role ? 'Blank: SITHUB\'s, from the contacts' : ''}"></label>
      <label>Started<input type="date" id="nbp-start" value="${esc(fl.start_date || '')}"></label>
      <label>Next review<input type="date" id="nbp-review" value="${esc(fl.review_date || '')}"></label>
    </div></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">Objectives</h3><span class="spacer"></span><button type="button" class="small" id="nbp-add-obj">+ Objective</button></div>
    <div id="nbp-objs">${(fl.objectives || []).map(obj).join('') || '<div class="small muted">None yet.</div>'}</div></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">To-dos with them</h3><span class="spacer"></span><button type="button" class="small" id="nbp-add-todo">+ To-do</button></div>
    <div id="nbp-todos">${(fl.todos || []).map(todo).join('') || '<div class="small muted">None yet: things to raise, follow up or do for them.</div>'}</div></div>
  <div class="card"><h3 style="margin:0 0 6px">About them</h3><textarea id="nbp-about" rows="5" placeholder="Strengths, development, what was agreed, anything to remember…">${esc(fl.about || '')}</textarea></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">Notes about them</h3><span class="spacer"></span><button type="button" class="small" id="nbp-note">＋ New note about them</button></div>
    ${p.notes.length ? `<ul class="mini">${p.notes.map((n) => `<li><a href="#/notebook/${n.id}"><b>${esc(n.title)}</b></a> <span class="small muted">${[n.category, fmtDateTime(n.updated_at)].filter(Boolean).map(esc).join(' · ')}</span></li>`).join('')}</ul>` : '<div class="small muted">None yet: a 1:1 or meeting note with them as its person shows here.</div>'}</div>
  ${p.profile ? '<div class="row"><span class="spacer"></span><button type="button" class="small danger" id="nbp-remove" title="Stop keeping this overview (their notes stay)">Remove this overview</button></div>' : ''}`;
}
function nbPersonWire(p) {
  const fl = { objectives: [], todos: [], ...(p.profile?.fields || {}) };
  const flag = () => { const s = $('#nb-saved'); if (!s) return; s.classList.add('show'); clearTimeout(s._t); s._t = setTimeout(() => s.classList.remove('show'), 1500); };
  const read = () => {
    fl.objectives = $$('.nb-obj').map((r) => ({ text: $('.nb-obj-text', r).value, due: $('.nb-obj-due', r).value || null, status: $('.nb-obj-st', r).value }));
    fl.todos = $$('.nb-todo').map((r, i) => ({ text: $('.nb-todo-text', r).value, done: $('.nb-todo-done', r).checked, task_id: fl.todos[i]?.task_id || null }));
    fl.start_date = $('#nbp-start').value || null; fl.review_date = $('#nbp-review').value || null; fl.about = $('#nbp-about').value;
    return { department: $('#nbp-dept').value, role: $('#nbp-role').value, fields: fl };
  };
  // (reread: the form read first; not when a row was just added or removed in fl)
  const save = async (redraw = false, reread = true) => { clearTimeout(nbSaveTimer); nbSaveTimer = null; nbFlushNow = null;
    const body = reread ? read() : { department: $('#nbp-dept').value, role: $('#nbp-role').value, fields: fl };
    try { const r = await api.put(`/notebook/person/${encodeURIComponent(p.person)}`, body); p.profile = r.profile; flag(); if (redraw) renderNotebook('person', encodeURIComponent(p.person)); } catch (err) { toast(err.message, 'error'); } };
  const later = () => { clearTimeout(nbSaveTimer); nbFlushNow = () => save(); nbSaveTimer = setTimeout(() => save(), 600); };
  const main = $('.nb-main');
  main.addEventListener('input', (e) => { if (e.target.matches('input:not([type=checkbox]):not([type=date]), textarea')) later(); });
  main.addEventListener('change', (e) => { if (e.target.matches('select, [type=checkbox], [type=date]')) { if (e.target.matches('.nb-obj-st')) e.target.closest('.nb-obj').className = `nb-obj ${e.target.value}`; if (e.target.matches('.nb-todo-done')) e.target.closest('.nb-todo').classList.toggle('done', e.target.checked); save(); } });
  const add = (k, item) => { read(); fl[k].push(item); save(true, false); };
  $('#nbp-add-obj').onclick = () => add('objectives', { text: '', due: null, status: 'not_started' });
  $('#nbp-add-todo').onclick = () => add('todos', { text: '', done: false, task_id: null });
  $$('[data-nbp-del]').forEach((b) => { b.onclick = () => { read(); fl[b.dataset.nbpDel].splice(Number(b.dataset.i), 1); save(true, false); }; });
  $$('[data-nbp-task]').forEach((b) => { b.onclick = async () => { read(); const t = fl.todos[Number(b.dataset.nbpTask)]; if (!t?.text.trim()) { toast('Write the to-do first', 'error'); return; }
    try { const r = await api.post('/tasks', { title: `${t.text.trim()} (with ${p.person})`, owner: (typeof ACCT !== 'undefined' && ACCT.account?.person) || me.name || null }); t.task_id = r.id; toast('Task made — it\'s in your Tasks list'); save(true, false); } catch (err) { toast(err.message, 'error'); } }; });
  $('#nbp-note').onclick = () => nbNewDialog({ person: p.person });
  const rm = $('#nbp-remove'); if (rm) rm.onclick = async () => { if (!confirm(`Stop keeping ${p.person}'s overview? Their objectives, to-dos and what you wrote about them go; their notes stay.`)) return;
    try { await api.del(`/notebook/person/${encodeURIComponent(p.person)}`); renderNotebook('person', encodeURIComponent(p.person)); } catch (err) { toast(err.message, 'error'); } };
  // newly added row: focus its text
  const last = (sel) => { const r = $$(sel).pop(); const i = r && $('input:not([type=checkbox])', r); if (i && !i.value) i.focus(); };
  last('.nb-obj'); last('.nb-todo');
}
