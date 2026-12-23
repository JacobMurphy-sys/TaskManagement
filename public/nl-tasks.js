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
// Tasks holds the standalone tasks and the project tasks you own, with their subtasks (as today's My tasks, through
// myTasksPool); others' project tasks live in their project, on Home and under Team. A list keeps whatever was put on
// it. The old "All open" and "Standalone" views are both "All" now. Hide takes projects out.
const nlTView = () => { const v = store.get('nlTaskView', 'all'); return v === 'standalone' ? 'all' : v; };
const nlSolo = (t) => !t.project_id;
const nlPool = (all) => { const ids = new Set(myTasksPool(all).map((t) => t.id)); return (t) => ids.has(t.id); };
const nlInView = (base, inPool) => (t) => inPool(t) && (base !== 'mine' || !nlSolo(t) || nlMine(t)); // My tasks: mine, and my project tasks' subtasks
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
  const pick0 = isList ? all.filter((t) => L.items.some((x) => x.task_id === t.id && String(x.list_id) === base.slice(5)))
    : all.filter(nlInView(base, nlPool(all)));
  // Hide (the same as on today's Tasks page, kept in this browser): people, departments and, on a list, projects
  // left out; a list's board is today's My lists board, which has its own Hide in its toolbar
  const hide = isList && board ? null : await tasksHideFilter(pick0);
  const pick = hide ? hide.keep : pick0;
  const ids = new Set(pick.map((t) => t.id));
  const roots = pick.filter((t) => !t.parent_id || !ids.has(t.parent_id));
  const ff = sv ? sv.filter || {} : f; const fp = !isList ? '' : sv ? sv.project || '' : proj; const fg0 = sv ? sv.group || 'status' : group; const fg = fg0 === 'project' && !isList ? 'status' : fg0; // project filter and grouping: lists only
  const byProj = (t) => !fp || (fp === '0' ? !t.project_id : String(t.project_id) === fp);
  const on = NL_T_FILTERS.filter(([k]) => ff[k]);
  const shown = roots.filter(byProj).filter((t) => !on.length || on.some(([, , test]) => test(t)));
  const subs = pick.filter((t) => t.parent_id).length;
  if (nlTState.sel && !shown.some((t) => t.id === nlTState.sel)) nlTState.sel = null;

  if (board) { main().onclick = null; main().onkeydown = null; await nlTasksBoard(base, ff, L, byProj); }
  else {
    main().innerHTML = `<div class="nl-tasks ${nlTState.sel ? 'with-detail' : ''}">
      <div class="nl-t-add"><input type="text" id="add-task-input" placeholder="Add a task… (Enter)   e.g. Call the supplier @fri !high *weekly" autocomplete="off" aria-label="Add a task"></div>
      <div class="nl-t-main">${nlTGroups(shown, fg, listOf)}</div>
      <aside class="nl-detail nl-t-detail" id="nl-t-detail" ${nlTState.sel ? '' : 'hidden'} aria-label="The task"></aside></div>`;
    nlTWireList(shown, all);
    if (nlTState.sel) nlTDetail(nlTState.sel);
  }
  nlTasksHead({ view, board, f: ff, proj: fp, group: fg, lists: L.lists, all, roots, shown, subs, saved, sv, hide });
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
// one list's chip on Board: that list's tasks by status (My lists is the board of all the lists); a task added here
// goes into the list
async function nlTasksBoard(base, f, L, byProj = () => true) {
  const focus = f.overdue ? 'overdue' : f.blocked ? 'blocked' : f.on_hold ? 'on_hold' : f.high ? 'p3' : '';
  const listId = base.startsWith('list:') ? Number(base.slice(5)) : null;
  const list0 = await api.get('/tasks'); // done ones too: the Done column
  const inList = (t) => (L?.items || []).some((x) => x.task_id === t.id && Number(x.list_id) === listId);
  const list = listId ? list0.filter((t) => inList(t) && byProj(t)) : (await tasksHideFilter(list0.filter(nlInView(base, nlPool(list0))))).keep;
  const lanes = store.get('nlBoardLanes', ''); const subCards = store.get('boardSubCards', false);
  main().innerHTML = `<div class="nl-board-tools">${subCardsToggle()}
      <label class="small muted nl-lanes">Swimlanes <select data-nl-lanes aria-label="Swimlanes">${[['', 'None'], ['owner', 'A lane per person']].map(([v, l]) => `<option value="${v}" ${lanes === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="task-board-wrap nl-board">${taskBoardHtml(list, { focus, subCards, lanes, project: list.some((t) => t.project_id) })}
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
    try { const t = await api.post('/tasks', { ...q, ...((base === 'mine' || listId) && nlMe() && !q.owner ? { owner: nlMe() } : {}) }); if (listId) await api.put(`/task-lists/task/${t.id}`, { list: listId }); await nlRenderTasks(); taskModal(t.id); } catch (err) { toast(err.message, 'error'); }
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
function nlTasksHead({ view, board, f, proj, group, lists, all, roots, shown, subs, saved, sv, team = false, lb = false, teamN = null, hide = null }) {
  const head = nlPageHead(); head.dataset.owner = 'tasks'; const k = nlParts();
  const count = (test) => (roots || []).filter(test).length;
  const chip = (key, label, n) => `<button type="button" class="nl-vchip" data-nl-view="${esc(key)}" aria-pressed="${view === key}">${esc(label)}${n != null ? ` · ${n}` : ''}</button>`;
  const inPool = nlPool(all);
  const mineN = nlMe() ? all.filter((t) => nlInView('mine', inPool)(t) && !t.parent_id).length : null;
  const chips = `${nlMe() ? chip('mine', 'My tasks', mineN) : ''}${chip('all', 'All', all.filter((t) => inPool(t) && !t.parent_id).length)}
    ${chip('lists', 'My lists', null)}${lists.map((l) => chip(`list:${l.id}`, l.name, null)).join('')}
    ${saved.map((s, i) => `<span class="nl-vchip-w">${chip(`saved:${i}`, s.name, null)}<button type="button" class="nl-vchip-x" data-nl-unsave="${i}" aria-label="Remove the saved view ${esc(s.name)}">✕</button></span>`).join('')}
    <button type="button" class="nl-vchip nl-vchip-save" data-nl-save>+ Save view</button>
    ${nlTop('team') && !nlTop('team').hidden ? `<button type="button" class="nl-vchip" data-nl-team aria-pressed="${team}" title="What each person still has open, and their next action">Team</button>` : ''}`;
  const filters = `<span class="nl-t-flabel">Filter</span>${NL_T_FILTERS.map(([key, label, test]) => `<button type="button" class="nl-fbtn ${key === 'overdue' && count(test) ? 'amber' : ''}" data-nl-filter="${key}" aria-pressed="${!!f[key]}">${key === 'overdue' && count(test) ? '▲ ' : ''}${label} ${count(test)}</button>`).join('')}
    ${!view.startsWith('list:') && !(sv && String(sv.view).startsWith('list:')) ? '' : `<select class="nl-ctx" data-nl-proj aria-label="Project"><option value="">Project: all</option><option value="0" ${proj === '0' ? 'selected' : ''}>Standalone</option>${[...new Map(all.filter((t) => t.project_id).map((t) => [t.project_id, t.project_name])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}" ${String(proj) === String(id) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`}
    ${board || team ? '' : `<select class="nl-ctx" data-nl-group aria-label="Group by">${[['status', 'Group: status'], ...(view.startsWith('list:') ? [['project', 'Group: project']] : []), ['owner', 'Group: owner']].map(([v, l]) => `<option value="${v}" ${group === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`}`;
  head.innerHTML = `<header class="nl-head nl-t-head"><div class="nl-head-l"><h1>${team ? 'Tasks' : 'Tasks'}</h1><div class="nl-vchips" role="group" aria-label="Views">${chips}</div></div>
      <div class="nl-head-r">${lb ? '' : k.seg({ items: [['board', 'Board'], ['list', 'List']], value: board ? 'board' : 'list', onChange: (v) => { if (team) { store.set('nlTeamLayout', v); renderTeam().then(nlTeamHead); } else { store.set('nlTaskLayout', v); nlRenderTasks(); } }, label: 'Layout' })}
        ${lb ? '' : '<button type="button" class="nl-btn nl-primary" data-nl-new>+ New task</button>'}${k.more(team && typeof ACCT !== 'undefined' && ACCT.account?.top_manager && typeof acctStopDialog === 'function' ? [{ label: 'Stop access…', run: acctStopDialog }] : [])}</div></header>
    ${lb ? '' : `<div class="nl-toolbar nl-t-filters"><div class="nl-tb-l">${filters}${hide && !team ? hide.menu : ''}${team ? nlTeamControls() : ''}</div><div class="nl-tb-r small muted" data-nl-sum>${team ? nlTeamSum(teamN) : `${(shown || []).length} task${(shown || []).length === 1 ? '' : 's'} · ${subs || 0} subtask${subs === 1 ? '' : 's'}${board ? '' : ' · completed hidden'}`}</div></div>`}
    ${hide && !team && hide.strip ? `<div class="nl-t-hidden">${hide.strip}</div>` : ''}`;
  k.wire(head); head.hidden = false;
  // after a tick in Hide the page is drawn again: the menu opens where it was (it sits in the head here, not the page)
  if (typeof tasksHideOpen !== 'undefined' && tasksHideOpen !== null) {
    const d = $('details.tasks-hide', head); if (d) { d.open = true; const p = $('.dd-panel', d); if (p) p.scrollTop = tasksHideOpen; tasksHideOpen = null; }
  }
  head.onclick = (e) => {
    const v = e.target.closest('[data-nl-view]');
    if (v) {
      const s = v.dataset.nlView.startsWith('saved:') ? nlTSaved()[Number(v.dataset.nlView.slice(6))] : null;
      if (s?.view === 'team') { nlTeamApply(s); if (location.hash !== '#/team') location.hash = '#/team'; else renderTeam().then(nlTeamHead); return; }
      store.set('nlTaskView', v.dataset.nlView); if (location.hash !== '#/tasks') location.hash = '#/tasks'; else nlRenderTasks(); return;
    }
    if (e.target.closest('[data-nl-team]')) { location.hash = '#/team'; return; }
    const fl = e.target.closest('[data-nl-filter]');
    if (fl && team) { const cur = { ...(store.get('nlTaskFilter', {}) || {}) }; cur[fl.dataset.nlFilter] = !cur[fl.dataset.nlFilter]; store.set('nlTaskFilter', cur); renderTeam().then(nlTeamHead); return; }
    if (fl) { const cur = sv ? { ...(sv.filter || {}) } : { ...(store.get('nlTaskFilter', {}) || {}) }; cur[fl.dataset.nlFilter] = !cur[fl.dataset.nlFilter]; if (sv) { store.set('nlTaskView', sv.view); } store.set('nlTaskFilter', cur); nlRenderTasks(); return; }
    if (e.target.closest('[data-nl-new]') && team) { $('#nl-team-add')?.focus(); return; }
    if (e.target.closest('[data-nl-new]')) { if (store.get('nlTaskLayout', 'list') === 'board') { store.set('nlTaskLayout', 'list'); nlRenderTasks().then(() => $('#add-task-input')?.focus()); } else $('#add-task-input')?.focus(); return; }
    if (e.target.closest('[data-nl-save]') && team) { const name = (prompt('Name this view (Team with its filters, order and search are kept in this browser)') || '').trim(); if (!name) return;
      store.set('nlTaskSaved', [...nlTSaved(), { name, view: 'team', filter: store.get('nlTaskFilter', {}) || {}, team: nlTeamNow() }]); nlTeamHead(); return; }
    if (e.target.closest('[data-nl-save]')) { const name = (prompt('Name this view (its chip, filters, project and grouping are kept in this browser)') || '').trim(); if (!name) return;
      store.set('nlTaskSaved', [...nlTSaved(), { name, view: sv ? sv.view : view, filter: f, project: proj, group }]); store.set('nlTaskView', `saved:${nlTSaved().length - 1}`); nlRenderTasks(); return; }
    const un = e.target.closest('[data-nl-unsave]'); if (un) { const list = nlTSaved(); list.splice(Number(un.dataset.nlUnsave), 1); store.set('nlTaskSaved', list); if (view.startsWith('saved:')) store.set('nlTaskView', 'all'); nlRenderTasks(); }
  };
  if (team) nlTeamWire(head);
  head.onchange = (e) => {
    if (e.target.matches('[data-nl-proj]')) { if (sv) store.set('nlTaskView', sv.view); store.set('nlTaskProject', e.target.value); nlRenderTasks(); }
    if (e.target.matches('[data-nl-group]')) { if (sv) store.set('nlTaskView', sv.view); store.set('nlTaskGroup', e.target.value); nlRenderTasks(); }
  };
}
// Team (People): its own page under the same head as Tasks, the Team chip on. Each part of the head works here too:
//   Board | List: List is the people cards, Board the status board with a lane per person (everyone's open tasks,
//   project tasks too); + New task: the add box at the top (the task's window opens to pick who it's for);
//   the filters: the same as on Tasks (shared), counted over the team's tasks, narrowing each person's list;
//   + Save view: Team with its filters, order and search; ⋯: Stop access for the top manager.
// Team's own controls (find a person, order, only people with open work, my team) sit in the filter row.
const nlTeamTest = () => {
  if (!nlTasksOn()) return null;
  const f = store.get('nlTaskFilter', {}) || {}; const on = NL_T_FILTERS.filter(([key]) => f[key]);
  return on.length ? (t) => on.some(([, , test]) => test(t)) : null;
};
const nlTeamNow = () => ({ q: store.get('teamQuery', ''), sort: store.get('teamSort', 'overdue'), busy: store.get('teamBusy', true), layout: store.get('nlTeamLayout', 'list') });
function nlTeamApply(s) {
  store.set('nlTaskFilter', s.filter || {}); const t = s.team || {};
  store.set('teamQuery', t.q || ''); store.set('teamSort', t.sort || 'overdue'); store.set('teamBusy', t.busy !== false); store.set('nlTeamLayout', t.layout || 'list');
}
const NL_TEAM_SORTS = [['overdue', 'Most overdue'], ['open', 'Most open'], ['name', 'Name']];
function nlTeamControls() {
  const manages = (typeof ACCT !== 'undefined' && ACCT.account?.manages) || [];
  return `<span class="nl-t-sep" aria-hidden="true"></span>
    <input type="search" class="nl-ctx nl-team-q" id="nl-team-q" placeholder="Find a person…" aria-label="Find a person" value="${esc(store.get('teamQuery', ''))}">
    <select class="nl-ctx" id="nl-team-sort" aria-label="Order">${NL_TEAM_SORTS.map(([v, l]) => `<option value="${v}" ${store.get('teamSort', 'overdue') === v ? 'selected' : ''}>Order: ${l}</option>`).join('')}</select>
    <label class="nl-t-check"><input type="checkbox" id="nl-team-busy" ${store.get('teamBusy', true) ? 'checked' : ''}> Only people with open work</label>
    ${manages.length ? `<label class="nl-t-check" title="Only the people below you in the management tree"><input type="checkbox" id="nl-team-mydept" ${store.get('teamMyDept', false) ? 'checked' : ''}> My team</label>` : ''}`;
}
const nlTeamSum = (n) => (n ? `${n.people} ${n.people === 1 ? 'person' : 'people'} · ${n.tasks} open task${n.tasks === 1 ? '' : 's'}` : '');
// what the page shows: the people on it (cards, or the board's lanes) and their open tasks that pass the filters, once
function nlTeamCount() {
  const test = nlTeamTest();
  if (store.get('nlTeamLayout', 'list') === 'board') {
    const t = nlTeamBoardTasks || []; return { people: new Set(t.flatMap((x) => splitOwners(x.owner).map((o) => o.toLowerCase()))).size, tasks: t.length };
  }
  const names = new Set($$('.person-card', main()).map((c) => String(c.dataset.person).toLowerCase()));
  const tasks = new Set((nlTeamPeople || []).filter((p) => names.has(p.name.toLowerCase())).flatMap((p) => p.tasks).filter((t) => !test || test(t)).map((t) => t.id));
  return { people: names.size, tasks: tasks.size };
}
function nlTeamWire(head) {
  let qt = null;
  const q = $('#nl-team-q', head);
  if (q) q.oninput = () => { clearTimeout(qt); qt = setTimeout(async () => { store.set('teamQuery', q.value); await renderTeam(); const s = $('[data-nl-sum]', head); if (s) s.textContent = nlTeamSum(nlTeamCount()); }, 250); };
  const on = (id, fn) => { const el = $(id, head); if (el) el.onchange = (e) => { fn(e.target); renderTeam().then(nlTeamHead); }; };
  on('#nl-team-sort', (el) => store.set('teamSort', el.value));
  on('#nl-team-busy', (el) => store.set('teamBusy', el.checked));
  on('#nl-team-mydept', (el) => store.set('teamMyDept', el.checked));
}
async function nlTeamHead() {
  if (!nlTasksOn()) return;
  let all = []; let lists = [];
  try { [all, { lists }] = await Promise.all([api.get('/tasks?open=1'), api.get('/task-lists').catch(() => ({ lists: [] }))]); } catch { /* the chips without counts */ }
  if (state.view !== 'team') return;
  // the filters count the team's tasks (everyone's open tasks the page has, each once)
  const roots = [...new Map((nlTeamAll || []).map((t) => [t.id, t])).values()];
  nlTasksHead({ view: '', board: store.get('nlTeamLayout', 'list') === 'board', f: store.get('nlTaskFilter', {}) || {}, proj: '', group: 'status', lists, all, roots, saved: nlTSaved(), team: true, teamN: nlTeamCount() });
}

let nlTeamAll = null; let nlTeamBoardTasks = null; let nlTeamPeople = null;
// the people's open tasks, as the page reads them (for the filters' counts and the board)
async function nlTeamTasks() {
  const list = await api.get('/people/overview');
  const q = String(store.get('teamQuery', '')).toLowerCase(); const manages = (typeof ACCT !== 'undefined' && ACCT.account?.manages) || [];
  const myDept = manages.length && store.get('teamMyDept', false);
  const people = list.filter((p) => (!q || p.name.toLowerCase().includes(q)) && (!myDept || manages.some((n) => n.toLowerCase() === String(p.name).toLowerCase())));
  nlTeamPeople = people; nlTeamAll = people.flatMap((p) => p.tasks);
  return [...new Map(nlTeamAll.map((t) => [t.id, t])).values()];
}
// Board: the status board, a lane per person; dragging a card changes its status (as on Tasks)
async function nlTeamBoard() {
  const test = nlTeamTest(); const tasks = (await nlTeamTasks()).filter((t) => !test || test(t)); nlTeamBoardTasks = tasks;
  const subCards = store.get('boardSubCards', false);
  main().innerHTML = `${nlTeamAddBox()}<div class="nl-board-tools">${subCardsToggle()}</div>
    <div class="task-board-wrap nl-board nl-team-board">${taskBoardHtml(tasks, { subCards, lanes: 'owner', project: true })}
      <p class="small muted nl-board-foot">A lane per person, everyone's open tasks · drag a card to another column to change its status · ▸ on a card opens its details and subtasks</p></div>`;
  wireDrag(main(), async (id, status) => {
    const t = tasks.find((x) => String(x.id) === id); if (!t || t.status === status) return;
    await setTaskStatus(t.id, status, 0);
  });
  nlTeamAddWire();
}
const nlTeamAddBox = () => `<div class="nl-t-add nl-team-add"><input type="text" id="nl-team-add" placeholder="Add a task… (Enter), then pick who it's for   e.g. Call the supplier @fri !high" autocomplete="off" aria-label="Add a task"></div>`;
function nlTeamAddWire() {
  $('#nl-team-add')?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const q = parseQuick(e.target.value); if (!q.title) return;
    try { const t = await api.post('/tasks', q); e.target.value = ''; taskModal(t.id); } catch (err) { toast(err.message, 'error'); }
  });
}
// in the new layout, Team draws as List (the people cards, their own row of controls now in the head) or Board
if (typeof renderTeam === 'function') {
  const teamDraw = renderTeam;
  // eslint-disable-next-line no-global-assign
  renderTeam = async function nlRenderTeam() {
    if (!nlTasksOn()) return teamDraw();
    if (store.get('nlTeamLayout', 'list') === 'board') return nlTeamBoard();
    await Promise.all([teamDraw(), nlTeamTasks()]);
    const m = main(); $(':scope > .kanban-tools', m)?.classList.add('nl-hid');
    if (!$('#nl-team-add', m)) { $(':scope > .kanban-tools', m)?.insertAdjacentHTML('afterend', nlTeamAddBox()); nlTeamAddWire(); }
  };
}
