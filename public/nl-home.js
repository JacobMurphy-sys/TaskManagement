'use strict';
// ✨ The new layout (trial), phase 5: Home in three columns. A head (Home, the date and week, ⋯) with a row of status
// chips; then Today and This week (the focus, its suggestions and the meetings), Needs attention and Projects, and
// Operations and Notes. Everything comes from the same /dashboard call as today's Home and every action goes
// through the same API and helpers (the focus items, quick notes' Assign, tasks, meetings). Operations asks each
// module it has for a line after the page is drawn, so Home never waits on it. Only while the trial is on.

const nlHomeOn = () => typeof nlOn === 'function' && nlOn();
const nlHState = { att: '', sugg: { day: false, week: false } }; // the chip filtering Needs attention; the suggestions opened

async function nlRenderHome() {
  const who = store.get('homePerson', '') || '';
  const qs = new URLSearchParams(Object.entries({ focus_person: who, fx_day: HOME_FX.day || '', fx_week: HOME_FX.week || '' }).filter(([, v]) => v)).toString();
  const [d0] = await Promise.all([api.get(`/dashboard${qs ? `?${qs}` : ''}`), loadProjects()]);
  const mineT = (t) => !who || splitOwners(t.owner).some((o) => sameName(o, who));
  const onProj = (p) => !who || [p.leader, p.sponsor, p.team_names, p.task_owners].some((v) => splitOwners(v).some((o) => sameName(o, who)));
  const d = { ...d0, ...Object.fromEntries(['overdue', 'today', 'week', 'blocked', 'waiting', 'high_priority'].map((k) => [k, d0[k].filter(mineT)])) };
  const ongoing = state.projects.filter((p) => (p.status === 'active' || p.status === 'on_hold') && onProj(p)).map((p) => ({ ...p, health: projectHealth(p) }))
    .sort((a, b) => HEALTH_ORDER[a.health.key] - HEALTH_ORDER[b.health.key] || b.priority - a.priority || String(a.due_at || '9').localeCompare(String(b.due_at || '9')));
  const active = ongoing.filter((p) => p.status === 'active').length; const onHold = ongoing.length - active;
  const warnSym = '<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4M12 17v.5"/></svg>';
  const plural = (n, w, ws = `${w}s`) => `${n.toLocaleString()} ${n === 1 ? w : ws}`;
  const ago = (iso) => Math.max(0, -dayDiff(iso));

  // ---- the focus: the day and week shown (picked, or today and this week), as on today's Home
  const fi = d.focus_items || { day: [], week: [] };
  const todayKey = fi.today || new Date().toISOString().slice(0, 10);
  const dayP = fi.day_period || todayKey; const weekP = fi.week_period || fi.monday || todayKey;
  const isToday = dayP === todayKey; const isThisWeek = weekP === fi.monday;
  const isoWeek = (iso) => { const t = new Date(`${iso}T12:00:00`); t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7)); const w1 = new Date(t.getFullYear(), 0, 4); return 1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7); };
  const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const mon = new Date(`${weekP}T12:00:00`); const sun = new Date(mon); sun.setDate(sun.getDate() + 6);
  const dShort = (x) => x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const fxItem = (f) => `<li class="nl-fx-i ${f.done_at ? 'done' : ''}" data-fx-id="${f.id}">
      <input type="checkbox" data-fx-done="${f.id}" ${f.done_at ? 'checked' : ''} aria-label="${f.done_at ? 'Not done after all' : 'Done'}: ${esc(f.text)}">
      <span class="nl-fx-t" ${f.task_id ? `data-action="open-task" data-id="${f.task_id}" title="Open the task"` : f.project_id ? `data-action="open-project" data-id="${f.project_id}" title="Open the project"` : 'title="Double-click to change"'}>${esc(f.text)}</span>
      ${f.carried ? `<span class="nl-fx-from" title="Set for ${esc(f.scope === 'week' ? `the week of ${fmtShortDate(f.period)}` : fmtDate(f.period))}, not done yet">from ${esc(f.scope === 'week' ? `W${isoWeek(f.period)}` : new Date(`${f.period}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</span>` : ''}
      <span class="nl-fx-acts"><button type="button" class="nl-btn nl-icon nl-xs" data-fx-edit="${f.id}" aria-label="Change">${nlSym('edit')}</button><button type="button" class="nl-btn nl-icon nl-xs" data-fx-del="${f.id}" aria-label="Remove from the focus">✕</button></span></li>`;
  const picked = new Set([...fi.day, ...fi.week].filter((f) => !f.done_at).map((f) => (f.task_id ? `t${f.task_id}` : f.project_id ? `p${f.project_id}` : '')));
  const suggOf = (items) => (items || []).filter((x) => !picked.has(`${x.kind === 'project' ? 'p' : 't'}${x.id}`));
  const sugg = (k, left) => (!left.length ? '' : `<button type="button" class="nl-link nl-fx-slink" data-nl-sugg="${k}" aria-expanded="${nlHState.sugg[k]}">${plural(left.length, 'suggestion')} from due dates, blockers and projects</button>
      <ul class="nl-fx-sugg" ${nlHState.sugg[k] ? '' : 'hidden'}>${left.map((x) => `<li><button type="button" class="nl-btn nl-icon nl-xs" data-fx-pick="${k}" data-kind="${x.kind === 'project' ? 'project' : 'task'}" data-id="${x.id}" aria-label="Add “${esc(x.title)}” to the focus">+</button>
        <span class="nl-fx-t" data-action="${x.kind === 'project' ? 'open-project' : 'open-task'}" data-id="${x.id}">${esc(x.title)}</span><span class="small muted">${esc(x.reasons.slice(0, 2).join(' · '))}</span></li>`).join('')}</ul>`);
  const mRow = (m, withDay) => { const at = m.all_day ? olDay(m.held_at) : new Date(m.held_at);
    const when = `${withDay ? `${at.toLocaleDateString('en-GB', { weekday: 'short' })} ` : ''}${m.all_day ? 'all day' : at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    return `<li class="nl-meet"><span class="nl-meet-w">${esc(when)}</span>${m.outlook ? `<span class="nl-fx-t" data-action="outlook-event" data-ev="${esc(JSON.stringify(m))}">${esc(m.title)}</span>`
      : `<span class="nl-fx-t" data-action="open-meeting" data-id="${m.id}">${esc(m.title)}</span>`}${m.project_name ? `<span class="small muted">${esc(m.project_name)}</span>` : ''}</li>`; };
  const mToday = outlookMerge(d.meetings_day, d.outlook_day); const shownIds = new Set(mToday.map((m) => m.id));
  const mRest = outlookMerge(d.meetings_week, d.outlook_week).filter((m) => !shownIds.has(m.id));
  // the meetings under each card fold away (the heading), remembered per browser with today's Home (fxMeet:day|week)
  const meets = (k, title, list, withDay) => { const open = !!store.get(`fxMeet:${k}`, true);
    return `<h3 class="nl-h3"><button type="button" class="nl-fx-mfold" data-nl-meet="${k}" aria-expanded="${open}" title="Show or hide the meetings (remembered)">${esc(title)} · ${list.length}</button></h3><div class="nl-fx-mbody" ${open ? '' : 'hidden'}>${list.length ? `<ul class="nl-meets">${list.map((m) => mRow(m, withDay)).join('')}</ul>` : '<p class="nl-empty">No meetings planned.</p>'}</div>`; };
  const nav = (k, back) => `<span class="nl-fx-nav"><button type="button" class="nl-btn nl-icon nl-xs" data-fx-step="${k}" data-n="${k === 'day' ? -1 : -7}" aria-label="The ${k} before">‹</button><button type="button" class="nl-btn nl-icon nl-xs" data-fx-step="${k}" data-n="${k === 'day' ? 1 : 7}" aria-label="The ${k} after">›</button>${back ? `<button type="button" class="nl-link" data-fx-now="${k}">${k === 'day' ? 'Today' : 'This week'}</button>` : ''}</span>`;
  const fxCard = (k, title, sub, items, left, meetTitle, ml, withDay, empty, foot = '') => `<section class="nl-card nl-h-fx" data-fx-card="${k}">
      <div class="nl-card-h"><h2>${esc(title)}</h2><div class="nl-card-r"><span class="small muted">${esc(sub)}</span>${nav(k, k === 'day' ? !isToday : !isThisWeek)}<button type="button" class="nl-btn nl-icon" data-fx-add="${k}" aria-label="Add to ${esc(title.toLowerCase())}">+</button></div></div>
      <div class="nl-hb"><form class="nl-fx-new" data-fx-new="${k}" data-period="${k === 'day' ? dayP : weekP}" hidden><input type="text" maxlength="300" placeholder="What ${k === 'day' ? 'needs doing' : 'matters'}? (Enter, Esc)" autocomplete="off" aria-label="Add to the focus"></form>
      <ul class="nl-fx-list">${items.length ? items.map(fxItem).join('') : `<li class="nl-empty">${esc(empty)}</li>`}</ul>
      ${sugg(k, left)}${meets(k, meetTitle, ml, withDay)}${foot}</div></section>`;
  const dd = dayDiff(dayP);
  const dayTitle = isToday ? 'Today' : dd === 1 ? 'Tomorrow' : dd === -1 ? 'Yesterday' : new Date(`${dayP}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  const rem = d.reminders || [];
  const remHtml = rem.length ? `<h3 class="nl-h3">Reminders · ${rem.length}</h3><ul class="nl-meets">${rem.map((r) => `<li class="nl-meet nl-rem"><span class="nl-meet-w">${esc(new Date(r.remind_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span>
      <span class="nl-fx-t" ${r.task_id ? `data-action="open-task" data-id="${r.task_id}"` : ''}>${esc(r.message || r.task_title || 'Reminder')}</span><button type="button" class="nl-btn nl-icon nl-xs" data-action="delete-reminder" data-id="${r.id}" aria-label="Delete the reminder">✕</button></li>`).join('')}</ul>` : '';
  const todayCard = fxCard('day', dayTitle, isToday ? '' : fmtShortDate(dayP), fi.day, isToday ? suggOf(d.focus?.day) : [], isToday ? 'Meetings' : 'Meetings that day', mToday, false, isToday ? 'Nothing set yet: + adds what today is for.' : 'Nothing set for that day.', remHtml);
  const weekCard = fxCard('week', isThisWeek ? 'This week' : `Week ${isoWeek(weekP)}`, `${dShort(mon)} to ${dShort(sun)}`, fi.week, isThisWeek ? suggOf(d.focus?.week) : [], 'Meetings', mRest, true, isThisWeek ? 'Nothing set yet: + adds what this week is for.' : 'Nothing set for that week.',
    nlTopShown('calendar') ? '<p class="nl-card-foot"><a href="#/calendar">Open calendar</a></p>' : '');

  // ---- needs attention: overdue, blocked and waiting, each with the reason in words; a chip narrows it
  const reason = (t) => { const bits = []; let warn = false;
    if (t.due_at && dayDiff(t.due_at) < 0) { bits.push(`${plural(-dayDiff(t.due_at), 'day')} late`); warn = true; }
    if (t.status === 'blocked') { bits.push('blocked'); warn = true; }
    if (t.waiting_on) bits.push(`waiting on ${t.waiting_on}${t.waiting_since ? ` · ${plural(ago(t.waiting_since), 'day')}` : ''}`);
    if (!bits.length && t.due_at) bits.push(dayDiff(t.due_at) === 0 ? 'due today' : dayDiff(t.due_at) === 1 ? 'due tomorrow' : `due ${fmtShortDate(t.due_at)}`);
    return { text: bits.join(' · '), warn }; };
  const ATT = { overdue: d.overdue, blocked: d.blocked, waiting: d.waiting, week: [...d.today, ...d.week] };
  const attAll = [...new Map([...d.overdue, ...d.blocked, ...d.waiting].map((t) => [t.id, t])).values()];
  const att = nlHState.att && ATT[nlHState.att] ? ATT[nlHState.att] : attAll;
  const attRow = (t) => { const r = reason(t); return `<li class="nl-att"><input type="checkbox" data-action="toggle-task" data-id="${t.id}" data-subs="${(t.subtask_count || 0) - (t.subtask_done || 0)}" aria-label="Mark “${esc(t.title)}” done">
      <span class="nl-att-t"><span class="nl-fx-t" data-action="open-task" data-id="${t.id}">${esc(t.title)}</span>${t.project_name ? `<span class="small muted">${esc(t.project_name)}</span>` : ''}</span>
      <span class="nl-att-r ${r.warn ? 'nl-amber' : 'muted'}">${r.warn ? warnSym : ''}${esc(r.text)}</span></li>`; };
  const attName = { overdue: 'Overdue', blocked: 'Blocked', waiting: 'Waiting', week: 'Due in 7 days' }[nlHState.att];
  const attCard = `<section class="nl-card nl-h-att"><div class="nl-card-h"><h2>${attName ? `Needs attention · ${esc(attName.toLowerCase())}` : 'Needs attention'}</h2><div class="nl-card-r">${attName ? '<button type="button" class="nl-link" data-nl-att="">Show all</button>' : ''}<a href="#/tasks">Tasks</a></div></div><div class="nl-hb">
      ${att.length ? `<ul class="nl-atts">${att.map(attRow).join('')}</ul>`
    : `<p class="nl-empty">${attName ? `Nothing ${esc(attName.toLowerCase())}.` : 'Nothing overdue, blocked or waiting.'}</p>`}</div></section>`;

  // ---- projects: name, a short status, progress (coloured by health, with words) and done of total
  const pStatus = (p) => { if (p.status === 'on_hold') return `on hold${p.blocked_count ? ` · ${p.blocked_count} blocked` : ''}`;
    const bits = [];
    if (p.overdue_count) bits.push(`${p.overdue_count} overdue`);
    if (p.blocked_count) bits.push(`${p.blocked_count} blocked`);
    const ph = phaseLine(p); if (ph) bits.push(ph.replace(/<[^>]+>/g, ''));
    else if (p.due_at) bits.push(`${dayDiff(p.due_at) < 0 ? 'was due' : 'due'} ${fmtShortDate(p.due_at)}`);
    if (!bits.length) bits.push(p.next_action ? `next: ${p.next_action}` : 'no next action');
    return bits.join(' · '); };
  const pRow = (p) => { const pct = p.task_count ? Math.round((p.done_count / p.task_count) * 100) : 0; const tone = { risk: 'amber', watch: 'amber', ok: 'good', hold: 'hold' }[p.health.key];
    return `<li class="nl-proj" data-action="open-project" data-id="${p.id}" tabindex="0" title="${esc(`${p.health.label}: ${p.health.why}`)}">
      <span class="nl-proj-1"><b>${esc(p.name)}</b><span class="small ${p.health.key === 'risk' ? 'nl-amber' : 'muted'}">${p.health.key === 'risk' ? warnSym : ''}${esc(pStatus(p))}</span></span>
      <span class="nl-proj-2"><span class="nl-bar ${tone}" role="img" aria-label="${p.done_count} of ${p.task_count} tasks done, ${esc(p.health.label.toLowerCase())}"><span style="width:${pct}%"></span></span><span class="num small">${p.done_count}/${p.task_count}</span></span></li>`; };
  const projCard = !projOk() ? '' : `<section class="nl-card nl-h-proj"><div class="nl-card-h"><h2>Projects · ${ongoing.length}</h2><div class="nl-card-r">${modOk('projects') ? '<a href="#/kanban">Board</a>' : ''}</div></div><div class="nl-hb">
      ${ongoing.length ? `<ul class="nl-projs">${ongoing.map(pRow).join('')}</ul>` : '<p class="nl-empty">No ongoing projects. <button type="button" class="nl-link" data-action="new-project">Create one</button></p>'}</div></section>`;

  // ---- notes: unsorted quick notes with File, then the latest notes
  const qn = d.quick_notes || [];
  const notesCard = `<section class="nl-card nl-h-notes"><div class="nl-card-h"><h2>Notes</h2><div class="nl-card-r"><button type="button" class="nl-link" data-action="quick-note">+ Quick note</button>${nlTopShown('notebook') ? '<a href="#/notebook/unsorted">Open Notebook</a>' : ''}</div></div><div class="nl-hb">
      <h3 class="nl-h3">Unsorted quick notes · ${qn.length}</h3>
      ${qn.length ? `<ul class="nl-qns">${qn.map((n) => `<li class="nl-qn"><span class="nl-qn-t" title="Written ${esc(fmtDateTime(n.created_at))}">${n.title && !/^quick note$/i.test(n.title.trim()) ? `<b>${esc(n.title)}</b> ` : ''}${esc(n.body)}</span>
        <span class="nl-qn-a"><button type="button" class="nl-btn nl-fill nl-sm" data-action="qn-assign" data-id="${n.id}" title="Put it on a task, a new task or a project">File</button>
        <button type="button" class="nl-btn nl-icon nl-xs" data-action="qn-edit" data-id="${n.id}" aria-label="Change the note">${nlSym('edit')}</button><button type="button" class="nl-btn nl-icon nl-xs" data-action="qn-delete" data-id="${n.id}" aria-label="Delete the note">✕</button></span></li>`).join('')}</ul>` : '<p class="nl-empty">Nothing to sort. N writes a quick note.</p>'}
      <h3 class="nl-h3">Latest · ${d.recent_notes.length}</h3>
      ${d.recent_notes.length ? `<ul class="nl-hnotes">${d.recent_notes.map((n) => `<li class="nl-hnote"><span class="small muted">${esc(fmtRelative(n.created_at))} · ${n.project_id ? `<a href="#/project/${n.project_id}">${esc(n.project_name)}</a>` : '<a href="#/tasks">Tasks</a>'}${n.task_title ? ` · <a href="javascript:void 0" data-action="open-task" data-id="${n.task_id}">${esc(n.task_title)}</a>` : ''}</span>
        <span class="nl-hnote-b">${linkify(n.body)}</span></li>`).join('')}</ul>` : '<p class="nl-empty">No notes yet.</p>'}</div></section>`;
  const opsCard = '<section class="nl-card nl-h-ops" id="nl-h-ops"><div class="nl-card-h"><h2>Operations</h2></div><div class="nl-h-opsb nl-hb"><p class="nl-empty">Looking at each module…</p></div></section>';
  const hasOps = ['planning', 'cpm', 'maintenance'].some(nlTopShown);

  main().classList.remove('cockpit-main'); main().classList.add('nl-fit'); // one view: the columns fit the window, each panel scrolls on its own
  main().innerHTML = `<div class="nl-home">
      <div class="nl-h-col">${todayCard}${weekCard}</div>
      <div class="nl-h-col">${attCard}${projCard}</div>
      <div class="nl-h-col">${hasOps ? opsCard : ''}${notesCard}</div></div>`;

  // ---- the head: Home, the date and week, ⋯ (status report, Excel); the chips under it
  const head = nlPageHead(); head.dataset.owner = 'home'; const k = nlParts();
  const now = new Date();
  const chip = (key, label, n, tone = '', href = '') => `<button type="button" class="nl-hchip ${tone} ${n ? '' : 'zero'}" ${href ? `data-nl-go="${href}"` : `data-nl-att="${key}"`} aria-pressed="${!href && nlHState.att === key}">${tone === 'amber' && n ? warnSym : ''}${esc(label)}</button>`;
  const chips = [chip('overdue', `${d.overdue.length} overdue`, d.overdue.length, d.overdue.length ? 'amber' : ''), chip('blocked', `${d.blocked.length} blocked`, d.blocked.length),
    chip('waiting', `${d.waiting.length} waiting`, d.waiting.length), chip('week', `${d.today.length + d.week.length} due in 7 days`, d.today.length + d.week.length),
    projOk() ? chip('', `${plural(active, 'active project')}${onHold ? ` · ${onHold} on hold` : ''}`, ongoing.length, '', '#/kanban') : '',
    modOk('ideas') ? chip('', plural(d.ideas.open, 'idea'), d.ideas.open, '', '#/ideas') : ''].join('');
  const more = [...(modOk('report') ? [{ label: 'Status report', run: () => { location.hash = '#/report'; } }] : []), ...(modOk('projects') ? [{ label: 'Everything as an Excel workbook', href: 'api/export.xlsx', download: true }] : [])];
  const other = who && !sameName(who, nlMe()) ? `<span class="nl-chip">Showing ${esc(who)} <button type="button" class="nl-vchip-x" data-nl-who aria-label="Show everyone again">✕</button></span>` : '';
  head.innerHTML = `<header class="nl-head"><div class="nl-head-l"><h1>Home</h1><span class="nl-h-date">${esc(now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))} · week ${isoWeek(ymd(now))}</span>${other}</div>
      <div class="nl-head-r">${k.more(more)}</div></header>
    <div class="nl-hchips" role="group" aria-label="Status">${chips}</div>`;
  k.wire(head); head.hidden = false;
  const attGo = (key) => { nlHState.att = nlHState.att === key ? '' : key; nlRenderHome(); };
  head.onclick = (e) => {
    const a = e.target.closest('[data-nl-att]'); if (a) return attGo(a.dataset.nlAtt);
    const g = e.target.closest('[data-nl-go]'); if (g) { location.hash = g.dataset.nlGo; return; }
    if (e.target.closest('[data-nl-who]')) { store.set('homePerson', ''); route(); }
  };

  // ---- the focus: + opens the box (Enter adds, Esc closes), tick, change, remove, + on a suggestion, ‹ ›
  const fxPerson = who || undefined;
  const fxDo = async (fn) => { try { await fn(); nlRenderHome(); } catch (err) { toast(err.message, 'error'); } };
  const fxEdit = (id) => { const el = $(`[data-fx-id="${id}"] .nl-fx-t`); const text = prompt('Focus on', el?.textContent || ''); if (text && text.trim()) fxDo(() => api.patch(`/focus-items/${id}`, { text: text.trim() })); };
  const fxGo = (kk, iso) => { HOME_FX[kk] = iso && iso !== (kk === 'day' ? todayKey : fi.monday) ? iso : null; nlRenderHome(); };
  const m = main();
  m.onclick = (e) => {
    const t = e.target;
    const add = t.closest('[data-fx-add]'); if (add) { const f = $(`[data-fx-new="${add.dataset.fxAdd}"]`); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); return; }
    const ed = t.closest('[data-fx-edit]'); if (ed) return fxEdit(ed.dataset.fxEdit);
    const del = t.closest('[data-fx-del]'); if (del) return fxDo(() => api.del(`/focus-items/${del.dataset.fxDel}`));
    const pk = t.closest('[data-fx-pick]'); if (pk) return fxDo(() => api.post('/focus-items', { scope: pk.dataset.fxPick, [pk.dataset.kind === 'project' ? 'project_id' : 'task_id']: Number(pk.dataset.id), person: fxPerson }));
    const sg = t.closest('[data-nl-sugg]'); if (sg) { const kk = sg.dataset.nlSugg; nlHState.sugg[kk] = !nlHState.sugg[kk]; sg.setAttribute('aria-expanded', String(nlHState.sugg[kk])); sg.nextElementSibling.hidden = !nlHState.sugg[kk]; return; }
    const mf = t.closest('[data-nl-meet]'); if (mf) { const open = mf.getAttribute('aria-expanded') !== 'true'; store.set(`fxMeet:${mf.dataset.nlMeet}`, open); mf.setAttribute('aria-expanded', String(open)); mf.closest('h3').nextElementSibling.hidden = !open; return; }
    const st = t.closest('[data-fx-step]'); if (st) { const kk = st.dataset.fxStep; const x = new Date(`${kk === 'day' ? dayP : weekP}T12:00:00`); x.setDate(x.getDate() + Number(st.dataset.n)); return fxGo(kk, ymd(x)); }
    const nw = t.closest('[data-fx-now]'); if (nw) return fxGo(nw.dataset.fxNow, null);
    const at = t.closest('[data-nl-att]'); if (at) return attGo(at.dataset.nlAtt);
  };
  m.onchange = (e) => { const c = e.target.closest('[data-fx-done]'); if (c) fxDo(() => api.patch(`/focus-items/${c.dataset.fxDone}`, { done: c.checked })); };
  m.ondblclick = (e) => { const t = e.target.closest('.nl-fx-i .nl-fx-t:not([data-action])'); if (t) fxEdit(t.closest('[data-fx-id]').dataset.fxId); };
  m.onkeydown = (e) => { const p = e.target.closest('.nl-proj'); if (p && e.target === p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); p.click(); } };
  $$('[data-fx-new]', m).forEach((f) => {
    const inp = f.querySelector('input');
    f.onsubmit = (e) => { e.preventDefault(); const text = inp.value.trim(); if (!text) return; fxDo(() => api.post('/focus-items', { scope: f.dataset.fxNew, period: f.dataset.period, text, person: fxPerson })); };
    inp.onkeydown = (e) => { if (e.key === 'Escape') { inp.value = ''; f.hidden = true; } };
  });
  if (hasOps) nlHomeOps();
}

// Operations: one line for each module that has something to say, with the way straight to it. Each module is
// asked on its own (what its own page asks), after Home is drawn; one that fails or has nothing is left out.
async function nlHomeOps() {
  const box = $('#nl-h-ops .nl-h-opsb'); if (!box) return;
  const warnSym = '<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4M12 17v.5"/></svg>';
  const line = ({ mod, head, warn, sub, action, href, run }) => `<li class="nl-op"><span class="nl-op-l"><span class="small muted">${esc(mod)}</span><b class="${warn ? 'nl-amber' : ''}">${warn ? warnSym : ''}${esc(head)}</b>${sub ? `<span class="small muted">${esc(sub)}</span>` : ''}</span>
    ${href ? `<a class="nl-op-a" href="${esc(href)}"${run ? ` data-nl-op="${esc(run)}"` : ''}>${esc(action)}</a>` : ''}</li>`;
  const N = (n) => Number(n || 0).toLocaleString('en-GB');
  const jobs = [];
  if (nlTopShown('planning')) jobs.push((async () => {
    const mode = ['bau', 'score', 'mitigation'].includes(store.get('planMode', 'fifo')) ? store.get('planMode') : 'fifo';
    const p = await api.get(`/plan?mode=${mode}`); const today = new Date(); const t0 = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const js = pdJobs('perso', p); const due = js.filter((j) => j.due === t0); const qty = due.reduce((s, j) => s + (j.qty || 0), 0);
    const late = due.filter((j) => j.late_minutes > 0); const over = js.filter((j) => j.deadline && new Date(j.deadline) < today);
    const next = due.filter((j) => j.deadline && new Date(j.deadline) >= today).map((j) => j.deadline.slice(11, 16)).sort()[0];
    if (!qty && !over.length) return line({ mod: 'Production', head: 'Nothing due today', sub: 'Perso', action: 'Open', href: '#/planning', run: 'prod' });
    return line({ mod: 'Production', head: qty ? `${N(qty)} cards due today` : `${N(over.length)} jobs overdue`, warn: late.length > 0 || over.length > 0,
      sub: [p.projected && late.length ? `${late.length} job${late.length === 1 ? '' : 's'} projected late` : '', over.length && qty ? `${over.length} overdue` : '', next ? `next cut-off ${next}` : ''].filter(Boolean).join(' · '), action: 'Open', href: '#/planning', run: 'prod' });
  })());
  if (nlTopShown('cpm')) jobs.push((async () => {
    const o = await api.get('/cpm/overview'); const g = o.generated || {};
    if (!g.stale) return '';
    return line({ mod: 'Capacity', head: 'Capacity planning is out of date', warn: true, sub: g.at ? `generated ${new Date(g.at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}` : '', action: 'Refresh', href: '#/cpm' });
  })());
  if (nlTopShown('maintenance')) jobs.push((async () => {
    const [m, inv] = await Promise.all([api.get('/prod/maint'), api.get('/maint/inv').catch(() => null)]);
    const today = new Date().toISOString().slice(0, 10);
    const open = (m.items || []).filter((x) => x.status !== 'closed'); const late = open.filter((x) => x.target_date && x.target_date < today);
    const low = inv?.totals ? (inv.totals.low || 0) + (inv.totals.empty || 0) : 0;
    const out = [];
    if (open.length) out.push(line({ mod: 'Maintenance', head: `${N(open.length)} open machine ticket${open.length === 1 ? '' : 's'}`, warn: late.length > 0, sub: late.length ? `${late.length} past the target date` : '', action: 'Open', href: '#/maintenance' }));
    if (low) out.push(line({ mod: 'Spare parts', head: `${N(low)} part${low === 1 ? '' : 's'} low or out of stock`, warn: true, action: 'Open', href: '#/maintenance' }));
    return out.join('');
  })());
  const res = await Promise.allSettled(jobs);
  if (!box.isConnected) return;
  const html = res.map((r) => (r.status === 'fulfilled' ? r.value : '')).filter(Boolean).join('');
  box.innerHTML = html ? `<ul class="nl-ops">${html}</ul>` : '<p class="nl-empty">Nothing from operations needs you.</p>';
  box.onclick = (e) => { const a = e.target.closest('[data-nl-op="prod"]'); if (a) { store.set('planHalf', 'perso'); store.set('planView', 'dash'); } };
}
