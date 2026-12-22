'use strict';
// Calendar: the app's own meetings in month, week and day views. Click a meeting to
// open it, click an empty slot to add one, drag to reschedule, drag the bottom edge
// (week/day) to change its length. Loaded before app.js; uses its helpers.
// Calendars of people's own making (Audits, Training…): each a colour, shown or hidden here, shared by its owner with
// people or teams (to see it, or to add to and change it). An entry on one is a meeting with calendar_id; all day, it
// runs from its first day to end_day.

const CAL_HOUR_PX = 48; // height of one hour in week/day view
const CAL_SNAP = 15; // minutes
const calDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const calAddDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const calMonday = (d) => calAddDays(calDay(d), -((new Date(d).getDay() + 6) % 7));
const calTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const calSameDay = (a, b) => dateKey(a) === dateKey(b);

// One colour per project (and grey for meetings of their own); an entry on a calendar: the calendar's colour.
function calColour(m) {
  if (m.calendar_color) return m.calendar_color;
  if (!m.project_id) return '#7a8496';
  const hues = [212, 145, 28, 280, 350, 180, 48, 255, 100, 320];
  return `hsl(${hues[m.project_id % hues.length]}, 62%, 48%)`;
}

function calRange(view, anchor) {
  if (view === 'month') {
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const start = calMonday(first);
    return [start, calAddDays(start, 42)];
  }
  if (view === 'week') { const start = calMonday(anchor); return [start, calAddDays(start, 7)]; }
  const start = calDay(anchor);
  return [start, calAddDays(start, 1)];
}

async function renderCalendar() {
  const view = store.get('calView', matchMedia('(max-width: 700px)').matches ? 'day' : 'week'); // a phone: a day at a time
  const anchor = new Date(`${store.get('calDate', dateKey(new Date()))}T12:00`);
  const filter = store.get('calProject', '');
  const [from, to] = calRange(view, anchor);
  const q = `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`;
  let [meetings, outlook, olState, cals] = await Promise.all([api.get(`/meetings?${q}`), api.get(`/me/outlook/events?${q}`).catch(() => []), api.get('/me/outlook').catch(() => ({})),
    api.get('/calendars').catch(() => ({ calendars: [], sharing: false, swatch: [] }))]);
  state.calendars = cals;
  const hidden = new Set(store.get('calHidden', []));
  meetings = meetings.filter((m) => !m.calendar_id || !hidden.has(m.calendar_id)); // a calendar ticked off: its entries hidden
  if (filter) outlook = [];
  if (filter === 'none') meetings = meetings.filter((m) => !m.project_id);
  else if (filter) meetings = meetings.filter((m) => String(m.project_id) === filter);
  const title = view === 'month' ? anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : view === 'week' ? `${from.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} – ${calAddDays(to, -1).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : anchor.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const projects = state.projects.filter((p) => p.status !== 'archived');
  const shown = new Map(meetings.filter((m) => !m.calendar_id).map((m) => [m.project_id || 0, m.project_name || 'No project'])); // (a calendar's entries: in its colour, in the calendars row)
  main().innerHTML = `
    <div class="kanban-tools cal-tools">
      <h1 style="margin:0">Calendar</h1>
      <div class="row" style="gap:4px"><button data-cal-nav="-1" title="Previous (←)">‹</button><button data-cal-nav="0">Today</button>
        <button data-cal-nav="1" title="Next (→)">›</button></div>
      <h2 class="cal-title">${esc(title)}</h2>
      <div class="spacer"></div>
      <select id="cal-project" title="Show meetings of">
        <option value="">All meetings</option><option value="none" ${filter === 'none' ? 'selected' : ''}>No project</option>
        ${projects.map((p) => `<option value="${p.id}" ${String(p.id) === filter ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <div class="seg" role="group">${['month', 'week', 'day'].map((v) =>
        `<button data-cal-view="${v}" class="${view === v ? 'on' : ''}">${v[0].toUpperCase()}${v.slice(1)}</button>`).join('')}</div>
      <button type="button" data-cal-outlook class="${olState.error ? 'ol-bad' : ''}" title="${olState.connected ? (olState.error ? esc(`Outlook not read: ${olState.error}`) : 'Your Outlook calendar is linked: read every 15 minutes') : 'Show your Outlook meetings here, one way'}"><i class="ol-dot ${olState.connected ? 'on' : ''}"></i>Outlook</button>
      <button class="primary" data-cal-new>＋ Meeting</button>
    </div>
    ${shown.size || outlook.length ? `<div class="cal-legend small">${[...shown].map(([id, name]) =>
      `<span><i style="background:${calColour({ project_id: id })}"></i>${esc(name)}</span>`).join('')}${outlook.length ? `<span><i style="background:${OL_COLOUR}"></i>Outlook (read-only)</span>` : ''}</div>` : ''}
    ${calBarHtml(cals, hidden)}
    <div class="card cal-card" id="cal-root"></div>
    <div class="small muted" style="margin-top:6px">Click a meeting to open it · click an empty ${view === 'month' ? 'day' : 'time'} to add one ·
      drag to move${view === 'month' ? '' : ' · drag the bottom edge to change the length'}</div>`;
  const root = $('#cal-root');
  const allDay = [...meetings.filter((m) => m.all_day), ...outlook.filter((e) => e.all_day)]; const timed = [...meetings.filter((m) => !m.all_day), ...outlook.filter((e) => !e.all_day)];
  if (view === 'month') calMonth(root, anchor, from, timed, allDay); else calWeek(root, from, view === 'week' ? 7 : 1, timed, allDay);
  // (looked up in the page just drawn: the new layout may still hold the last draw's buttons in its head, and a second
  // draw straight after the first would wire those, leaving its own dead)
  const pg = main();
  $('[data-cal-outlook]', pg).addEventListener('click', outlookDialog);

  const go = (date, v = view) => { store.set('calDate', dateKey(date)); store.set('calView', v); renderCalendar(); };
  $$('[data-cal-nav]', pg).forEach((b) => b.addEventListener('click', () => {
    const n = Number(b.dataset.calNav);
    if (!n) return go(new Date());
    if (view === 'month') return go(new Date(anchor.getFullYear(), anchor.getMonth() + n, 1));
    return go(calAddDays(anchor, n * (view === 'week' ? 7 : 1)));
  }));
  $$('[data-cal-view]', pg).forEach((b) => b.addEventListener('click', () => go(anchor, b.dataset.calView)));
  $('#cal-project', pg).addEventListener('change', (e) => { store.set('calProject', e.target.value); renderCalendar(); });
  $$('[data-cal-show]', pg).forEach((cb) => cb.addEventListener('change', () => {
    const h = new Set(store.get('calHidden', [])); const id = Number(cb.dataset.calShow); if (cb.checked) h.delete(id); else h.add(id);
    store.set('calHidden', [...h]); renderCalendar();
  }));
  $('[data-cal-add]', pg)?.addEventListener('click', () => calendarDialog(null));
  $$('[data-cal-edit]', pg).forEach((b) => b.addEventListener('click', () => calendarDialog(cals.calendars.find((c) => c.id === Number(b.dataset.calEdit)))));
  $('[data-cal-new]', pg).addEventListener('click', () => calNew(calDay(view === 'month' && !calSameDay(anchor, new Date()) ? anchor : new Date()), true));
  root.addEventListener('click', (e) => {
    const day = e.target.closest('[data-cal-goto]');
    if (day) { e.stopPropagation(); go(new Date(`${day.dataset.calGoto}T12:00`), 'day'); }
  });
}

// New meeting at a day (09:00, or the next half hour today) or an exact time.
function calNew(when, dayOnly) {
  const at = new Date(when);
  if (dayOnly) {
    const now = new Date();
    if (calSameDay(at, now) && now.getHours() >= 9) at.setHours(now.getHours() + (now.getMinutes() >= 30 ? 1 : 0), now.getMinutes() >= 30 ? 0 : 30, 0, 0);
    else at.setHours(9, 0, 0, 0);
  }
  const filter = store.get('calProject', '');
  const last = Number(store.get('calLastCal', 0)); const addable = (state.calendars?.calendars || []).some((c) => c.id === last && c.role !== 'read');
  newMeetingDialog({ at: at.toISOString(), pickProject: true, projectId: filter && filter !== 'none' ? Number(filter) : null, calendarId: addable ? last : null, day: dayOnly });
}

async function calMove(m, start, duration) {
  const body = {};
  if (start && start.toISOString() !== new Date(m.held_at).toISOString()) body.held_at = start.toISOString();
  if (duration && duration !== m.duration_min) body.duration_min = duration;
  if (!Object.keys(body).length) return renderCalendar();
  try {
    await api.patch(`/meetings/${m.id}`, body);
    const s = start || new Date(m.held_at);
    toast(`“${m.title}” ${s.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${calTime(s)}–${calTime(new Date(s.getTime() + (duration || m.duration_min) * 60000))}`);
  } catch (err) { toast(err.message, 'error'); }
  renderCalendar();
}

// an all-day entry moved to start on another day (dragged in the month): its last day moves with it
async function calMoveDays(m, day) {
  const first = dateKey(new Date(m.held_at)); if (day === first) return renderCalendar();
  const shift = Math.round((new Date(`${day}T12:00`) - new Date(`${first}T12:00`)) / 86400000);
  const last = dateKey(calAddDays(new Date(`${m.end_day || first}T12:00`), shift));
  try { await api.patch(`/meetings/${m.id}`, { held_at: new Date(`${day}T00:00`).toISOString(), end_day: last }); toast(`“${m.title}” ${meetingSpanText({ ...m, held_at: new Date(`${day}T00:00`).toISOString(), end_day: last })}`); } catch (err) { toast(err.message, 'error'); }
  renderCalendar();
}
// an entry of SITHUB's touches a day: all day, from its first day to its last
const calOnDay = (e, d) => (e.outlook ? olOnDay(e, d) : !!e.all_day && dateKey(new Date(e.held_at)) <= dateKey(d) && (e.end_day || dateKey(new Date(e.held_at))) >= dateKey(d));
const calTip = (m) => [m.title, m.all_day ? meetingSpanText(m) : `${calTime(new Date(m.held_at))}–${calTime(meetingEnd(m))}`,
  m.calendar_name ? `Calendar: ${m.calendar_name}${m.read_only ? ' (shared with you to see, not change)' : ''}` : null, m.project_name || (m.calendar_name ? null : 'No project'),
  m.task_title && `re: ${m.task_title}`, m.location && `📍 ${m.location}`, m.attendees && `${m.attendees}`,
  m.action_count && `☑ ${m.actions_done}/${m.action_count} actions`].filter(Boolean).join('\n');

// ---- month -----------------------------------------------------------------------------

function calMonth(root, anchor, start, meetings, allDay = []) {
  const today = new Date();
  const days = Array.from({ length: 42 }, (_, i) => calAddDays(start, i));
  const byDay = new Map();
  for (const m of meetings) {
    const k = dateKey(new Date(m.held_at));
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(m);
  }
  const names = Array.from({ length: 7 }, (_, i) => calAddDays(start, i).toLocaleDateString(undefined, { weekday: 'short' }));
  root.innerHTML = `<div class="cal-month">${names.map((n) => `<div class="cal-dow">${esc(n)}</div>`).join('')}
    ${days.map((d) => {
      const list = [...allDay.filter((e) => calOnDay(e, d)), ...(byDay.get(dateKey(d)) || [])];
      const more = list.length > 4 ? list.length - 3 : 0;
      return `<div class="cal-cell ${d.getMonth() !== anchor.getMonth() ? 'other' : ''} ${calSameDay(d, today) ? 'today' : ''}
          ${d.getDay() === 0 || d.getDay() === 6 ? 'weekend' : ''}" data-day="${dateKey(d)}">
        <button class="cal-date" data-cal-goto="${dateKey(d)}" title="Open the day">${d.getDate()}</button>
        ${(more ? list.slice(0, 3) : list).map((m) => (m.outlook ? `<div class="cal-ev ol" data-ol="${m.id}" style="--c:${OL_COLOUR}" title="${esc(`${m.title}\n${olWhen(m)}${m.location ? `\n${m.location}` : ''}\nFrom Outlook (read-only)`)}">
          <b>${m.all_day ? 'All day' : calTime(new Date(m.held_at))}</b> ${esc(m.title)}</div>` : `<div class="cal-ev ${m.read_only ? 'ro' : ''} ${m.all_day ? 'ad' : ''}" draggable="${m.read_only ? 'false' : 'true'}" data-id="${m.id}" style="--c:${calColour(m)}" title="${esc(calTip(m))}">
          <b>${m.all_day ? 'All day' : calTime(new Date(m.held_at))}</b> ${esc(m.title)}</div>`)).join('')}
        ${more ? `<button class="link small cal-more" data-cal-goto="${dateKey(d)}">+${more} more</button>` : ''}
      </div>`;
    }).join('')}</div>`;
  const find = (id) => [...meetings, ...allDay].find((m) => !m.outlook && String(m.id) === String(id));
  root.addEventListener('click', (e) => {
    const ol = e.target.closest('.cal-ev.ol'); if (ol) return outlookEventDialog([...meetings, ...allDay].find((m) => m.id === ol.dataset.ol));
    const ev = e.target.closest('.cal-ev');
    if (ev) return meetingEditor(ev.dataset.id);
    const cell = e.target.closest('.cal-cell');
    if (cell && !e.target.closest('button')) calNew(new Date(`${cell.dataset.day}T12:00`), true);
  });
  root.addEventListener('dragstart', (e) => {
    const ev = e.target.closest('.cal-ev');
    if (!ev) return;
    e.dataTransfer.setData('text/plain', ev.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragover', (e) => {
    const cell = e.target.closest('.cal-cell');
    if (!cell) return;
    e.preventDefault();
    $$('.cal-cell.drop', root).forEach((c) => c !== cell && c.classList.remove('drop'));
    cell.classList.add('drop');
  });
  root.addEventListener('drop', (e) => {
    const cell = e.target.closest('.cal-cell');
    const m = find(e.dataTransfer.getData('text/plain'));
    if (!cell || !m) return;
    e.preventDefault();
    if (m.all_day) return calMoveDays(m, cell.dataset.day);
    const old = new Date(m.held_at);
    const [y, mo, d] = cell.dataset.day.split('-').map(Number);
    calMove(m, new Date(y, mo - 1, d, old.getHours(), old.getMinutes()));
  });
}

// ---- week / day --------------------------------------------------------------------------

// Side-by-side columns for meetings that overlap.
function calLayout(list) {
  const items = list.map((m) => ({ m, s: new Date(m.held_at).getTime(), e: meetingEnd(m).getTime() })).sort((a, b) => a.s - b.s || b.e - a.e);
  let group = [];
  let groupEnd = 0;
  const flush = () => {
    const cols = [];
    for (const it of group) {
      let c = cols.findIndex((end) => end <= it.s);
      if (c < 0) { c = cols.length; cols.push(0); }
      cols[c] = it.e;
      it.col = c;
    }
    for (const it of group) it.cols = cols.length;
    group = [];
  };
  for (const it of items) {
    if (group.length && it.s >= groupEnd) flush();
    group.push(it);
    groupEnd = Math.max(groupEnd, it.e);
  }
  flush();
  return items;
}

function calWeek(root, start, count, meetings, allDay = []) {
  const days = Array.from({ length: count }, (_, i) => calAddDays(start, i));
  const today = new Date();
  // Hours shown: 07:00–19:00, widened to fit the meetings in view.
  let first = 7;
  let last = 19;
  for (const m of meetings) {
    const s = new Date(m.held_at);
    const e = meetingEnd(m);
    if (days.some((d) => calSameDay(d, s))) {
      first = Math.min(first, s.getHours());
      last = Math.max(last, calSameDay(s, e) ? Math.ceil(e.getHours() + e.getMinutes() / 60) : 24);
    }
  }
  const hours = Array.from({ length: last - first }, (_, i) => first + i);
  const px = (min) => (min / 60) * CAL_HOUR_PX;
  const colHtml = (d) => {
    const list = meetings.filter((m) => calSameDay(new Date(m.held_at), d));
    const blocks = calLayout(list).map(({ m, col, cols }) => {
      const s = new Date(m.held_at);
      const top = px((s.getHours() - first) * 60 + s.getMinutes());
      const end = Math.min(px((last - first) * 60), top + px(m.duration_min || 60));
      const h = Math.max(18, end - top - 2);
      return `<div class="cal-block ${h < 34 ? 'short' : ''} ${m.outlook ? 'ol' : ''} ${m.read_only ? 'ro' : ''}" data-id="${m.id}" ${m.outlook ? `data-ol="${m.id}"` : ''} style="--c:${m.outlook ? OL_COLOUR : calColour(m)};top:${top}px;height:${h}px;
          left:calc(${(col / cols) * 100}% + 2px);width:calc(${100 / cols}% - 4px)" title="${esc(m.outlook ? `${m.title}\n${olWhen(m)}${m.location ? `\n${m.location}` : ''}\nFrom Outlook (read-only)` : calTip(m))}">
        <div class="cal-block-time">${calTime(s)}–${calTime(meetingEnd(m))}</div><div class="cal-block-title">${esc(m.title)}</div>
        ${m.calendar_name ? `<div class="cal-block-sub">${esc(m.calendar_name)}</div>` : ''}${m.project_name ? `<div class="cal-block-sub">${esc(m.project_name)}</div>` : ''}${m.location ? `<div class="cal-block-sub">📍 ${esc(m.location)}</div>` : ''}
        ${m.outlook || m.read_only ? '' : '<div class="cal-resize" title="Drag to change the length"></div>'}</div>`;
    }).join('');
    const now = calSameDay(d, today) && today.getHours() >= first && today.getHours() < last
      ? `<div class="cal-now" style="top:${px((today.getHours() - first) * 60 + today.getMinutes())}px"></div>` : '';
    return `<div class="cal-col ${calSameDay(d, today) ? 'today' : ''}" data-day="${dateKey(d)}" style="height:${px(hours.length * 60)}px">${blocks}${now}</div>`;
  };
  root.innerHTML = `<div class="cal-week" style="--days:${count}">
    <div class="cal-corner"></div>
    ${days.map((d) => `<button class="cal-head ${calSameDay(d, today) ? 'today' : ''}" data-cal-goto="${dateKey(d)}">
      <span>${esc(d.toLocaleDateString(undefined, { weekday: 'short' }))}</span><b>${d.getDate()}</b></button>`).join('')}
    ${days.some((d) => allDay.some((e) => calOnDay(e, d))) ? `<div class="cal-adl">all day</div>${days.map((d) => `<div class="cal-ad">${allDay.filter((e) => calOnDay(e, d)).map((e) => (e.outlook ? `<div class="cal-ev ol" data-ol="${e.id}" style="--c:${OL_COLOUR}" title="${esc(`${e.title}\n${olWhen(e)}\nFrom Outlook (read-only)`)}">${esc(e.title)}</div>`
      : `<div class="cal-ev ad ${e.read_only ? 'ro' : ''}" data-id="${e.id}" style="--c:${calColour(e)}" title="${esc(calTip(e))}">${esc(e.title)}</div>`)).join('')}</div>`).join('')}` : ''}
    <div class="cal-hours">${hours.map((h) => `<div style="height:${CAL_HOUR_PX}px">${pad(h)}:00</div>`).join('')}</div>
    ${days.map(colHtml).join('')}
  </div>`;
  const grid = $('.cal-week', root);
  grid.style.setProperty('--hour', `${CAL_HOUR_PX}px`);
  const cols = $$('.cal-col', root);
  const find = (id) => meetings.find((m) => String(m.id) === String(id));
  const snap = (min) => Math.round(min / CAL_SNAP) * CAL_SNAP;
  const minutesAt = (col, y) => snap(((y - col.getBoundingClientRect().top) / CAL_HOUR_PX) * 60) + first * 60;
  const dayDate = (col, min) => {
    const [y, mo, d] = col.dataset.day.split('-').map(Number);
    return new Date(y, mo - 1, d, 0, Math.max(0, Math.min(24 * 60 - CAL_SNAP, min)));
  };

  // Pointer handling: click opens / creates; drag moves; dragging the bottom edge resizes.
  let act = null;
  grid.addEventListener('click', (e) => { const ol = e.target.closest('.cal-ad .cal-ev.ol'); if (ol) outlookEventDialog(allDay.find((m) => m.id === ol.dataset.ol));
    const ad = e.target.closest('.cal-ad .cal-ev[data-id]'); if (ad) meetingEditor(ad.dataset.id); });
  grid.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.cal-ad')) return;
    const olb = e.target.closest('.cal-block.ol'); if (olb) { e.preventDefault(); act = { kind: 'ol', m: find(olb.dataset.ol) }; return; }
    const block = e.target.closest('.cal-block');
    const col = e.target.closest('.cal-col');
    if (block && block.classList.contains('ro')) { e.preventDefault(); act = { kind: 'ro', m: find(block.dataset.id) }; return; } // shared to see: opens, doesn't move
    if (block) {
      e.preventDefault();
      const m = find(block.dataset.id);
      const s = new Date(m.held_at);
      act = { kind: e.target.closest('.cal-resize') ? 'resize' : 'move', m, block, x: e.clientX, y: e.clientY, moved: false,
        grab: (s.getHours() * 60 + s.getMinutes()) - minutesAt(block.parentElement, e.clientY) };
    } else if (col) act = { kind: 'new', col, y: e.clientY };
  });
  document.addEventListener('mousemove', calMouseMove);
  document.addEventListener('mouseup', calMouseUp);
  function calMouseMove(e) {
    if (!act || act.kind === 'new' || act.kind === 'ol') return;
    if (Math.abs(e.clientX - act.x) + Math.abs(e.clientY - act.y) > 4) act.moved = true;
    if (!act.moved) return;
    act.block.classList.add('dragging');
    if (act.kind === 'resize') {
      // The original length plus how far the edge has been dragged, in 15-minute steps.
      const delta = snap(((e.clientY - act.y) / CAL_HOUR_PX) * 60);
      act.duration = Math.min(1440, Math.max(CAL_SNAP, (act.m.duration_min || 60) + delta));
      act.block.style.height = `${px(act.duration) - 2}px`;
      $('.cal-block-time', act.block).textContent = `${calTime(new Date(act.m.held_at))}–${calTime(new Date(new Date(act.m.held_at).getTime() + act.duration * 60000))}`;
      return;
    }
    const col = cols.find((c) => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; }) || act.block.parentElement;
    if (col !== act.block.parentElement) col.append(act.block);
    const min = Math.max(first * 60, Math.min(last * 60 - CAL_SNAP, minutesAt(col, e.clientY) + act.grab));
    act.start = dayDate(col, snap(min));
    act.block.style.top = `${px(min - first * 60)}px`;
    act.block.style.left = '2px';
    act.block.style.width = 'calc(100% - 4px)';
    $('.cal-block-time', act.block).textContent = `${calTime(act.start)}–${calTime(new Date(act.start.getTime() + (act.m.duration_min || 60) * 60000))}`;
  }
  function calMouseUp(e) {
    if (!document.body.contains(grid)) { // this view has been redrawn or left
      document.removeEventListener('mousemove', calMouseMove);
      document.removeEventListener('mouseup', calMouseUp);
      return;
    }
    if (!act) return;
    const a = act;
    act = null;
    if (a.kind === 'ol') return outlookEventDialog(a.m);
    if (a.kind === 'ro') return meetingEditor(a.m.id);
    if (a.kind === 'new') {
      if (Math.abs(e.clientY - a.y) < 5 && e.target.closest('.cal-col') === a.col) calNew(dayDate(a.col, Math.floor(minutesAt(a.col, a.y - 12) / 30) * 30), false);
      return;
    }
    if (!a.moved) return meetingEditor(a.m.id);
    if (a.kind === 'resize') return calMove(a.m, null, a.duration);
    return calMove(a.m, a.start, null);
  }
  // Start the day view / week view scrolled near the working day or the first meeting.
  const firstMeeting = meetings.map((m) => new Date(m.held_at)).filter((d) => days.some((x) => calSameDay(x, d))).sort((a, b) => a - b)[0];
  const focus = Math.max(first, Math.min(firstMeeting ? firstMeeting.getHours() : 8, today.getHours() - 1));
  main().scrollTop = Math.max(0, root.getBoundingClientRect().top + main().scrollTop - main().getBoundingClientRect().top + px((focus - first) * 60) - 80);
}

// the calendars row: each calendar (its colour as the tick), shown or hidden; yours with ⋯ (rename, colour, share,
// delete), shared ones with whose they are; and ＋ Calendar
function calBarHtml(c, hidden) {
  const list = c.calendars || [];
  const chip = (x) => {
    const tip = x.mine ? `${x.name}: show or hide its entries${x.shares ? ` · shared with ${x.shares}` : ''}` : `${x.from}'s calendar, shared with ${x.team ? `your team (${x.team})` : 'you'} to ${x.role === 'edit' ? 'add to and change' : 'see'}: show or hide its entries`;
    return `<span class="cal-cal ${hidden.has(x.id) ? 'off' : ''} ${x.mine ? 'mine' : ''}" style="--c:${esc(x.color)}">
      <label title="${esc(tip)}"><input type="checkbox" data-cal-show="${x.id}" ${hidden.has(x.id) ? '' : 'checked'}>${esc(x.name)}${x.mine ? (x.shares ? ' <span class="cal-cal-tag">shared</span>' : '') : ` <span class="cal-cal-tag">${esc(x.from)}${x.role === 'read' ? ' · to see' : ''}</span>`}</label>
      ${x.mine ? `<button type="button" class="icon cal-cal-more" data-cal-edit="${x.id}" title="Rename, colour, share or delete ${esc(x.name)}" aria-label="${esc(x.name)}: rename, colour, share or delete">⋯</button>` : ''}</span>`;
  };
  return `<div class="cal-cals">${list.length ? '<span class="small muted">Calendars</span>' : ''}${list.map(chip).join('')}
    <button type="button" class="small cal-cal-new" data-cal-add title="A calendar of your own (audits, training…): its entries in their own colour, shared with people or teams if you like">＋ Calendar</button></div>`;
}

// a calendar of yours: its name and colour, who it's shared with (people or teams, to see or to add to it), deleting it.
// null: a new one (then this window again, to share it)
async function calendarDialog(cal) {
  const info = state.calendars || { calendars: [], swatch: [] };
  const sw = info.swatch?.length ? info.swatch : ['#2f80ed'];
  let color = cal?.color || sw[(info.calendars || []).filter((x) => x.mine).length % sw.length];
  openModal(`<div class="modal-head"><h2 style="margin:0">${cal ? esc(cal.name) : 'New calendar'}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="cal-form" class="form-grid">
      <label class="f full">Name<input type="text" name="name" required maxlength="60" placeholder="e.g. Audits" value="${esc(cal?.name || '')}" autocomplete="off"></label>
      <div class="f full"><span>Colour</span><div class="cal-swatch" role="radiogroup" aria-label="Colour">${sw.map((c) => `<button type="button" role="radio" data-sw="${c}" style="--c:${c}" aria-checked="${c === color}" aria-label="Colour ${c}"></button>`).join('')}</div></div>
      ${cal ? '' : '<p class="small muted full" style="margin:0">Its entries show in your Calendar in this colour. Once it\'s made, you can share it with people or a whole team.</p>'}
      <div class="full row"><div class="spacer"></div><button type="button" data-action="close-modal">${cal ? 'Close' : 'Cancel'}</button><button class="primary" type="submit">${cal ? 'Save' : 'Create'}</button></div>
    </form>
    ${cal ? `<div class="section" id="cal-share">${info.sharing ? '<div class="small muted">Loading who it\'s shared with…</div>' : '<p class="small muted" style="margin:0">Sharing needs accounts (the shared server): here, your calendars are only yours.</p>'}</div>
      <div class="section row"><button type="button" class="danger" id="cal-del">Delete calendar</button></div>` : ''}`);
  const form = $('#cal-form'); form.querySelector('[name=name]').focus();
  $$('[data-sw]', form).forEach((b) => b.addEventListener('click', () => { color = b.dataset.sw; $$('[data-sw]', form).forEach((x) => x.setAttribute('aria-checked', String(x === b))); }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); const name = form.querySelector('[name=name]').value.trim(); if (!name) return;
    try {
      if (cal) { await api.patch(`/calendars/${cal.id}`, { name, color }); toast('Calendar saved'); closeModal(); }
      else {
        const r = await api.post('/calendars', { name, color }); state.calendars = { ...info, calendars: r.calendars }; toast(`Calendar “${name}” made`);
        if (state.calendars.sharing) { await renderCalendar(); return calendarDialog(r.calendars.find((x) => x.id === r.id)); } // on to sharing it
        closeModal();
      }
      renderCalendar();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('#cal-del')?.addEventListener('click', async () => {
    if (!confirm(`Delete the calendar “${cal.name}” and all its entries? Everyone it's shared with loses them too. Actions agreed at its meetings stay, as tasks.`)) return;
    try { await api.del(`/calendars/${cal.id}`); toast(`Calendar “${cal.name}” deleted`); closeModal(); renderCalendar(); } catch (err) { toast(err.message, 'error'); }
  });
  if (!cal || !info.sharing) return;
  let targets = null;
  const roleSel = (id, role, label) => `<select ${id} aria-label="${esc(label)}"><option value="read" ${role === 'read' ? 'selected' : ''}>Can see it</option><option value="edit" ${role === 'edit' ? 'selected' : ''}>Can add and change entries</option></select>`;
  const shareUi = async (got) => {
    const box = $('#cal-share'); if (!box) return;
    try { targets = targets || await api.get('/notebook/share-targets'); got = got || await api.get(`/calendars/${cal.id}/shares`); } catch (err) { box.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; return; }
    const taken = new Set(got.shares.map((x) => (x.account_id ? `a:${x.account_id}` : `d:${String(x.department).toLowerCase()}`)));
    box.innerHTML = `<h3>Shared with</h3>
      ${got.shares.length ? `<ul class="cal-shares">${got.shares.map((x) => `<li><span>${x.department ? '<span class="small muted">Team</span> ' : ''}<b>${esc(x.name)}</b></span>
        ${roleSel(`data-sh-role="${x.id}"`, x.role, `What ${x.name} can do`)}<button type="button" class="icon" data-sh-del="${x.id}" title="Stop sharing with ${esc(x.name)}" aria-label="Stop sharing with ${esc(x.name)}">✕</button></li>`).join('')}</ul>`
    : '<p class="small muted" style="margin:0 0 8px">Only you, so far.</p>'}
      <div class="row cal-share-add"><select id="cal-sh-to" aria-label="Share with"><option value="">Share with…</option>
        ${targets.departments.length ? `<optgroup label="A team (everyone in it)">${targets.departments.filter((d) => !taken.has(`d:${d.name.toLowerCase()}`)).map((d) => `<option value="d:${esc(d.name)}">${esc(d.name)}${d.accounts ? ` (${d.accounts})` : ''}</option>`).join('')}</optgroup>` : ''}
        <optgroup label="A person">${targets.accounts.filter((a) => !taken.has(`a:${a.id}`)).map((a) => `<option value="a:${a.id}">${esc(a.name)}</option>`).join('')}</optgroup></select>
        ${roleSel('id="cal-sh-role"', 'read', 'What they can do')}<button type="button" id="cal-sh-add">Share</button></div>
      <p class="small muted" style="margin:6px 0 0">A team is everyone in that department, as it changes. They're told by message, and its entries show in their Calendar. Only you can rename, share or delete the calendar.</p>`;
    $('#cal-sh-add').addEventListener('click', async () => {
      const v = $('#cal-sh-to').value; if (!v) { $('#cal-sh-to').focus(); return; }
      const body = { role: $('#cal-sh-role').value, ...(v.startsWith('a:') ? { account_id: Number(v.slice(2)) } : { department: v.slice(2) }) };
      try { const r = await api.post(`/calendars/${cal.id}/shares`, body); toast('Shared: they\'ve been told'); shareUi(r); renderCalendar(); } catch (err) { toast(err.message, 'error'); }
    });
    $$('[data-sh-role]', box).forEach((s) => s.addEventListener('change', async () => { try { shareUi(await api.patch(`/calendars/shares/${s.dataset.shRole}`, { role: s.value })); } catch (err) { toast(err.message, 'error'); } }));
    $$('[data-sh-del]', box).forEach((b) => b.addEventListener('click', async () => { try { const r = await api.del(`/calendars/shares/${b.dataset.shDel}`); shareUi(r); renderCalendar(); } catch (err) { toast(err.message, 'error'); } }));
  };
  shareUi();
}

// ← / → page through the calendar.
document.addEventListener('keydown', (e) => {
  if (state.view !== 'calendar' || e.ctrlKey || e.altKey || e.metaKey || $('dialog[open]')) return;
  if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    $(`[data-cal-nav="${e.key === 'ArrowLeft' ? -1 : 1}"]`)?.click();
  }
});

// ---- Outlook, one way: a published calendar's events, shown beside SITHUB's meetings, read-only ----------------------
const OL_COLOUR = '#0f6cbd';
const olDay = (iso) => new Date(`${iso}T12:00:00`); // an all-day event's date, at midday (clear of time zones)
// an all-day event touches a day: its start is on or before it, its end (not included) after it
const olOnDay = (e, d) => e.all_day && e.held_at <= dateKey(d) && e.ends_at > dateKey(d);
const olWhen = (e) => {
  if (e.all_day) { const last = new Date(olDay(e.ends_at).getTime() - 86400000); const one = dateKey(last) === e.held_at;
    const f = (x) => x.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); return one ? `${f(olDay(e.held_at))}, all day` : `${f(olDay(e.held_at))} – ${f(last)}, all day`; }
  const s = new Date(e.held_at); return `${s.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${calTime(s)}–${calTime(new Date(e.ends_at))}`;
};
// Home's meetings lists: SITHUB's and the Outlook ones in one list, all-day ones first, then by time
function outlookMerge(meetings, outlook) {
  const key = (m) => (m.all_day && m.outlook ? `${m.held_at}T00` : new Date(m.held_at).toISOString());
  return [...(meetings || []), ...(outlook || [])].sort((a, b) => key(a).localeCompare(key(b)));
}
// one row of Home's meetings: the time (and the day, for the week), the title, its project or "Outlook"
function homeMeetRow(m, withDay) {
  const end = m.outlook ? (m.all_day ? olDay(m.ends_at) : new Date(m.ends_at)) : meetingEnd(m); const past = end < new Date();
  const day = withDay ? `${esc((m.all_day && m.outlook ? olDay(m.held_at) : new Date(m.held_at)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }))} · ` : '';
  const time = m.all_day ? 'all day' : new Date(m.held_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return `<li class="fx-mrow ${past ? 'past' : ''} ${m.outlook ? 'ol' : ''}"><span class="fx-mwhen">${day}${esc(time)}</span>
    ${m.outlook ? `<span class="fx-mt" data-action="outlook-event" data-ev="${esc(JSON.stringify(m))}" title="From Outlook: open it">${esc(m.title)}</span><span class="ol-tag" title="From your Outlook calendar">Outlook</span>`
    : `<span class="fx-mt" data-action="open-meeting" data-id="${m.id}" title="Open the meeting">${esc(m.title)}</span>${m.project_name ? `<a class="ck-proj" href="#/project/${m.project_id}">${esc(m.project_name)}</a>` : ''}`}</li>`;
}
// an Outlook event: what it is, and making it a SITHUB meeting (to add notes and actions); changed in Outlook only
function outlookEventDialog(e) {
  openModal(`<div class="modal-head"><h2 style="margin:0">${esc(e.title)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p style="margin:0 0 4px"><b>${esc(olWhen(e))}</b></p>${e.location ? `<p class="muted" style="margin:0 0 4px">${esc(e.location)}</p>` : ''}
    <p class="small muted" style="margin:10px 0">From your Outlook calendar${e.private ? ' (marked private there, so only shown as busy)' : ''}. It's read-only here: change or cancel it in Outlook, and SITHUB follows within 15 minutes.</p>
    ${e.all_day || e.private ? '' : `<p class="small" style="margin:0 0 10px">To keep notes and actions for it in SITHUB, make it a SITHUB meeting: it then shows as that, and the Outlook copy goes from the calendar (even if you change its title or time). Delete the SITHUB meeting and the Outlook one comes back.</p>`}
    <div class="row" style="justify-content:flex-end;gap:6px"><button type="button" data-action="close-modal">Close</button>
      ${e.all_day || e.private ? '' : '<button type="button" class="primary" id="ol-make">Make it a SITHUB meeting</button>'}</div>`);
  $('#ol-make')?.addEventListener('click', () => newMeetingDialog({ at: e.held_at, duration: e.duration_min || 60, title: e.title, location: e.location, pickProject: true, outlookEv: e.id }));
}
// linking a published Outlook calendar (its ICS link), reading it now, or unlinking it
async function outlookDialog() {
  let st; try { st = await api.get('/me/outlook'); } catch (err) { toast(err.message, 'error'); return; }
  const when = (iso) => (iso ? `${fmtDateTime(iso)}` : 'not yet');
  openModal(`<div class="modal-head"><h2 style="margin:0">Your Outlook calendar</h2><button class="icon" data-action="close-modal">✕</button></div>
    ${st.connected ? `<div class="ol-state ${st.error ? 'bad' : ''}"><b>${st.error ? 'Not read last time' : 'Linked'}</b> · ${esc(st.hint)}
        <div class="small">${st.error ? esc(st.error) : `${st.events} event${st.events === 1 ? '' : 's'} from a month back to six months ahead`} · last read ${esc(when(st.last_sync))}${st.error && st.last_ok ? ` (last read fine ${esc(when(st.last_ok))})` : ''}</div></div>
      ${st.busy_only ? `<div class="ol-state bad" style="margin-top:8px"><b>Only busy or free, no titles</b><div class="small">Your calendar is published as <b>Can view when I'm busy</b>, so Outlook sends no titles or places. In Outlook on the web › Settings › Calendar › Shared calendars, publish it again as <b>Can view all details</b> (or titles and locations). If Outlook gives a new link, paste it below; if not, <b>Read it now</b>. If that choice isn't offered, your company only allows free/busy: ask IT.</div></div>` : ''}
      <div class="row" style="gap:6px;margin:10px 0 14px"><button type="button" id="ol-sync">Read it now</button><button type="button" class="danger" id="ol-off">Unlink</button></div>` : ''}
    <p class="small" style="margin:0 0 6px">Your Outlook meetings show in SITHUB's calendar and in the meetings on Home, one way: SITHUB reads them every 15 minutes and never changes Outlook. Only you see them.</p>
    <ol class="small ol-steps"><li>Open <b>Outlook on the web</b> › Settings › Calendar › <b>Shared calendars</b>.</li>
      <li>Under <b>Publish a calendar</b>, pick your calendar and <b>Can view all details</b> (or titles and locations), then <b>Publish</b>.</li>
      <li>Copy the <b>ICS</b> link (the HTML one works too) and paste it here.</li></ol>
    <form id="ol-form" class="row" style="gap:6px"><input type="url" id="ol-url" placeholder="https://outlook.office365.com/owa/calendar/…/calendar.ics" style="flex:1" autocomplete="off" required>
      <button type="submit" class="primary">${st.connected ? 'Change the link' : 'Link it'}</button></form>
    <p class="small muted" style="margin:8px 0 0">Anyone with the link can see your calendar, so keep it to yourself: SITHUB keeps it private and never shows it again. Stopping publishing in Outlook ends it.</p>`);
  const done = (s, msg) => { if (state.view === 'calendar') renderCalendar(); else route();
    if (s.error) { toast('The calendar couldn\'t be read: see why in the window', 'error'); outlookDialog(); return; } // the window again, saying why
    toast(msg); closeModal(); };
  $('#ol-form').onsubmit = async (ev) => { ev.preventDefault(); const b = ev.submitter || $('#ol-form button'); b.disabled = true; b.textContent = 'Reading it…';
    try { const s = await api.put('/me/outlook', { url: $('#ol-url').value }); done(s, `Outlook linked: ${s.events} event${s.events === 1 ? '' : 's'}`); } catch (err) { toast(err.message, 'error'); b.disabled = false; b.textContent = 'Link it'; } };
  $('#ol-sync')?.addEventListener('click', async (ev) => { ev.target.disabled = true; ev.target.textContent = 'Reading…'; try { const s = await api.post('/me/outlook/sync'); done(s, `Read: ${s.events} event${s.events === 1 ? '' : 's'}`); } catch (err) { toast(err.message, 'error'); } });
  $('#ol-off')?.addEventListener('click', async () => { if (!confirm('Unlink your Outlook calendar? Its events leave SITHUB (Outlook is not changed).')) return;
    try { await api.del('/me/outlook'); done({}, 'Outlook unlinked'); } catch (err) { toast(err.message, 'error'); } });
}
