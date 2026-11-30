'use strict';
// 📓 Notebook (the basic pack): your own notes — blank or from a template (meeting notes, a day planner, a to-do list…) —
// with a priority, a category and a pin; written in Markdown (☐ lines, [[links to other notes]]); linked to other
// notes, tasks and meetings; and tasks made straight from a note, which are ordinary tasks in the Tasks list, linked
// back to it. Only you see your notes (src/api.js, db.js's views). Saved as you type.

// the templates: a title and a body; {date}, {day}, {week} filled in when the note is made
const NB_TEMPLATES = [
  { key: 'blank', icon: '📄', label: 'Blank', what: 'An empty page', title: 'New note', body: '' },
  { key: 'meeting', icon: '🗓', label: 'Meeting notes', what: 'Attendees, agenda, notes, decisions and actions', category: 'Meetings', title: 'Meeting notes — {date}',
    body: '**Date:** {date}\n**Attendees:** \n**Purpose:** \n\n## Agenda\n1. \n\n## Notes\n- \n\n## Decisions\n- \n\n## Actions\n- [ ] \n' },
  { key: 'day', icon: '☀️', label: 'Day planner', what: 'Your top three, the day hour by hour, and the rest', category: 'Planning', title: 'Day plan — {day}',
    body: '## Top 3 today\n- [ ] \n- [ ] \n- [ ] \n\n## Schedule\n| Time | What |\n|---|---|\n| 08:00 | |\n| 10:00 | |\n| 12:00 | |\n| 14:00 | |\n| 16:00 | |\n\n## Also to do\n- [ ] \n\n## Notes\n- \n' },
  { key: 'todo', icon: '✅', label: 'To-do list', what: 'Must, should and could do, and what you\'re waiting on', category: 'To-do', title: 'To-do — {date}',
    body: '## Must do\n- [ ] \n\n## Should do\n- [ ] \n\n## Could do\n- [ ] \n\n## Waiting on\n- \n' },
  { key: 'week', icon: '📅', label: 'Week plan', what: 'Goals for the week, day by day, and how it went', category: 'Planning', title: 'Week {week} plan',
    body: '## Goals this week\n- [ ] \n- [ ] \n\n## Monday\n- \n\n## Tuesday\n- \n\n## Wednesday\n- \n\n## Thursday\n- \n\n## Friday\n- \n\n## How it went\n- \n' },
  { key: 'oneone', icon: '🤝', label: '1:1', what: 'Their topics, yours, feedback and actions', category: 'Meetings', title: '1:1 — {date}',
    body: '**With:** \n\n## Their topics\n- \n\n## My topics\n- \n\n## Feedback\n- \n\n## Actions\n- [ ] \n' },
  { key: 'ideas', icon: '💡', label: 'Brainstorm', what: 'A question, ideas, the best few and next steps', category: 'Ideas', title: 'Ideas — ',
    body: '## The question\n\n\n## Ideas\n- \n\n## The best three\n1. \n2. \n3. \n\n## Next steps\n- [ ] \n' },
  { key: 'decision', icon: '⚖️', label: 'Decision', what: 'What was decided, why, the options and follow-up', category: 'Decisions', title: 'Decision — ',
    body: '## Decision\n\n\n## Context\n\n\n## Options\n1. \n2. \n\n## Why this one\n\n\n## Follow-up\n- [ ] \n' },
];
const nbFill = (s) => { const d = new Date(); const wk = (() => { const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); return Math.ceil(((t - new Date(Date.UTC(t.getUTCFullYear(), 0, 1))) / 86400000 + 1) / 7); })();
  return s.replace(/\{date\}/g, d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })).replace(/\{day\}/g, d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })).replace(/\{week\}/g, String(wk)); };
const NB_KIND = { note: ['📓', 'Notes'], task: ['✅', 'Tasks'], meeting: ['🗓', 'Meetings'] };
let nbSaveTimer = null; let nbSearchTimer = null;

async function renderNotebook(id) {
  const f = store.get('nbFilter', { q: '', cat: '', prio: '' });
  const [list, note] = await Promise.all([api.get('/notebook'), id ? api.get(`/notebook/${id}`).catch(() => null) : null]);
  const shown = list.notes.filter((n) => (!f.cat || n.category === f.cat) && (!f.prio || String(n.priority) === f.prio)
    && (!f.q || `${n.title} ${n.snippet} ${n.category || ''}`.toLowerCase().includes(f.q.toLowerCase())));
  const item = (n) => `<a class="nb-item ${note && note.id === n.id ? 'on' : ''}" href="#/notebook/${n.id}">
      <div class="nb-item-top">${n.pinned ? '<span class="nb-pin" title="Pinned">📌</span>' : ''}<b>${esc(n.title)}</b><span class="spacer"></span>${n.priority !== 2 ? prioPill(n.priority) : ''}</div>
      <div class="nb-item-sub small muted">${n.category ? `<span class="nb-cat">${esc(n.category)}</span>` : ''}<span>${esc(fmtDateTime(n.updated_at))}</span>${n.tasks_total ? `<span title="Tasks made from it: open / all">✅ ${n.tasks_open}/${n.tasks_total}</span>` : ''}${n.links ? `<span title="Links">🔗 ${n.links}</span>` : ''}</div>
      ${n.snippet ? `<div class="nb-item-snip small">${esc(n.snippet)}</div>` : ''}</a>`;
  main().innerHTML = `<div class="nb">
    <aside class="nb-side card">
      <div class="row" style="gap:6px;align-items:center"><h2 style="margin:0">📓 Notebook</h2><span class="spacer"></span><button type="button" class="primary small" id="nb-new">＋ New note</button></div>
      <input type="search" id="nb-q" placeholder="Search your notes…" value="${esc(f.q)}" style="width:100%;margin:8px 0 6px">
      <div class="row" style="gap:6px"><select id="nb-cat" title="Category"><option value="">All categories</option>${list.categories.map((c) => `<option ${c === f.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select id="nb-prio" title="Priority"><option value="">Any priority</option>${[4, 3, 2, 1].map((p) => `<option value="${p}" ${String(p) === f.prio ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select></div>
      <div class="nb-list">${shown.map(item).join('') || `<div class="empty small">${list.notes.length ? 'No note matches.' : 'No notes yet — ＋ New note, blank or from a template.'}</div>`}</div>
      <p class="small muted" style="margin:6px 0 0">Only you see your notes.</p>
    </aside>
    <section class="nb-main">${note ? nbEditor(note, list.categories) : `<div class="card empty">${id ? 'That note isn\'t there (or isn\'t yours).' : 'Pick a note, or make one: ＋ New note.'}</div>`}</section></div>`;
  const setF = (k, v) => { store.set('nbFilter', { ...f, [k]: v }); renderNotebook(id); };
  $('#nb-q').oninput = (e) => { clearTimeout(nbSearchTimer); const v = e.target.value; nbSearchTimer = setTimeout(() => { if ($('#nb-q')?.value === v) { store.set('nbFilter', { ...store.get('nbFilter', f), q: v }); renderNotebook(id).then(() => { const q = $('#nb-q'); q.focus(); q.setSelectionRange(v.length, v.length); }); } }, 250); };
  $('#nb-cat').onchange = (e) => setF('cat', e.target.value); $('#nb-prio').onchange = (e) => setF('prio', e.target.value);
  $('#nb-new').onclick = nbNewDialog;
  if (note) nbWire(note);
}

function nbEditor(n, categories) {
  const view = store.get('nbView', 'write') === 'read' ? 'read' : 'write';
  const tpl = NB_TEMPLATES.find((t) => t.key === n.template);
  const linksOf = (k) => n.links.filter((l) => l.kind === k);
  const linkChip = (l) => { const r = l.ref; const [ic] = NB_KIND[l.kind];
    const open = l.kind === 'note' ? `href="#/notebook/${r.id}"` : l.kind === 'task' ? `href="#" data-action="open-task" data-id="${r.id}"` : `href="#" data-action="open-meeting" data-id="${r.id}"`;
    const sub = l.kind === 'task' ? ` <span class="muted">${esc(r.status === 'done' ? 'done' : r.due_at ? `due ${fmtDate(r.due_at)}` : r.project_name || '')}</span>` : l.kind === 'meeting' ? ` <span class="muted">${esc(fmtDate(r.held_at))}</span>` : '';
    return `<span class="nb-chip ${l.kind === 'task' && r.status === 'done' ? 'done' : ''}"><a ${open}>${ic} ${esc(r.title)}</a>${sub}<button type="button" class="icon" data-nb-unlink="${l.id}" title="Remove the link">✕</button></span>`; };
  return `<div class="card nb-ed" data-id="${n.id}">
    <div class="row nb-ed-head" style="gap:8px;align-items:center;flex-wrap:wrap">
      <button type="button" class="icon nb-pinbtn ${n.pinned ? 'on' : ''}" id="nb-pin" title="${n.pinned ? 'Pinned to the top — click to unpin' : 'Pin it to the top of the list'}">${n.pinned ? '📌' : '📍'}</button>
      <input type="text" id="nb-title" class="nb-title" value="${esc(n.title)}" aria-label="Title">
      <span class="spacer"></span><span class="saved-flag" id="nb-saved">✓ Saved</span>
      <button type="button" class="icon" id="nb-del" title="Delete this note (the tasks made from it stay)">🗑</button></div>
    <div class="row small" style="gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0">
      <label class="row" style="gap:4px">Priority <select id="nb-prio-f">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === n.priority ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select></label>
      <label class="row" style="gap:4px">Category <input type="text" id="nb-cat-f" list="nb-cats" value="${esc(n.category || '')}" placeholder="e.g. Meetings" style="width:150px"></label><datalist id="nb-cats">${[...new Set([...categories, ...NB_TEMPLATES.map((t) => t.category).filter(Boolean)])].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      ${tpl && tpl.key !== 'blank' ? `<span class="muted">${tpl.icon} ${esc(tpl.label)}</span>` : ''}
      <span class="muted">Made ${esc(fmtDateTime(n.created_at))}</span>
      <span class="spacer"></span>
      <span class="seg" role="group" aria-label="Write or read"><button type="button" data-nb-view="write" class="${view === 'write' ? 'on' : ''}">✏️ Write</button><button type="button" data-nb-view="read" class="${view === 'read' ? 'on' : ''}">👁 Read</button></span></div>
    ${view === 'write' ? `<div class="nb-tools row small" style="gap:4px;flex-wrap:wrap">
        <button type="button" class="small" data-nb-ins="- [ ] " title="A ☐ line: make it a task later">☐ To-do</button><button type="button" class="small" data-nb-ins="## " title="A heading">H Heading</button>
        <button type="button" class="small" data-nb-wrap="**" title="Bold">𝐁</button><button type="button" class="small" data-nb-wrap="*" title="Italic">𝐼</button>
        <button type="button" class="small" data-nb-ins="- " title="A bullet">• List</button><button type="button" class="small" data-nb-wrap="[[|]]" title="A link to another note, by its title">[[ ]] Note link</button>
        <span class="muted" style="margin-left:6px">Markdown: ☐ <code>- [ ] </code>, headings <code>## </code>, <code>**bold**</code>, <code>[[Another note]]</code></span></div>
      <textarea id="nb-body" class="nb-body" spellcheck="true" placeholder="Write here…">${esc(n.body)}</textarea>`
    : `<div class="nb-read md">${n.html || '<p class="muted">Nothing written yet — ✏️ Write.</p>'}</div>`}
    </div>
    <div class="nb-panels">
      <div class="card"><h3 class="nb-h">✅ Tasks from this note <span class="small muted">— ordinary tasks in your Tasks list, linked back here</span></h3>
        <ul class="nb-tasks">${n.tasks.map((t) => `<li class="${t.status === 'done' ? 'done' : ''}"><a href="#" data-action="open-task" data-id="${t.id}">${t.status === 'done' ? '✔' : '☐'} ${esc(t.title)}</a> <span class="small muted">${[t.due_at ? `due ${esc(fmtDate(t.due_at))}` : '', t.owner ? esc(t.owner) : '', t.project_name ? `🗂 ${esc(t.project_name)}` : ''].filter(Boolean).join(' · ')}</span> ${t.priority !== 2 ? prioPill(t.priority) : ''}</li>`).join('') || '<li class="muted small">None yet.</li>'}</ul>
        <form class="row nb-taskform" id="nb-taskform" style="gap:6px;flex-wrap:wrap;align-items:center">
          <input type="text" name="title" placeholder="A task from this note (e.g. Send the minutes !high @tomorrow)" required style="flex:1;min-width:220px">
          <input type="date" name="due_at" title="Due"><select name="priority" title="Priority">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === 2 ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select>
          <button type="submit" class="small primary">＋ Task</button></form>
        <div class="row" style="gap:8px;margin-top:6px;align-items:center"><button type="button" class="small" id="nb-fromcheck" title="Each ☐ line not made into a task yet becomes one (marked [→ task] in the note)">☐ → ✅ Make tasks from the ☐ lines</button><span class="small muted">They keep the priority and date written on the line (!high, @tomorrow, @fri, @2026-03-12…).</span></div></div>
      <div class="card"><h3 class="nb-h">🔗 Links <span class="small muted">— to other notes, tasks and meetings</span></h3>
        ${Object.keys(NB_KIND).map((k) => (linksOf(k).length ? `<div class="nb-linkrow"><span class="small muted">${NB_KIND[k][1]}</span>${linksOf(k).map(linkChip).join('')}</div>` : '')).join('') || '<p class="muted small" style="margin:0 0 6px">None yet.</p>'}
        <div class="row" style="gap:6px">${Object.keys(NB_KIND).map((k) => `<button type="button" class="small" data-nb-link="${k}">＋ ${NB_KIND[k][0]} ${NB_KIND[k][1].replace(/s$/, '')}</button>`).join('')}</div>
        ${n.backlinks.length ? `<div class="nb-linkrow" style="margin-top:8px"><span class="small muted">Linked from</span>${n.backlinks.map((b) => `<span class="nb-chip"><a href="#/notebook/${b.id}">📓 ${esc(b.title)}</a></span>`).join('')}</div>` : ''}</div>
    </div>`;
}

function nbWire(n) {
  const flag = () => { const s = $('#nb-saved'); if (!s) return; s.classList.add('show'); clearTimeout(s._t); s._t = setTimeout(() => s.classList.remove('show'), 1500); };
  const save = async (fields, redraw = false) => { try { const r = await api.patch(`/notebook/${n.id}`, fields); Object.assign(n, r); flag(); if (redraw) renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  $('#nb-title').onchange = (e) => save({ title: e.target.value }, true);
  $('#nb-prio-f').onchange = (e) => save({ priority: Number(e.target.value) }, true);
  $('#nb-cat-f').onchange = (e) => save({ category: e.target.value }, true);
  $('#nb-pin').onclick = () => save({ pinned: !n.pinned }, true);
  $('#nb-del').onclick = async () => { if (!confirm(`Delete “${n.title}”? The tasks made from it stay in your Tasks list.`)) return; try { await api.del(`/notebook/${n.id}`); toast('Note deleted'); location.hash = '#/notebook'; } catch (err) { toast(err.message, 'error'); } };
  $$('[data-nb-view]').forEach((b) => { b.onclick = async () => { if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; await save({ body: $('#nb-body').value }); } store.set('nbView', b.dataset.nbView); renderNotebook(n.id); }; });
  const body = $('#nb-body');
  if (body) {
    body.oninput = () => { clearTimeout(nbSaveTimer); nbSaveTimer = setTimeout(() => { nbSaveTimer = null; save({ body: body.value }); }, 700); };
    body.onblur = () => { if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; save({ body: body.value }); } };
    // the toolbar: insert at the start of the line, or wrap what's selected
    $$('[data-nb-ins]').forEach((b) => { b.onclick = () => { const s = body.selectionStart; const ls = body.value.lastIndexOf('\n', s - 1) + 1; body.setRangeText(b.dataset.nbIns, ls, ls, 'end'); body.focus(); body.oninput(); }; });
    $$('[data-nb-wrap]').forEach((b) => { b.onclick = () => { const [l, r = l] = b.dataset.nbWrap.split('|'); const s = body.selectionStart; const e = body.selectionEnd; const sel = body.value.slice(s, e);
      body.setRangeText(`${l}${sel}${r}`, s, e, 'select'); if (!sel) body.setSelectionRange(s + l.length, s + l.length); body.focus(); body.oninput(); }; });
  }
  $('#nb-taskform').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target);
    if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; await save({ body: $('#nb-body').value }); }
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { title: fd.get('title'), due_at: fd.get('due_at') || null, priority: Number(fd.get('priority')) }); toast(`Task made: ${r.made[0].title} — it's in your Tasks list`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  $('#nb-fromcheck').onclick = async () => {
    if (nbSaveTimer || $('#nb-body')) { clearTimeout(nbSaveTimer); nbSaveTimer = null; if ($('#nb-body')) await save({ body: $('#nb-body').value }); }
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { from_checklist: true }); toast(`${r.made.length} task${r.made.length === 1 ? '' : 's'} made from the ☐ lines`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  $$('[data-nb-unlink]').forEach((b) => { b.onclick = async () => { try { await api.del(`/notebook/${n.id}/links/${b.dataset.nbUnlink}`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }; });
  $$('[data-nb-link]').forEach((b) => { b.onclick = () => nbLinkDialog(n, b.dataset.nbLink); });
}

// ＋ New note: a template, then the note (made at once, opened to write)
function nbNewDialog() {
  openModal(`<div class="modal-head"><h2 style="margin:0">📓 New note</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">Start from a template, or a blank page. You can change everything afterwards.</p>
    <div class="nb-tpls">${NB_TEMPLATES.map((t) => `<button type="button" class="nb-tpl" data-nb-tpl="${t.key}"><span class="nb-tpl-ic">${t.icon}</span><b>${esc(t.label)}</b><span class="small muted">${esc(t.what)}</span></button>`).join('')}</div>`, { wide: true });
  $$('[data-nb-tpl]').forEach((b) => { b.onclick = async () => { const t = NB_TEMPLATES.find((x) => x.key === b.dataset.nbTpl);
    try { const r = await api.post('/notebook', { title: nbFill(t.title), body: nbFill(t.body), template: t.key, category: t.category || null }); closeModal(); store.set('nbView', 'write'); location.hash = `#/notebook/${r.id}`; }
    catch (err) { toast(err.message, 'error'); } }; });
}

// ＋ a link: search your notes, your open tasks or the meetings around now, click one
async function nbLinkDialog(n, kind) {
  const [ic, label] = NB_KIND[kind]; const linked = new Set(n.links.filter((l) => l.kind === kind).map((l) => l.ref.id));
  let items = [];
  try {
    if (kind === 'note') items = (await api.get('/notebook')).notes.filter((x) => x.id !== n.id).map((x) => ({ id: x.id, title: x.title, sub: x.category || '' }));
    else if (kind === 'task') items = (await api.get('/tasks?open=1')).map((t) => ({ id: t.id, title: t.title, sub: [t.project_name, t.owner, t.due_at ? `due ${fmtDate(t.due_at)}` : ''].filter(Boolean).join(' · ') }));
    else { const from = new Date(Date.now() - 120 * 86400000).toISOString(); const to = new Date(Date.now() + 120 * 86400000).toISOString();
      items = (await api.get(`/meetings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).sort((a, b) => String(b.held_at).localeCompare(String(a.held_at))).map((m) => ({ id: m.id, title: m.title, sub: fmtDateTime(m.held_at) })); }
  } catch (err) { toast(err.message, 'error'); return; }
  openModal(`<div class="modal-head"><h2 style="margin:0">${ic} Link a ${label.toLowerCase().replace(/s$/, '')}</h2><button class="icon" data-action="close-modal">✕</button></div>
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
  openModal(`<div class="modal-head"><h2 style="margin:0">📓 ${esc(heading)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:6px;margin-bottom:8px"><input type="search" id="nb-pq" placeholder="Search your notes…" style="flex:1"><button type="button" class="small primary" id="nb-pnew" title="${esc(`A new note, “${newNote.title}”, linked to it`)}">＋ New note</button></div>
    <div class="nb-pick" id="nb-pl"></div>
    <div class="row" style="margin-top:8px"><span class="small muted">Only you see your notes.</span><span class="spacer"></span>${back ? '<button type="button" id="nb-pback">↑ Back</button>' : ''}</div>`);
  const link = async (id) => { await api.post(`/notebook/${id}/links`, { kind, ref_id: refId }); };
  const draw = () => { const q = $('#nb-pq').value.toLowerCase();
    $('#nb-pl').innerHTML = notes.filter((x) => !q || `${x.title} ${x.snippet} ${x.category || ''}`.toLowerCase().includes(q)).slice(0, 80)
      .map((x) => `<button type="button" class="nb-pick-row" data-nb-pickn="${x.id}" ${skip.has(x.id) ? 'disabled' : ''}><b>${x.pinned ? '📌 ' : ''}${esc(x.title)}</b><span class="small muted">${esc([x.category, fmtDateTime(x.updated_at)].filter(Boolean).join(' · '))}${skip.has(x.id) ? ' · linked already' : ''}</span></button>`).join('')
      || `<div class="empty small">${notes.length ? 'No note matches.' : 'No notes yet — ＋ New note.'}</div>`;
    $$('[data-nb-pickn]').forEach((b) => { b.onclick = async () => { try { await link(Number(b.dataset.nbPickn)); toast('Linked to the note'); if (back) back(); else closeModal(); } catch (err) { toast(err.message, 'error'); } }; }); };
  $('#nb-pq').oninput = draw; draw(); $('#nb-pq').focus();
  $('#nb-pnew').onclick = async () => { try { const r = await api.post('/notebook', newNote); await link(r.id); closeModal(); store.set('nbView', 'write'); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } };
  if (back) $('#nb-pback').onclick = back;
}
const nbJson = (s) => { try { return JSON.parse(s || '[]'); } catch { return []; } };
document.addEventListener('click', (e) => {
  // a task's 📓 (its pop-out): link it to a note, or start one about it
  const tb = e.target.closest('[data-nb-task]');
  if (tb) { e.preventDefault(); const id = Number(tb.dataset.nbTask); const title = tb.dataset.title || 'the task';
    nbPickNote({ heading: 'Link this task to a note', kind: 'task', refId: id, exclude: nbJson(tb.dataset.linked), back: () => taskModal(id),
      newNote: { title: `Notes — ${title}`.slice(0, 200), body: `About the task “${title}”.\n\n## Notes\n- \n\n## Next steps\n- [ ] \n`, template: 'blank' } }); return; }
  // a meeting's 📓 In your Notebook: a new meeting note (the template, filled in), or link one
  const mb = e.target.closest('[data-nb-meeting]');
  if (mb) { e.preventDefault(); const id = Number(mb.dataset.id); const title = mb.dataset.title || 'Meeting';
    const when = mb.dataset.when ? new Date(mb.dataset.when) : new Date(); const day = when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const tpl = NB_TEMPLATES.find((t) => t.key === 'meeting');
    const newNote = { title: `${title} — ${day}`.slice(0, 200), template: 'meeting', category: tpl.category,
      body: nbFill(tpl.body).replace(/\*\*Date:\*\* .*/, `**Date:** ${day}, ${when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`).replace('**Attendees:** ', `**Attendees:** ${mb.dataset.who || ''}`) };
    if (mb.dataset.nbMeeting === 'new') { (async () => { try { const r = await api.post('/notebook', newNote); await api.post(`/notebook/${r.id}/links`, { kind: 'meeting', ref_id: id }); closeModal(); store.set('nbView', 'write'); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } })(); return; }
    nbPickNote({ heading: `Link a note to “${title}”`, kind: 'meeting', refId: id, exclude: nbJson(mb.dataset.linked), back: () => meetingEditor(id), newNote }); }
});

// a note opened from somewhere else (a task's "from note" link): the pop-up closed first
document.addEventListener('click', (e) => { const a = e.target.closest('[data-nb-open]'); if (!a) return; e.preventDefault(); try { closeModal(); } catch { /* none open */ } location.hash = `#/notebook/${a.dataset.nbOpen}`; });
