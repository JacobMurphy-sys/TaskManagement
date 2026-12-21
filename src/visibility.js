'use strict';
// 🔒 Who sees which tasks and projects, with accounts on (the shared server). By default an account sees only its
// own work; beyond that:
//  - a project: one it made, one it's invited to (🔒 Access › Invite), or one its person leads, sponsors or is on
//    the team of (being put on the team invites you). Seeing a project is seeing all of it: its tasks, notes, costs…
//  - a task: one it made or is invited to, a task of a project it sees, or a task its person owns that isn't a
//    subtask: each with all its subtasks. A subtask its person owns, it sees on its own (not the task it's under,
//    nor that task's other subtasks) unless invited to the task above.
//  - 🌳 a manager in the management tree: the open tasks owned by the people reporting straight to them (not further
//    down) are listed on the 👥 People tab, and nowhere else: they are NOT among the tasks the manager sees, so their
//    notes, files, history, meetings, search hits and changes stay the report's (the team set: api.js's People
//    overview reads them by id, as a summary that doesn't open).
//  - quick notes and reminders: only its own (db.js's views, by created_by).
//  - 📅 meetings (the calendar): one it made, one its person is an attendee of, or one on a task or project it sees.
//    The actions agreed at a meeting (tasks with meeting_id) are its owners' tasks: whoever added them doesn't see them
//    as theirs, and one added under the meeting's task doesn't come with that task. Everyone who sees the meeting
//    follows its actions from the meeting itself (api.js's getMeeting: a summary with their updates).
//    Also one on a calendar shared with it (calendarAccess): with it, or its department. Shared to read, a meeting it
//    sees only that way is read-only to it (meetings_ro).
//  - 💶 CAPEX: one it made, requested (its owner) or sponsors, and one it's in the approval chain of: any manager above
//    the requester in the 🌳 tree (they approve it in turn), or an approver of it before (capex_steps); a request waiting
//    for an admin (no one above the requester): every admin.
// Work made before there were accounts (no creator) counts as the first admin's.
// An admin with "All work" on (accounts.see_all) sees everything; so does a request with no account (accounts off,
// background jobs). db.js puts these sets in temporary tables that its views read.

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
// the names in an owner field: "Alex Kim, Sam Patel" (also ; / & and "and")
const namesIn = (s) => String(s || '').split(/\s*(?:[,;/&]|\band\b)\s*/i).map(norm).filter(Boolean);

// c: a node:sqlite connection (main tables read directly); viewer: { id, person }
function compute(c, viewer) {
  const acc = Number(viewer.id); const me = norm(viewer.person);
  const q = (sql, ...p) => { try { return c.prepare(sql).all(...p); } catch { return []; } };
  const firstAdmin = q("SELECT min(id) AS id FROM main.accounts WHERE role = 'admin'")[0]?.id ?? null;
  const madeByMe = (x) => (x ?? firstAdmin) === acc;
  const mine = (field) => !!me && namesIn(field).includes(me);
  const shared = { task: new Set(), project: new Set() };
  for (const r of q('SELECT kind, record_id FROM main.shares WHERE account_id = ?', acc)) shared[r.kind]?.add(r.record_id);

  const projects = new Set();
  const team = new Map(); for (const r of q('SELECT project_id, name FROM main.project_team')) { if (!team.has(r.project_id)) team.set(r.project_id, []); team.get(r.project_id).push(r.name); }
  for (const p of q('SELECT id, leader, sponsor, created_by FROM main.projects')) {
    if (madeByMe(p.created_by) || shared.project.has(p.id) || mine(p.leader) || mine(p.sponsor) || (team.get(p.id) || []).some((n) => norm(n) === me)) projects.add(p.id);
  }
  // 🌳 a manager in the management tree: the open tasks of the people reporting to them directly (not further down:
  // those are their own managers')
  const below = directReportsOf(q('SELECT person, manager FROM main.org_links'), me);
  const inMyTeam = (owner) => below.size > 0 && namesIn(owner).some((n) => below.has(n));
  const rows = q('SELECT id, parent_id, project_id, owner, status, created_by, meeting_id FROM main.tasks');
  const byId = new Map(rows.map((t) => [t.id, t]));
  // 📅 an action agreed at a meeting that someone else owns: not theirs by having typed it, nor by owning the task above
  const othersAction = (t) => !!t.meeting_id && !mine(t.owner) && !shared.task.has(t.id) && !(t.project_id && projects.has(t.project_id));
  const kids = new Map(); for (const t of rows) if (t.parent_id) { if (!kids.has(t.parent_id)) kids.set(t.parent_id, []); kids.get(t.parent_id).push(t.id); }
  const full = new Set(); const visible = new Set(); const teamOnly = new Set(); // seen only as the owner's manager
  for (const t of rows) {
    if ((madeByMe(t.created_by) && !othersAction(t)) || shared.task.has(t.id) || (t.project_id && projects.has(t.project_id)) || (!t.parent_id && mine(t.owner))) full.add(t.id);
    else if (mine(t.owner)) visible.add(t.id); // a subtask of theirs: on its own
    else if (t.status !== 'done' && inMyTeam(t.owner)) teamOnly.add(t.id); // 🌳 open, and someone below them owns it: on People only
  }
  // a task seen in full brings all its subtasks, however deep
  const stack = [...full];
  while (stack.length) { const id = stack.pop(); for (const k of kids.get(id) || []) if (!full.has(k) && !othersAction(byId.get(k))) { full.add(k); stack.push(k); } }
  for (const id of full) visible.add(id);
  for (const id of visible) teamOnly.delete(id); // (seen anyway: theirs, shared, on their project)
  // 💶 CAPEX: one it made, one its person requested or sponsors, one it approves (above the requester in the tree, or an
  // approver of it before); waiting for an admin: the admins
  const isManager = below.size > 0; // anyone with someone reporting to them
  const up = new Map(); for (const l of q('SELECT person, manager FROM main.org_links')) if (l.manager) up.set(norm(l.person), norm(l.manager));
  const aboveOf = (owner) => { const out = new Set(); let m = up.get(namesIn(owner)[0] || ''); while (m && !out.has(m)) { out.add(m); m = up.get(m); } return out; };
  const approverOf = new Map(); const adminWait = new Set();
  for (const s of q('SELECT capex_id, approver, decision FROM main.capex_steps')) {
    if (s.approver) { if (!approverOf.has(s.capex_id)) approverOf.set(s.capex_id, new Set()); approverOf.get(s.capex_id).add(norm(s.approver)); } else if (s.decision === 'pending') adminWait.add(s.capex_id);
  }
  const isAdmin = q('SELECT role FROM main.accounts WHERE id = ?', acc)[0]?.role === 'admin';
  const capex = new Set();
  for (const x of q('SELECT id, owner, sponsor, created_by FROM main.capex')) {
    if (madeByMe(x.created_by) || mine(x.owner) || mine(x.sponsor) || (!!me && aboveOf(x.owner).has(me)) || (!!me && approverOf.get(x.id)?.has(me)) || (isAdmin && adminWait.has(x.id))) capex.add(x.id);
  }
  // 📅 meetings (the calendar): one it made, one its person is an attendee of, one on a task or project it sees
  const meetings = new Set(); const meetingsRo = new Set(); const cal = calendarAccess(q, acc, viewer.person);
  for (const m of q('SELECT id, task_id, project_id, attendees, created_by, calendar_id FROM main.meetings')) {
    if (madeByMe(m.created_by) || mine(m.attendees) || (m.task_id && visible.has(m.task_id)) || (m.project_id && projects.has(m.project_id))) meetings.add(m.id);
    else if (m.calendar_id && cal.cal_read.has(m.calendar_id)) { meetings.add(m.id); if (!cal.cal_edit.has(m.calendar_id)) meetingsRo.add(m.id); }
  }
  return { projects, tasks: visible, full, team: teamOnly, capex, meetings, meetings_ro: meetingsRo, manager: isManager, ...cal, ...notebookAccess(q, acc, viewer.person) };
}

// 📓 the Notebook sections an account may read and change: its own, and those shared with it — a section, or a whole
// notebook (its sections as they are now) — with it or with its department (its person's, in the contacts).
// read: Set of section ids; edit: those it may change; via: section id → { role, owner, kind, ref_id } (shared ones)
function notebookAccess(q, acc, person) {
  const read = new Set(); const edit = new Set(); const via = new Map();
  for (const r of q('SELECT id FROM main.nb_sections WHERE owner = ?', acc)) { read.add(r.id); edit.add(r.id); }
  const me = norm(person);
  const depts = new Set(me ? q('SELECT department FROM main.name_list_items WHERE department IS NOT NULL AND lower(name) = ?', me).map((r) => norm(r.department)) : []);
  const shares = q('SELECT * FROM main.nb_shares WHERE owner <> ? AND (account_id = ? OR department IS NOT NULL)', acc, acc).filter((x) => x.account_id === acc || (x.department && depts.has(norm(x.department))));
  if (!shares.length) return { nb_read: read, nb_edit: edit, nb_via: via };
  const secsOf = new Map(); for (const r of q('SELECT id, book_id, owner FROM main.nb_sections')) { if (!secsOf.has(r.book_id)) secsOf.set(r.book_id, []); secsOf.get(r.book_id).push(r); }
  const owners = new Map(q('SELECT id, owner FROM main.nb_sections').map((r) => [r.id, r.owner]));
  for (const x of shares) {
    const ids = x.kind === 'book' ? (secsOf.get(x.ref_id) || []).filter((sec) => sec.owner === x.owner).map((sec) => sec.id) : owners.get(x.ref_id) === x.owner ? [x.ref_id] : [];
    for (const id of ids) {
      read.add(id); if (x.role === 'edit') edit.add(id);
      const was = via.get(id); if (!was || (was.role === 'read' && x.role === 'edit')) via.set(id, { role: x.role, owner: x.owner, kind: x.kind, ref_id: x.ref_id });
    }
  }
  return { nb_read: read, nb_edit: edit, nb_via: via };
}

// the calendars an account may read and add to: its own, and those shared with it or with its department (its
// person's, in the contacts). cal_read / cal_edit: Sets of calendar ids; cal_via: id → { role, owner } (shared ones)
function calendarAccess(q, acc, person) {
  const read = new Set(); const edit = new Set(); const via = new Map();
  for (const r of q('SELECT id FROM main.calendars WHERE owner = ?', acc)) { read.add(r.id); edit.add(r.id); }
  const me = norm(person);
  const depts = new Set(me ? q('SELECT department FROM main.name_list_items WHERE department IS NOT NULL AND lower(name) = ?', me).map((r) => norm(r.department)) : []);
  const owners = new Map(q('SELECT id, owner FROM main.calendars').map((r) => [r.id, r.owner]));
  for (const x of q('SELECT * FROM main.cal_shares WHERE owner <> ? AND (account_id = ? OR department IS NOT NULL)', acc, acc)) {
    if (!(x.account_id === acc || (x.department && depts.has(norm(x.department))))) continue;
    if (owners.get(x.calendar_id) !== x.owner) continue; // (shared by someone it isn't theirs any more)
    read.add(x.calendar_id); if (x.role === 'edit') edit.add(x.calendar_id);
    const was = via.get(x.calendar_id); if (!was || (was.role === 'read' && x.role === 'edit')) via.set(x.calendar_id, { role: x.role, owner: x.owner, department: x.account_id === acc ? null : x.department });
  }
  return { cal_read: read, cal_edit: edit, cal_via: via };
}

// Work from before accounts (no creator): credited to the account of the person the history says added it, where
// that person has an account now. Run at start-up (only rows still without a creator; the rest stay the first admin's).
function backfill(c, before = null) {
  const accts = c.prepare('SELECT id, person FROM main.accounts WHERE active = 1 AND training = 0').all();
  if (!accts.length) return 0;
  const byName = new Map(accts.map((a) => [norm(a.person), a.id]));
  let n = 0;
  for (const t of ['tasks', 'projects', 'notes', 'reminders', 'capex', 'meetings']) {
    const rows = c.prepare(`SELECT x.id, a.changed_by FROM main.${t} x JOIN main.audit_log a ON a.table_name = ? AND a.record_id = x.id AND a.action = 'INSERT'
      WHERE x.created_by IS NULL AND a.changed_by IS NOT NULL`).all(t);
    const todo = rows.map((r) => [byName.get(norm(r.changed_by)), r.id]).filter(([id]) => id);
    if (!todo.length) continue;
    if (!n && before) before(); // (the caller turns the triggers off: not a change anyone made)
    const set = c.prepare(`UPDATE main.${t} SET created_by = ? WHERE id = ? AND created_by IS NULL`);
    for (const [id, rid] of todo) { set.run(id, rid); n++; }
  }
  return n;
}

// the people reporting straight to a person (normalised names)
function directReportsOf(links, person) { return new Set(links.filter((l) => l.manager && norm(l.manager) === norm(person) && norm(l.person) !== norm(person)).map((l) => norm(l.person))); }
// everyone below a person in the tree (normalised names), however deep (to refuse loops); a loop (shouldn't happen) is cut
function reportsOf(links, person) {
  const kids = new Map(); for (const l of links) if (l.manager) { const m = norm(l.manager); if (!kids.has(m)) kids.set(m, []); kids.get(m).push(norm(l.person)); }
  const out = new Set(); const stack = [norm(person)];
  while (stack.length) for (const k of kids.get(stack.pop()) || []) if (!out.has(k) && k !== norm(person)) { out.add(k); stack.push(k); }
  return out;
}

module.exports = { notebookAccess, calendarAccess, compute, backfill, reportsOf, directReportsOf, namesIn, norm };
