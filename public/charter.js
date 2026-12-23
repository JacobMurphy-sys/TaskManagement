'use strict';
// Project charter (the standard project template), the standalone Tasks page, and
// their Settings sections. Loaded before app.js; uses its helpers at call time.

const CHARTER_REQUIRED = ['name', 'problem', 'goals', 'sponsor', 'leader'];

async function loadLookups() {
  state.lookups = await api.get('/lookups');
  return state.lookups;
}
const lookupList = (id, list) => `<datalist id="${id}">${(state.lookups?.[list] || []).filter((l) => l.active)
  .map((l) => `<option value="${esc(l.name)}">`).join('')}</datalist>`;

// Charter fields for the new-project / escalate / promote forms. `v` pre-fills values.
function charterFieldsHtml(v = {}) {
  const req = '<span class="req" title="Required">*</span>';
  const ta = (name, label, rows = 3, required = false, hint = '') => `<label class="f full"><span>${label}${required ? req : ''}</span>
    <textarea name="${name}" rows="${rows}" ${required ? 'required' : ''} placeholder="${esc(hint)}">${esc(v[name])}</textarea></label>`;
  const inp = (name, label, required = false, extra = '') => `<label class="f"><span>${label}${required ? req : ''}</span>
    <input type="text" name="${name}" value="${esc(v[name])}" ${required ? 'required' : ''} ${extra}></label>`;
  return `
    <label class="f full"><span>Project title${req}</span><input type="text" name="name" required value="${esc(v.name)}"></label>
    ${ta('problem', 'Problem definition', 3, true, 'What is the problem, where and how big is it?')}
    ${ta('goals', 'Goals of the project', 2, true, 'What will be different when the project is done?')}
    ${inp('sponsor', 'Management sponsor', true, 'list="people" autocomplete="off" data-contact="Management sponsor"')}
    ${inp('leader', 'Project leader', true, 'list="people" autocomplete="off" data-contact="Project leader"')}
    ${inp('policy_deployment', 'Policy deployment', false, 'list="lk-policy"')}
    ${inp('category', 'Category', false, 'list="lk-category"')}
    ${inp('gm_effect', 'Gross margin effect', false, `placeholder="e.g. +0.5% or ${esc(state.settings?.currency || '')}40k/yr"`)}
    <details class="full"><summary class="muted small">Scope and benefits (can be completed later on the Charter tab)</summary>
      <div class="form-grid" style="margin-top:8px">
        ${ta('in_scope', 'In scope', 2)}${ta('out_scope', 'Out of scope', 2)}
        ${ta('benefits_quantified', 'Quantified business benefits', 2)}${ta('benefits_other', 'Not quantified business benefits', 2)}
      </div>
    </details>
    ${lookupList('lk-policy', 'policy_deployment')}${lookupList('lk-category', 'category')}
    <datalist id="people"></datalist>`; // filled by enhanceContactFields()
}
const CHARTER_FORM_KEYS = ['name', 'problem', 'goals', 'sponsor', 'leader', 'project_code', 'policy_deployment', 'category',
  'gm_effect', 'in_scope', 'out_scope', 'benefits_quantified', 'benefits_other'];

// ---- Charter tab ----------------------------------------------------------------

// Red / Yellow / Green, as in the template's Status column (same rules as the Excel export).
function ragStatus(t) {
  if (t.status === 'done') return 'Green';
  if (t.due_at && dayDiff(t.due_at) < 0) return 'Red';
  if (t.status === 'blocked' || t.status === 'on_hold' || (t.status === 'todo' && t.due_at && dayDiff(t.due_at) <= 7)) return 'Yellow';
  return 'Green';
}
const RAG_ICON = { Green: '🟢', Yellow: '🟡', Red: '🔴' };
// A phase: Red with overdue tasks or past its end, Yellow when something is blocked or it ends soon without starting.
function phaseRag(ph) {
  if (ph.status === 'done') return 'Green';
  if (ph.overdue_count) return 'Red';
  return ragStatus({ status: ph.blocked_count ? 'blocked' : ph.started_count ? 'in_progress' : 'todo', due_at: ph.due_at });
}

function phaseTimelineBox(phases) {
  return `<div class="ch-box"><label>Timeline — sub projects <span class="small muted">— the project's phases; dates are set on the Overview tab</span></label>
    <table class="ch-table ro"><thead><tr><th>Phase</th><th>Tasks</th><th>Baseline</th><th>Planned complete</th><th>Actual start</th><th>Completed</th><th>Status</th></tr></thead><tbody>
    ${phases.map((ph, i) => {
      const rag = phaseRag(ph);
      return `<tr><td>${i + 1}. ${esc(ph.name)}</td><td class="nowrap">${ph.done_count}/${ph.task_count}</td>
        <td class="nowrap">${ph.baseline_due_at ? esc(fmtShortDate(ph.baseline_due_at)) : '—'}</td>
        <td class="nowrap">${ph.due_at ? dueChip({ ...ph, status: ph.status === 'done' ? 'done' : 'todo' }) : '—'}</td>
        <td class="nowrap">${ph.actual_start ? esc(fmtShortDate(ph.actual_start)) : ''}</td>
        <td class="nowrap">${ph.completed_at ? esc(fmtShortDate(ph.completed_at)) : ''}</td>
        <td class="nowrap">${RAG_ICON[rag]} ${ph.status === 'done' ? 'Complete' : rag}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function timelineBox(title, what, list, baseline) {
  return `<div class="ch-box"><label>${title} <span class="small muted">— ${what}; owners and dates are set in each task</span></label>
    ${list.length ? `<table class="ch-table ro"><thead><tr><th>Task</th><th>Owner</th><th>Baseline</th><th>Planned complete</th><th>Actual start</th><th>Completed</th><th>Status</th></tr></thead><tbody>
    ${list.map((m) => {
      const b = baseline.get(m.id);
      const rag = ragStatus(m);
      return `<tr><td><a href="#" data-action="open-task" data-id="${m.id}">${esc(m.title)}</a></td>
        <td>${esc(m.owner || '')}</td>
        <td class="nowrap">${b && b.due_at ? esc(fmtShortDate(b.due_at)) : '—'}</td>
        <td class="nowrap">${m.due_at ? dueChip(m) : '—'}</td>
        <td class="nowrap">${m.actual_start ? esc(fmtShortDate(m.actual_start)) : ''}</td>
        <td class="nowrap">${m.completed_at ? esc(fmtShortDate(m.completed_at)) : ''}</td>
        <td class="nowrap" title="Red: overdue · Yellow: blocked, or due within a week and not started · Green: on track or complete">${RAG_ICON[rag]} ${m.status === 'done' ? 'Complete' : rag}</td></tr>`;
    }).join('')}</tbody></table>` : '<div class="empty small">None yet.</div>'}
  </div>`;
}

function charterMeter(c) {
  const level = c.missing_required.length ? 'over' : c.pct < 100 ? 'near' : '';
  return `<span class="meter wide ${level}" title="${c.pct}% of the charter completed"><span style="width:${c.pct}%"></span></span>`;
}

function charterNudge(p) {
  const c = p.charter.completeness;
  if (c.pct === 100) return '';
  return `<div class="baseline-box charter-nudge">
    <span>Charter <b>${c.pct}%</b> complete</span> ${charterMeter(c)}
    ${c.missing_required.length ? `<span class="chip overdue">⚠ Missing: ${esc(c.missing_required.join(', '))}</span>` : ''}
    <a href="#/project/${p.id}/charter">Complete the charter →</a></div>`;
}

function renderCharterTab(root, p) {
  const c = p.charter.completeness;
  const box = (name, label, rows = 3) => `<div class="ch-box"><label for="ch-${name}">${label}${CHARTER_REQUIRED.includes(name) ? '<span class="req">*</span>' : ''}</label>
    <textarea id="ch-${name}" name="${name}" rows="${Math.max(rows, String(p[name] || '').split('\n').length + 1)}">${esc(p[name])}</textarea></div>`;
  const small = (name, label, list) => `<div class="ch-box"><label for="ch-${name}">${label}${CHARTER_REQUIRED.includes(name) ? '<span class="req">*</span>' : ''}</label>
    <input id="ch-${name}" type="text" name="${name}" value="${esc(p[name])}" ${list ? `list="${list}" autocomplete="off"` : ''}
      ${list === 'people' ? `data-contact="${esc(label)}"` : ''}></div>`;
  const baseline = new Map(((p.baseline_snapshot || {}).tasks || []).map((t) => [t.id, t]));
  root.innerHTML = `
    <div class="charter-bar row">
      <span>Charter <b>${c.pct}%</b> complete</span> ${charterMeter(c)}
      ${c.missing.length ? `<span class="small muted">To do: ${esc(c.missing.join(', '))}</span>` : '<span class="small muted">✓ Every section is filled in</span>'}
      <div class="spacer"></div>
      <a class="button" href="api/projects/${p.id}/charter.xlsx" title="Your standard template filled in (set it up under Settings)">⬇ Charter (Excel)</a>
      <a class="button" href="api/projects/${p.id}/charter.pdf" download title="The charter on one page, to send or print">📄 Summary (PDF)</a>
      <button data-action="print-charter">🖨 Print</button>
    </div>
    <div class="charter card" id="charter-form">
      <div class="ch-title"><label for="ch-name">Project title<span class="req">*</span></label><input id="ch-name" type="text" name="name" value="${esc(p.name)}"></div>
      <div class="ch-grid">
        <div class="ch-col">
          ${box('problem', 'Problem definition', 6)}
          ${box('goals', 'Goals of the project', 3)}
          <div class="ch-box"><label>Team (incl. capacity p.p.)</label>
            <table class="ch-table"><thead><tr><th>Name</th><th>Role</th><th>Capacity</th><th></th></tr></thead><tbody>
            ${p.charter.team.map((m) => `<tr data-team="${m.id}">
              <td><input type="text" name="name" value="${esc(m.name)}" list="people" autocomplete="off" data-contact="Team member" data-role-field></td>
              <td><input type="text" name="role" value="${esc(m.role)}"></td>
              <td><input type="text" name="capacity" value="${esc(m.capacity)}" placeholder="e.g. 20% / 1 day a week"></td>
              <td><button class="icon" data-action="del-team" data-id="${m.id}" title="Remove">✕</button></td></tr>`).join('')}
            <tr class="ch-add" data-add="team"><td><input type="text" name="name" placeholder="+ Add person… (Enter)" list="people" autocomplete="off" data-contact="Add to the team" data-role-field></td>
              <td><input type="text" name="role" placeholder="Role"></td><td><input type="text" name="capacity" placeholder="Capacity"></td><td></td></tr>
            </tbody></table></div>
          ${box('in_scope', 'In scope', 2)}
          ${box('out_scope', 'Out of scope', 2)}
          ${box('benefits_quantified', 'Quantified business benefits', 2)}
          ${box('benefits_other', 'Not quantified business benefits', 2)}
        </div>
        <div class="ch-col">
          <div class="ch-row3">${small('sponsor', 'Management sponsor', 'people')}${small('leader', 'Project leader', 'people')}
            <div class="ch-box"><label>Current date</label><div class="ch-static">${esc(fmtDate(new Date()))}</div></div></div>
          <div class="ch-row3">${small('policy_deployment', 'Policy deployment', 'lk-policy')}${small('category', 'Category', 'lk-category')}
            ${small('gm_effect', 'Gross margin effect')}</div>
          <div class="ch-row3 ch-id"><div class="ch-box" title="Given automatically, from one site-wide list: never repeated"><label>Project ID</label><div class="ch-static"><b>${esc(p.project_code || '—')}</b></div></div>
            <div class="ch-box"><label>Budget</label><div class="ch-static">${p.budget !== null && p.budget !== undefined ? money(p.budget, projCur(p)) : '—'}
              <span class="small muted">· spent ${money(p.spent || 0, projCur(p))}</span></div></div>
            <div class="ch-box"><label>Due date</label><div class="ch-static">${p.due_at ? esc(fmtDate(p.due_at)) : '—'}</div></div></div>
          <div class="ch-box"><label>Improvement KPIs</label>
            <table class="ch-table"><thead><tr><th>KPI</th><th>Unit</th><th>Baseline</th><th>Target</th><th>Current</th><th></th></tr></thead><tbody>
            ${p.charter.kpis.map((k) => `<tr data-kpi="${k.id}">
              <td><input type="text" name="name" value="${esc(k.name)}"></td><td><input type="text" name="unit" value="${esc(k.unit)}"></td>
              <td><input type="text" name="baseline" value="${esc(k.baseline)}"></td><td><input type="text" name="target" value="${esc(k.target)}"></td>
              <td><input type="text" name="current" value="${esc(k.current)}"></td>
              <td><button class="icon" data-action="del-kpi" data-id="${k.id}" title="Remove">✕</button></td></tr>`).join('')}
            <tr class="ch-add" data-add="kpis"><td><input type="text" name="name" placeholder="+ Add KPI… (Enter)"></td>
              <td><input type="text" name="unit" placeholder="Unit"></td><td><input type="text" name="baseline" placeholder="Baseline"></td>
              <td><input type="text" name="target" placeholder="Target"></td><td><input type="text" name="current" placeholder="Current"></td><td></td></tr>
            </tbody></table></div>
          ${p.charter.phases.length ? `${phaseTimelineBox(p.charter.phases)}
          ${timelineBox('Timeline — actions agreed', 'the project\'s tasks', p.charter.tasks.filter((t) => !t.parent_id), baseline)}` : `
          ${timelineBox('Timeline — sub projects', 'the project\'s top-level tasks (or add phases on the Overview tab)', p.charter.tasks.filter((t) => !t.parent_id), baseline)}
          ${timelineBox('Timeline — actions agreed', 'subtasks of those tasks', p.charter.tasks.filter((t) => t.parent_id), baseline)}`}
        </div>
      </div>
      ${lookupList('lk-policy', 'policy_deployment')}${lookupList('lk-category', 'category')}
      <datalist id="people"></datalist>
    </div>`;

  enhanceContactFields(root, p.id); // contacts autofill + 📇 on sponsor, leader and team names
  // Autosave project fields.
  $$('#charter-form [name]', root).forEach((el) => {
    if (el.closest('tr')) return;
    el.addEventListener('change', async () => {
      try {
        await api.patch(`/projects/${p.id}`, { [el.name]: el.value });
        toast('Charter saved');
        if (el.name === 'name') loadProjects();
      } catch (err) {
        toast(err.message, 'error');
        el.value = p[el.name] ?? '';
      }
    });
  });
  // Team / KPI rows: edit in place, Enter on the add row to add.
  for (const [attr, path] of [['team', 'team'], ['kpi', 'kpis']]) {
    $$(`tr[data-${attr}] input`, root).forEach((el) => el.addEventListener('change', async () => {
      try { await api.patch(`/${path}/${el.closest('tr').dataset[attr]}`, { [el.name]: el.value }); toast('Saved'); } catch (err) { toast(err.message, 'error'); }
    }));
  }
  $$('tr[data-add] input', root).forEach((el) => el.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const row = el.closest('tr');
    const body = Object.fromEntries($$('input', row).map((i) => [i.name, i.value.trim()]));
    if (!body.name) { $('input[name=name]', row).focus(); return; }
    try {
      await api.post(`/projects/${p.id}/${row.dataset.add}`, body);
      await route();
      $(`tr[data-add="${row.dataset.add}"] input[name=name]`)?.focus();
    } catch (err) { toast(err.message, 'error'); }
  }));
}

function printCharter() {
  document.body.classList.add('printing-charter');
  const style = document.createElement('style');
  style.textContent = '@page { size: A4 landscape; margin: 10mm; }';
  document.head.append(style);
  window.print();
  setTimeout(() => { document.body.classList.remove('printing-charter'); style.remove(); }, 500);
}

// ---- promote a standalone task to a project ---------------------------------------

async function promoteDialog(t) {
  await loadLookups();
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Promote to a project</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="muted">"${esc(t.title)}" becomes a project. Its subtasks become the project's tasks and its notes move across.
      Fill in the core of the project charter; the rest can be completed later on the Charter tab.</p>
    <form id="promote-form" class="form-grid">
      ${charterFieldsHtml({ name: t.title, problem: t.description })}
      <div class="full row"><div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">Create project</button></div>
    </form>`, { wide: true });
  enhanceContactFields($('#promote-form'), null);
  $('#promote-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const p = await api.post(`/tasks/${t.id}/promote`, f);
      closeModal();
      toast(`"${p.name}" is now a project`);
      await loadProjects();
      location.hash = `#/project/${p.id}`;
    } catch (err) { toast(err.message, 'error'); }
  });
}

// ---- standalone Tasks page ----------------------------------------------------------

// ---- Hide: projects, departments and people kept out of the Tasks page's views (this browser remembers it).
// A task is left out when its project is hidden, or when every one of its owners is hidden (by name or by their
// department); a task shared with someone still shown stays. "No owner" hides the tasks nobody owns.
const tasksHidden = () => { const h = store.get('tasksHide', null) || {};
  return { projects: Array.isArray(h.projects) ? h.projects : [], depts: Array.isArray(h.depts) ? h.depts : [], people: Array.isArray(h.people) ? h.people : [] }; };
let tasksHideOpen = null; // the menu stays open (at its scroll) while ticking
async function tasksHideFilter(tasks, { projects = true } = {}) {
  const h = tasksHidden();
  let groups = []; try { groups = await ownerOptions(null); } catch { /* no contacts */ }
  const lc = (x) => String(x).toLowerCase();
  const has = (arr, v) => arr.some((x) => lc(x) === lc(v));
  const dept = (n) => deptOfName(groups, n);
  const hiddenOwner = (o) => has(h.people, o) || (!!dept(o) && has(h.depts, dept(o)));
  const hidden = (t) => (projects && t.project_id && h.projects.some((p) => String(p.id) === String(t.project_id)))
    || (splitOwners(t.owner).length ? splitOwners(t.owner).every(hiddenOwner) : has(h.people, '—'));
  const uniq = (arr) => arr.filter((n, i, a) => a.findIndex((x) => lc(x) === lc(n)) === i).sort((a, b) => a.localeCompare(b));
  const people = uniq([...tasks.flatMap((t) => splitOwners(t.owner)), ...h.people.filter((n) => n !== '—')]);
  const depts = uniq([...people.map(dept).filter(Boolean), ...h.depts]);
  const projs = projects ? [...new Map([...h.projects.map((p) => [String(p.id), p.name]), ...tasks.filter((t) => t.project_id).map((t) => [String(t.project_id), t.project_name])]).entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1]))) : [];
  const box = (kind, val, label, on, name = '') => `<label><input type="checkbox" data-hide-kind="${kind}" data-hide-val="${esc(val)}" data-hide-name="${esc(name)}" ${on ? 'checked' : ''}> ${label}</label>`;
  const section = (title, rows) => (rows.length ? `<div class="dd-h">${title}</div>${rows.join('')}` : '');
  const count = (projects ? h.projects.length : 0) + h.depts.length + h.people.length;
  const items = `<div class="small muted tasks-hide-note">Tick what to keep out of this view.</div>`
    + section('Projects', projs.map(([id, n]) => box('projects', id, esc(n || 'Project'), h.projects.some((p) => String(p.id) === id), n)))
    + section('Departments', depts.map((d) => box('depts', d, esc(d), has(h.depts, d))))
    + section('People', [box('people', '—', '<span class="muted">No owner</span>', has(h.people, '—')), ...people.map((n) => box('people', n, `${personDot(n)} ${esc(n)}${dept(n) ? ` <span class="muted small">${esc(dept(n))}</span>` : ''}`, has(h.people, n)))])
    + (count ? '<hr><button type="button" data-tasks-unhide="all">Show everything again</button>' : '');
  const menu = ddMenu(`⊘ Hide${count ? ` <b class="tasks-hide-n">${count}</b>` : ''}`, items, { title: 'Keep projects, departments or people out of this view', cls: 'dd-wide tasks-hide', right: false });
  const chip = (kind, val, label) => `<span class="tasks-hidden-chip">${label}<button type="button" class="icon" data-tasks-unhide="${kind}" data-val="${esc(val)}" title="Show again">✕</button></span>`;
  const strip = count ? `<div class="tasks-hidden small"><span class="muted">Hidden:</span>
    ${(projects ? h.projects : []).map((p) => chip('projects', p.id, esc(p.name || 'a project'))).join('')}
    ${h.depts.map((d) => chip('depts', d, esc(d))).join('')}
    ${h.people.map((n) => chip('people', n, n === '—' ? 'No owner' : esc(n))).join('')}
    <button type="button" class="link" data-tasks-unhide="all">Show all</button></div>` : '';
  return { keep: tasks.filter((t) => !hidden(t)), menu, strip, left: tasks.filter(hidden).length };
}
// after the page is drawn again, the menu opens where it was
function tasksHideReopen() {
  if (tasksHideOpen === null) return;
  const d = $('#main details.tasks-hide'); if (d) { d.open = true; const p = d.querySelector('.dd-panel'); if (p) p.scrollTop = tasksHideOpen; }
  tasksHideOpen = null;
}
document.addEventListener('change', (e) => {
  const cb = e.target.closest('[data-hide-kind]'); if (!cb) return;
  const h = tasksHidden(); const { hideKind: kind, hideVal: val, hideName: name } = cb.dataset;
  const same = (x) => (kind === 'projects' ? String(x.id) === val : String(x).toLowerCase() === val.toLowerCase());
  h[kind] = h[kind].filter((x) => !same(x));
  if (cb.checked) h[kind].push(kind === 'projects' ? { id: val, name } : val);
  store.set('tasksHide', h);
  tasksHideOpen = cb.closest('.dd-panel')?.scrollTop || 0;
  route();
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tasks-unhide]'); if (!b) return;
  const kind = b.dataset.tasksUnhide; const h = tasksHidden();
  if (kind === 'all') store.set('tasksHide', { projects: [], depts: [], people: [] });
  else { h[kind] = h[kind].filter((x) => (kind === 'projects' ? String(x.id) !== b.dataset.val : String(x).toLowerCase() !== b.dataset.val.toLowerCase())); store.set('tasksHide', h); }
  route();
});

// My tasks (the Tasks page's first view): every ad-hoc task, as before, and the project tasks you own (with their
// subtasks), so a task doesn't leave the page when it's put in a project. Done project tasks stay for 14 days.
// ⊘ Hide takes projects out. Not signed in (no "you"): the ad-hoc tasks only.
function myTasksPool(all) {
  const me = (typeof ACCT !== 'undefined' && ACCT.account?.person) || '';
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const byId = new Map(all.map((t) => [t.id, t]));
  const owned = (t) => !!me && splitOwners(t.owner).some((o) => sameName(o, me));
  const mineUp = (t) => { for (let x = t, n = 0; x && n < 20; x = byId.get(x.parent_id), n += 1) if (owned(x)) return true; return false; };
  return all.filter((t) => !t.project_id || (mineUp(t) && (t.status !== 'done' || String(t.completed_at || '') >= since)));
}
async function renderTasks() {
  if (store.get('tasksScope', 'standalone') === 'all') return renderAllTasks();
  if (store.get('tasksScope', 'standalone') === 'lists') return renderMyLists();
  const hide = await tasksHideFilter(myTasksPool(await api.get('/tasks')));
  const list = hide.keep;
  const withProj = list.some((t) => t.project_id); // project tasks in view: each shows its project, and no drag to reorder (the lists are separate)
  const board = store.get('taskPageView', 'board') === 'board'; // ▦ the board first
  const hideDone = store.get('hideDoneStandalone', false);
  const focus = store.get('taskFocus', '');
  const tree = buildTree(list);
  const flat = hideDone ? list.filter((t) => t.status !== 'done') : list;
  const shown = focusTree(hideDone ? tree.filter((t) => t.status !== 'done') : tree, focus);
  const open = list.filter((t) => t.status !== 'done').length;
  const pseudo = { baseline_set_at: null };
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Tasks</h1>
      ${tasksScopeSeg('standalone')}${hide.menu}<span class="muted small">${open} open · ad-hoc tasks, and project tasks you own</span><div class="spacer"></div>
      ${board ? subCardsToggle() : `<label class="small muted row"><input type="checkbox" data-action="toggle-hide-done-standalone" ${hideDone ? 'checked' : ''}> Hide completed</label>`}
      ${taskViewSeg(board)}</div>
    ${hide.strip}
    ${taskStripHtml(board ? list : flat, focus, { done: board || !hideDone })}
    <div class="${board ? 'task-board-wrap' : 'card task-card'}">
      ${board ? taskBoardHtml(list, { focus, subCards: store.get('boardSubCards', false), project: withProj }) : `
        ${shown.length ? taskListHtml(shown, pseudo, hideDone, withProj ? { project: true, drag: false, crumb: true } : {}) : `<div class="empty">${focus ? 'None of these right now.' : 'No tasks here yet. Add one below.'}</div>`}
        <div class="add-task"><input type="text" id="add-task-input" placeholder="Add a task… (Enter)   e.g. Renew parking permit @fri !high" autocomplete="off"></div>`}
      <div class="small muted" style="margin-top:6px">${SHORTCUTS_HELP} · ${board ? 'Drag a card to another column to change its status · tick or click ○ ▶ ⛔ ✓ on a subtask · ＋ subtask adds one' : 'Click a status or priority to change it · ▾ folds a task\'s subtasks'} · Open a task to move it into a project, or to 🚀 promote it to a project of its own.</div>
    </div>`;
  tasksHideReopen();
  for (const id of ['#add-task-input', '#board-add']) {
    $(id)?.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      const q = parseQuick(e.target.value);
      if (!q.title) return;
      const t = await api.post('/tasks', q);
      await refresh();
      taskModal(t.id); // the new task open, to fill in the rest
    });
  }
  if (board) {
    wireDrag(main(), async (id, status) => {
      const t = list.find((x) => String(x.id) === id);
      if (!t || t.status === status) return;
      await setTaskStatus(t.id, status, t.subtask_count - t.subtask_done);
    });
  }
}

// ▦ Board (first) or ☰ List, for both of the Tasks page's views
const taskViewSeg = (board) => `<div class="seg" role="group" aria-label="View"><button data-action="standalone-view" data-view="board" class="${board ? 'on' : ''}" title="A column per status">Board</button><button data-action="standalone-view" data-view="list" class="${board ? '' : 'on'}" title="A checklist">List</button></div>`;
// ✅ the Tasks page's two views: the standalone tasks, or every open task (projects' too, subtasks among them)
const tasksScopeSeg = (on) => `<div class="seg" role="group" aria-label="Which tasks"><button type="button" data-tasks-scope="standalone" class="${on === 'standalone' ? 'on' : ''}" title="Your tasks: every ad-hoc task, and the project tasks you own (⊘ Hide takes projects out)">My tasks</button><button type="button" data-tasks-scope="all" class="${on === 'all' ? 'on' : ''}" title="Every open task, in projects or not — filter by person or project">All open tasks</button><button type="button" data-tasks-scope="lists" class="${on === 'lists' ? 'on' : ''}" title="Your own lists: file any task in them, kanban style, apart from its status">My lists</button></div>`;
document.addEventListener('click', (e) => { const b = e.target.closest('[data-tasks-scope]'); if (!b) return; store.set('tasksScope', b.dataset.tasksScope); route(); });

async function renderAllTasks() {
  const all = await api.get('/tasks?open=1');
  const who = store.get('tasksPerson', '') || ''; const proj = store.get('tasksProject', '') || ''; const sort = store.get('tasksSort', 'due');
  const focus = store.get('taskFocus', '') === 'done' ? '' : store.get('taskFocus', '');
  const everyone = [...new Set(all.flatMap((t) => splitOwners(t.owner)))].filter((n, i, a) => a.findIndex((x) => sameName(x, n)) === i).sort((a, b) => a.localeCompare(b));
  const projects = [...new Map(all.filter((t) => t.project_id).map((t) => [t.project_id, t.project_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const hide = await tasksHideFilter(all);
  const list = hide.keep.filter((t) => (!who || (who === '—' ? !t.owner : splitOwners(t.owner).some((o) => sameName(o, who)))) && (!proj || String(t.project_id || 0) === proj));
  // subtasks under their task (a subtask whose task isn't listed stands on its own, with its task's name)
  const roots = buildTree(list);
  // each task sorted by the most pressing of itself and its subtasks
  const fam = (t) => [t, ...(t.children || []).flatMap(fam)];
  const due = (t) => fam(t).map((x) => x.due_at || '9').sort()[0];
  const prio = (t) => Math.max(...fam(t).map((x) => x.priority));
  const SORTS = { due: ['Due date', (a, b) => due(a).localeCompare(due(b)) || prio(b) - prio(a)],
    priority: ['Priority', (a, b) => prio(b) - prio(a) || due(a).localeCompare(due(b))],
    age: ['Open longest', (a, b) => String(a.created_at).localeCompare(String(b.created_at))],
    owner: ['Owner', (a, b) => String(a.owner || '~').localeCompare(String(b.owner || '~')) || due(a).localeCompare(due(b))],
    project: ['Project', (a, b) => String(a.project_name || '~').localeCompare(String(b.project_name || '~')) || due(a).localeCompare(due(b))] };
  const board = store.get('taskPageView', 'board') === 'board';
  const lanes = store.get('boardLanes', '');
  const sorted = focusTree(roots.sort((SORTS[sort] || SORTS.due)[1]), focus);
  const pseudo = { baseline_set_at: null };
  const opts = { drag: false, project: sort !== 'project', crumb: true };
  // grouped by owner when sorted by owner, by project when sorted by project
  const groupKey = sort === 'owner' ? (t) => splitOwners(t.owner)[0] || '' : sort === 'project' ? (t) => t.project_name || '' : null;
  let body = '';
  if (board) {
    // the cards in each column: the most pressing first
    const cardSort = (a, b) => String(a.due_at || '9').localeCompare(String(b.due_at || '9')) || b.priority - a.priority;
    body = taskBoardHtml(list, { project: lanes !== 'project', cols: ['todo', 'in_progress', 'blocked', 'on_hold'], lanes, focus, sort: cardSort, subCards: store.get('boardSubCards', false), add: false });
  } else if (groupKey) {
    const groups = new Map(); for (const t of sorted) { const k = groupKey(t); (groups.get(k) || groups.set(k, []).get(k)).push(t); }
    body = [...groups].map(([k, ts]) => `<h3 class="tasks-group">${sort === 'owner' ? (k ? personChip(k) : '<span class="muted">No owner</span>') : esc(k || 'Standalone tasks')} <span class="small muted">${fam({ children: ts }).length - 1}</span></h3>${taskListHtml(ts, pseudo, false, opts)}`).join('');
  } else body = taskListHtml(sorted, pseudo, false, opts);
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Tasks</h1>${tasksScopeSeg('all')}
      <label class="person-pick" title="One person's open tasks">${who && who !== '—' ? personDot(who) : '👤'}<select id="tasks-person"><option value="">Everyone</option><option value="—" ${who === '—' ? 'selected' : ''}>No owner</option>${everyone.map((n) => `<option ${sameName(n, who) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <label class="person-pick" title="One project's open tasks">🗂<select id="tasks-project"><option value="">All projects</option><option value="0" ${proj === '0' ? 'selected' : ''}>Standalone</option>${projects.map(([id, n]) => `<option value="${id}" ${String(id) === proj ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      ${hide.menu}
      ${board ? `<label class="person-pick" title="Swimlanes: a row of columns per person or per project">☰<select id="board-lanes">${options({ '': 'No swimlanes', owner: 'A lane per person', project: 'A lane per project' }, lanes)}</select></label>${subCardsToggle()}`
        : `<label class="person-pick" title="Order">↕<select id="tasks-sort">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
      <div class="spacer"></div>${taskViewSeg(board)}</div>
    ${hide.strip}
    ${taskStripHtml(list, focus, { done: false })}
    <div class="${board ? 'task-board-wrap' : 'card all-tasks task-card'}">${sorted.length ? body : `<div class="empty">${focus ? 'None of these right now.' : 'Nothing open here.'}</div>`}
      <div class="small muted" style="margin-top:8px">${board ? 'Drag a card to another column to change its status · a task\'s subtasks are on its card (↳ marks a subtask whose task isn\'t shown) · finished tasks leave this view' : 'Subtasks sit under their task (↳ marks one whose task isn\'t in the list) · click a status or priority to change it · ▾ folds a task\'s subtasks'}</div></div>`;
  tasksHideReopen();
  $('#tasks-person').onchange = (e) => { store.set('tasksPerson', e.target.value); route(); };
  $('#tasks-project').onchange = (e) => { store.set('tasksProject', e.target.value); route(); };
  $('#tasks-sort')?.addEventListener('change', (e) => { store.set('tasksSort', e.target.value); route(); });
  $('#board-lanes')?.addEventListener('change', (e) => { store.set('boardLanes', e.target.value); route(); });
  if (board) {
    wireDrag(main(), async (id, status) => {
      const t = all.find((x) => String(x.id) === id);
      if (!t || t.status === status) return;
      await setTaskStatus(t.id, status, t.subtask_count - t.subtask_done);
    });
  }
}

// ---- Settings: pick-lists and the Excel template ----------------------------------------

async function renderCharterSettings(root) {
  const [lookups, tpl] = await Promise.all([loadLookups(), api.get('/charter-template')]);
  const listCard = (list, title, hint) => `<div class="card"><h2>${title}</h2><p class="small muted">${hint}</p>
    <table class="log"><thead><tr><th>Name</th><th>Active</th><th class="num">Projects</th><th></th></tr></thead>
    <tbody>${lookups[list].map((l) => `<tr>
      <td><input type="text" value="${esc(l.name)}" data-lookup-name="${l.id}"></td>
      <td><input type="checkbox" data-lookup-active="${l.id}" ${l.active ? 'checked' : ''}></td>
      <td class="num">${l.used}</td>
      <td><button class="icon" data-action="del-lookup" data-id="${l.id}" title="Delete">✕</button></td></tr>`).join('')}</tbody></table>
    ${lookups[list].length ? '' : '<div class="empty small">Nothing yet. Add the options you use.</div>'}
    <div class="row" style="margin-top:8px;flex-wrap:nowrap"><input type="text" data-lookup-add="${list}" placeholder="Add… (Enter)"></div></div>`;
  const fieldRow = (f) => {
    const m = tpl.mapping[f.key] || {};
    return `<tr data-field="${f.key}"><td>${esc(f.label)}</td>
      <td><select name="sheet"><option value="">— not used —</option>${(tpl.sheets || []).map((s) =>
        `<option ${s === m.sheet ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></td>
      <td><input type="text" name="cell" value="${esc(m.cell || '')}" placeholder="e.g. B4" style="width:80px"></td>
      <td><select name="mode">${options({ replace: 'Put value in the cell', append: 'Add under the label in the cell' }, m.mode || 'replace')}</select></td>
      <td class="small muted">${m.label_cell ? `label in ${esc(m.label_cell)}` : (m.cell ? 'set by you' : '<span class="chip overdue">not found</span>')}</td></tr>`;
  };
  root.innerHTML = `
    <div class="grid dash" style="margin-top:16px">
      ${listCard('category', 'Project categories', 'The choices offered for a project charter\'s <b>Category</b>. Renaming one updates the projects using it.')}
      ${listCard('policy_deployment', 'Policy deployment', 'The choices offered for <b>Policy deployment</b> (e.g. your strategic objectives).')}
    </div>
    <div class="card" style="margin-top:16px">
      <h2>Project charter Excel template</h2>
      <p class="small muted">Upload your standard project template (.xlsx). The app finds each label (Problem definition, Management
        Sponsor, …) and fills the box next to it, so <b>⬇ Charter (Excel)</b> on a project produces your own form filled in.
        Check the cells below and correct any that are wrong. Until a template is uploaded, a plain one-sheet charter is produced.</p>
      <div class="row">
        <label class="button">📤 ${tpl.uploaded ? 'Replace template' : 'Upload template'}<input type="file" id="tpl-file" accept=".xlsx" hidden></label>
        ${tpl.uploaded ? `<span class="small">Current: <b>${esc(tpl.file_name || 'template.xlsx')}</b>${tpl.uploaded_at ? ` · uploaded ${esc(fmtDateTime(tpl.uploaded_at))}` : ''}</span>
          <button data-action="tpl-detect">↻ Detect again</button><button class="danger" data-action="tpl-remove">Remove</button>` : ''}
      </div>
      ${tpl.error ? `<p class="chip overdue">⚠ ${esc(tpl.error)}</p>` : ''}
      ${tpl.timelines?.length ? `<p class="small">Timeline grids found: ${tpl.timelines.map((g) => `<b>${esc(g.title)}</b> (${esc(g.sheet)}, rows ${g.first_row}–${g.last_row}, ${g.rows} rows, ${g.months} month columns)`).join(' and ')}.
        ${tpl.timelines.some((g) => g.kind === 'sub') ? 'Sub projects are filled from the project\'s top-level tasks' : ''}${tpl.timelines.some((g) => g.kind === 'actions') ? ', actions from their subtasks' : ''}:
        owner, planned complete date, planned months shaded, <b>S</b> in the month work actually started, <b>x</b> in the month it was completed,
        and Red / Yellow / Green status. The year headers are set to the project's years.</p>` : ''}
      ${tpl.output_sheets?.length ? `<p class="small">Downloaded charters contain only: <b>${tpl.output_sheets.map(esc).join(', ')}</b>.${tpl.dropped_sheets?.length
        ? ` <span class="muted">Left out: ${tpl.dropped_sheets.map(esc).join(', ')}.</span>` : ''}</p>` : ''}
      ${tpl.uploaded ? `<table class="log" id="tpl-map" style="margin-top:12px">
        <thead><tr><th>Charter field</th><th>Sheet</th><th>Cell</th><th>How</th><th></th></tr></thead>
        <tbody>${tpl.fields.map(fieldRow).join('')}</tbody></table>
        <div class="row" style="margin-top:10px"><button class="primary" data-action="tpl-save">Save cell mapping</button>
          <span class="small muted">Tip: open your template in Excel to see each box's top-left cell (e.g. <b>B4</b>).
          For a merged box, use its top-left cell.</span></div>` : ''}
    </div>`;

  const reload = () => renderCharterSettings(root);
  $$('[data-lookup-name]', root).forEach((el) => el.addEventListener('change', async () => {
    try { await api.patch(`/lookups/${el.dataset.lookupName}`, { name: el.value }); toast('Saved'); } catch (err) { toast(err.message, 'error'); }
    reload();
  }));
  $$('[data-lookup-active]', root).forEach((el) => el.addEventListener('change', async () => {
    await api.patch(`/lookups/${el.dataset.lookupActive}`, { active: el.checked });
    reload();
  }));
  $$('[data-lookup-add]', root).forEach((el) => el.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !el.value.trim()) return;
    try { await api.post('/lookups', { list: el.dataset.lookupAdd, name: el.value }); } catch (err) { toast(err.message, 'error'); }
    await reload();
    $(`[data-lookup-add="${el.dataset.lookupAdd}"]`, root)?.focus();
  }));
  $('#tpl-file', root)?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const res = await fetch('api/charter-template', { method: 'POST', body: file,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(file.name) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast(data.error || 'Upload failed', 'error'); return; }
    const found = Object.keys(data.mapping).length;
    toast(`Template uploaded: ${found} of ${data.fields.length} fields found`);
    reload();
  });
  root.onclick = async (e) => { // assigned (not added) so re-rendering doesn't stack handlers
    const el = e.target.closest('[data-action]');
    if (!el) return;
    if (el.dataset.action === 'tpl-save') {
      const mapping = {};
      for (const row of $$('#tpl-map tr[data-field]', root)) {
        const sheet = $('[name=sheet]', row).value;
        const cell = $('[name=cell]', row).value.trim();
        if (sheet && cell) mapping[row.dataset.field] = { sheet, cell, mode: $('[name=mode]', row).value };
      }
      try { await api.patch('/charter-template', { mapping }); toast('Cell mapping saved'); reload(); } catch (err) { toast(err.message, 'error'); }
    } else if (el.dataset.action === 'tpl-detect') {
      await api.post('/charter-template/detect');
      toast('Labels detected again');
      reload();
    } else if (el.dataset.action === 'tpl-remove') {
      if (!confirm('Remove the uploaded template? Charters will use the plain layout until you upload one again.')) return;
      await api.del('/charter-template');
      reload();
    } else if (el.dataset.action === 'del-lookup') {
      if (!confirm('Delete this item? Projects keep the value they already have.')) return;
      await api.del(`/lookups/${el.dataset.id}`);
      reload();
    }
  };
}

// ---- My lists: your own kanban lists (e.g. "This week", "Waiting on suppliers") that any open task can be filed
// in, apart from its status, owner and project; Not in a list holds your open tasks that aren't in one yet
async function renderMyLists() {
  const [every, L] = await Promise.all([api.get('/tasks?open=1'), api.get('/task-lists')]);
  const hide = await tasksHideFilter(every);
  const all = hide.keep; const shownIds = new Set(all.map((t) => t.id));
  const me = (typeof ACCT !== 'undefined' && ACCT.account?.person) || '';
  const pool = store.get('listsPool', me ? 'mine' : 'all'); // what "Not in a list" offers: my open tasks, or every open one
  const filed = new Map(L.items.map((x) => [x.task_id, x.list_id]));
  const open = new Set(all.map((t) => t.id));
  const mine = (t) => !me || splitOwners(t.owner).some((o) => sameName(o, me));
  const loose = all.filter((t) => !filed.has(t.id) && (pool === 'all' || mine(t)))
    .sort((a, b) => String(a.due_at || '9').localeCompare(String(b.due_at || '9')) || b.priority - a.priority).map((t) => t.id);
  const head = (l, i) => `<span class="tlist-name" data-list-act="rename" data-id="${l.id}" title="Rename">${esc(l.name)}</span>
    <span class="tlist-tools">${i ? `<button type="button" class="icon" data-list-act="left" data-id="${l.id}" title="Move it left">‹</button>` : ''}${i < L.lists.length - 1 ? `<button type="button" class="icon" data-list-act="right" data-id="${l.id}" title="Move it right">›</button>` : ''}<button type="button" class="icon" data-list-act="rename" data-id="${l.id}" title="Rename">✎</button><button type="button" class="icon" data-list-act="delete" data-id="${l.id}" title="Remove the list (its tasks go back to Not in a list)">🗑</button></span>`;
  const groups = [
    { key: 'none', title: `<span>Not in a list</span>`, ids: loose,
      foot: `<div class="tlist-pool small"><label><input type="radio" name="lists-pool" value="mine" ${pool === 'mine' ? 'checked' : ''} ${me ? '' : 'disabled'}> My tasks</label> <label><input type="radio" name="lists-pool" value="all" ${pool === 'all' ? 'checked' : ''}> All open tasks</label></div>` },
    ...L.lists.map((l, i) => ({ key: String(l.id), title: head(l, i), ids: L.items.filter((x) => x.list_id === l.id && open.has(x.task_id) && shownIds.has(x.task_id)).map((x) => x.task_id) })),
  ];
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Tasks</h1>${tasksScopeSeg('lists')}<span class="muted small">${L.lists.length ? `${L.lists.length} list${L.lists.length === 1 ? '' : 's'} · ${L.items.filter((x) => open.has(x.task_id)).length} open tasks filed` : 'make a list, then drag tasks into it'}</span><input type="text" id="new-list" class="tlist-newin" placeholder="＋ New list (name, Enter)" maxlength="60" autocomplete="off" title="Your own lists: drag a task into one to file it there. Its status, owner and project stay as they are, and only you see your lists.">${hide.menu}<div class="spacer"></div>${subCardsToggle().replace(/<label[\s\S]*<\/label>/, '')}</div>
    ${hide.strip}
    <div class="task-board-wrap">${taskBoardHtml(all, { groups, subCards: true, project: true })}
      <div class="small muted" style="margin-top:6px">Drag a card between lists to file it · back to Not in a list to take it out · done tasks leave the board (they're back in their list if reopened) · ✎ or click a list's name to rename it · only you see your lists</div></div>`;
  tasksHideReopen();
  // drag a card to a list
  $$('.tlists .kcard[draggable]').forEach((c) => {
    c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', c.dataset.id); e.dataTransfer.setData('application/x-sithub-task', c.dataset.id); c.classList.add('dragging'); });
    c.addEventListener('dragend', () => c.classList.remove('dragging'));
  });
  $$('.tlists .column[data-list]').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', async (e) => {
      e.preventDefault(); col.classList.remove('drag-over');
      // (only a task dragged from this board: a link or selected text dropped here carries other text, which went to
      // the server as a task number and came back "404 Not Found")
      const id = e.dataTransfer.getData('application/x-sithub-task'); if (!/^\d+$/.test(id)) return;
      const to = col.dataset.list === 'none' ? null : Number(col.dataset.list);
      if ((filed.get(Number(id)) ?? null) === to) return;
      try { await api.put(`/task-lists/task/${id}`, { list: to }); route(); } catch (err) { toast(err.message, 'error'); }
    });
  });
  // ＋ a new task straight into a list (a standalone task, yours; filed in the list unless it's Not in a list)
  $$('[data-list-add]').forEach((inp) => inp.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const q = parseQuick(e.target.value); if (!q.title) return;
    const key = inp.dataset.listAdd;
    try {
      const t = await api.post('/tasks', { ...q, ...(me ? { owner: me } : {}) });
      if (key !== 'none') await api.put(`/task-lists/task/${t.id}`, { list: Number(key) });
      await route(); taskModal(t.id); // the new task open, to fill in the rest
    } catch (err) { toast(err.message, 'error'); }
  }));
  $('#new-list')?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !e.target.value.trim()) return;
    try { await api.post('/task-lists', { name: e.target.value.trim() }); await route(); $('#new-list')?.focus(); } catch (err) { toast(err.message, 'error'); }
  });
  $$('[name="lists-pool"]').forEach((r) => r.addEventListener('change', () => { store.set('listsPool', r.value); route(); }));
  $$('[data-list-act]').forEach((b) => b.addEventListener('click', async () => {
    const id = Number(b.dataset.id); const l = L.lists.find((x) => x.id === id); const act = b.dataset.listAct;
    try {
      if (act === 'rename') { const name = prompt('The list\'s name', l.name); if (!name || !name.trim() || name.trim() === l.name) return; await api.patch(`/task-lists/${id}`, { name: name.trim() }); }
      else if (act === 'left' || act === 'right') await api.patch(`/task-lists/${id}`, { move: act === 'left' ? -1 : 1 });
      else if (act === 'delete') { if (!confirm(`Remove the list “${l.name}”? Its tasks aren't touched: they go back to Not in a list.`)) return; await api.del(`/task-lists/${id}`); }
      route();
    } catch (err) { toast(err.message, 'error'); }
  }));
}
