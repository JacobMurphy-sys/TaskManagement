'use strict';
// ✨ The new layout (trial), phase 4: Tasks on one page. A head with the views as chips (My tasks, All open,
// Standalone, each of My lists, saved views, Team), Board | List and + New task; a filter row (Overdue, Blocked,
// On hold, High priority, project, grouping); the List as one table per status with the details of the picked task
// beside it; the Board as today's (its own code, without the status tiles). The tasks, their statuses and every
// action go through the same API and helpers as the current Tasks page. Only while the trial is on.

const nlTasksOn = () => typeof nlOn === 'function' && nlOn();
const NL_T_STATUS = [['blocked', 'Blocked', 'warn'], ['in_progress', 'In progress', 'go'], ['todo', 'To do', ''], ['on_hold', 'On hold', 'hold']];
const NL_T_FILTERS = [['overdue', 'Overdue', (t) => t.due_at && dayDiff(t.due_at) < 0], ['blocked', 'Blocked', (t) => t.status === 'blocked'], ['on_hold', 'On hold', (t) => t.status === 'on_hold'], ['high', 'High priority', (t) => t.priority >= 3]];
const nlTState = { sel: null, more: {}, shut: { on_hold: true } }; // the picked task, groups opened further, groups folded
const nlMe = () => (typeof ACCT !== 'undefined' && ACCT.account?.person) || '';
const nlMine = (t) => !!nlMe() && splitOwners(t.owner).some((o) => sameName(o, nlMe()));
// Tasks holds the standalone tasks only (project tasks live in their project, on Home and under Team); a list keeps
// whatever was put on it. The old "All open" and "Standalone" views are both "All" now.
const nlTView = () => { const v = store.get('nlTaskView', nlPrefs().scope === 'mine' && nlMe() ? 'mine' : 'all'); return v === 'standalone' ? 'all' : v; };
const nlSolo = (t) => !t.project_id;
const nlTSaved = () => store.get('nlTaskSaved', []) || [];

async function nlRenderTasks() {
  const view = nlTView(); const board = store.get('nlTaskLayout', 'list') === 'board';
  const f = store.get('nlTaskFilter', {}) || {}; const proj = store.get('nlTaskProject', ''); const group = store.get('nlTaskGroup', 'status');
  const [all, L] = await Promise.all([api.get('/tasks?open=1'), api.get('/task-lists').catch(() => ({ lists: [], items: [] }))]);
  const listOf = new Map(L.items.map((x) => [x.task_id, L.lists.find((l) => l.id === x.list_id)?.name]));
  if (view === 'lists') {
    main().onclick = null; main().onkeydown = null; await nlListsBoard();
    nlTasksHead({ view, board: true, f: {}, proj: '', group, lists: L.lists, all, roots: [], shown: [], subs: 0, saved: nlTSaved(), sv: null, lb: true });
    return;
  }
  const saved = nlTSaved(); const sv = view.startsWith('saved:') ? saved[Number(view.slice(6))] : null;
  const base = sv?.view || view;
  // the view's tasks: open ones, a subtask only where its task isn't also listed
  const isList = base.startsWith('list:');
  const pick = isList ? all.filter((t) => L.items.some((x) => x.task_id === t.id && String(x.list_id) === base.slice(5)))
    : all.filter((t) => nlSolo(t) && (base !== 'mine' || nlMine(t)));
  const ids = new Set(pick.map((t) => t.id));
  const roots = pick.filter((t) => !t.parent_id || !ids.has(t.parent_id));
  const ff = sv ? sv.filter || {} : f; const fp = !isList ? '' : sv ? sv.project || '' : proj; const fg0 = sv ? sv.group || 'status' : group; const fg = fg0 === 'project' && !isList ? 'status' : fg0; // project filter and grouping: lists only
  const byProj = (t) => !fp || (fp === '0' ? !t.project_id : String(t.project_id) === fp);
  const on = NL_T_FILTERS.filter(([k]) => ff[k]);
  const shown = roots.filter(byProj).filter((t) => !on.length || on.some(([, , test]) => test(t)));
  const subs = pick.filter((t) => t.parent_id).length;
  if (nlTState.sel && !shown.some((t) => t.id === nlTState.sel)) nlTState.sel = null;

  if (board) { main().onclick = null; main().onkeydown = null; await nlTasksBoard(base, ff); }
  else {
    main().innerHTML = `<div class="nl-tasks ${nlTState.sel ? 'with-detail' : ''}">
      <div class="nl-t-add"><input type="text" id="add-task-input" placeholder="Add a task… (Enter)   e.g. Call the supplier @fri !high *weekly" autocomplete="off" aria-label="Add a task"></div>
      <div class="nl-t-main">${nlTGroups(shown, fg, listOf)}</div>
      <aside class="nl-detail nl-t-detail" id="nl-t-detail" ${nlTState.sel ? '' : 'hidden'} aria-label="The task"></aside></div>`;
    nlTWireList(shown, all);
    if (nlTState.sel) nlTDetail(nlTState.sel);
  }
  nlTasksHead({ view, board, f: ff, proj: fp, group: fg, lists: L.lists, all, roots, shown, subs, saved, sv });
}

// one card per status (or project or person), a compact table each; long ones show a few, then "Show N more"
function nlTGroups(tasks, by, listOf) {
  const warnSym = '<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4M12 17v.5"/></svg>';
  const groups = by === 'project' ? [...new Map(tasks.map((t) => [t.project_name || '', null])).keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b)).map((k) => [`p:${k}`, k || 'Standalone', '', (t) => (t.project_name || '') === k])
    : by === 'owner' ? [...new Set(tasks.map((t) => splitOwners(t.owner)[0] || ''))].sort((a, b) => (!a) - (!b) || a.localeCompare(b)).map((k) => [`o:${k}`, k || 'No owner', '', (t) => (splitOwners(t.owner)[0] || '') === k])
      : NL_T_STATUS.map(([k, l, tone]) => [k, l, tone, (t) => t.status === k]);
  const sortT = (a, b) => String(a.due_at || '9').localeCompare(String(b.due_at || '9')) || b.priority - a.priority;
  const html = groups.map(([k, label, tone, test]) => {
    const ts = tasks.filter(test).sort(sortT); if (!ts.length) return '';
    const shut = !!nlTState.shut[k]; const limit = nlTState.more[k] ? ts.length : 5;
    const row = (t) => { const late = t.due_at && dayDiff(t.due_at) < 0; const wait = t.waiting_on ? `${esc(t.waiting_on)}${t.waiting_since ? ` · ${Math.max(0, -dayDiff(t.waiting_since))}d` : ''}` : '';
      return `<tr class="sel ${late ? 'warn' : ''} ${nlTState.sel === t.id ? 'on' : ''}" tabindex="0" data-nl-task="${t.id}">
        <td class="nl-t-chk"><input type="checkbox" data-nl-done="${t.id}" aria-label="Mark “${esc(t.title)}” done"></td>
        <td><span class="nl-t-title">${esc(t.title)}</span>${t.subtask_count ? ` <span class="muted small">${t.subtask_done}/${t.subtask_count}</span>` : ''}${t.priority >= 3 ? ` <span class="nl-chip warn nl-chip-s">${PRIORITY[t.priority]}</span>` : ''}${t.parent_title ? `<div class="small muted">↳ ${esc(t.parent_title)}</div>` : ''}</td>
        <td>${esc(t.project_name || listOf.get(t.id) || 'Standalone')}</td>
        <td>${wait}</td>
        <td class="nowrap">${t.due_at ? (late ? `<span class="nl-amber">${warnSym}${-dayDiff(t.due_at)}d late</span>` : esc(new Date(t.due_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))) : ''}</td>
        <td class="nowrap">${splitOwners(t.owner).slice(0, 2).map((o) => personDot(o)).join('')}</td></tr>`; };
    return `<section class="nl-card nl-t-group nl-t-${tone || 'plain'}" data-group="${esc(k)}">
      <div class="nl-card-h"><h2><button type="button" class="nl-t-fold" data-nl-fold="${esc(k)}" aria-expanded="${!shut}">${esc(label)} · ${ts.length}</button></h2>${shut ? `<div class="nl-card-r"><button type="button" class="nl-link" data-nl-fold="${esc(k)}">Expand</button></div>` : ''}</div>
      ${shut ? '' : `<div class="nl-table-wrap"><table class="nl-table nl-t-table"><thead><tr><th class="nl-t-chk"><span class="nl-sr">Done</span></th><th>Task</th><th>Project or list</th><th>Waiting on</th><th>Due</th><th>Owner</th></tr></thead>
        <tbody>${ts.slice(0, limit).map(row).join('')}</tbody></table></div>
        ${ts.length > limit ? `<button type="button" class="nl-link" data-nl-more="${esc(k)}">Show ${ts.length - limit} more</button>` : ''}`}</section>`;
  }).join('');
  return html || `<p class="nl-empty">Nothing open here${Object.keys(store.get('nlTaskFilter', {}) || {}).some((x) => store.get('nlTaskFilter', {})[x]) ? ' with these filters' : ''}.</p>`;
}

function nlTWireList(shown, all) {
  const m = main();
  $('#add-task-input', m)?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return; const q = parseQuick(e.target.value); if (!q.title) return;
    try { const t = await api.post('/tasks', q); nlTState.sel = t.id; await refresh(); } catch (err) { toast(err.message, 'error'); }
  });
  m.onclick = async (e) => {
    const done = e.target.closest('[data-nl-done]');
    if (done) { e.stopPropagation(); const t = all.find((x) => x.id === Number(done.dataset.nlDone)); if (t) await setTaskStatus(t.id, 'done', t.subtask_count - t.subtask_done); return; }
    const fold = e.target.closest('[data-nl-fold]'); if (fold) { const k = fold.dataset.nlFold; nlTState.shut[k] = !nlTState.shut[k]; nlRenderTasks(); return; }
    const more = e.target.closest('[data-nl-more]'); if (more) { nlTState.more[more.dataset.nlMore] = true; nlRenderTasks(); return; }
    const row = e.target.closest('[data-nl-task]');
    if (row) { const id = Number(row.dataset.nlTask); nlTState.sel = nlTState.sel === id ? null : id; $$('[data-nl-task]', m).forEach((r) => r.classList.toggle('on', Number(r.dataset.nlTask) === nlTState.sel)); $('.nl-tasks', m).classList.toggle('with-detail', !!nlTState.sel); if (nlTState.sel) nlTDetail(id); else $('#nl-t-detail').hidden = true; }
  };
  m.onkeydown = (e) => { const r = e.target.closest('[data-nl-task]'); if (!r) return;
    if (e.key === 'Enter' || e.key === ' ') { if (e.target.matches('input')) return; e.preventDefault(); r.click(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { const n = e.key === 'ArrowDown' ? r.nextElementSibling : r.previousElementSibling; if (n?.dataset.nlTask) { e.preventDefault(); n.focus(); } } };
}

// the picked task beside the list: its states, who and when, subtasks, the latest note, and the main actions
async function nlTDetail(id) {
  const box = $('#nl-t-detail'); if (!box) return; box.hidden = false; box.innerHTML = '<p class="muted">Loading…</p>';
  let t; try { t = await api.get(`/tasks/${id}`); } catch (err) { box.innerHTML = `<p>${esc(err.message)}</p>`; return; }
  if (nlTState.sel !== id || !box.isConnected) return;
  const late = t.due_at && t.status !== 'done' && dayDiff(t.due_at) < 0;
  const subsOpen = (t.subtasks || []).filter((s) => s.status !== 'done').length;
  const main1 = { blocked: ['Unblock', 'in_progress'], todo: ['Start', 'in_progress'], in_progress: ['Mark done', 'done'], on_hold: ['Resume', 'in_progress'] }[t.status];
  const note = (t.notes || [])[0];
  box.innerHTML = `<button type="button" class="nl-btn nl-icon nl-detail-x" data-nl-x aria-label="Close the details">✕</button>
    <h2 class="nl-t-dh">${esc(t.title)}</h2>
    <p class="nl-t-chips">${(typeof nlParts === 'function' ? nlParts() : null)?.chip(STATUS[t.status], t.status === 'blocked' ? 'warn' : '') || esc(STATUS[t.status])} ${t.priority >= 3 ? `<span class="nl-chip warn">${PRIORITY[t.priority]}</span>` : `<span class="nl-chip">${PRIORITY[t.priority]}</span>`} <span class="nl-chip">${esc(t.project_name || 'Standalone')}</span></p>
    <dl class="nl-dl">
      ${t.waiting_on ? `<dt>Waiting on</dt><dd>${esc(t.waiting_on)}${t.waiting_since ? ` · ${Math.max(0, -dayDiff(t.waiting_since))} days` : ''}</dd>` : ''}
      <dt>Due</dt><dd class="${late ? 'nl-amber' : ''}">${t.due_at ? `${esc(fmtDate(t.due_at))}${late ? ` · ${-dayDiff(t.due_at)} days late` : ''}` : '—'}</dd>
      <dt>Owner</dt><dd>${esc(splitOwners(t.owner).join(', ') || '—')}</dd>
      ${t.subtask_count ? `<dt>Subtasks</dt><dd>${t.subtask_done} of ${t.subtask_count} done</dd>` : ''}
    </dl>
    <h3 class="nl-t-nh">Notes · ${(t.notes || []).length}</h3>
    ${note ? `<p class="nl-t-note">${esc(String(note.body).slice(0, 400))}${String(note.body).length > 400 ? '…' : ''}</p><p class="small muted">${esc(fmtDateTime(note.created_at))}</p>` : '<p class="muted small">No notes yet.</p>'}
    <div class="nl-t-acts">
      ${main1 ? `<button type="button" class="nl-btn nl-primary" data-nl-status="${main1[1]}">${main1[0]}</button>` : ''}
      <button type="button" class="nl-btn" data-nl-note>Add note</button>
      <button type="button" class="nl-btn" data-nl-today>Add to today</button>
      <button type="button" class="nl-btn" data-nl-full>Open full page</button></div>`;
  box.onclick = async (e) => {
    if (e.target.closest('[data-nl-x]')) { nlTState.sel = null; box.hidden = true; $('.nl-tasks')?.classList.remove('with-detail'); $$('[data-nl-task].on').forEach((r) => r.classList.remove('on')); return; }
    const st = e.target.closest('[data-nl-status]'); if (st) { await setTaskStatus(t.id, st.dataset.nlStatus, subsOpen); return; }
    if (e.target.closest('[data-nl-note]')) { const body = (prompt(`A note on “${t.title}”`) || '').trim(); if (!body) return; try { await api.post('/notes', { task_id: t.id, body }); toast('Note added'); nlTDetail(id); } catch (err) { toast(err.message, 'error'); } return; }
    if (e.target.closest('[data-nl-today]')) { try { await api.post('/focus-items', { scope: 'day', task_id: t.id }); toast('Added to today\'s focus on Home'); } catch (err) { toast(err.message, 'error'); } return; }
    if (e.target.closest('[data-nl-full]')) taskModal(t.id);
  };
}

// the Board: today's board (its own code: drag to change the status, subtasks on the cards, lanes), without the tiles
async function nlTasksBoard(base, f) {
  if (base.startsWith('list:')) return nlListsBoard();
  const focus = f.overdue ? 'overdue' : f.blocked ? 'blocked' : f.on_hold ? 'on_hold' : f.high ? 'p3' : '';
  const list0 = await api.get('/tasks?standalone=1'); // done ones too: the Done column
  const list = base === 'mine' ? list0.filter(nlMine) : list0;
  const lanes = store.get('nlBoardLanes', ''); const subCards = store.get('boardSubCards', false);
  main().innerHTML = `<div class="nl-board-tools">${subCardsToggle()}
      <label class="small muted nl-lanes">Swimlanes <select data-nl-lanes aria-label="Swimlanes">${[['', 'None'], ['owner', 'A lane per person']].map(([v, l]) => `<option value="${v}" ${lanes === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="task-board-wrap nl-board">${taskBoardHtml(list, { focus, subCards, lanes, project: false })}
      <p class="small muted nl-board-foot">Drag a card to another column to change its status · ▸ on a card opens its details and subtasks · + subtask adds one${lanes ? '' : ' · type in To do to add a task'}</p></div>`;
  $('[data-nl-lanes]', main()).onchange = (e) => { store.set('nlBoardLanes', e.target.value); nlRenderTasks(); };
  wireDrag(main(), async (id, status) => {
    const t = list.find((x) => String(x.id) === id);
    if (!t || t.status === status) return;
    await setTaskStatus(t.id, status, t.subtask_count - t.subtask_done);
  });
  $('#board-add', main())?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const q = parseQuick(e.target.value); if (!q.title) return;
    try { const t = await api.post('/tasks', { ...q, ...(base === 'mine' && nlMe() && !q.owner ? { owner: nlMe() } : {}) }); await nlRenderTasks(); taskModal(t.id); } catch (err) { toast(err.message, 'error'); }
  });
}

// the lists board: today's My lists board as it is (a column per list and "Not in a list"; drag a card between
// them, + adds a task into a list, a new list, rename, move, remove), with its own heading and switch left out
async function nlListsBoard() {
  store.set('tasksScope', 'lists');
  await renderMyLists();
  $$(':scope > .kanban-tools > h1', main()).forEach((el) => el.classList.add('nl-hid'));
  $$('[data-tasks-scope]', main()).forEach((b) => b.closest('.seg')?.classList.add('nl-hid')); // the chips choose the view
  $(':scope > .kanban-tools', main())?.classList.add('nl-board-tools');
}

// the head: the views as chips, Board | List, + New task; then the filters with their counts, and the totals
function nlTasksHead({ view, board, f, proj, group, lists, all, roots, shown, subs, saved, sv, team = false, lb = false }) {
  const head = nlPageHead(); head.dataset.owner = 'tasks'; const k = nlParts();
  const count = (test) => (roots || []).filter(test).length;
  const chip = (key, label, n) => `<button type="button" class="nl-vchip" data-nl-view="${esc(key)}" aria-pressed="${view === key}">${esc(label)}${n != null ? ` · ${n}` : ''}</button>`;
  const mineN = nlMe() ? all.filter((t) => nlSolo(t) && nlMine(t) && !t.parent_id).length : null;
  const chips = `${nlMe() ? chip('mine', 'My tasks', mineN) : ''}${chip('all', 'All', all.filter((t) => nlSolo(t) && !t.parent_id).length)}
    ${chip('lists', 'My lists', null)}${lists.map((l) => chip(`list:${l.id}`, l.name, null)).join('')}
    ${saved.map((s, i) => `<span class="nl-vchip-w">${chip(`saved:${i}`, s.name, null)}<button type="button" class="nl-vchip-x" data-nl-unsave="${i}" aria-label="Remove the saved view ${esc(s.name)}">✕</button></span>`).join('')}
    ${team ? '' : '<button type="button" class="nl-vchip nl-vchip-save" data-nl-save>+ Save view</button>'}
    ${nlTop('team') && !nlTop('team').hidden ? `<button type="button" class="nl-vchip" data-nl-team aria-pressed="${team}" title="What each person still has open, and their next action">Team</button>` : ''}`;
  const filters = team ? '' : `<span class="nl-t-flabel">Filter</span>${NL_T_FILTERS.map(([key, label, test]) => `<button type="button" class="nl-fbtn ${key === 'overdue' && count(test) ? 'amber' : ''}" data-nl-filter="${key}" aria-pressed="${!!f[key]}">${key === 'overdue' && count(test) ? '▲ ' : ''}${label} ${count(test)}</button>`).join('')}
    ${!view.startsWith('list:') && !(sv && String(sv.view).startsWith('list:')) ? '' : `<select class="nl-ctx" data-nl-proj aria-label="Project"><option value="">Project: all</option><option value="0" ${proj === '0' ? 'selected' : ''}>Standalone</option>${[...new Map(all.filter((t) => t.project_id).map((t) => [t.project_id, t.project_name])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}" ${String(proj) === String(id) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`}
    ${board ? '' : `<select class="nl-ctx" data-nl-group aria-label="Group by">${[['status', 'Group: status'], ...(view.startsWith('list:') ? [['project', 'Group: project']] : []), ['owner', 'Group: owner']].map(([v, l]) => `<option value="${v}" ${group === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`}`;
  head.innerHTML = `<header class="nl-head nl-t-head"><div class="nl-head-l"><h1>${team ? 'Tasks' : 'Tasks'}</h1><div class="nl-vchips" role="group" aria-label="Views">${chips}</div></div>
      <div class="nl-head-r">${team || lb ? '' : k.seg({ items: [['board', 'Board'], ['list', 'List']], value: board ? 'board' : 'list', onChange: (v) => { store.set('nlTaskLayout', v); nlRenderTasks(); }, label: 'Layout' })}
        ${team || lb ? '' : '<button type="button" class="nl-btn nl-primary" data-nl-new>+ New task</button>'}${k.more([])}</div></header>
    ${team || lb ? '' : `<div class="nl-toolbar nl-t-filters"><div class="nl-tb-l">${filters}</div><div class="nl-tb-r small muted">${(shown || []).length} task${(shown || []).length === 1 ? '' : 's'} · ${subs || 0} subtask${subs === 1 ? '' : 's'}${board ? '' : ' · completed hidden'}</div></div>`}`;
  k.wire(head); head.hidden = false;
  head.onclick = (e) => {
    const v = e.target.closest('[data-nl-view]'); if (v) { store.set('nlTaskView', v.dataset.nlView); if (location.hash !== '#/tasks') location.hash = '#/tasks'; else nlRenderTasks(); return; }
    if (e.target.closest('[data-nl-team]')) { location.hash = '#/team'; return; }
    const fl = e.target.closest('[data-nl-filter]'); if (fl) { const cur = sv ? { ...(sv.filter || {}) } : { ...(store.get('nlTaskFilter', {}) || {}) }; cur[fl.dataset.nlFilter] = !cur[fl.dataset.nlFilter]; if (sv) { store.set('nlTaskView', sv.view); } store.set('nlTaskFilter', cur); nlRenderTasks(); return; }
    if (e.target.closest('[data-nl-new]')) { if (store.get('nlTaskLayout', 'list') === 'board') { store.set('nlTaskLayout', 'list'); nlRenderTasks().then(() => $('#add-task-input')?.focus()); } else $('#add-task-input')?.focus(); return; }
    if (e.target.closest('[data-nl-save]')) { const name = (prompt('Name this view (its chip, filters, project and grouping are kept in this browser)') || '').trim(); if (!name) return;
      store.set('nlTaskSaved', [...nlTSaved(), { name, view: sv ? sv.view : view, filter: f, project: proj, group }]); store.set('nlTaskView', `saved:${nlTSaved().length - 1}`); nlRenderTasks(); return; }
    const un = e.target.closest('[data-nl-unsave]'); if (un) { const list = nlTSaved(); list.splice(Number(un.dataset.nlUnsave), 1); store.set('nlTaskSaved', list); if (view.startsWith('saved:')) store.set('nlTaskView', 'all'); nlRenderTasks(); }
  };
  head.onchange = (e) => {
    if (e.target.matches('[data-nl-proj]')) { if (sv) store.set('nlTaskView', sv.view); store.set('nlTaskProject', e.target.value); nlRenderTasks(); }
    if (e.target.matches('[data-nl-group]')) { if (sv) store.set('nlTaskView', sv.view); store.set('nlTaskGroup', e.target.value); nlRenderTasks(); }
  };
}
// Team (People): its own page, under the Tasks head with the Team chip on
async function nlTeamHead() {
  if (!nlTasksOn()) return;
  let all = []; let lists = [];
  try { [all, { lists }] = await Promise.all([api.get('/tasks?open=1'), api.get('/task-lists').catch(() => ({ lists: [] }))]); } catch { /* the chips without counts */ }
  if (state.view !== 'team') return;
  nlTasksHead({ view: '', board: false, f: {}, proj: '', group: 'status', lists, all, saved: nlTSaved(), team: true });
}
