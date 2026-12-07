'use strict';
// 📦 Moving a person's work from their own copy of SITHUB (live or dev, on their PC) to the shared server: an export of
// their projects (with the team, KPIs, phases and costs), tasks and subtasks (with their dependencies), notes and quick
// notes, meetings, reminders, attached files, My lists, Home's focus and their Notebook — and its import under the
// signed-in account, every record numbered anew and the links between them followed.
// Importing the same copy's export again adds only what wasn't brought across before (transfer_map remembers each
// record by the copy it came from and its number there): changes made to records already brought across aren't
// carried over. What's left behind: other people's accounts and shares, the history of who changed what (the history
// starts at the import), ideas, CAPEX and the site's data (Reporting, Production, Capacity).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KIND = 'sithub-my-work';
const FILE_CAP = 25 * 1024 * 1024; const TOTAL_CAP = 300 * 1024 * 1024; // attached files: each, and all together

// this copy's own id (made the first time it's asked for): which copy an export came from
function installId(db) {
  let v = db.get("SELECT value FROM settings WHERE key = 'install_id'")?.value;
  if (!v) { v = crypto.randomUUID(); db.run("INSERT INTO settings (key, value) VALUES ('install_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [v]); }
  return v;
}

// ---- export: what this account sees (one person's own copy: everything in it) ------------------------------------
function exportWork(db, { account = null, attachDir, filesDir, listOwner = 'local', person = '' } = {}) {
  const ids = (rows) => new Set(rows.map((r) => r.id));
  const projects = db.all('SELECT * FROM projects ORDER BY id'); const P = ids(projects);
  const inP = (t) => db.all(`SELECT * FROM ${t} ORDER BY id`).filter((r) => P.has(r.project_id));
  const tasks = db.all('SELECT * FROM tasks ORDER BY id'); const Tk = ids(tasks);
  const meetings = db.all('SELECT * FROM meetings ORDER BY id'); const M = ids(meetings);
  const lists = db.all('SELECT * FROM task_lists WHERE owner = ? ORDER BY id', [listOwner]); const Ls = ids(lists);
  const attachments = db.all('SELECT * FROM attachments ORDER BY id');
  const files = {}; const skipped = []; let total = 0;
  for (const a of attachments) {
    const f = [attachDir, filesDir].filter(Boolean).map((d) => path.join(d, a.stored)).find((x) => fs.existsSync(x));
    if (!f) { skipped.push({ name: a.name, why: 'missing' }); continue; }
    const size = fs.statSync(f).size;
    if (size > FILE_CAP || total + size > TOTAL_CAP) { skipped.push({ name: a.name, why: 'too big' }); continue; }
    files[a.stored] = fs.readFileSync(f).toString('base64'); total += size;
  }
  const notebook = db.all('SELECT * FROM notebook ORDER BY id'); const Nb = ids(notebook);
  return {
    kind: KIND, version: 1, exported_at: new Date().toISOString(), source: installId(db), person: account?.person || person || null,
    tables: {
      projects, project_team: inP('project_team'), project_kpis: inP('project_kpis'), project_phases: inP('project_phases'), project_costs: inP('project_costs'),
      tasks, task_links: db.all('SELECT * FROM task_links ORDER BY id').filter((l) => Tk.has(l.task_id) && Tk.has(l.depends_on_id)),
      notes: db.all('SELECT * FROM notes ORDER BY id'), meetings, attachments: attachments.filter((a) => files[a.stored]),
      reminders: db.all('SELECT * FROM reminders ORDER BY id'),
      reschedules: db.all("SELECT * FROM reschedules WHERE kind IN ('task', 'project') ORDER BY id").filter((r) => (r.kind === 'task' ? Tk : P).has(r.record_id)),
      task_lists: lists, task_list_items: db.all('SELECT * FROM task_list_items ORDER BY id').filter((i) => Ls.has(i.list_id) && Tk.has(i.task_id)),
      focus_items: db.all('SELECT * FROM focus_items ORDER BY id').filter((f) => !account || !f.person || f.person.trim().toLowerCase() === String(account.person || '').trim().toLowerCase()),
      notebook, notebook_links: db.all('SELECT * FROM notebook_links ORDER BY id').filter((l) => Nb.has(l.note_id)),
    },
    files, skipped_files: skipped, meetings_seen: M.size,
  };
}

const LABEL = { projects: 'projects', project_team: 'team members', project_kpis: 'project KPIs', project_phases: 'phases', project_costs: 'costs', tasks: 'tasks and subtasks',
  task_links: 'dependencies', notes: 'notes', meetings: 'meetings', attachments: 'attached files', reminders: 'reminders', reschedules: 'due-date changes', task_lists: 'lists',
  task_list_items: 'tasks on lists', focus_items: 'Home focus items', notebook: 'Notebook notes', notebook_links: 'Notebook links' };
const ORDER = Object.keys(LABEL);

// ---- import: under the account given; check: only what it would do ---------------------------------------------
function importWork(db, data, { account = null, attachDir, check = false, listOwner = 'local', person = '' } = {}) {
  if (!data || data.kind !== KIND || !data.tables) throw Object.assign(new Error('Not a SITHUB "my work" export'), { status: 400 });
  const src = String(data.source || 'unknown').slice(0, 80); const T = data.tables;
  if (src === installId(db)) throw Object.assign(new Error('This file was exported from this copy of SITHUB: import it on the server'), { status: 400 }); const acc = account?.id ?? null; const me = account?.person || person || '';
  const cols = {}; const colsOf = (t) => cols[t] || (cols[t] = new Set(db.all(`PRAGMA main.table_info(${t})`).map((c) => c.name)));
  const map = {}; for (const t of ORDER) map[t] = new Map();
  for (const r of db.all('SELECT tbl, orig_id, new_id FROM transfer_map WHERE source = ?', [src])) map[r.tbl]?.set(r.orig_id, r.new_id);
  const counts = Object.fromEntries(ORDER.map((t) => [t, { label: LABEL[t], in_file: (T[t] || []).length, new: 0, already: 0 }]));
  for (const t of ORDER) for (const r of T[t] || []) { if (map[t].has(r.id)) counts[t].already++; else counts[t].new++; }
  const summary = { source: src, person: data.person || null, exported_at: data.exported_at || null, into: me || null, counts, skipped_files: data.skipped_files || [] };
  if (check) return summary;

  const now = new Date().toISOString();
  const ins = (t, row, over = {}) => {
    if (map[t].has(row.id)) return null;
    const o = { ...row, ...over }; delete o.id; const keys = Object.keys(o).filter((k) => colsOf(t).has(k));
    const { lastInsertRowid } = db.run(`INSERT INTO main.${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => (o[k] !== null && typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k])));
    const id = Number(lastInsertRowid); map[t].set(row.id, id);
    db.run('INSERT INTO transfer_map (source, tbl, orig_id, new_id, created_at) VALUES (?, ?, ?, ?, ?)', [src, t, row.id, id, now]);
    return id;
  };
  const m = (t, id) => (id === null || id === undefined ? null : map[t].get(id) ?? null);
  const fresh = new Set(); const mark = (t, id) => id && fresh.add(`${t}:${id}`);
  const written = [];
  try {
  db.tx(() => {
    for (const r of T.notebook || []) mark('notebook', ins('notebook', r, { created_by: acc, project_ref: null })); // (its project: once the projects are in, below)
    for (const r of T.projects || []) {
      // its number: the server's next one (PRJ-…), from the site-wide list
      mark('projects', ins('projects', r, { created_by: acc, project_code: null }));
    }
    // a note's project: the one brought in with it (none if it wasn't)
    for (const r of T.notebook || []) { const id = m('notebook', r.id); if (id && fresh.has(`notebook:${id}`) && r.project_ref) db.run('UPDATE main.notebook SET project_ref = ? WHERE id = ?', [m('projects', r.project_ref), id]); }
    for (const t of ['project_team', 'project_kpis', 'project_phases', 'project_costs']) for (const r of T[t] || []) { const p = m('projects', r.project_id); if (p) ins(t, r, { project_id: p }); }
    for (const r of T.meetings || []) mark('meetings', ins('meetings', r, { project_id: m('projects', r.project_id), task_id: null, created_by: acc }));
    for (const r of T.tasks || []) mark('tasks', ins('tasks', r, { owner: String(r.owner || '').trim() ? r.owner : (me || r.owner), project_id: m('projects', r.project_id), parent_id: null, next_task_id: null, phase_id: m('project_phases', r.phase_id), meeting_id: m('meetings', r.meeting_id), notebook_id: m('notebook', r.notebook_id), created_by: acc }));
    // what points at another task or a meeting at a task, once they're all here
    for (const r of T.tasks || []) { const id = m('tasks', r.id); if (!fresh.has(`tasks:${id}`)) continue; const parent = m('tasks', r.parent_id); const next = m('tasks', r.next_task_id); if (parent || next) db.run('UPDATE main.tasks SET parent_id = ?, next_task_id = ? WHERE id = ?', [parent, next, id]); }
    for (const r of T.meetings || []) { const id = m('meetings', r.id); if (fresh.has(`meetings:${id}`) && r.task_id) db.run('UPDATE main.meetings SET task_id = ? WHERE id = ?', [m('tasks', r.task_id), id]); }
    for (const r of T.task_links || []) { const a = m('tasks', r.task_id); const b = m('tasks', r.depends_on_id); if (a && b) ins('task_links', r, { task_id: a, depends_on_id: b, project_id: m('projects', r.project_id) }); }
    for (const r of T.notes || []) { if ((r.task_id && !m('tasks', r.task_id)) || (r.project_id && !m('projects', r.project_id))) continue; ins('notes', r, { task_id: m('tasks', r.task_id), project_id: m('projects', r.project_id), created_by: acc }); }
    for (const r of T.reminders || []) { if (r.task_id && !m('tasks', r.task_id)) continue; ins('reminders', r, { task_id: m('tasks', r.task_id), project_id: m('projects', r.project_id), created_by: acc }); }
    for (const r of T.reschedules || []) { const rec = m(r.kind === 'task' ? 'tasks' : 'projects', r.record_id); if (rec) ins('reschedules', r, { record_id: rec }); }
    for (const r of T.attachments || []) {
      const b64 = data.files?.[r.stored]; if (!b64 || map.attachments.has(r.id)) continue;
      const owner = { task_id: m('tasks', r.task_id), meeting_id: m('meetings', r.meeting_id), project_id: m('projects', r.project_id) }; if (!owner.task_id && !owner.meeting_id && !owner.project_id) continue;
      const stored = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${String(r.stored).replace(/^[a-z0-9]+-[a-z0-9]+-/, '').slice(-80) || 'file'}`;
      fs.mkdirSync(attachDir, { recursive: true }); fs.writeFileSync(path.join(attachDir, stored), Buffer.from(b64, 'base64')); written.push(stored);
      ins('attachments', r, { ...owner, stored });
    }
    for (const r of T.task_lists || []) ins('task_lists', r, { owner: listOwner });
    for (const r of T.task_list_items || []) { const l = m('task_lists', r.list_id); const t = m('tasks', r.task_id); if (l && t) ins('task_list_items', r, { list_id: l, task_id: t }); }
    for (const r of T.focus_items || []) ins('focus_items', r, { person: r.person || me, task_id: m('tasks', r.task_id), project_id: m('projects', r.project_id) });
    for (const r of T.notebook_links || []) { const n = m('notebook', r.note_id); const ref = m(r.kind === 'note' ? 'notebook' : r.kind === 'task' ? 'tasks' : 'meetings', r.ref_id); if (n && ref) ins('notebook_links', r, { note_id: n, ref_id: ref }); }
    // a project's baseline: its tasks and phases by their numbers here
    for (const r of T.projects || []) {
      const id = m('projects', r.id); if (!fresh.has(`projects:${id}`) || !r.baseline_snapshot) continue;
      let s = r.baseline_snapshot; try { s = typeof s === 'string' ? JSON.parse(s) : s; } catch { continue; }
      for (const x of s.tasks || []) { x.id = m('tasks', x.id); x.parent_id = m('tasks', x.parent_id); x.phase_id = m('project_phases', x.phase_id); }
      for (const x of s.phases || []) x.id = m('project_phases', x.id);
      db.run('UPDATE main.projects SET baseline_snapshot = ? WHERE id = ?', [JSON.stringify(s), id]);
    }
  });
  } catch (err) { for (const f of written) fs.rmSync(path.join(attachDir, f), { force: true }); throw err; } // (nothing half-imported: the files go too)
  return { ...summary, imported: true };
}

module.exports = { exportWork, importWork, installId, KIND };
