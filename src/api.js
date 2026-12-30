const express = require('express');
const db = require('./db');
const backup = require('./backup');
const { readBackup, restoreData, BadBackup } = require('./restore');
const { sanitizeHtml, htmlToText } = require('./richtext');
const log = require('./logger');
const config = require('./config');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { parseQuick, nextOccurrence, shiftKey, dateKey } = require('./dates');
const { buildXlsx, howList } = require('./xlsx');
const { RECURRENCES } = require('./schema');
const charter = require('./charter');
const netfile = require('./netfile');
const bg = require('./bgread'); // the big reads, beside the app
const { focus: focusOf } = require('./focus');
const prod = require('./prodactual');
const planLearn = require('./planlearn');
const planFind = require('./planfind');
const accounts = require('./accounts');
const collab = require('./collab');
const reschedule = require('./reschedule');

const router = express.Router();
// 📐 Capacity planning's kept views (cpm_cache, below) are marked out of date by any change to what they're worked out
// from: its own settings, customers, scenarios, headcount and history; Production's machines, speeds and OEE; the app's
// settings (working days, holidays…); a forecast sent in; Production › Personnel (the people there). (Registered first, so it sees every route's answer.)
const cpmStale = () => { try { db.run('UPDATE cpm_cache SET stale = 1 WHERE stale = 0'); } catch { /* none kept yet */ } };
router.use((req, res, next) => {
  // (marked as the answer is sent, not after: done before whoever asked carries on)
  if (req.method !== 'GET' && /^\/(cpm|settings|forecasts|plan\/(machines|speeds|oee|setup|otto)|prod\/personnel)(\/|$)/.test(req.path)) {
    const end = res.end; res.end = function endAndMark(...a) { if (res.statusCode < 400) cpmStale(); return end.apply(this, a); };
  }
  next();
});

// Wraps handlers so errors (sync or async) reach the error middleware.
const h = (fn) => (req, res, next) => {
  try { Promise.resolve(fn(req, res, next)).catch(next); } catch (err) { next(err); }
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const notFound = (what) => new HttpError(404, `${what} not found`);

const nowIso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

// Normalises any date/time the client sends into canonical UTC ISO text.
function toIso(v, field) {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `Invalid ${field}`);
  return d.toISOString();
}

// Due dates are whole days: a plain YYYY-MM-DD is stored as the end of that day in
// the PC's local time, so it only counts as overdue once the day is over.
function toDueIso(v) {
  if (v === null || v === undefined || v === '') return null;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
    if (Number.isNaN(d.getTime()) || d.getDate() !== Number(m[3])) throw new HttpError(400, 'Invalid due date');
    return d.toISOString();
  }
  return toIso(v, 'due date');
}

// Money typed as "1,250.50" or "£1250" -> 1250.5 (null when blank).
function parseMoney(v, label) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ''));
  if (Number.isNaN(n) || n < 0) throw new HttpError(400, `${label} must be a positive number`);
  return Math.round(n * 100) / 100;
}

const MONEY_FIELDS = { cost: 'Cost', budget: 'Budget', amount: 'Amount', amount_project: 'Amount in the project\'s currency', annual_saving: 'Annual saving', actual_cost: 'Actual cost' };
// a cost against its project's budget: as it is in the project's currency, else converted (not converted: not counted)
const COST_IN_PROJECT = 'CASE WHEN c.currency IS NULL THEN c.amount ELSE c.amount_project END';
const DATE_FIELDS = { start_date: 'start date', spent_on: 'date', planned_date: 'planned date', approved_on: 'approval date' };

// A task can have several owners, stored as one "Sam Patel, Maintenance" string so
// every list, export and report shows them as they are. Split on commas/semicolons.
const splitOwners = (v) => String(v ?? '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
function normOwners(v) {
  const seen = new Set();
  const list = (Array.isArray(v) ? v.flatMap(splitOwners) : splitOwners(v))
    .filter((n) => !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
  return list.length ? list.join(', ') : null;
}
const ownsTask = (owner, name) => splitOwners(owner).some((o) => o.toLowerCase() === String(name).trim().toLowerCase());
// ▶ the next action when none is typed: the most pressing open item — the earliest due (overdue first),
// else one in progress, else the highest priority and oldest. items: tasks and/or CAPEX investments.
function autoNext(items) {
  const all = items.filter((x) => x && x.status !== 'done' && x.status !== 'closed');
  const open = all.some((x) => x.status !== 'on_hold') ? all.filter((x) => x.status !== 'on_hold') : all; // ⏸ on hold: only when nothing else is open
  if (!open.length) return null;
  const rank = (x) => [x.due_at ? 0 : 1, x.due_at || '', x.status === 'in_progress' ? 0 : 1, -(x.priority || 2), x.created_at || ''];
  const best = open.slice().sort((a, b) => { const ra = rank(a); const rb = rank(b); for (let i = 0; i < ra.length; i++) { if (ra[i] < rb[i]) return -1; if (ra[i] > rb[i]) return 1; } return 0; })[0];
  return { title: best.title, due_at: best.due_at || null, kind: best.kind || 'task', id: best.id, parent_title: best.parent_title || null, project_name: best.project_name || null, overdue: !!(best.due_at && best.due_at < nowIso()) };
}
// open CAPEX investments as items with a due date (their planned date), for a person's next action
const capexItems_ = () => { try { return db.all("SELECT id, ref, title, owner, planned_date, priority, created_at, status FROM capex WHERE status IN ('draft', 'submitted', 'approved', 'ordered', 'on_hold')")
  .map((c) => ({ kind: 'capex', id: c.id, title: `${c.ref} ${c.title}`, owner: c.owner, due_at: c.planned_date ? `${c.planned_date}T12:00:00.000Z` : null, priority: c.priority, created_at: c.created_at, status: 'todo' })); } catch { return []; } };

// Picks only allowed keys from a body, turning '' into null and normalising values.
function pick(body, keys) {
  const out = {};
  for (const k of keys) {
    if (body[k] === undefined) continue;
    let v = body[k] === '' ? null : body[k];
    if (k === 'due_at') v = toDueIso(v);
    if (k === 'currency' && v !== null) { v = String(v).trim().slice(0, 5) || null; } // a project's own currency symbol (blank: the app's)
    if (k === 'remind_at') v = toIso(v, k);
    if (k === 'held_at') v = toIso(v, 'meeting date/time');
    if (k === 'duration_min' && v !== null) {
      v = Number(v);
      if (!Number.isInteger(v) || v < 5 || v > 1440) throw new HttpError(400, 'Duration must be between 5 minutes and 24 hours');
    }
    if (k === 'notes' && v !== null) v = sanitizeHtml(v) || null;
    if (k in DATE_FIELDS && v !== null && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `Invalid ${DATE_FIELDS[k]}`);
    if (k in MONEY_FIELDS) v = parseMoney(v, MONEY_FIELDS[k]);
    if ((k === 'impact' || k === 'effort') && v !== null) {
      v = Number(v);
      if (!Number.isInteger(v) || v < 1 || v > 5) throw new HttpError(400, `${k} must be 1 to 5`);
    }
    if (k === 'recurrence' && v !== null && !RECURRENCES.includes(v)) throw new HttpError(400, 'Invalid repeat setting');
    if (k === 'waiting_on') v = v === null ? null : (String(v).trim() || null);
    if (k === 'owner') v = normOwners(v);
    out[k] = v;
  }
  return out;
}

// 🔢 universal numbers: from the site-wide id, given as the system (the trigger that gives them runs while the new row
// isn't yet in its maker's list of what they can see, so it would be ignored for them)
const wayback = require('./wayback');
const REF_OF = { projects: ['project_code', 'PRJ-'], capex: ['ref', 'CAPEX-'], maint_issues: ['ref', 'MNT-'], maint_parts: ['urn', 'INV-'] };
function stampRef(table, row) {
  const r = REF_OF[table]; if (!r || !row?.id) return row;
  const code = `${r[1]}${String(row.id).padStart(4, '0')}`;
  if (row[r[0]] !== code) db.asSystem(() => db.run(`UPDATE main.${table} SET ${r[0]} = ? WHERE id = ?`, [code, row.id]));
  return { ...row, [r[0]]: code };
}
function insertRow(table, fields) {
  // 👤 a task made by someone signed in, given to no one: theirs
  if (table === 'tasks' && !String(fields.owner || '').trim() && db.viewer()?.person) fields = { ...fields, owner: db.viewer().person };
  if (REF_OF[table]) fields = { ...fields, [REF_OF[table][0]]: undefined }; // never typed: given below
  if (table === 'maint_issues' || table === 'maint_parts') wayback.blockCheck(table); // 🧳 a Maintenance copy: only from its own block of numbers
  const keys = Object.keys(fields).filter((k) => fields[k] !== undefined); // unset -> column default
  return stampRef(table, db.get(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`,
    keys.map((k) => fields[k]),
  ));
}

function updateRow(table, id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
  return db.get(
    `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? RETURNING *`,
    [...keys.map((k) => fields[k]), id],
  );
}

// Triggers stamp updated_at/completed_at after the statement, so re-read to return them.
const fresh = (table, row) => (row ? db.get(`SELECT * FROM ${table} WHERE id = ?`, [row.id]) : row);

const parseJson = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const normProject = (p) => p && { ...p, baseline_snapshot: parseJson(p.baseline_snapshot),
  ...('current_phase' in p ? { current_phase: parseJson(p.current_phase) } : {}) };
const normTask = (t) => t && { ...t, is_baseline: !!t.is_baseline };
const normAudit = (e) => ({ ...e, old_data: parseJson(e.old_data), new_data: parseJson(e.new_data) });

const CHARTER_TEXT = ['project_code', 'sponsor', 'leader', 'policy_deployment', 'category', 'gm_effect', 'problem',
  'goals', 'in_scope', 'out_scope', 'benefits_quantified', 'benefits_other'];
const PROJECT_FIELDS = ['name', 'description', 'status', 'priority', 'start_date', 'due_at', 'budget', 'currency', 'next_action', ...CHARTER_TEXT];

// A project needs the core of its charter; checked on create, and on edit for fields being changed.
function checkCharter(fields, creating) {
  for (const [k, labelText] of Object.entries(charter.REQUIRED)) {
    const present = k in fields;
    if ((creating || present) && !String(fields[k] ?? '').trim()) throw new HttpError(400, `${labelText} is required`);
  }
}
const TASK_FIELDS = ['title', 'description', 'status', 'priority', 'due_at', 'sort_order', 'parent_id',
  'start_date', 'waiting_on', 'recurrence', 'owner', 'phase_id', 'progress'];
// % done, set by hand (an opt-in bar): a whole number 0–100, or none to take the bar away
function taskProgress(f) {
  if (!('progress' in f) || f.progress === null) return f;
  const v = Number(f.progress); if (!Number.isFinite(v) || v < 0 || v > 100) throw new HttpError(400, '% done is 0 to 100');
  f.progress = Math.round(v); return f;
}
const PHASE_FIELDS = ['name', 'description', 'status', 'start_date', 'due_at'];

const TASK_SELECT = `
  SELECT t.*, p.name AS project_name, ph.name AS phase_name, (SELECT pt.title FROM tasks pt WHERE pt.id = t.parent_id) AS parent_title,
         (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id) AS subtask_count,
         (SELECT count(*) FROM tasks s WHERE s.parent_id = t.id AND s.status = 'done') AS subtask_done,
         (SELECT count(*) FROM notes n WHERE n.task_id = t.id) AS note_count,
         (SELECT count(*) FROM attachments f WHERE f.task_id = t.id) AS attachment_count,
         (SELECT min(r.remind_at) FROM reminders r WHERE r.task_id = t.id AND r.status = 'pending') AS next_reminder
  FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN project_phases ph ON ph.id = t.phase_id`;
// each with how many times its due date was moved (📅 reschedules)
const tasks = (where, params = []) => {
  const list = db.all(`${TASK_SELECT} ${where}`, params).map(normTask);
  const moved = reschedule.counts('task', list.map((t) => t.id));
  for (const t of list) t.moved = moved[t.id] || 0;
  return list;
};

// ------------------------------------------------------------------ projects

router.get('/projects', h((req, res) => {
  const includeArchived = req.query.all === '1';
  const rows = db.all(`
    SELECT p.*,
           count(t.id)                                                   AS task_count,
           count(t.id) FILTER (WHERE t.status = 'done')                  AS done_count,
           count(t.id) FILTER (WHERE t.status <> 'done' AND t.due_at < ?) AS overdue_count,
           count(t.id) FILTER (WHERE t.status = 'in_progress')            AS in_progress_count,
           count(t.id) FILTER (WHERE t.status = 'blocked')                AS blocked_count,
           (SELECT min(t2.due_at) FROM tasks t2 WHERE t2.project_id = p.id AND t2.status <> 'done') AS next_due_at,
           (SELECT max(created_at) FROM notes n WHERE n.project_id = p.id) AS last_note_at,
           (SELECT max(changed_at) FROM audit_log a WHERE a.project_id = p.id) AS last_activity_at,
           (SELECT coalesce(sum(${COST_IN_PROJECT}), 0) FROM project_costs c WHERE c.project_id = p.id) AS spent,
           (SELECT count(*) FROM project_phases ph WHERE ph.project_id = p.id) AS phase_count,
           (SELECT count(*) FROM project_phases ph WHERE ph.project_id = p.id AND ph.status = 'done') AS phases_done,
           (SELECT json_object('id', ph.id, 'name', ph.name, 'due_at', ph.due_at, 'position',
              (SELECT count(*) FROM project_phases x WHERE x.project_id = p.id
                 AND (x.sort_order < ph.sort_order OR (x.sort_order = ph.sort_order AND x.id <= ph.id))))
            FROM project_phases ph WHERE ph.project_id = p.id AND ph.status = 'open'
            ORDER BY ph.sort_order, ph.id LIMIT 1) AS current_phase
    FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
    ${includeArchived ? '' : "WHERE p.status <> 'archived'"}
    GROUP BY p.id
    ORDER BY (p.status = 'active') DESC, p.priority DESC, p.due_at IS NULL, p.due_at, p.name COLLATE NOCASE`,
  [nowIso()]);
  // the people on each: leader, sponsor, team and the owners of its open tasks (for the person filter)
  const teamOf = new Map(); for (const r of db.all('SELECT project_id, name FROM project_team')) (teamOf.get(r.project_id) || teamOf.set(r.project_id, []).get(r.project_id)).push(r.name);
  const ownersOf = new Map(); for (const r of db.all("SELECT project_id, owner FROM tasks WHERE owner IS NOT NULL AND status <> 'done' AND project_id IS NOT NULL")) (ownersOf.get(r.project_id) || ownersOf.set(r.project_id, []).get(r.project_id)).push(...splitOwners(r.owner));
  const openOf = new Map(); for (const t of tasks("WHERE t.status <> 'done' AND t.project_id IS NOT NULL")) (openOf.get(t.project_id) || openOf.set(t.project_id, []).get(t.project_id)).push(t);
  res.json(rows.map((p) => ({ ...normProject(p), charter_pct: charter.completeness(p, charterExtras(p.id)).pct,
    team_names: normOwners(teamOf.get(p.id) || []) || null, task_owners: normOwners(ownersOf.get(p.id) || []) || null, next_auto: autoNext(openOf.get(p.id) || []) })));
}));

// Team, KPIs and milestone rows that complete a project's charter.
function charterExtras(projectId) {
  return {
    team: ((deptOf) => db.all('SELECT * FROM project_team WHERE project_id = ? ORDER BY sort_order, id', [projectId])
      .map((m) => ({ ...m, department: deptOf(m.name) })))(departmentOf()),
    kpis: db.all('SELECT * FROM project_kpis WHERE project_id = ? ORDER BY sort_order, id', [projectId]),
    milestones: db.all(`SELECT id, title, status, owner, start_date, due_at, completed_at FROM tasks
      WHERE project_id = ? AND parent_id IS NULL ORDER BY sort_order, id`, [projectId]),
    phases: projectPhases(projectId),
    // All tasks, with when work actually started (first move to In progress / Done).
    tasks: db.all(`SELECT t.id, t.parent_id, t.title, t.status, t.owner, t.start_date, t.due_at, t.completed_at,
        (SELECT min(a.changed_at) FROM audit_log a WHERE a.table_name = 'tasks' AND a.record_id = t.id
          AND json_extract(a.new_data, '$.status') IN ('in_progress', 'done')) AS actual_start
      FROM tasks t WHERE t.project_id = ? ORDER BY t.sort_order, t.id`, [projectId]),
  };
}

// A project's phases in order, with progress worked out from their tasks (subtasks included).
function projectPhases(projectId) {
  return db.all(`
    SELECT ph.*,
      count(t.id) AS task_count,
      count(t.id) FILTER (WHERE t.status = 'done') AS done_count,
      count(t.id) FILTER (WHERE t.status = 'blocked') AS blocked_count,
      count(t.id) FILTER (WHERE t.status <> 'done' AND t.due_at < ?) AS overdue_count,
      count(t.id) FILTER (WHERE t.status IN ('in_progress', 'done')) AS started_count,
      min(t.start_date) AS first_task_start,
      max(t.due_at) AS last_task_due,
      (SELECT min(a.changed_at) FROM audit_log a JOIN tasks t2 ON t2.id = a.record_id
        WHERE a.table_name = 'tasks' AND t2.phase_id = ph.id
          AND json_extract(a.new_data, '$.status') IN ('in_progress', 'done')) AS actual_start
    FROM project_phases ph LEFT JOIN tasks t ON t.phase_id = ph.id
    WHERE ph.project_id = ? GROUP BY ph.id ORDER BY ph.sort_order, ph.id`, [nowIso(), projectId]);
}

// Creates a project with optional baseline tasks and first note. Call inside a transaction.
function createProject(body) {
  const fields = pick(body, PROJECT_FIELDS);
  checkCharter(fields, body.require_charter !== false);
  const baselineTasks = (body.baseline_tasks || []).map((s) => String(s).trim()).filter(Boolean);
  const note = String(body.initial_note || '').trim();
  const baseline = body.set_baseline !== false;
  // Team as lines of "Name, role" (or objects { name, role, capacity, contact }).
  const team = (Array.isArray(body.team) ? body.team : String(body.team || '').split(/\r?\n/)).map((m) => {
    if (m && typeof m === 'object') return pick(m, ['name', 'role', 'capacity', 'contact']);
    const [name, ...role] = String(m).split(/\s*,\s*|\s+[-–]\s+/);
    return { name, role: role.join(', ').trim() || null };
  }).filter((m) => String(m.name || '').trim());

  const p = insertRow('projects', fields);
  baselineTasks.forEach((title, i) => insertRow('tasks', { project_id: p.id, title, sort_order: i, is_baseline: baseline }));
  team.forEach((m, i) => insertRow('project_team', { ...m, name: String(m.name).trim(), project_id: p.id, sort_order: i }));
  if (note) insertRow('notes', { project_id: p.id, body: note });
  if (baseline) setBaseline(p.id);
  // as stored, with its 🔢 project ID (given by trigger after the insert; just made, it may not be in the viewer's list yet)
  return db.get('SELECT * FROM main.projects WHERE id = ?', [p.id]);
}

router.post('/projects', h((req, res) => {
  res.status(201).json(normProject(db.tx(() => createProject({ ...req.body, require_charter: true }))));
}));

router.get('/projects/:id', h((req, res) => {
  const project = db.get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!project) throw notFound('Project');
  const extras = charterExtras(project.id);
  res.json({
    ...normProject(project),
    charter: { ...extras, completeness: charter.completeness(project, extras) },
    tasks: tasks('WHERE t.project_id = ? ORDER BY t.sort_order, t.id', [project.id]),
    next_auto: autoNext(tasks("WHERE t.project_id = ? AND t.status <> 'done'", [project.id])),
    links: db.all('SELECT id, task_id, depends_on_id FROM task_links WHERE project_id = ?', [project.id]),
    costs: db.all('SELECT * FROM project_costs WHERE project_id = ? ORDER BY spent_on DESC, id DESC', [project.id]),
    spent: db.get(`SELECT coalesce(sum(${COST_IN_PROJECT}), 0) AS n FROM project_costs c WHERE project_id = ?`, [project.id]).n,
    unconverted: db.all('SELECT currency, sum(amount) AS amount, count(*) AS n FROM project_costs WHERE project_id = ? AND currency IS NOT NULL AND amount_project IS NULL GROUP BY currency', [project.id]),
    escalated_from: db.get('SELECT id, ref, title FROM ideas WHERE project_id = ?', [project.id]) || null,
  });
}));

router.patch('/projects/:id', h((req, res) => {
  const fields = pick(req.body, PROJECT_FIELDS);
  checkCharter(fields, false);
  const row = fresh('projects', updateRow('projects', req.params.id, fields));
  if (!row) throw notFound('Project');
  res.json(normProject(row));
}));

router.delete('/projects/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM projects WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Project');
  log.info(`Project ${req.params.id} deleted`);
  res.status(204).end();
}));

// Freezes the current plan: every existing task becomes a baseline task and
// a snapshot of the project + tasks is stored for later comparison.
function setBaseline(projectId) {
  const p = db.get('SELECT * FROM projects WHERE id = ?', [projectId]);
  if (!p) throw notFound('Project');
  db.run('UPDATE tasks SET is_baseline = 1 WHERE project_id = ? AND is_baseline = 0', [projectId]);
  db.run('UPDATE project_phases SET baseline_due_at = due_at WHERE project_id = ?', [projectId]);
  const snapshotTasks = db.all(
    'SELECT id, parent_id, phase_id, title, status, priority, start_date, due_at FROM tasks WHERE project_id = ? ORDER BY sort_order, id',
    [projectId]);
  const snapshotPhases = db.all('SELECT id, name, start_date, due_at FROM project_phases WHERE project_id = ? ORDER BY sort_order, id', [projectId]);
  const snapshot = {
    name: p.name, description: p.description, priority: p.priority,
    start_date: p.start_date, due_at: p.due_at, tasks: snapshotTasks, phases: snapshotPhases,
  };
  db.run('UPDATE projects SET baseline_set_at = ?, baseline_due_at = due_at, baseline_snapshot = ? WHERE id = ?',
    [nowIso(), snapshot, projectId]);
  return db.get('SELECT * FROM projects WHERE id = ?', [projectId]);
}

router.post('/projects/:id/baseline', h((req, res) => {
  res.json(normProject(db.tx(() => setBaseline(req.params.id))));
}));

// Notes + audit events for a project, newest first.
router.get('/projects/:id/timeline', h((req, res) => {
  const limit = Math.min(Number(req.query.limit) || 300, 2000);
  const notes = db.all(`
    SELECT n.id, n.task_id, n.body, n.created_at, n.updated_at, t.title AS task_title
    FROM notes n LEFT JOIN tasks t ON t.id = n.task_id
    WHERE n.project_id = ? ORDER BY n.created_at DESC LIMIT ?`, [req.params.id, limit]);
  const events = db.all(`
    SELECT * FROM audit_log WHERE project_id = ? AND table_name NOT IN ('notes', 'meetings')
    ORDER BY changed_at DESC, id DESC LIMIT ?`, [req.params.id, limit]).map(normAudit);
  const meetings = meetingList('m.project_id = ?', [req.params.id]);
  const items = [
    ...notes.map((n) => ({ type: 'note', at: n.created_at, ...n })),
    ...meetings.filter((m) => m.held_at <= nowIso()).map((m) => ({ type: 'meeting', at: m.held_at, ...m })),
    ...events.map((e) => ({ type: 'event', at: e.changed_at, id: e.id, text: describeAudit(e) }))
      .filter((e) => e.text),
  ].sort((a, b) => b.at.localeCompare(a.at));
  res.json(items.slice(0, limit));
}));

// ------------------------------------------------------------------ phases

// A task's phase must be one of its own project's phases.
function checkPhase(phaseId, projectId) {
  if (phaseId === undefined || phaseId === null) return;
  const ph = db.get('SELECT project_id FROM project_phases WHERE id = ?', [phaseId]);
  if (!ph) throw notFound('Phase');
  if (Number(ph.project_id) !== Number(projectId)) throw new HttpError(400, 'That phase belongs to a different project');
}

function checkPhaseDates(current, fields) {
  const start = 'start_date' in fields ? fields.start_date : current?.start_date;
  const due = 'due_at' in fields ? fields.due_at : current?.due_at;
  if (start && due && start > dateKey(new Date(due))) throw new HttpError(400, 'The phase starts after its end date');
  if ('name' in fields && !String(fields.name ?? '').trim()) throw new HttpError(400, 'Phase name is required');
  if ('status' in fields && !['open', 'done'].includes(fields.status)) throw new HttpError(400, 'Invalid phase status');
}

router.get('/projects/:id/phases', h((req, res) => res.json(projectPhases(req.params.id))));

router.post('/projects/:id/phases', h((req, res) => {
  if (!db.get('SELECT 1 FROM projects WHERE id = ?', [req.params.id])) throw notFound('Project');
  const fields = pick(req.body, PHASE_FIELDS);
  checkPhaseDates(null, { name: fields.name ?? '', ...fields });
  fields.name = String(fields.name).trim();
  const sort = db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM project_phases WHERE project_id = ?', [req.params.id]).n;
  const phase = db.tx(() => {
    const ph = insertRow('project_phases', { ...fields, project_id: Number(req.params.id), sort_order: sort });
    // Optionally put existing top-level tasks (with their subtasks) into the new phase.
    for (const id of Array.isArray(req.body.task_ids) ? req.body.task_ids : []) {
      const t = db.get('SELECT id, project_id, parent_id FROM tasks WHERE id = ?', [id]);
      if (!t || t.project_id !== ph.project_id || t.parent_id) continue;
      const ids = subtreeIds(t.id);
      db.run(`UPDATE tasks SET phase_id = ? WHERE id IN (${ids.map(() => '?').join(', ')})`, [ph.id, ...ids]);
    }
    return ph;
  });
  res.status(201).json(projectPhases(req.params.id).find((x) => x.id === phase.id));
}));

router.patch('/phases/:id', h((req, res) => {
  const current = db.get('SELECT * FROM project_phases WHERE id = ?', [req.params.id]);
  if (!current) throw notFound('Phase');
  const fields = pick(req.body, PHASE_FIELDS);
  checkPhaseDates(current, fields);
  if (fields.name) fields.name = String(fields.name).trim();
  updateRow('project_phases', current.id, fields);
  res.json(projectPhases(current.project_id).find((x) => x.id === current.id));
}));

// New order for a project's phases: { ids: [phaseId, ...] }.
router.post('/projects/:id/phases/order', h((req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number);
  const mine = db.all('SELECT id FROM project_phases WHERE project_id = ?', [req.params.id]).map((r) => r.id);
  if (ids.length !== mine.length || !mine.every((id) => ids.includes(id))) throw new HttpError(400, 'Give every phase of the project, in the new order');
  db.tx(() => ids.forEach((id, i) => db.run('UPDATE project_phases SET sort_order = ? WHERE id = ? AND sort_order IS NOT ?', [i, id, i])));
  res.json(projectPhases(req.params.id));
}));

// Deleting a phase keeps its tasks (they just have no phase afterwards).
router.delete('/phases/:id', h((req, res) => {
  const ph = db.get('SELECT * FROM project_phases WHERE id = ?', [req.params.id]);
  if (!ph) throw notFound('Phase');
  db.tx(() => {
    db.run('UPDATE tasks SET phase_id = NULL WHERE phase_id = ?', [ph.id]);
    db.run('DELETE FROM project_phases WHERE id = ?', [ph.id]);
  });
  res.status(204).end();
}));

// ------------------------------------------------------------------ tasks

// 🗂 My lists: a person's own kanban lists of tasks (the Tasks page), apart from status, owner and project
const listOwner = (req) => (req.account ? String(req.account.id) : 'local');
const myList = (req, id) => { const l = db.get('SELECT * FROM task_lists WHERE id = ? AND owner = ?', [Number(id), listOwner(req)]); if (!l) throw notFound('List'); return l; };
// ---- 🎯 Home's focus items: today's and this week's, typed in or picked from the suggestions ------------------------
// Periods in the server's local time: a day is its date, a week its Monday. An item not done carries on until it's
// ticked or removed; one ticked shows (crossed out) for the rest of its day or week.
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const mondayOf = (d = new Date()) => { const m = new Date(d); m.setHours(12, 0, 0, 0); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return localDay(m); };
const focusPerson = (req, given) => String(given ?? req.account?.person ?? '').trim().slice(0, 120);
// a day or week asked for (YYYY-MM-DD; a week by any of its days), else today or this week
const fxDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(new Date(`${v}T12:00:00`).getTime()) ? String(v) : null);
// The focus of a day and a week (today and this week unless others are asked for). Today's and this week's take in
// what's still open from before (carried); another day or week shows just its own.
function focusItems(person, { day = null, week = null } = {}, now = new Date()) {
  const today = localDay(now); const monday = mondayOf(now);
  const dayP = fxDate(day) || today; const weekP = fxDate(week) ? mondayOf(new Date(`${week}T12:00:00`)) : monday;
  const q = (scope, period, carry) => db.all(`SELECT f.*, t.status AS task_status, t.title AS task_title, p.name AS project_name FROM focus_items f
      LEFT JOIN tasks t ON t.id = f.task_id LEFT JOIN projects p ON p.id = f.project_id
      WHERE f.person = ? COLLATE NOCASE AND f.scope = ? AND (f.period = ? OR (? AND f.period < ? AND f.done_at IS NULL))
      ORDER BY f.done_at IS NOT NULL, f.period, f.sort_order, f.id`, [person, scope, period, carry ? 1 : 0, period])
    .map((f) => ({ ...f, carried: f.period < period }));
  return { person, today, monday, day_period: dayP, week_period: weekP, day: q('day', dayP, dayP === today), week: q('week', weekP, weekP === monday) };
}
router.get('/focus-items', h((req, res) => res.json(focusItems(focusPerson(req, req.query.person), { day: req.query.day, week: req.query.week }))));
router.post('/focus-items', h((req, res) => {
  const scope = req.body?.scope === 'week' ? 'week' : 'day';
  const task = req.body?.task_id ? db.get('SELECT id, title, project_id FROM tasks WHERE id = ?', [Number(req.body.task_id)]) : null;
  const project = !task && req.body?.project_id ? db.get('SELECT id, name FROM projects WHERE id = ?', [Number(req.body.project_id)]) : null;
  const text = String(req.body?.text || task?.title || project?.name || '').trim().slice(0, 300);
  if (!text) throw new HttpError(400, 'Say what to focus on');
  const person = focusPerson(req, req.body?.person);
  // the day or week it's for (today or this week unless another is given; a week by any of its days)
  const at = fxDate(req.body?.period);
  const period = scope === 'week' ? mondayOf(at ? new Date(`${at}T12:00:00`) : new Date()) : at || localDay();
  const next = (db.get('SELECT MAX(sort_order) AS m FROM focus_items WHERE person = ? AND scope = ? AND period = ?', [person, scope, period]).m ?? -1) + 1;
  res.status(201).json(insertRow('focus_items', { person, scope, period, text, task_id: task?.id || null, project_id: task?.project_id || project?.id || null, sort_order: next }));
}));
router.patch('/focus-items/:id', h((req, res) => {
  const f = db.get('SELECT * FROM focus_items WHERE id = ?', [Number(req.params.id)]); if (!f) throw notFound('Focus item');
  const ch = {};
  if ('text' in (req.body || {})) { const t = String(req.body.text || '').trim().slice(0, 300); if (!t) throw new HttpError(400, 'Say what to focus on'); ch.text = t; }
  if ('done' in (req.body || {})) ch.done_at = req.body.done ? nowIso() : null;
  res.json(Object.keys(ch).length ? updateRow('focus_items', f.id, ch) : f);
}));
router.delete('/focus-items/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM focus_items WHERE id = ?', [Number(req.params.id)]); if (!changes) throw notFound('Focus item');
  res.status(204).end();
}));

router.get('/task-lists', h((req, res) => {
  const lists = db.all('SELECT id, name, sort_order FROM task_lists WHERE owner = ? ORDER BY sort_order, id', [listOwner(req)]);
  const items = lists.length ? db.all(`SELECT i.list_id, i.task_id, i.sort_order FROM task_list_items i WHERE i.list_id IN (${lists.map(() => '?').join(',')}) ORDER BY i.sort_order, i.id`, lists.map((l) => l.id)) : [];
  res.json({ lists, items });
}));
router.post('/task-lists', h((req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) throw new HttpError(400, 'Give the list a name');
  const owner = listOwner(req);
  if (db.get('SELECT COUNT(*) AS n FROM task_lists WHERE owner = ?', [owner]).n >= 30) throw new HttpError(400, 'That\'s 30 lists already');
  const next = (db.get('SELECT MAX(sort_order) AS m FROM task_lists WHERE owner = ?', [owner]).m ?? -1) + 1;
  res.status(201).json(insertRow('task_lists', { owner, name, sort_order: next }));
}));
router.patch('/task-lists/:id', h((req, res) => {
  const l = myList(req, req.params.id); const f = {};
  if ('name' in (req.body || {})) { f.name = String(req.body.name || '').trim().slice(0, 60); if (!f.name) throw new HttpError(400, 'Give the list a name'); }
  if ('move' in (req.body || {})) { // one place left (-1) or right (+1)
    const all = db.all('SELECT id FROM task_lists WHERE owner = ? ORDER BY sort_order, id', [l.owner]).map((x) => x.id);
    const i = all.indexOf(l.id); const j = Math.max(0, Math.min(all.length - 1, i + (Number(req.body.move) < 0 ? -1 : 1)));
    [all[i], all[j]] = [all[j], all[i]];
    db.tx(() => all.forEach((id, k) => db.run('UPDATE task_lists SET sort_order = ? WHERE id = ?', [k, id])));
  }
  if (Object.keys(f).length) updateRow('task_lists', l.id, f);
  res.json(db.get('SELECT id, name, sort_order FROM task_lists WHERE id = ?', [l.id]));
}));
router.delete('/task-lists/:id', h((req, res) => { const l = myList(req, req.params.id); db.run('DELETE FROM task_lists WHERE id = ?', [l.id]); res.status(204).end(); }));
// a task into one of my lists (out of any other of mine), or out of them all (list: null)
router.put('/task-lists/task/:taskId', h((req, res) => {
  const task = db.get('SELECT id FROM tasks WHERE id = ?', [Number(req.params.taskId)]); if (!task) throw notFound('Task');
  const owner = listOwner(req);
  const target = req.body?.list === null || req.body?.list === undefined || req.body?.list === '' ? null : myList(req, req.body.list);
  db.tx(() => {
    db.run('DELETE FROM task_list_items WHERE task_id = ? AND list_id IN (SELECT id FROM task_lists WHERE owner = ?)', [task.id, owner]);
    if (target) { const next = (db.get('SELECT MAX(sort_order) AS m FROM task_list_items WHERE list_id = ?', [target.id]).m ?? -1) + 1; db.run('INSERT INTO task_list_items (list_id, task_id, sort_order) VALUES (?, ?, ?)', [target.id, task.id, next]); }
  });
  res.json({ task_id: task.id, list: target ? target.id : null });
}));

// ---- 🔒 who sees a task or project (visibility.js): who made it, who sees it by being on it, who's invited ----------
const sameP = (a, b) => require('./visibility').norm(a) === require('./visibility').norm(b);
const accountsList = () => { try { return db.all("SELECT id, person, role FROM accounts WHERE active = 1 AND training = 0 ORDER BY person COLLATE NOCASE"); } catch { return []; } };
// the item as the requester sees it (404 when they can't), and whether in full (a subtask they own: not)
function accessItem(req, kind, id) {
  if (!['task', 'project'].includes(kind)) throw new HttpError(400, 'A task or a project');
  const row = db.get(`SELECT * FROM ${kind === 'task' ? 'tasks' : 'projects'} WHERE id = ?`, [Number(id)]);
  if (!row) throw notFound(kind === 'task' ? 'Task' : 'Project');
  const vis = db.visibleNow();
  return { row, full: !vis || (kind === 'task' ? vis.full.has(row.id) : vis.projects.has(row.id)) };
}
router.get('/access/people', h((req, res) => res.json(accountsList().map((a) => ({ id: a.id, person: a.person })))));
router.get('/access/:kind/:id', h((req, res) => {
  const { kind } = req.params; const { row, full } = accessItem(req, kind, req.params.id);
  const accts = accountsList(); const byId = new Map(accts.map((a) => [a.id, a]));
  const firstAdmin = accts.filter((a) => a.role === 'admin').map((a) => a.id).sort((x, y) => x - y)[0] ?? null;
  const creatorId = row.created_by ?? firstAdmin;
  const auto = [];
  if (kind === 'project') {
    if (row.leader) auto.push({ person: row.leader, why: 'leader' });
    if (row.sponsor) auto.push({ person: row.sponsor, why: 'sponsor' });
    for (const m of db.all('SELECT name FROM project_team WHERE project_id = ? ORDER BY sort_order, id', [row.id])) if (!auto.some((x) => sameP(x.person, m.name))) auto.push({ person: m.name, why: 'team' });
  } else {
    for (const n of String(row.owner || '').split(/\s*[,;/&]\s*/).filter(Boolean)) auto.push({ person: n, why: row.parent_id ? 'owner of this subtask' : 'owner' });
    if (row.project_id) { const p = db.get('SELECT id, name FROM projects WHERE id = ?', [row.project_id]); auto.push({ project: p ? p.name : 'its project', why: 'everyone on the project' }); }
    if (row.parent_id) { const up = db.get('SELECT id, title FROM tasks WHERE id = ?', [row.parent_id]); if (up) auto.push({ task: up.title, why: 'everyone invited to the task above' }); }
  }
  const invited = db.all('SELECT account_id, by_account, created_at FROM shares WHERE kind = ? AND record_id = ? ORDER BY created_at', [kind, row.id])
    .map((s) => ({ account_id: s.account_id, person: byId.get(s.account_id)?.person || '(an account no longer here)', by: byId.get(s.by_account)?.person || null, at: s.created_at }));
  res.json({ kind, id: row.id, title: row.title || row.name, full, can_invite: full,
    creator: creatorId ? { id: creatorId, person: byId.get(creatorId)?.person || null } : null, auto, invited,
    note: kind === 'task' && !full ? 'You see this subtask because it\'s yours; the task it\'s part of isn\'t shared with you.' : null });
}));
router.post('/access/:kind/:id', h((req, res) => {
  const { kind } = req.params; const { row, full } = accessItem(req, kind, req.params.id);
  if (!full) throw new HttpError(403, 'Only someone who sees the whole task can invite others to it');
  const to = accountsList().find((a) => a.id === Number(req.body?.account_id));
  if (!to) throw new HttpError(400, 'Choose who to invite');
  db.run('INSERT OR IGNORE INTO shares (kind, record_id, account_id, by_account) VALUES (?, ?, ?, ?)', [kind, row.id, to.id, req.account?.id ?? null]);
  log.info(`🔒 ${req.account?.person || 'Someone'} invited ${to.person} to ${kind} ${row.id}`);
  res.status(201).json({ ok: true });
}));
router.delete('/access/:kind/:id/:account', h((req, res) => {
  const { kind } = req.params; const { row, full } = accessItem(req, kind, req.params.id);
  const who = Number(req.params.account);
  if (!full && who !== req.account?.id) throw new HttpError(403, 'Only someone who sees the whole task can change who it\'s shared with');
  db.run('DELETE FROM shares WHERE kind = ? AND record_id = ? AND account_id = ?', [kind, row.id, who]);
  res.status(204).end();
}));
// ---- 🌳 the management tree: who reports to whom (a manager sees the open tasks of everyone below them) ------------
const orgCanEdit = (req) => !req.account || req.account.role === 'admin';
router.get('/org', h((req, res) => {
  const links = db.all('SELECT person, manager, sort_order FROM org_links ORDER BY sort_order, person COLLATE NOCASE');
  // everyone who could be placed: the people in the contacts (not the Departments list), and anyone already in it
  const depts = departmentsList(); const deptOf = departmentOf();
  const people = dedupeNames([...db.all('SELECT name FROM name_list_items WHERE active = 1 AND list_id IS NOT ? ORDER BY name COLLATE NOCASE', [depts?.id ?? -1]).map((r) => r.name), ...links.map((l) => l.person)]);
  res.json({ links, people: people.map((n) => ({ name: n, department: deptOf(n) })), can_edit: orgCanEdit(req) });
}));
// place a person under a manager (or at the top: manager null)
router.put('/org/:person', h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin changes the management tree');
  const person = String(req.params.person || '').trim(); const manager = req.body?.manager ? String(req.body.manager).trim() : null;
  if (!person) throw new HttpError(400, 'Who?');
  if (manager && manager.toLowerCase() === person.toLowerCase()) throw new HttpError(400, 'Someone can\'t report to themselves');
  // no loops: the new manager can't be below this person already
  if (manager && require('./visibility').reportsOf(db.all('SELECT person, manager FROM org_links'), person).has(require('./visibility').norm(manager))) throw new HttpError(400, `${manager} reports to ${person} already (directly or through others)`);
  db.tx(() => {
    if (manager && !db.get('SELECT 1 FROM org_links WHERE person = ?', [manager])) db.run('INSERT INTO org_links (person, manager) VALUES (?, NULL)', [manager]); // a manager not in it yet: at the top
    const order = Number.isFinite(Number(req.body?.sort_order)) ? Number(req.body.sort_order) : (db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM org_links WHERE manager IS ?', [manager])?.n ?? 0);
    db.run('INSERT INTO org_links (person, manager, sort_order) VALUES (?, ?, ?) ON CONFLICT(person) DO UPDATE SET manager = excluded.manager, sort_order = excluded.sort_order, updated_at = ' + "strftime('%Y-%m-%dT%H:%M:%fZ','now')", [person, manager, order]);
  });
  log.info(`🌳 ${req.account?.person || 'Someone'}: ${person} ${manager ? `reports to ${manager}` : 'at the top of the tree'}`);
  res.json({ ok: true });
}));
// out of the tree; whoever reported to them now reports to their manager
router.delete('/org/:person', h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin changes the management tree');
  const l = db.get('SELECT * FROM org_links WHERE person = ?', [String(req.params.person || '').trim()]); if (!l) throw notFound('Person in the tree');
  db.tx(() => { db.run('UPDATE org_links SET manager = ? WHERE manager = ?', [l.manager, l.person]); db.run('DELETE FROM org_links WHERE id = ?', [l.id]); });
  log.info(`🌳 ${req.account?.person || 'Someone'}: ${l.person} taken out of the tree`);
  res.status(204).end();
}));

// 🏠 the panel home: this account's layout. { home: true when it's their Home, grids: { "<columns>": [panel or null, …] } }
// with each panel { id, type, w, h (its size in boxes), …its settings } at the box of its top-left corner. Kept as given, within limits: it's only this account's page
const PANEL_TYPES = ['tasks', 'focus', 'meetings', 'notes', 'reminders', 'projects', 'shortcut', 'link', 'text', 'inventory', 'notebook'];
function panelsClean(v) {
  const L = v && typeof v === 'object' ? v : {}; const out = { home: !!L.home, grids: {} };
  const str = (x, n) => (x === undefined || x === null ? undefined : String(x).slice(0, n));
  for (const [cols, cells] of Object.entries(L.grids || {}).slice(0, 8)) {
    if (!/^[1-8]$/.test(cols) || !Array.isArray(cells)) continue;
    out.grids[cols] = cells.slice(0, 120).map((c) => {
      if (!c || typeof c !== 'object' || !PANEL_TYPES.includes(c.type)) return null;
      const p = { id: str(c.id, 40) || Math.random().toString(36).slice(2, 10), type: c.type };
      for (const k of ['list', 'when', 'target', 'title', 'url', 'note', 'body', 'label']) if (c[k] !== undefined) p[k] = str(c[k], k === 'body' ? 4000 : 400);
      // a shortcut panel's places (up to 4; an older one has a single target)
      if (Array.isArray(c.targets)) p.targets = c.targets.slice(0, 4).map((t) => String(t).slice(0, 400)).filter(Boolean);
      // its size in boxes: columns across (up to 8) and rows down (up to 4)
      const w = Math.round(Number(c.w)); const hh = Math.round(Number(c.h)); if (w > 1) p.w = Math.min(8, w); if (hh > 1) p.h = Math.min(4, hh);
      return p;
    });
  }
  return out;
}
router.get('/me/panels', h((req, res) => {
  const row = db.get('SELECT layout FROM home_panels WHERE owner = ?', [nbOwner(req)]);
  res.json(panelsClean(parseJson(row?.layout) || {}));
}));
router.put('/me/panels', h((req, res) => {
  const L = panelsClean(req.body); const owner = nbOwner(req); const json = JSON.stringify(L);
  if (json.length > 200000) throw new HttpError(400, 'Too much on the page');
  db.run(`INSERT INTO home_panels (owner, layout, updated_at) VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`, [owner, json, nowIso()]);
  res.json(L);
}));

// 📅 Outlook, one way: a published calendar's ICS link per account, read now and every 15 minutes; its events shown
// in the Calendar and the meetings on Home, read-only (nothing goes back to Outlook)
const ical = require('./ical');
const OUTLOOK_BACK = 35; const OUTLOOK_AHEAD = 185; // days
// the link as pasted: webcal:// is https://, Outlook's HTML page link is its ICS link with another ending
function outlookUrl(v) {
  let u = String(v || '').trim().replace(/^webcals?:\/\//i, 'https://');
  if (!u) throw new HttpError(400, 'Paste the calendar\'s ICS link');
  let url; try { url = new URL(u); } catch { throw new HttpError(400, 'That isn\'t a web address'); }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new HttpError(400, 'The link should start with https://');
  if (/\.html?$/i.test(url.pathname)) url.pathname = url.pathname.replace(/\.html?$/i, '.ics');
  return url.toString();
}
// a link shown without giving it away: the site and the last few characters
const outlookHint = (u) => { try { const x = new URL(u); return `${x.host} …${x.pathname.slice(-10)}`; } catch { return 'a link'; } };
// fetching it as a calendar app does (some servers refuse a bare request), trying again after a server error or a
// dropped connection: 3 tries, a few seconds apart
const OUTLOOK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 SITHUB-Calendar/1.0';
async function outlookFetch(url) {
  const waits = String(process.env.OUTLOOK_RETRY_MS || '2000,5000').split(',').map(Number);
  for (let i = 0; ; i++) {
    let res = null; let err = null;
    try { res = await fetch(url, { headers: { Accept: 'text/calendar, text/plain, */*', 'User-Agent': OUTLOOK_UA, 'Accept-Language': 'en-GB,en;q=0.9', 'Cache-Control': 'no-cache' }, redirect: 'follow', signal: AbortSignal.timeout(30000) }); } catch (e) { err = e; }
    const again = (err && err.name !== 'TimeoutError') || (res && res.status >= 500);
    if (!again || i >= waits.length) { if (err) throw err; return res; }
    await new Promise((r) => setTimeout(r, waits[i]));
  }
}
// reading a link: the events from a month back to six months ahead, replacing those kept; how it went is kept too
async function outlookRead(owner) {
  const link = db.get('SELECT * FROM outlook_links WHERE owner = ?', [owner]); if (!link) return null;
  const now = new Date(); const from = new Date(now.getTime() - OUTLOOK_BACK * 86400000); const to = new Date(now.getTime() + OUTLOOK_AHEAD * 86400000);
  try {
    const res = await outlookFetch(link.url);
    if (!res.ok) throw new Error(res.status === 404 || res.status === 410 ? 'The calendar isn\'t published at this link any more (it may have been stopped in Outlook)'
      : res.status >= 500 ? `Outlook had a problem giving the calendar (error ${res.status}, tried 3 times). It's usually brief: try again in a few minutes. If it keeps failing, open the ICS link in a browser; if it fails there too, publish the calendar again in Outlook.`
        : res.status === 401 || res.status === 403 ? `Outlook refused the link (${res.status}): check it's the ICS link from Publish a calendar, and that publishing is still on`
          : `Outlook answered ${res.status}`);
    const body = await res.text(); if (body.length > 20e6) throw new Error('The calendar is too big to read');
    if (!/BEGIN:VCALENDAR/i.test(body)) throw new Error('That link doesn\'t give a calendar (use the ICS link, not the HTML one)');
    const evs = ical.events(body, { from, to }).slice(0, 5000);
    db.tx(() => {
      db.run('DELETE FROM outlook_events WHERE owner = ?', [owner]);
      for (const e of evs) db.run('INSERT INTO outlook_events (owner, uid, starts_at, ends_at, all_day, title, location, private) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [owner, String(e.uid || '').slice(0, 300), e.start, e.end, e.allDay ? 1 : 0, String(e.title || '').slice(0, 300), e.location ? String(e.location).slice(0, 300) : null, e.private ? 1 : 0]);
      db.run('UPDATE outlook_links SET last_sync = ?, last_ok = ?, last_error = NULL, events = ? WHERE owner = ?', [nowIso(), nowIso(), evs.length, owner]);
    });
  } catch (err) {
    const msg = err.name === 'TimeoutError' ? 'Outlook didn\'t answer in time' : /fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(`${err.message} ${err.cause?.code || ''}`) ? 'Couldn\'t reach Outlook from the SITHUB server' : err.message;
    db.run('UPDATE outlook_links SET last_sync = ?, last_error = ? WHERE owner = ?', [nowIso(), String(msg).slice(0, 300), owner]);
    log.warn('Outlook calendar not read', { owner, error: String(msg).slice(0, 200) });
  }
  return db.get('SELECT * FROM outlook_links WHERE owner = ?', [owner]);
}
// published as "Can view when I'm busy": Outlook sends no titles, each event is just Busy, Tentative, Free… (not one with
// a title of its own among them): said so, with how to publish it with the details
const OUTLOOK_FREEBUSY = ['busy', 'tentative', 'free', 'away', 'out of office', 'working elsewhere', 'elsewhere', 'oof'];
const outlookBusyOnly = (owner) => { const rows = db.all('SELECT title FROM outlook_events WHERE owner = ? AND private = 0 LIMIT 500', [owner]);
  return rows.length > 0 && rows.every((r) => OUTLOOK_FREEBUSY.includes(String(r.title).trim().toLowerCase())); };
const outlookState = (link) => (link ? { connected: true, hint: outlookHint(link.url), last_sync: link.last_sync, last_ok: link.last_ok, error: link.last_error, events: link.events, busy_only: outlookBusyOnly(link.owner) } : { connected: false });
// an account's Outlook events touching [from, to): those already in SITHUB as a meeting (same start, same title) left out
function outlookFor(owner, from, to) {
  const fromDay = from.slice(0, 10); const toDay = to.slice(0, 10);
  const rows = db.all(`SELECT id, uid, starts_at, ends_at, all_day, title, location, private FROM outlook_events WHERE owner = ?
    AND ((all_day = 0 AND ends_at > ? AND starts_at < ?) OR (all_day = 1 AND ends_at > ? AND starts_at <= ?)) ORDER BY starts_at`, [owner, from, to, fromDay, toDay]);
  if (!rows.length) return [];
  const ours = new Set(db.all('SELECT held_at, title FROM meetings WHERE held_at >= ? AND held_at < ?', [from, to]).map((m) => `${new Date(m.held_at).toISOString().slice(0, 16)}|${String(m.title).trim().toLowerCase()}`));
  // made into a SITHUB meeting: that event (its UID and start; or its UID alone when it's a one-off, so it stays hidden
  // when it's moved in Outlook) isn't shown any more
  const linked = db.all('SELECT outlook_uid AS uid, outlook_start AS start, outlook_end AS end FROM meetings WHERE outlook_start IS NOT NULL AND (created_by = ? OR ? = 0)', [owner, owner]);
  const linkKeys = new Set(linked.map((l) => `${l.uid || ''}|${l.start}`));
  // the slot it was made from: the same start and end, whatever the UID (busy-only feeds give new ones on each read)
  const minute = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16) : '');
  const slots = new Set(linked.filter((l) => l.end).map((l) => `${minute(l.start)}|${minute(l.end)}`));
  const starts = new Set(linked.filter((l) => !l.end).map((l) => minute(l.start))); // (linked before ends were kept: by its start)
  const linkUids = new Set(linked.map((l) => l.uid).filter(Boolean));
  const once = linkUids.size ? new Set(db.all("SELECT uid FROM outlook_events WHERE owner = ? AND uid IS NOT NULL AND uid <> '' GROUP BY uid HAVING COUNT(*) = 1", [owner]).map((r) => r.uid)) : new Set();
  // and a meeting of the person's own at exactly the same start and end (made before meetings were linked, or by hand;
  // a calendar published busy-only has no titles to go by): the same meeting
  const mins = (iso) => new Date(iso).toISOString().slice(0, 16);
  const same = new Set(db.all('SELECT held_at, duration_min FROM meetings WHERE all_day = 0 AND held_at >= ? AND held_at < ? AND (created_by = ? OR ? = 0)', [from, to, owner, owner])
    .map((m) => `${mins(m.held_at)}|${mins(new Date(new Date(m.held_at).getTime() + m.duration_min * 60000).toISOString())}`));
  const made = (e) => linkKeys.has(`${e.uid || ''}|${e.starts_at}`) || (!e.all_day && (slots.has(`${minute(e.starts_at)}|${minute(e.ends_at)}`) || starts.has(minute(e.starts_at)))) || (e.uid && linkUids.has(e.uid) && once.has(e.uid)) || (!e.all_day && same.has(`${mins(e.starts_at)}|${mins(e.ends_at)}`));
  return rows.filter((e) => !made(e) && (e.all_day || !ours.has(`${e.starts_at.slice(0, 16)}|${String(e.title).trim().toLowerCase()}`)))
    .map((e) => ({ id: `o${e.id}`, outlook: true, all_day: !!e.all_day, held_at: e.all_day ? e.starts_at : e.starts_at, ends_at: e.ends_at,
      duration_min: e.all_day ? 0 : Math.max(5, Math.round((new Date(e.ends_at) - new Date(e.starts_at)) / 60000)), title: e.title, location: e.location || '', private: !!e.private }));
}
router.get('/me/outlook', h((req, res) => res.json(outlookState(db.get('SELECT * FROM outlook_links WHERE owner = ?', [nbOwner(req)])))));
router.put('/me/outlook', h(async (req, res) => {
  const url = outlookUrl(req.body?.url); const owner = nbOwner(req);
  db.run(`INSERT INTO outlook_links (owner, url, updated_at) VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET url = excluded.url, updated_at = excluded.updated_at, last_error = NULL`, [owner, url, nowIso()]);
  res.json(outlookState(await outlookRead(owner)));
}));
router.post('/me/outlook/sync', h(async (req, res) => {
  const link = await outlookRead(nbOwner(req)); if (!link) throw new HttpError(404, 'No Outlook calendar linked');
  res.json(outlookState(link));
}));
router.delete('/me/outlook', h((req, res) => {
  const owner = nbOwner(req);
  db.tx(() => { db.run('DELETE FROM outlook_events WHERE owner = ?', [owner]); db.run('DELETE FROM outlook_links WHERE owner = ?', [owner]); });
  res.json({ connected: false });
}));
router.get('/me/outlook/events', h((req, res) => res.json(outlookFor(nbOwner(req), toIso(req.query.from, 'from'), toIso(req.query.to, 'to')))));
// every linked calendar read again every 15 minutes, one after another
let outlookBusy = false;
async function outlookReadAll() {
  if (outlookBusy) return; outlookBusy = true;
  try { for (const { owner } of db.all('SELECT owner FROM outlook_links ORDER BY last_sync')) await outlookRead(owner); } catch (err) { log.warn('Outlook calendars not read', { error: err.message }); } finally { outlookBusy = false; }
}
if (process.env.OUTLOOK_SYNC !== '0') { setTimeout(outlookReadAll, 60 * 1000).unref(); setInterval(outlookReadAll, 15 * 60 * 1000).unref(); }

// 👁 an admin's "All work": every task and project, while it's on (written to the activity log, for everyone to see)
router.put('/me/see-all', h((req, res) => {
  if (!req.account || req.account.role !== 'admin') throw new HttpError(403, 'Only an admin can see all work');
  const on = !!req.body?.on;
  db.run('UPDATE accounts SET see_all = ? WHERE id = ?', [on ? 1 : 0, req.account.id]);
  db.run("INSERT INTO audit_log (table_name, record_id, action, new_data, changed_by) VALUES ('accounts', ?, 'UPDATE', ?, ?)", [req.account.id, JSON.stringify({ see_all: on ? 1 : 0, what: on ? 'All work turned on: sees every task and project' : 'All work turned off' }), req.account.person]);
  log.info(`👁 ${req.account.person}: All work ${on ? 'on' : 'off'}`);
  res.json({ see_all: on });
}));

// 🌳 a report's tasks aren't among the tasks a manager sees at all (visibility.js); this stays as a safety net for the
// manager's own lists (the Tasks tab, Home, the due-task alerts)
const ownWork = (list) => { const v = db.visibleNow(); return v?.team?.size ? list.filter((t) => !v.team.has(t.id)) : list; };
router.get('/tasks', h((req, res) => {
  const where = ["(p.id IS NULL OR p.status <> 'archived')"];
  const params = [];
  if (req.query.project_id) { params.push(req.query.project_id); where.push('t.project_id = ?'); }
  if (req.query.standalone === '1') where.push('t.project_id IS NULL');
  if (req.query.top_level === '1') where.push('t.parent_id IS NULL');
  if (req.query.open === '1') where.push("t.status <> 'done'");
  const list = tasks(`WHERE ${where.join(' AND ')}
    ORDER BY t.priority DESC, t.due_at IS NULL, t.due_at, t.sort_order, t.id`, params);
  res.json(req.query.team === '1' ? list : ownWork(list)); // (?team=1: with the team's)
}));

// Keeps waiting_since in step with waiting_on, and start <= due.
function applyTaskRules(current, fields) {
  if ('waiting_on' in fields) {
    if (!fields.waiting_on) fields.waiting_since = null;
    else if (!current || current.waiting_on !== fields.waiting_on) fields.waiting_since = nowIso();
  }
  const start = 'start_date' in fields ? fields.start_date : current?.start_date;
  const due = 'due_at' in fields ? fields.due_at : current?.due_at;
  if (start && due && start > dateKey(new Date(due))) throw new HttpError(400, 'The start date is after the due date');
}

// When a repeating task is completed, create its next occurrence (with fresh copies
// of its subtasks). Only once per task, however often it's ticked and unticked.
function spawnNextOccurrence(taskId) {
  const t = db.get('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!t || t.status !== 'done' || !t.recurrence || t.next_task_id) return null;
  const { due, shiftDays } = nextOccurrence(t.due_at, t.recurrence);
  const next = insertRow('tasks', {
    project_id: t.project_id, parent_id: t.parent_id, phase_id: t.phase_id, title: t.title, description: t.description,
    priority: t.priority, due_at: toDueIso(due), start_date: t.start_date ? shiftKey(t.start_date, shiftDays) : null,
    recurrence: t.recurrence, is_baseline: t.is_baseline, sort_order: t.sort_order,
    progress: t.progress === null ? null : 0, // (tracking % done: the next one too, from 0)
  });
  for (const sub of db.all('SELECT * FROM tasks WHERE parent_id = ? ORDER BY sort_order, id', [t.id])) {
    insertRow('tasks', {
      project_id: t.project_id, parent_id: next.id, phase_id: t.phase_id, title: sub.title, description: sub.description,
      priority: sub.priority, is_baseline: t.is_baseline, sort_order: sub.sort_order,
    });
  }
  db.run('UPDATE tasks SET next_task_id = ? WHERE id = ?', [next.id, t.id]);
  return normTask(fresh('tasks', next));
}

const nextSortOrder = (projectId) =>
  db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM tasks WHERE project_id IS ?', [projectId ?? null]).n;

const subtreeIds = (id) => db.all(`WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL
  SELECT t.id FROM tasks t JOIN sub ON t.parent_id = sub.id) SELECT id FROM sub`, [id]).map((r) => r.id);

// Moves a task (with its subtasks, notes and reminders) into a project, or out to the
// standalone Tasks list (projectId null). Dependencies that would cross projects are dropped.
function moveTask(taskId, projectId) {
  const t = db.get('SELECT * FROM tasks WHERE id = ?', [taskId]);
  if (!t) throw notFound('Task');
  if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
  if ((t.project_id ?? null) === (projectId ?? null)) return;
  const ids = subtreeIds(t.id);
  const inList = ids.map(() => '?').join(', ');
  db.run(`DELETE FROM task_links WHERE (task_id IN (${inList})) <> (depends_on_id IN (${inList}))`, [...ids, ...ids]);
  if (projectId) db.run(`UPDATE task_links SET project_id = ? WHERE task_id IN (${inList})`, [projectId, ...ids]);
  else db.run(`DELETE FROM task_links WHERE task_id IN (${inList})`, ids);
  // Work moved into a project is new scope compared with its baseline.
  db.run(`UPDATE tasks SET project_id = ?, is_baseline = 0, phase_id = NULL WHERE id IN (${inList})`, [projectId ?? null, ...ids]);
  db.run('UPDATE tasks SET parent_id = NULL, sort_order = ? WHERE id = ?', [nextSortOrder(projectId), t.id]);
  db.run(`UPDATE notes SET project_id = ? WHERE task_id IN (${inList})`, [projectId ?? null, ...ids]);
  db.run(`UPDATE meetings SET project_id = ? WHERE task_id IN (${inList})`, [projectId ?? null, ...ids]);
  db.run(`UPDATE attachments SET project_id = ? WHERE task_id IN (${inList})
    OR meeting_id IN (SELECT id FROM meetings WHERE task_id IN (${inList}))`, [projectId ?? null, ...ids, ...ids]);
  db.run(`UPDATE reminders SET project_id = ? WHERE task_id IN (${inList})`, [projectId ?? null, ...ids]);
}

// Names for the Owner field: the project's team first, then anyone who has owned a task.
router.get('/tasks/owner-names', h((req, res) => {
  const team = req.query.project_id
    ? db.all('SELECT name FROM project_team WHERE project_id = ? ORDER BY sort_order, id', [req.query.project_id]).map((r) => r.name) : [];
  res.json(dedupeNames([...team, ...recentOwners()]));
}));

const dedupeNames = (names) => {
  const seen = new Set();
  return names.filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
};
// Individual names from recent tasks' owner lists, most recent first.
// People get a department from the list named "Departments". departmentsList() is that
// list (or undefined); departmentOf() maps lower-cased names to their department.
const departmentsList = () => db.get("SELECT * FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
function departmentOf() {
  const map = new Map();
  for (const r of db.all('SELECT name, department FROM name_list_items WHERE department IS NOT NULL ORDER BY active DESC, sort_order')) {
    if (!map.has(r.name.toLowerCase())) map.set(r.name.toLowerCase(), r.department);
  }
  return (name) => map.get(String(name || '').trim().toLowerCase()) || null;
}
const cleanDepartment = (v) => String(v ?? '').replace(/\s+/g, ' ').trim() || null;

const recentOwners = () => dedupeNames(db.all(`SELECT owner FROM tasks WHERE owner IS NOT NULL
  ORDER BY updated_at DESC LIMIT 400`).flatMap((r) => splitOwners(r.owner))).slice(0, 60);

// Everything the owner / attendee pickers offer, in groups: the project's team, each
// list from Settings → People & departments, then other names used before.
// Each group: { label, names, details: { name: 'role / department / email' } }.
router.get('/owner-options', h((req, res) => {
  const groups = [];
  const deptOf = departmentOf();
  const group = (label, people) => {
    const seen = new Set();
    const list = people.filter((x) => x.name && !seen.has(x.name.toLowerCase()) && seen.add(x.name.toLowerCase()));
    groups.push({ label, names: list.map((x) => x.name), details: Object.fromEntries(list.filter((x) => x.detail).map((x) => [x.name, x.detail])),
      departments: Object.fromEntries(list.map((x) => [x.name, deptOf(x.name)]).filter(([, d]) => d)) });
  };
  if (req.query.project_id) {
    const p = db.get('SELECT leader, sponsor FROM projects WHERE id = ?', [req.query.project_id]);
    const team = db.all('SELECT name, role, contact FROM project_team WHERE project_id = ? ORDER BY sort_order, id', [req.query.project_id]);
    group('Project team', [{ name: p?.leader, detail: 'Project leader' },
      ...team.map((m) => ({ name: m.name, detail: [m.role, m.contact].filter(Boolean).join(' · ') })), { name: p?.sponsor, detail: 'Management sponsor' }]);
  }
  const depts = departmentsList();
  for (const l of db.all('SELECT * FROM name_lists ORDER BY sort_order, name')) {
    group(l.name, db.all('SELECT name, detail FROM name_list_items WHERE list_id = ? AND active = 1 ORDER BY sort_order, name', [l.id]));
    // The Departments group also says who is in each one (active people only).
    if (depts && l.id === depts.id) {
      const g = groups[groups.length - 1];
      g.members = {};
      for (const d of g.names) {
        const people = db.all(`SELECT DISTINCT name FROM name_list_items WHERE active = 1 AND list_id <> ? AND department = ?
          ORDER BY name COLLATE NOCASE`, [l.id, d]).map((r) => r.name);
        if (people.length) g.members[d] = people;
      }
    }
  }
  const listed = new Set(groups.flatMap((g) => g.names.map((n) => n.toLowerCase())));
  group('Used before', recentOwners().filter((n) => !listed.has(n.toLowerCase())).map((name) => ({ name })));
  res.json(groups.filter((g) => g.names.length));
}));

// Everyone on a project team, with the projects they're on (for the Contacts page).
router.get('/contacts/teams', h((req, res) => {
  const rows = db.all(`SELECT m.name, m.role, m.contact, p.id AS project_id, p.name AS project_name, p.status
    FROM project_team m JOIN projects p ON p.id = m.project_id WHERE p.status <> 'archived'
    ORDER BY m.name COLLATE NOCASE, p.name COLLATE NOCASE`);
  const people = new Map();
  const deptOf = departmentOf();
  for (const r of rows) {
    const key = r.name.trim().toLowerCase();
    const person = people.get(key) || { name: r.name.trim(), department: deptOf(r.name), roles: [], contact: null, projects: [] };
    if (r.role && !person.roles.includes(r.role)) person.roles.push(r.role);
    person.contact = person.contact || r.contact;
    person.projects.push({ id: r.project_id, name: r.project_name, status: r.status });
    people.set(key, person);
  }
  res.json([...people.values()]);
}));

// ---- 💶 CAPEX planner --------------------------------------------------------------------------------
const capex = require('./capex');
const capexIr = require('./capexir');
const CAPEX_SELECT = 'SELECT c.*, p.name AS project_name FROM capex c LEFT JOIN projects p ON p.id = c.project_id';
function capexFields(body, current = null) {
  const f = pick(body, capex.FIELDS);
  if (f.status !== undefined && f.status !== null && !capex.STATUS[f.status]) throw new HttpError(400, 'Unknown status');
  if (f.priority !== undefined && f.priority !== null) { f.priority = Number(f.priority); if (!(f.priority >= 1 && f.priority <= 4)) throw new HttpError(400, 'Priority is 1–4'); }
  if (f.payback_months !== undefined && f.payback_months !== null) { const n = Number(f.payback_months); if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'Payback must be a number of months'); f.payback_months = n; }
  if (f.project_id !== undefined) f.project_id = f.project_id ? Number(f.project_id) : null;
  if (f.currency !== undefined && f.currency !== null) f.currency = String(f.currency).trim().slice(0, 5) || null;
  if (f.ir !== undefined) { try { f.ir = f.ir === null ? null : capexIr.irJson(f.ir); } catch (err) { throw new HttpError(400, err.message); } } // 📑 the IR pack's details
  for (const k of ['title', 'category', 'owner', 'justification']) if (f[k] !== undefined && f[k] !== null) f[k] = String(f[k]).trim() || null;
  // 📝 a draft needs only its title (it's filled in bit by bit); past draft, every required answer
  const after = { ...(current || {}), ...f }; const status = after.status || 'draft';
  if (!String(after.title ?? '').trim()) throw new HttpError(400, 'Needed: Title');
  if (!capex.DRAFTISH.includes(status)) { const missing = capex.missingOf(after); if (missing.length) throw new HttpError(400, `Before it's ${status === 'submitted' ? 'submitted' : (capex.STATUS[status] || status).toLowerCase()}, answer: ${missing.join(', ')}`); }
  return f;
}
// ✅ CAPEX approval (with accounts on): submitted, an investment goes to the requester's manager, then theirs, up to the
// top of the 🌳 management tree — each in turn, told by ✉. Each approves (on to the next; the last: Approved), sends it
// back (to draft, with a comment) or rejects it (with a comment). No one above the requester: an admin approves. The
// chain is fixed when it's submitted. Without accounts (one person's own copy) the status is set by hand, as before.
const VISJ = require('./visibility');
function capexChainOf(owner) {
  const up = new Map(db.all('SELECT person, manager FROM main.org_links').filter((l) => l.manager).map((l) => [VISJ.norm(l.person), l.manager.trim()]));
  const start = VISJ.namesIn(owner)[0] || ''; const out = []; const seen = new Set([start]);
  let m = up.get(start);
  while (m && !seen.has(VISJ.norm(m))) { seen.add(VISJ.norm(m)); out.push(m); m = up.get(VISJ.norm(m)); }
  return out;
}
const cxChainOn = () => accounts.enabled();
// at the top of their tree: no manager above them, but someone reports to them (not merely left out of the tree)
// (their name as the tree spells it, or '')
const cxTop = (owner) => { const me = VISJ.namesIn(owner)[0] || ''; if (!me || capexChainOf(owner).length) return ''; return (db.all('SELECT manager FROM main.org_links WHERE manager IS NOT NULL').find((l) => VISJ.norm(l.manager) === VISJ.norm(me))?.manager || '').trim(); };
// the chain an investment goes to: the managers above the requester; at the top of a tree, the requester themselves
// (approved as it's submitted when they submit it); outside the tree, an admin ('')
const cxChain = (owner) => { const c = capexChainOf(owner); return c.length ? c : [cxTop(owner)]; };
const cxIsRequester = (x, req) => !!req.account && (sameP(req.account.person, x.owner) || (x.created_by != null && x.created_by === req.account.id));
// may this account withdraw it: the requester, whoever raised it, or an admin
const cxCanWithdraw = (x, req) => !cxChainOn() || req.account?.role === 'admin' || cxIsRequester(x, req);
const cxHasAccount = (person) => !!db.get('SELECT 1 FROM main.accounts WHERE active = 1 AND lower(trim(person)) = lower(trim(?))', [person]);
// may this account decide this step? its approver; an admin for an approver with no account, or for '' (an admin's)
function cxCanAct(step, req) {
  if (!cxChainOn()) return true;
  const a = req.account; if (!a || !step) return false;
  if (step.approver && sameP(a.person, step.approver)) return true;
  return a.role === 'admin' && (!step.approver || !cxHasAccount(step.approver));
}
const cxWho = (approver) => approver || 'an admin';
// each investment's approval: this round's steps, whose turn it is (and whether it's mine), earlier rounds, and for a
// draft the chain it would go to
function cxApprovals(items, req) {
  if (!items.length) return items;
  const byId = new Map();
  for (const s of db.all(`SELECT * FROM capex_steps WHERE capex_id IN (${items.map(() => '?').join(',')}) ORDER BY round, step`, items.map((x) => x.id))) {
    if (!byId.has(s.capex_id)) byId.set(s.capex_id, []); byId.get(s.capex_id).push(s);
  }
  return items.map((x) => {
    const all = byId.get(x.id) || []; const round = all.length ? Math.max(...all.map((s) => s.round)) : 0;
    const steps = all.filter((s) => s.round === round); const current = steps.find((s) => s.decision === 'pending') || null;
    return { ...x, missing: capex.missingOf(x), approval: { on: cxChainOn(), round, steps, earlier: all.filter((s) => s.round < round), current, my_turn: !!current && x.status === 'submitted' && cxCanAct(current, req),
      can_withdraw: x.status === 'submitted' && cxCanWithdraw(x, req),
      chain: ['draft', 'rejected', 'on_hold'].includes(x.status) && x.owner ? cxChain(x.owner) : null, top: ['draft', 'rejected', 'on_hold'].includes(x.status) && !!x.owner && !!cxTop(x.owner) } };
  });
}
const cxTell = (to, title, body, id) => { if (!to) return; try { db.run('INSERT INTO messages (to_person, kind, title, body, from_person, topic, link) VALUES (?, ?, ?, ?, ?, ?, ?)', [to, 'message', title, body, 'SITHUB', `capex-${id}`, `#/capex/${id}`]); } catch (err) { log.warn('💶 CAPEX message', err.message); } };
const cxAdmins = () => db.all("SELECT person FROM main.accounts WHERE active = 1 AND role = 'admin'").map((a) => a.person);
const cxTellTurn = (x, step) => { for (const p of step.approver ? [step.approver] : cxAdmins()) cxTell(p, `💶 For your approval: ${x.ref} ${x.title}`, `${x.owner} asks for ${x.currency || getSettings().currency} ${Number(x.amount).toLocaleString('en-GB')} — ${x.category}. It's with you${step.step > 1 ? `, after ${step.step - 1} approval${step.step > 2 ? 's' : ''}` : ''}: approve it, send it back or reject it.`, x.id); };
function cxSubmit(x, req) {
  const names = cxChain(x.owner); const round = (db.get('SELECT max(round) AS r FROM capex_steps WHERE capex_id = ?', [x.id])?.r || 0) + 1;
  // the top of a tree submitting their own: no one above to ask, so it's approved as it's submitted
  if (cxTop(x.owner) && req.account && sameP(req.account.person, x.owner)) {
    const now = nowIso();
    db.tx(() => {
      db.run('INSERT INTO capex_steps (capex_id, round, step, approver, decision, decided_by, decided_at, comment) VALUES (?, ?, 1, ?, ?, ?, ?, ?)', [x.id, round, names[0], 'approved', req.account.person, now, 'At the top of the management tree: no one above to approve']);
      db.run("UPDATE capex SET status = 'approved', approved_on = ?, approved_by = ?, updated_at = ? WHERE id = ?", [now.slice(0, 10), names[0].slice(0, 300), now, x.id]);
    });
    log.info(`💶 ${x.ref} submitted and approved by ${req.account.person} (top of the management tree)`);
    return;
  }
  db.tx(() => {
    names.forEach((n, i) => db.run('INSERT INTO capex_steps (capex_id, round, step, approver, decision) VALUES (?, ?, ?, ?, ?)', [x.id, round, i + 1, n, i ? 'waiting' : 'pending']));
    db.run("UPDATE capex SET status = 'submitted', updated_at = ? WHERE id = ?", [nowIso(), x.id]);
  });
  cxTellTurn(x, { step: 1, approver: names[0] });
  log.info(`💶 ${x.ref} submitted by ${req.account?.person || 'someone'}: ${names.map(cxWho).join(' → ')}`);
}
const capexOneFor = (id, req) => cxApprovals([db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [id])].filter(Boolean), req)[0];
router.get('/capex', h((req, res) => res.json({ items: cxApprovals(db.all(`${CAPEX_SELECT} ORDER BY c.planned_date, c.id`), req), categories: capex.CATEGORIES, statuses: capex.STATUS, required: capex.REQUIRED,
  categories_used: db.all('SELECT DISTINCT category FROM capex WHERE category IS NOT NULL ORDER BY category').map((r) => r.category), chain_on: cxChainOn(), is_admin: req.account?.role === 'admin' })));
// submit for approval (a draft, or one rejected and reworked): its chain from today's tree
router.post('/capex/:id/submit', h((req, res) => {
  const x = db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [req.params.id]); if (!x) throw notFound('Investment');
  if (!['draft', 'rejected', 'on_hold'].includes(x.status)) throw new HttpError(400, `It's ${capex.STATUS[x.status].toLowerCase()} — only a draft (or one rejected or on hold) is submitted`);
  { const missing = capex.missingOf(x); if (missing.length) throw new HttpError(400, `Before it's submitted, answer: ${missing.join(', ')}`); }
  cxSubmit(x, req);
  res.json(capexOneFor(x.id, req));
}));
// the approver's decision: approve (on to the next, or Approved), return (back to draft) or reject — with a comment for both
router.post('/capex/:id/decide', h((req, res) => {
  const x = db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [req.params.id]); if (!x) throw notFound('Investment');
  const decision = { approve: 'approved', return: 'returned', reject: 'rejected' }[req.body?.decision]; if (!decision) throw new HttpError(400, 'Approve, return or reject');
  const comment = String(req.body?.comment || '').trim().slice(0, 2000) || null;
  if (decision !== 'approved' && !comment) throw new HttpError(400, decision === 'returned' ? 'Say what needs changing before it comes back' : 'Say why it\'s rejected');
  const round = db.get('SELECT max(round) AS r FROM capex_steps WHERE capex_id = ?', [x.id])?.r || 0;
  const cur = db.get("SELECT * FROM capex_steps WHERE capex_id = ? AND round = ? AND decision = 'pending'", [x.id, round]);
  if (x.status !== 'submitted' || !cur) throw new HttpError(400, 'It isn\'t waiting for an approval');
  if (!cxCanAct(cur, req)) throw new HttpError(403, `It's waiting for ${cxWho(cur.approver)} to decide`);
  const by = req.account?.person || 'Someone'; const now = nowIso();
  const next = decision === 'approved' ? db.get('SELECT * FROM capex_steps WHERE capex_id = ? AND round = ? AND step = ?', [x.id, round, cur.step + 1]) : null;
  db.tx(() => {
    db.run('UPDATE capex_steps SET decision = ?, decided_by = ?, decided_at = ?, comment = ? WHERE id = ?', [decision, by, now, comment, cur.id]);
    if (next) db.run("UPDATE capex_steps SET decision = 'pending' WHERE id = ?", [next.id]);
    else if (decision === 'approved') {
      const names = db.all("SELECT approver, decided_by FROM capex_steps WHERE capex_id = ? AND round = ? ORDER BY step", [x.id, round]).map((s) => s.approver || s.decided_by);
      db.run("UPDATE capex SET status = 'approved', approved_on = ?, approved_by = ?, updated_at = ? WHERE id = ?", [now.slice(0, 10), names.join(' → ').slice(0, 300), now, x.id]);
    } else {
      db.run("UPDATE capex SET status = ?, updated_at = ? WHERE id = ?", [decision === 'returned' ? 'draft' : 'rejected', now, x.id]);
      db.run("UPDATE capex_steps SET decision = 'withdrawn' WHERE capex_id = ? AND round = ? AND decision = 'waiting'", [x.id, round]);
    }
  });
  const told = new Set(); const tellReq = (title, body) => { for (const p of [x.owner, db.get('SELECT person FROM main.accounts WHERE id = ?', [x.created_by])?.person]) if (p && !told.has(VISJ.norm(p))) { told.add(VISJ.norm(p)); cxTell(p, title, body, x.id); } };
  if (next) cxTellTurn(x, next);
  else if (decision === 'approved') tellReq(`💶 Approved: ${x.ref} ${x.title}`, `${by} gave the last approval${comment ? `: “${comment}”` : ''}. It can be ordered.`);
  else if (decision === 'returned') tellReq(`💶 Sent back: ${x.ref} ${x.title}`, `${by} sent it back to you: “${comment}”. Change it and submit it again.`);
  else tellReq(`💶 Rejected: ${x.ref} ${x.title}`, `${by} rejected it: “${comment}”.`);
  log.info(`💶 ${x.ref} ${decision} by ${by}${cur.approver && !sameP(cur.approver, by) ? ` (for ${cur.approver})` : ''}${next ? ` → now with ${cxWho(next.approver)}` : ''}`);
  res.json(capexOneFor(x.id, req));
}));
// take it back before it's decided (back to draft)
router.post('/capex/:id/withdraw', h((req, res) => {
  const x = db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [req.params.id]); if (!x) throw notFound('Investment');
  if (x.status !== 'submitted') throw new HttpError(400, 'Only a submitted investment is withdrawn');
  if (!cxCanWithdraw(x, req)) throw new HttpError(403, 'Only the requester (or whoever raised it) or an admin can withdraw it');
  const round = db.get('SELECT max(round) AS r FROM capex_steps WHERE capex_id = ?', [x.id])?.r || 0;
  db.tx(() => { db.run("UPDATE capex_steps SET decision = 'withdrawn', decided_by = ?, decided_at = ? WHERE capex_id = ? AND round = ? AND decision IN ('pending', 'waiting')", [req.account?.person || null, nowIso(), x.id, round]); db.run("UPDATE capex SET status = 'draft', updated_at = ? WHERE id = ?", [nowIso(), x.id]); });
  res.json(capexOneFor(x.id, req));
}));
// with accounts on: an investment is submitted and approved through its chain, not by setting the status; an admin can
// still set any (to put right, or bring in one decided elsewhere)
function cxStatusGuard(f, cur, req) {
  if (!cxChainOn() || f.status === undefined || f.status === null || f.status === cur?.status || req.account?.role === 'admin') return;
  if (f.status === 'approved' || (cur && cur.status === 'submitted') || (cur && ['draft', 'rejected'].includes(cur.status) && f.status !== 'submitted' && !['draft', 'rejected', 'on_hold'].includes(f.status)))
    throw new HttpError(400, cur?.status === 'submitted' ? 'It\'s with its approvers: they approve, send back or reject it (or withdraw it)' : 'An investment is approved through its approvers: submit it for approval');
}
router.post('/capex', h((req, res) => {
  const f = capexFields(req.body);
  cxStatusGuard(f, null, req); const submit = cxChainOn() && f.status === 'submitted'; if (submit) f.status = 'draft';
  const row = db.tx(() => insertRow('capex', f)); // 🔢 its number given with it
  if (submit) cxSubmit(db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [row.id]), req);
  res.status(201).json(capexOneFor(row.id, req));
}));
router.patch('/capex/:id', h((req, res) => {
  const cur = db.get('SELECT * FROM capex WHERE id = ?', [req.params.id]); if (!cur) throw notFound('Investment');
  const f = capexFields(req.body, cur); cxStatusGuard(f, cur, req);
  const submit = cxChainOn() && f.status === 'submitted' && cur.status !== 'submitted'; if (submit) delete f.status;
  updateRow('capex', cur.id, f);
  if (submit) cxSubmit(db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [cur.id]), req);
  res.json(capexOneFor(cur.id, req));
}));
router.delete('/capex/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM capex WHERE id = ?', [req.params.id]); if (!changes) throw notFound('Investment');
  res.status(204).end();
}));
const capexStamp = () => new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// the items an export is of: all, or ?status=open|<status>, ?ids=1,2
const capexItems = (q) => db.all(`${CAPEX_SELECT} ORDER BY c.planned_date, c.id`).filter((x) => (!q.ids || String(q.ids).split(',').map(Number).includes(x.id))
  && (!q.status || (q.status === 'open' ? capex.OPEN.includes(x.status) : x.status === q.status)));
const sendFile = (res, buf, type, name) => { res.setHeader('Content-Type', type); res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`); res.send(buf); };
// ------------------------------------------------------------------ 📦 What's new: the updates released, and their email
router.get('/changelog', h((req, res) => { const cl = require('./changelog'); res.json({ version: cl.current(), releases: cl.releases() }); }));
router.get('/changelog/:version/email', h((req, res) => {
  const cl = require('./changelog'); const e = cl.email(req.params.version); if (!e) throw notFound('Update');
  res.json({ ...e, html: cl.emailHtml(req.params.version) });
}));

// ------------------------------------------------------------------ 🔧 Production › Maintenance: machine issues
const maint = require('./maintenance');
const MAINT_SELECT = 'SELECT m.*, p.name AS project_name FROM maint_issues m LEFT JOIN projects p ON p.id = m.project_id';
const maintOne = (id) => maint.shape(db.get(`${MAINT_SELECT} WHERE m.id = ?`, [id]));
const maintFields = (body, cur) => { try { return maint.fieldsOf(body || {}, cur); } catch (err) { if (err instanceof maint.FieldError) throw new HttpError(400, err.message); throw err; } };
// 🔔 a new owner is told, by ✉, unless they gave it to themselves
function maintTellOwner(x, req, before = null) {
  if (!x.owner || (before && sameP(before.owner || '', x.owner)) || (req.account && sameP(req.account.person, x.owner))) return;
  try { db.run('INSERT INTO messages (to_person, kind, title, body, from_person, topic, link) VALUES (?, ?, ?, ?, ?, ?, ?)', [x.owner, 'message', `Maintenance issue for you: ${x.ref}`,
    `${req.account?.person || 'Someone'} gave you ${x.ref}${x.machine ? ` on ${x.machine}` : ''}: ${String(x.description).split('\n')[0].slice(0, 200)}`, req.account?.person || 'SITHUB', `maint-${x.id}`, `#/maint/${x.id}`]); } catch (err) { log.warn('🔧 message', err.message); }
}
// ---- 🔧 Maintenance › Inventory: the spare parts, their stock and its changes, labels to print and scan --------------
// The lists offered as buttons when adding a part (Maintenance › Inventory › Config): machine groups, where parts come
// from, categories. Kept for everyone; anyone with Maintenance can change them.
const INV_LISTS_DEFAULT = { groups: ['MX', 'Otto'], sources: ['Entrust', 'Otto Künnecke'],
  categories: ['Belts & pulleys', 'Bearings & bushes', 'Sensors', 'Print heads & ribbons', 'Electrical', 'Pneumatics', 'Mechanical', 'Consumables', 'Other'] };
const invLists = () => { const v = parseJson(getSetting('maint_inv_lists')) || {}; const out = {}; for (const k of Object.keys(INV_LISTS_DEFAULT)) out[k] = Array.isArray(v[k]) ? v[k] : INV_LISTS_DEFAULT[k]; return out; };
const INV_REASONS = { added: 'Added', used: 'Used', received: 'Received', count: 'Stock count', other: 'Other' };
const invText = (v, max = 200) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max); return t || null; };
const invInt = (v, what) => { if (v === null || v === undefined || v === '') return null; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new HttpError(400, `${what}: a whole number, 0 or more`); return n; };
// low: some left, at or under the reorder level; none left is empty, not low as well
// 🖨 a 3D print's code, 10 characters that say what it is: 3DP-OKG001 — 3DP (a 3D print), OK (its machine group, two
// letters), G (its category: one letter, or two where one would be unclear, the number then two digits: 3DP-MXBP01),
// 001 (in turn for that group and category, never given twice, even after a part is deleted). No machine group: XX; no
// category: X. A part's code is given once: it stays if the part moves later.
// Each group's and category's letters are SITHUB's suggestion, kept once used, or as set in Inventory › Config.
const p3Words = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
const p3Key = (s) => p3Words(s).join(' ');
const p3Kept = (kind) => { const v = parseJson(getSetting(`print3d_${kind}`)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }; // groups, cats
// a machine group: its initials for a name of two words (OK Otto Künnecke); a one-word name that starts a company's name
// in "Where parts come from" takes that company's initials (Otto: OK, after Otto Künnecke); else its first two letters (MX)
function p3GroupSuggest(name) {
  const w = p3Words(name); if (!w.length) return 'XX';
  if (w.length > 1) return w[0][0] + w[1][0];
  const co = invLists().sources.map(p3Words).find((s) => s.length > 1 && s[0] === w[0]);
  return co ? co[0][0] + co[1][0] : (w[0] + 'X').slice(0, 2);
}
// a category: one letter (G Guides) when no other category starts with it; two when one would be unclear — its initials
// for a name of two words or more (BP Belts & pulleys, BB Bearings & bushes), else its first two letters (GU Guides)
function p3CatSuggest(name, kept) {
  const words = p3Words(name); const key = words.join(' ');
  const taken = new Set(Object.entries(kept).filter(([k]) => k !== key).map(([, v]) => v));
  const others = [...new Set([...invLists().categories, ...db.all('SELECT DISTINCT category FROM maint_parts WHERE category IS NOT NULL').map((r) => r.category)])]
    .map(p3Key).filter((c) => c && c !== key);
  const one = words[0][0];
  if (!taken.has(one) && !others.some((c) => c[0] === one)) return one;
  const tries = [words.length > 1 ? one + words[1][0] : '', words[0].slice(0, 2), ...[...words.join('').slice(1)].map((ch) => one + ch)].filter((x) => x.length === 2);
  return tries.find((x) => !taken.has(x)) || one + 'X';
}
// a group's or category's letters; keep: remember them (when a code is given), so they never change after
function p3Letters(kind, name, keep = true) {
  const key = p3Key(name); if (!key) return kind === 'groups' ? 'XX' : 'X';
  const kept = p3Kept(kind); if (kept[key]) return kept[key];
  const v = kind === 'groups' ? p3GroupSuggest(name) : p3CatSuggest(name, kept);
  if (keep) setSetting(`print3d_${kind}`, JSON.stringify({ ...kept, [key]: v }));
  return v;
}
function print3dCode(part) {
  const pre = `3DP-${p3Letters('groups', part.machine_group)}${p3Letters('cats', part.category)}`; const width = 10 - pre.length; // 001 after one letter, 01 after two
  const seq = parseJson(getSetting('print3d_seq')) || {}; const k = pre.slice(4);
  const used = db.all('SELECT print_file FROM maint_parts WHERE print_file LIKE ?', [`${pre}%`]).map((r) => r.print_file.slice(pre.length)).filter((x) => /^\d+$/.test(x)).map(Number);
  const n = Math.max(Number(seq[k]) || 0, ...used, 0) + 1;
  setSetting('print3d_seq', JSON.stringify({ ...(typeof seq === 'object' ? seq : {}), [k]: n }));
  return `${pre}${String(n).padStart(width, '0')}`;
}
// the name to save its print file under: the code and the part's name, without the characters a file name can't have
const print3dName = (p) => (p?.print_file ? `${p.print_file} ${String(p.name || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()}`.trim() : null);
const invOut = (p) => (p ? { ...p, print_name: print3dName(p), low: p.quantity > 0 && p.min_qty !== null && p.min_qty !== undefined && p.quantity <= p.min_qty } : null);
// the day a change happened, when it isn't today (a delivery booked in later): YYYY-MM-DD, not in the future
const invOn = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) throw new HttpError(400, 'The date: as YYYY-MM-DD');
  if (s > new Date(Date.now() + 14 * 3600e3).toISOString().slice(0, 10)) throw new HttpError(400, 'That date is still to come');
  if (s < '2000-01-01') throw new HttpError(400, 'That date is too far back');
  return s;
};
// a part by its id, or its number as read off a label (INV-0012, inv-12, 12: any case, any zeros)
function invFind(key) {
  const k = String(key ?? '').trim();
  const m = k.match(/^(?:INV-?)?0*(\d+)$/i);
  const p = m ? db.get('SELECT * FROM maint_parts WHERE id = ?', [Number(m[1])]) : db.get('SELECT * FROM maint_parts WHERE urn = ? COLLATE NOCASE', [k]);
  if (!p) throw new HttpError(404, `No part ${k} in the inventory`);
  return p;
}
// a stock change: how many in (+) or out (−), or the count found (set); never below 0
function invMove(p, { change, set, reason, machine, note, used_on, week_of }, req) {
  const q = Number(p.quantity) || 0;
  let d;
  if (set !== undefined && set !== null && set !== '') d = invInt(set, 'The count') - q;
  else { d = Number(change); if (!Number.isInteger(d) || d === 0 || Math.abs(d) > 1e6) throw new HttpError(400, 'How many in or out?'); }
  if (q + d < 0) throw new HttpError(400, `Only ${q} in stock`);
  const why = Object.keys(INV_REASONS).includes(reason) ? reason : set !== undefined && set !== null && set !== '' ? 'count' : d < 0 ? 'used' : 'received';
  db.tx(() => {
    db.run('UPDATE maint_parts SET quantity = ?, updated_at = ? WHERE id = ?', [q + d, nowIso(), p.id]);
    insertRow('maint_stock', { part_id: p.id, change: d, qty_after: q + d, reason: why, machine: invText(machine, 80), note: invText(note, 500), by_person: whoIs(req), used_on, week_of });
  });
}
const invPartFields = (b, creating) => {
  const f = {};
  for (const k of ['name', 'category', 'machine_group', 'source', 'supplier_ref', 'location', 'part_code', 'condition']) if (k in b || creating) f[k] = invText(b[k], k === 'name' ? 200 : 120);
  if ('notes' in b) f.notes = invText(b.notes, 2000);
  if ('min_qty' in b) f.min_qty = invInt(b.min_qty, 'Reorder at');
  if ('unit_cost' in b) f.unit_cost = invPrice(b.unit_cost, 'The unit price');
  if ('currency' in b) f.currency = invCur(b.currency);
  if ('criticality' in b) f.criticality = invCrit(b.criticality, 'Criticality');
  // 3D print verified: a tick, with what it's printed in and the print file's code
  if ('print_verified' in b) f.print_verified = [true, 1, '1', 'on', 'true'].includes(b.print_verified) ? 1 : 0;
  if ('print_material' in b) f.print_material = invText(b.print_material, 80);
  if (creating || 'name' in f) if (!f.name) throw new HttpError(400, 'The part needs a name');
  return f;
};
// a price: a number 0 or more (a currency sign, spaces and a decimal comma allowed: "€ 12,50"); empty: none
function invPrice(v, what) {
  if (v === null || v === undefined || v === '') return null;
  let n = v; if (typeof v !== 'number') { const s = String(v).replace(/[€$£\s]|\b(EUR|USD|GBP)\b/gi, '').replace(/^(\d+),(\d{1,4})$/, '$1.$2'); n = /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN; }
  if (!Number.isFinite(n) || n < 0 || n > 1e7) throw new HttpError(400, `${what}: a number, 0 or more`);
  return Math.round(n * 10000) / 10000;
}
// criticality: V, E or D (or the word: Vital, Essential, Desirable); empty: none
function invCrit(v, what) {
  const s = String(v ?? '').trim().toUpperCase(); if (!s) return null;
  const k = s[0]; if (!['V', 'E', 'D'].includes(k) || (s.length > 1 && !['VITAL', 'ESSENTIAL', 'DESIRABLE'].includes(s))) throw new HttpError(400, `${what}: V (vital), E (essential) or D (desirable)`);
  return k;
}
// 📊 ABC: every part's class from its use and price (src/invabc.js), with the settings
const invAbc = require('./invabc');
const invAbcCfg = () => invAbc.abcConfig(parseJson(getSetting('maint_abc')) || {});
function invAbcRun(parts = db.all('SELECT * FROM maint_parts ORDER BY lower(name), id')) {
  const used = db.all("SELECT part_id, -change AS n, coalesce(used_on, substr(created_at, 1, 10)) AS day FROM maint_stock WHERE reason = 'used' AND change < 0");
  const conv = invCostConv(); // (each part's price in SITHUB's currency: the ABC adds them up)
  const r = invAbc.classify(parts.map((p) => ({ ...p, unit_cost: conv(p) })), used, invAbcCfg()); r.conv = conv; return r;
}
const invWithAbc = (p, r) => { const x = r.items.get(p.id) || {}; const app = r.conv ? r.conv(p) : p.unit_cost;
  return { ...invOut(p), abc: x.abc, abc_basis: x.basis, abc_used: x.used, abc_value: x.value, abc_cum: x.cum, stock_value: x.stock_value, ...(p.currency && app !== p.unit_cost ? { cost_app: app } : {}) }; };
// a price's currency as kept: € $ £ for EUR USD GBP (however written), another as written; SITHUB's own (or none): null
function invCur(v) {
  const s = String(v ?? '').trim().slice(0, 8); if (!s) return null;
  const code = fxCodeOf(s); const sym = code ? FX_CODES[code][0] : s.toUpperCase();
  const ours = String(getSettings().currency || '').trim(); return sym === ours || (code && code === fxCodeOf(ours)) ? null : sym;
}
// → (part) => its price in SITHUB's currency: as it is in SITHUB's (or a currency it has no rate for), else converted at the
// rate in Settings › exchange rates, or for EUR, USD and GBP with none set, the starting rate
function invCostConv() {
  const fx = stockFx({}); const set = fxRates();
  return (p) => {
    if (p.unit_cost === null || p.unit_cost === undefined || !p.currency) return p.unit_cost;
    let rate = set[String(p.currency).trim()]; const code = fxCodeOf(p.currency);
    if (!(rate > 0) && code) rate = fx.rateOf(code)?.rate;
    return rate > 0 ? Math.round(p.unit_cost * rate * 10000) / 10000 : p.unit_cost;
  };
}
// everything, with the lists to offer and the categories counted (parts, how many on the shelves, how many low)
router.get('/maint/inv', h((req, res) => {
  const parts = db.all('SELECT * FROM maint_parts ORDER BY lower(name), id'); const abc = invAbcRun(parts);
  const items = parts.map((p) => invWithAbc(p, abc));
  const lists = invLists();
  const cats = new Map(lists.categories.map((c) => [c, { name: c, parts: 0, units: 0, low: 0, empty: 0 }]));
  for (const p of items) { const k = p.category || 'Not sorted'; if (!cats.has(k)) cats.set(k, { name: k, parts: 0, units: 0, low: 0, empty: 0 }); const c = cats.get(k); c.parts++; c.units += p.quantity; if (p.low) c.low++; if (!p.quantity) c.empty++; }
  const recent = db.all(`SELECT s.*, p.name, p.urn FROM maint_stock s JOIN maint_parts p ON p.id = s.part_id ORDER BY s.created_at DESC, s.id DESC LIMIT 12`);
  res.json({ items, lists, categories: [...cats.values()], recent, reasons: INV_REASONS, abc: abc.summary, crit: invAbc.CRIT,
    totals: { parts: items.length, units: items.reduce((t, p) => t + p.quantity, 0), low: items.filter((p) => p.low).length, empty: items.filter((p) => !p.quantity).length, no_price: items.filter((p) => p.unit_cost === null || p.unit_cost === undefined).length } });
}));
// 🖨 the letters each machine group and category gives a 3D print code: kept, or SITHUB's suggestion; set them here
const p3Names = (kind) => [...new Set([...(kind === 'groups' ? invLists().groups : invLists().categories),
  ...db.all(`SELECT DISTINCT ${kind === 'groups' ? 'machine_group' : 'category'} AS v FROM maint_parts WHERE ${kind === 'groups' ? 'machine_group' : 'category'} IS NOT NULL`).map((r) => r.v)])].filter((x) => p3Key(x));
const p3Table = () => { const one = (kind) => { const kept = p3Kept(kind); return p3Names(kind).map((name) => ({ name, letters: p3Letters(kind, name, false), kept: !!kept[p3Key(name)] })); };
  return { groups: one('groups'), categories: one('cats') }; };
router.get('/maint/inv/print3d', h((req, res) => res.json(p3Table())));
router.put('/maint/inv/print3d', h((req, res) => {
  const b = req.body || {};
  for (const [kind, field, re, what] of [['groups', 'groups', /^[A-Z0-9]{2}$/, 'two letters or digits'], ['cats', 'categories', /^[A-Z0-9]{1,2}$/, 'one or two letters or digits']]) {
    if (!b[field] || typeof b[field] !== 'object') continue;
    const kept = p3Kept(kind);
    for (const [name, v] of Object.entries(b[field])) {
      const key = p3Key(name); if (!key) continue; const s = String(v ?? '').trim().toUpperCase();
      if (!s) { delete kept[key]; continue; } // empty: back to SITHUB's suggestion
      if (!re.test(s)) throw new HttpError(400, `${name}: ${what}`);
      kept[key] = s;
    }
    const seen = new Map(); for (const [k, v] of Object.entries(kept)) { if (seen.has(v)) throw new HttpError(400, `${seen.get(v)} and ${k.toLowerCase()} can't both be ${v}`); seen.set(v, k.toLowerCase()); }
    setSetting(`print3d_${kind}`, JSON.stringify(kept));
  }
  res.json(p3Table());
}));
router.put('/maint/inv/lists', h((req, res) => {
  const cur = invLists(); const b = req.body || {};
  for (const k of Object.keys(INV_LISTS_DEFAULT)) if (Array.isArray(b[k])) cur[k] = [...new Set(b[k].map((x) => invText(x, 60)).filter(Boolean))].slice(0, 60);
  setSetting('maint_inv_lists', JSON.stringify(cur)); res.json(cur);
}));
// the labels to print again: every part changed in any way since its label was printed (stock in or out from anywhere, a
// shelf card entered, a count, any detail), and those never printed; or everything changed since a day
router.get('/maint/inv/labels', h((req, res) => {
  const since = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.since || '')) ? req.query.since : null;
  const rows = since ? db.all('SELECT * FROM maint_parts WHERE updated_at >= ? OR label_printed_at IS NULL ORDER BY location, lower(name)', [since])
    : db.all('SELECT * FROM maint_parts WHERE label_printed_at IS NULL OR updated_at > label_printed_at ORDER BY location, lower(name)');
  res.json({ items: rows.map(invOut), since });
}));
// 📊 the stock report: the parts whose stock changed between two days (a week to review, or any), one category or all;
// as figures, a one-page PDF or an Excel workbook (src/invreport.js)
const invRep = require('./invreport');
function invReport(q) {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
  let from = day(q.from); let to = day(q.to); if (!from || !to) throw new HttpError(400, 'Pick the first and last day');
  if (from > to) [from, to] = [to, from];
  const moves = db.all(`SELECT s.*, coalesce(s.used_on, substr(s.created_at, 1, 10)) AS day, p.urn, p.name FROM maint_stock s JOIN maint_parts p ON p.id = s.part_id`);
  return invRep.build(db.all('SELECT * FROM maint_parts ORDER BY lower(name), id'), moves, { from, to, cat: String(q.cat || '').trim().slice(0, 60) });
}
const invRepName = (r, ext) => `Maintenance stock ${r.from === r.to ? r.from : `${r.from} to ${r.to}`}${r.cat ? ` ${r.cat}` : ''}.${ext}`.replace(/[\\/:*?"<>|]/g, ' ');
router.get('/maint/inv/report', h((req, res) => res.json(invReport(req.query))));
router.get('/maint/inv/report.pdf', h(async (req, res) => { const r = invReport(req.query); sendFile(res, await invRep.onePager(r, { stamp: capexStamp() }), 'application/pdf', invRepName(r, 'pdf')); }));
router.get('/maint/inv/report.xlsx', h((req, res) => { const r = invReport(req.query); sendFile(res, invRep.workbook(r, { stamp: capexStamp() }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', invRepName(r, 'xlsx')); }));
// 📊 ABC settings: the cut-offs (A up to a% of the spend, B up to b%) and the months of use counted
router.put('/maint/inv/abc', h((req, res) => {
  const cfg = invAbc.abcConfig(req.body || {}); setSetting('maint_abc', JSON.stringify(cfg));
  const parts = db.all('SELECT * FROM maint_parts ORDER BY lower(name), id'); const r = invAbcRun(parts);
  res.json({ abc: r.summary, items: parts.map((p) => invWithAbc(p, r)) });
}));
// 💶 the price sheet: every part, keyed by its number, with its price and criticality now and two yellow columns to fill
// in (New price, New criticality); brought back with the import below. A hidden sheet marks it as SITHUB's own, so only
// this sheet is taken, and only its yellow columns are read: anything else changed in it is ignored.
const PRICE_SHEET = { marker: 'SITHUB maintenance price sheet', version: 1, head: ['Number', 'Part', 'Category', 'Machine group', 'From', 'Their part number', 'Kept', 'In stock', 'Current price', 'New price', 'Current criticality', 'New criticality'], first: 5 };
router.get('/maint/inv/prices.xlsx', h((req, res) => {
  const { sheet, buildBook, howSheet } = require('./xlsxbook');
  const missing = String(req.query.missing || '') === '1'; // only the parts with no price yet
  const parts = db.all(`SELECT * FROM maint_parts ${missing ? 'WHERE unit_cost IS NULL ' : ''}ORDER BY urn`); const at = nowIso();
  const sh = sheet('Prices'); const H = PRICE_SHEET.head; const R = PRICE_SHEET.first;
  [12, 34, 16, 14, 16, 18, 12, 9, 13, 13, 12, 13].forEach((w, i) => sh.width(i + 1, w));
  sh.set(1, 1, 'Spare part prices', 'title');
  sh.set(2, 1, `Exported from SITHUB ${at.slice(0, 16).replace('T', ' ')} · ${parts.length} part${parts.length === 1 ? '' : 's'}${missing ? ' with no price yet' : ''} · fill in the yellow columns only (New price, New criticality), then import this file in Maintenance › Inventory › ABC.`, 'note');
  H.forEach((h, i) => sh.set(R - 1, i + 1, h, 'header'));
  parts.forEach((p, i) => {
    const r = R + i;
    [p.urn, p.name, p.category, p.machine_group, p.source, p.supplier_ref, p.location].forEach((v, k) => sh.set(r, k + 1, v ?? '', 'text'));
    sh.set(r, 8, p.quantity, 'int'); if (p.currency && p.unit_cost !== null) sh.set(r, 9, `${p.currency} ${p.unit_cost.toFixed(2)}`, 'text'); else sh.set(r, 9, p.unit_cost ?? '', 'money'); sh.set(r, 10, null, 'inputMoney');
    sh.set(r, 11, p.criticality || '', 'text'); sh.set(r, 12, null, 'inputText');
  });
  const last = Math.max(R, R + parts.length - 1);
  sh.freeze = { row: R, col: 3 };
  sh.dv.push({ ref: `J${R}:J${last}`, min: 0, error: 'A price: a number, 0 or more. Leave it empty to keep the current price; type clear in it to remove the price.' });
  sh.dv.push({ ref: `L${R}:L${last}`, list: ['V', 'E', 'D', 'clear'], error: 'V (vital), E (essential), D (desirable), or clear to remove it; empty keeps it as it is.' });
  const how = howSheet('Spare part prices', 'Every spare part in SITHUB\'s maintenance inventory, with its price and criticality now. Fill in the new ones, then import the file back into SITHUB: its ABC analysis uses the prices.', [
    ['Prices', 'One row per part, by its number (INV-…). Only the two yellow columns are read back: New price and New criticality. Anything else changed in the sheet is ignored, and rows added by hand are refused.'],
    ['New price', 'The price of one unit, in the currency the current price is in (SITHUB\'s own where it shows none). Empty: the current price stays. A number (0 or more): the new price; with € $ £ (or EUR, USD, GBP) in it, in that currency. clear: the price is removed.'],
    ['New criticality', 'V vital (a machine stops without it), E essential, D desirable. Empty: it stays as it is; clear: removed.'],
    ['Importing', 'Maintenance › Inventory › ABC › Import price sheet. SITHUB shows every change first, and any row it can\'t read, before anything is saved.'],
  ], { inputs: false });
  const mark = sheet('SITHUB'); mark.hidden = true; mark.set(1, 1, PRICE_SHEET.marker); mark.set(2, 1, PRICE_SHEET.version); mark.set(3, 1, at);
  sendFile(res, buildBook([sh, how, mark]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `Spare part prices ${missing ? 'to fill in ' : ''}${at.slice(0, 10)}.xlsx`);
}));
// ⬆ the price sheet back: what it would change (and what it can't read); ?apply=1 saves it, only when it can read all of it
router.post('/maint/inv/prices/import', express.raw({ type: () => true, limit: '20mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the price sheet');
  let book; try { book = require('./xlsxread').readBook(req.body); } catch { throw new HttpError(400, 'That isn\'t an Excel workbook (.xlsx)'); }
  const notOurs = new HttpError(400, 'That isn\'t SITHUB\'s price sheet: export it from Maintenance › Inventory › ABC (Export price sheet), fill in the yellow columns and import that file');
  const cell = (x, r, c) => { const v = x.cells.get(`${String.fromCharCode(64 + c)}${r}`) ?? [...x.cells.values()].find((y) => y.row === r && y.col === c); return v ? v.v : null; };
  const mark = book.sheet('SITHUB'); const sh = book.sheet('Prices');
  if (!mark || !sh || String(cell(mark, 1, 1) || '') !== PRICE_SHEET.marker) throw notOurs;
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  if (PRICE_SHEET.head.some((h, i) => norm(cell(sh, PRICE_SHEET.first - 1, i + 1)) !== h.toLowerCase())) throw new HttpError(400, 'The price sheet\'s headings were changed: export a fresh one and fill that in');
  const exportedAt = String(cell(mark, 3, 1) || '') || null;
  const parts = db.all('SELECT * FROM maint_parts'); const byUrn = new Map(parts.map((p) => [String(p.urn).toUpperCase(), p]));
  const changes = []; const errors = []; const skipped = []; const seen = new Set(); let rows = 0; let unchanged = 0;
  const CLEAR = ['clear', 'none', '-'];
  for (let r = PRICE_SHEET.first; r <= sh.maxRow; r++) {
    const urn = String(cell(sh, r, 1) ?? '').trim(); const np = cell(sh, r, 10); const nc = cell(sh, r, 12);
    const blank = (v) => v === null || v === undefined || String(v).trim() === '';
    if (!urn) { if (!blank(np) || !blank(nc)) errors.push({ row: r, msg: 'A new price or criticality on a row with no part number' }); continue; }
    rows++;
    const p = byUrn.get(urn.toUpperCase());
    if (!p) { if (!blank(np) || !blank(nc)) skipped.push({ row: r, urn, msg: 'Not in SITHUB any more (deleted since the export?): left out' }); continue; }
    if (seen.has(p.id)) { errors.push({ row: r, urn, msg: 'This part is on the sheet twice' }); continue; }
    seen.add(p.id);
    const ch = { id: p.id, urn: p.urn, name: p.name };
    if (!blank(np)) {
      if (CLEAR.includes(norm(np))) { if (p.unit_cost !== null) ch.price = { from: p.unit_cost, to: null, cur_from: p.currency, cur: null }; }
      else { try { const v = invPrice(np, 'The new price'); const said = typeof np === 'string' ? String(np).match(/[€$£]|\b(EUR|USD|GBP)\b/i)?.[0] : null;
        const cur = said ? invCur(said) : p.currency; if (v !== p.unit_cost || cur !== p.currency) ch.price = { from: p.unit_cost, to: v, cur_from: p.currency, cur }; } catch (err) { errors.push({ row: r, urn, msg: `${err.message} (it says “${String(np).slice(0, 40)}”)` }); continue; } }
    }
    if (!blank(nc)) {
      if (CLEAR.includes(norm(nc))) { if (p.criticality) ch.crit = { from: p.criticality, to: null }; }
      else { try { const v = invCrit(nc, 'The new criticality'); if (v !== p.criticality) ch.crit = { from: p.criticality, to: v }; } catch (err) { errors.push({ row: r, urn, msg: `${err.message} (it says “${String(nc).slice(0, 40)}”)` }); continue; } }
    }
    if (ch.price || ch.crit) changes.push(ch); else unchanged++;
  }
  const out = { exported_at: exportedAt, rows, changes, errors, skipped, unchanged, missing: parts.filter((p) => !seen.has(p.id)).length };
  if (String(req.query.apply || '') !== '1') return res.json(out);
  if (errors.length) throw new HttpError(400, `${errors.length} row${errors.length === 1 ? '' : 's'} can't be read: put ${errors.length === 1 ? 'it' : 'them'} right in the sheet and import it again (nothing was saved)`);
  const at = nowIso();
  db.tx(() => { for (const c of changes) {
    if (c.price) db.run('UPDATE maint_parts SET unit_cost = ?, currency = ?, price_at = ? WHERE id = ?', [c.price.to, c.price.cur ?? null, at, c.id]);
    if (c.crit) db.run('UPDATE maint_parts SET criticality = ? WHERE id = ?', [c.crit.to, c.id]);
  } });
  log.info('Maintenance price sheet imported', { by: whoIs(req), prices: changes.filter((c) => c.price).length, criticality: changes.filter((c) => c.crit).length });
  res.json({ ...out, applied: changes.length });
}));
// ⬆ the stores system's stock list (Bin code, Part code, Part desc., Condition, Qty., Average price, Currency; other
// columns ignored): new parts added, parts already here found by their part code (or, with none, their name). What it
// would do first; ?apply=1 does it, only when every row can be read.
//   ?prices=fill (default: a price only where SITHUB has none) | overwrite (the list's price wherever it has one)
//   ?stock=new (default: only new parts take the list's quantity) | all (parts already here are counted to it too)
// A price of 0 is taken as no price yet. A part code on several rows (several bins): its quantities added up, its bins listed.
// 💱 a price is kept in the list's currency (its Currency column; none: SITHUB's). In EUR, USD or GBP it's also shown in
// SITHUB's currency, for reference and for the ABC: at the rate set in Settings (Settings › exchange rates: what one of it
// is in SITHUB's currency), else at a starting rate shown in the import window to check; the rates used are saved to
// Settings on import. Another currency is kept too, with a warning that it isn't converted.
const FX_CODES = { EUR: ['€', 'EUR'], USD: ['$', 'USD', 'US$'], GBP: ['£', 'GBP'] };
const FX_START_PER_EUR = { EUR: 1, GBP: 0.86, USD: 1.08 }; // a starting point only: check it in the window
const fxCodeOf = (v) => { const s = String(v || '').trim().toUpperCase(); if (!s) return null; for (const [c, list] of Object.entries(FX_CODES)) if (list.some((x) => x.toUpperCase() === s)) return c; return null; };
function stockFx(query) {
  const app = fxCodeOf(getSettings().currency); const set = fxRates();
  const rateOf = (code) => {
    if (!app) return null; if (code === app) return { rate: 1, source: 'same' };
    const q = Number(String(query[`rate_${code}`] || '').replace(',', '.')); if (q > 0 && q < 1e6) return { rate: q, source: 'given' };
    for (const k of FX_CODES[code]) if (set[k] > 0) return { rate: set[k], source: 'settings' };
    return { rate: Math.round((FX_START_PER_EUR[app] / FX_START_PER_EUR[code]) * 10000) / 10000, source: 'start' };
  };
  return { app, rateOf };
}
const STOCK_COLS = { code: ['part code', 'partcode', 'part no', 'part number', 'item code', 'article'], name: ['part desc', 'part description', 'description', 'part name'],
  bin: ['bin code', 'bin', 'bin location', 'location'], qty: ['qty', 'quantity', 'on hand', 'stock'], price: ['average price', 'avg price', 'unit price', 'price', 'unit cost'],
  currency: ['currency'], condition: ['condition'] };
function stockListRead(buf) {
  let book; try { book = require('./xlsxread').readBook(buf); } catch { throw new HttpError(400, 'That isn\'t an Excel workbook (.xlsx)'); }
  const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/[.:]/g, '').replace(/\s+/g, ' ');
  for (const info of book.sheets) {
    if (info.hidden) continue;
    const sh = book.sheet(info.name); if (!sh) continue;
    const byRow = new Map(); for (const c of sh.cells.values()) { if (!byRow.has(c.row)) byRow.set(c.row, []); byRow.get(c.row).push(c); }
    for (let r = 1; r <= Math.min(sh.maxRow, 20); r++) {
      const col = {}; for (const c of byRow.get(r) || []) for (const [k, names] of Object.entries(STOCK_COLS)) if (!col[k] && names.includes(norm(c.v))) col[k] = c.col;
      if (!col.name || !(col.code || col.qty)) continue;
      const rows = [];
      for (let rr = r + 1; rr <= sh.maxRow; rr++) {
        const cs = byRow.get(rr); if (!cs) continue; const at = (k) => (col[k] ? cs.find((c) => c.col === col[k])?.v ?? null : null);
        const vals = { code: at('code'), name: at('name'), bin: at('bin'), qty: at('qty'), price: at('price'), currency: at('currency'), condition: at('condition') };
        if (Object.values(vals).every((v) => v === null || String(v).trim() === '')) continue; // (an empty row, formatted or not)
        rows.push({ row: rr, ...vals });
      }
      return { sheet: info.name, head: r, cols: Object.keys(col), rows };
    }
  }
  throw new HttpError(400, 'Can\'t find the stock list\'s columns: it needs at least Part desc. and Part code (or Qty.) in its heading row');
}
router.post('/maint/inv/import', express.raw({ type: () => true, limit: '30mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the stock list');
  const L = stockListRead(req.body);
  const prices = req.query.prices === 'overwrite' ? 'overwrite' : 'fill'; const stock = req.query.stock === 'all' ? 'all' : 'new';
  const ourCur = getSettings().currency || 'EUR';
  const errors = []; const warnings = []; const curs = new Set(); const fx = stockFx(req.query); const fxSeen = new Map(); let fxRows = 0;
  const txt = (v, max = 120) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max); return t || null; };
  // the rows, one per part code (several bins added up)
  const byKey = new Map(); let multi = 0; let rounded = 0;
  for (const x of L.rows) {
    const name = txt(x.name, 200); const code = txt(typeof x.code === 'number' ? String(x.code) : x.code, 60);
    if (!name && !code) { errors.push({ row: x.row, msg: 'No part code or description' }); continue; }
    let qty = 0;
    if (x.qty !== null && String(x.qty).trim() !== '') { const n = Number(String(x.qty).replace(',', '.')); if (!Number.isFinite(n) || n < 0) { errors.push({ row: x.row, code, msg: `The quantity “${String(x.qty).slice(0, 20)}” isn't a number, 0 or more` }); continue; } qty = Math.round(n); if (qty !== n) rounded++; }
    let price = null;
    if (x.price !== null && String(x.price).trim() !== '') { try { price = invPrice(x.price, 'The average price'); } catch (err) { errors.push({ row: x.row, code, msg: `${err.message} (it says “${String(x.price).slice(0, 20)}”)` }); continue; } if (price === 0) price = null; } // 0: no price yet
    const cur = price !== null ? invCur(txt(x.currency, 10)) : null; let app = null; // (its currency, if not SITHUB's; app: the price in SITHUB's)
    if (cur) {
      const code = fxCodeOf(cur); const r = code ? fx.rateOf(code) : null;
      if (r && r.source !== 'same') { app = Math.round(price * r.rate * 10000) / 10000; fxRows++; if (!fxSeen.has(code)) fxSeen.set(code, { code, ...r, rows: 0 }); fxSeen.get(code).rows++; }
      else if (!r) curs.add(cur); // no rate: warned below
    }
    const k = code ? `c:${code.toLowerCase()}` : `n:${name.toLowerCase()}`; const was = byKey.get(k);
    if (was) { multi++; was.qty += qty; const bin = txt(x.bin, 60); if (bin && !was.bins.includes(bin)) was.bins.push(bin); if (was.price === null) { was.price = price; was.cur = cur; was.app = app; } was.rows.push(x.row); continue; }
    byKey.set(k, { code, name: name || code, bins: txt(x.bin, 60) ? [txt(x.bin, 60)] : [], qty, price, cur, app, condition: txt(x.condition, 60), rows: [x.row] });
  }
  if (multi) warnings.push(`${multi} row${multi === 1 ? '' : 's'} had a part code already on the list (more than one bin): their quantities are added up and the bins listed together.`);
  if (rounded) warnings.push(`${rounded} quantit${rounded === 1 ? 'y was' : 'ies were'} not whole numbers: rounded (SITHUB counts whole units).`);
  const other = [...curs];
  if (other.length) warnings.push(fx.app ? `Prices in ${other.join(', ')} are kept in it, but SITHUB converts EUR, USD and GBP only: the ABC counts them as if they were ${ourCur}. Check them.`
    : `Prices in ${other.join(', ')} are kept in it, but SITHUB's currency (${ourCur}) isn't one it converts to (EUR, USD, GBP): the ABC counts them as they are.`);
  if (fxRows) warnings.push(`${fxRows} price${fxRows === 1 ? ' is' : 's are'} in another currency: kept in it, and shown in ${ourCur} at the rate${fxSeen.size === 1 ? '' : 's'} below (for reference and the ABC). Check ${fxSeen.size === 1 ? 'it' : 'them'}.`);
  // each against SITHUB: by part code, else (no code) by name
  const parts = db.all('SELECT * FROM maint_parts'); const byCode = new Map(); const byName = new Map();
  for (const p of parts) { if (p.part_code) byCode.set(p.part_code.toLowerCase(), p); byName.set(String(p.name).toLowerCase(), p); }
  const fresh = []; const update = []; let unchanged = 0;
  for (const x of byKey.values()) {
    // by its code; else by its name, among parts that have no code yet (added by hand before the first import)
    const named = byName.get(x.name.toLowerCase());
    const p = (x.code && byCode.get(x.code.toLowerCase())) || (named && !named.part_code ? named : null);
    const bin = x.bins.join(', ') || null;
    if (!p) { fresh.push({ code: x.code, name: x.name, bin, qty: x.qty, price: x.price, cur: x.cur, app: x.app, condition: x.condition }); continue; }
    const ch = {};
    if (bin && !p.location) ch.location = [p.location, bin];
    if (x.condition && x.condition !== p.condition) ch.condition = [p.condition, x.condition];
    if (x.price !== null && (p.unit_cost === null || (prices === 'overwrite' && (x.price !== p.unit_cost || x.cur !== (p.currency || null))))) { ch.unit_cost = [p.unit_cost, x.price]; ch.currency = [p.currency || null, x.cur]; }
    if (stock === 'all' && x.qty !== p.quantity) ch.quantity = [p.quantity, x.qty];
    if (x.code && !p.part_code) ch.part_code = [null, x.code]; // (matched by name: it takes the list's code from now on)
    if (Object.keys(ch).length) update.push({ id: p.id, urn: p.urn, name: p.name, code: x.code, changes: ch }); else unchanged++;
  }
  const noPriceAfter = parts.filter((p) => p.unit_cost === null && !update.some((u) => u.id === p.id && u.changes.unit_cost)).length + fresh.filter((x) => x.price === null).length;
  const out = { sheet: L.sheet, columns: L.cols, rows: L.rows.length, parts: byKey.size, new: fresh, update, unchanged, errors, warnings, options: { prices, stock }, fx: [...fxSeen.values()],
    no_price_new: fresh.filter((x) => x.price === null).length, no_price_after: noPriceAfter, currency: ourCur };
  if (String(req.query.apply || '') !== '1') return res.json(out);
  if (errors.length) throw new HttpError(400, `${errors.length} row${errors.length === 1 ? '' : 's'} can't be read: put ${errors.length === 1 ? 'it' : 'them'} right in the list and import it again (nothing was saved)`);
  const at = nowIso(); const who = whoIs(req);
  if (fxSeen.size) { const cur = parseJson(getSetting('fx_rates')) || {}; for (const f of fxSeen.values()) { for (const k of FX_CODES[f.code]) delete cur[k]; cur[FX_CODES[f.code][0]] = f.rate; } setSetting('fx_rates', JSON.stringify(cur)); }
  const move = (id, d, after, reason) => db.run('INSERT INTO maint_stock (part_id, change, qty_after, reason, note, by_person) VALUES (?, ?, ?, ?, ?, ?)', [id, d, after, reason, 'From the stock list', who]);
  db.tx(() => {
    for (const x of fresh) {
      const p = insertRow('maint_parts', { name: x.name, part_code: x.code, location: x.bin, condition: x.condition, unit_cost: x.price, currency: x.cur, price_at: x.price !== null ? at : null, quantity: x.qty, created_by: req.account?.id ?? null });
      if (x.qty) move(p.id, x.qty, x.qty, 'added');
    }
    for (const u of update) {
      const c = u.changes; const set = {};
      if (c.location) set.location = c.location[1]; if (c.condition) set.condition = c.condition[1];
      if (c.unit_cost) { set.unit_cost = c.unit_cost[1]; set.currency = c.currency ? c.currency[1] : null; set.price_at = at; }
      if (u.code) set.part_code = u.code;
      if (c.quantity) { set.quantity = c.quantity[1]; move(u.id, c.quantity[1] - c.quantity[0], c.quantity[1], 'count'); }
      const label = c.location || c.quantity; // what's on the shelf card changed: it wants printing again
      if (Object.keys(set).length) db.run(`UPDATE maint_parts SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')}${label ? ', updated_at = ?' : ''} WHERE id = ?`, [...Object.values(set), ...(label ? [at] : []), u.id]);
    }
  });
  log.info('Maintenance stock list imported', { by: who, added: fresh.length, updated: update.length });
  res.json({ ...out, applied: { added: fresh.length, updated: update.length } });
}));
// labels printed: what they show is now up to date
router.post('/maint/inv/printed', h((req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger).slice(0, 2000);
  const at = nowIso(); db.tx(() => { for (const id of ids) db.run('UPDATE maint_parts SET label_printed_at = ? WHERE id = ?', [at, id]); });
  res.json({ printed: ids.length, at });
}));
// one part (by its id or its label's number) with its stock changes
router.get('/maint/inv/:key', h((req, res) => {
  const p = invFind(req.params.key);
  res.json({ ...invWithAbc(p, invAbcRun()), moves: db.all('SELECT * FROM maint_stock WHERE part_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [p.id]) });
}));
router.post('/maint/inv', h((req, res) => {
  const b = req.body || {}; const qty = invInt(b.quantity, 'Quantity') || 0;
  const p = insertRow('maint_parts', { ...invPartFields(b, true), quantity: 0 });
  if (qty) invMove(p, { change: qty, reason: 'added' }, req);
  const out = invFind(p.id); res.status(201).json(invOut(out));
}));
router.patch('/maint/inv/:id', h((req, res) => {
  const p = invFind(req.params.id); const f = invPartFields(req.body || {}, false);
  // only what actually differs: Save details pressed with nothing changed leaves the part (and its label) as it was
  for (const k of Object.keys(f)) if ((f[k] ?? null) === (p[k] ?? null)) delete f[k];
  // a price or criticality isn't on the label: changed alone, the label stays as printed (updated_at not touched)
  const quiet = {}; for (const k of ['unit_cost', 'criticality', 'currency', 'print_verified', 'print_material', 'print_file']) if (k in f) { quiet[k] = f[k]; delete f[k]; }
  // ticked: who and when; unticked: cleared (the material and file stay, for when it's verified again)
  if ('print_verified' in quiet) Object.assign(quiet, quiet.print_verified ? { print_verified_at: nowIso(), print_verified_by: whoIs(req) } : { print_verified_at: null, print_verified_by: null });
  if (quiet.print_verified && !p.print_file) quiet.print_file = print3dCode({ ...p, ...f }); // first ticked: its print code, from its group and category as saved now
  if ('unit_cost' in quiet || 'currency' in quiet) quiet.price_at = nowIso();
  if (Object.keys(quiet).length) db.run(`UPDATE maint_parts SET ${Object.keys(quiet).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(quiet), p.id]);
  if (Object.keys(f).length) updateRow('maint_parts', p.id, { ...f, updated_at: nowIso() });
  res.json(invWithAbc(invFind(p.id), invAbcRun()));
}));
router.post('/maint/inv/:id/stock', h((req, res) => {
  const p = invFind(req.params.id); const b = req.body || {};
  // taken out (not a count): which machine it was used on is needed
  const isSet = b.set !== undefined && b.set !== null && b.set !== '';
  if (!isSet && Number(b.change) < 0 && !invText(b.machine, 80)) throw new HttpError(400, 'Which machine was it used on?');
  invMove(p, { ...b, used_on: invOn(b.on) || undefined, week_of: undefined }, req);
  const n = invFind(p.id); res.json({ ...invOut(n), moves: db.all('SELECT * FROM maint_stock WHERE part_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [n.id]) });
}));
// a basket: the parts scanned while going round (each scan one more), taken out together. Each line has its own day,
// machine and note (the basket's own, if given, fill in what a line leaves out). All or none: nothing is taken if a
// line has no machine or a part hasn't enough in stock for all its lines.
// { lines: [{ id (or INV number), n, machine, on, note }], machine, on, note }
router.post('/maint/inv/basket', h((req, res) => {
  const b = req.body || {};
  const lines = Array.isArray(b.lines) ? b.lines : [];
  if (!lines.length) throw new HttpError(400, 'The basket is empty');
  if (lines.length > 300) throw new HttpError(400, 'Too many lines in one basket (300 at most)');
  const parts = new Map(); const moves = [];
  for (const l of lines) {
    const p = invFind(l?.id); const n = Number(l?.n);
    if (!Number.isInteger(n) || n < 1 || n > 1e5) throw new HttpError(400, `${p.urn} ${p.name}: how many? (a whole number, 1 or more)`);
    const machine = invText(l?.machine, 80) || invText(b.machine, 80);
    if (!machine) throw new HttpError(400, `${p.urn} ${p.name}: which machine was it used on?`);
    const on = l?.on ? invOn(l.on) : b.on ? invOn(b.on) : null;
    moves.push({ p, n, machine, on, note: invText(l?.note, 500) || invText(b.note, 500) });
    parts.set(p.id, { p, n: (parts.get(p.id)?.n || 0) + n });
  }
  const short = [...parts.values()].filter((w) => w.n > w.p.quantity);
  if (short.length) throw new HttpError(400, `Not enough in stock, nothing taken out: ${short.map((w) => `${w.p.urn} ${w.p.name} (${w.p.quantity} in stock, ${w.n} in the basket)`).join('; ')}`);
  const who = whoIs(req); const at = nowIso(); const left = new Map([...parts.values()].map((w) => [w.p.id, w.p.quantity]));
  db.tx(() => { for (const m of moves) {
    const q = left.get(m.p.id) - m.n; left.set(m.p.id, q);
    db.run('UPDATE maint_parts SET quantity = ?, updated_at = ? WHERE id = ?', [q, at, m.p.id]);
    insertRow('maint_stock', { part_id: m.p.id, change: -m.n, qty_after: q, reason: 'used', machine: m.machine, note: m.note, by_person: who, used_on: m.on });
  } });
  log.info('Maintenance basket taken out', { by: who, lines: moves.length, parts: parts.size, units: moves.reduce((t, m) => t + m.n, 0) });
  res.json({ lines: moves.length, machines: [...new Set(moves.map((m) => m.machine))], taken: [...parts.values()].map((w) => ({ id: w.p.id, urn: w.p.urn, name: w.p.name, n: w.n, left: left.get(w.p.id) })) });
}));
// a shelf card brought back: how many were taken out each day of its week (Monday first), one change per day
const ymd = (dt) => dt.toISOString().slice(0, 10);
router.post('/maint/inv/:id/week', h((req, res) => {
  const p = invFind(req.params.id); const b = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.week || ''))) throw new HttpError(400, 'Which week is the card for?');
  const mon = new Date(`${b.week}T00:00:00Z`); if (Number.isNaN(mon.getTime())) throw new HttpError(400, 'Which week is the card for?');
  mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7)); const week = ymd(mon); // its Monday
  // each day: how many (a number), or { n, machine, note } with its own machine and note
  const days = Array.isArray(b.days) ? b.days.slice(0, 7).map((v) => (v && typeof v === 'object' ? { n: invInt(v.n, 'Each day') || 0, machine: v.machine, note: v.note, own: true } : { n: invInt(v, 'Each day') || 0 })) : [];
  const total = days.reduce((t, x) => t + x.n, 0);
  const received = invInt(b.received, 'Put in') || 0; // put in at the same time (a delivery, restocking): today, not on the card
  if (!total && !received) throw new HttpError(400, 'Nothing taken out or put in');
  if (total && !b.again && db.get('SELECT 1 FROM maint_stock WHERE part_id = ? AND week_of = ? LIMIT 1', [p.id, week])) throw new HttpError(409, `A card for the week of ${week} is already entered for ${p.urn}`);
  if (total > p.quantity + received) throw new HttpError(400, `The card says ${total} taken out, but only ${p.quantity + received} in stock: count the shelf (Set count) first`);
  const receivedOn = invOn(b.received_on);
  if (received) invMove(p, { change: received, reason: 'received', note: invText(b.note, 400), used_on: receivedOn || undefined }, req);
  // the total was checked against the stock above, so each day's change goes through
  days.forEach((x, i) => {
    if (!x.n) return; const day = new Date(mon); day.setUTCDate(mon.getUTCDate() + i);
    invMove(invFind(p.id), { change: -x.n, reason: 'used', machine: x.own ? invText(x.machine, 80) : b.machine, note: ['Shelf card', x.own ? invText(x.note, 400) : invText(b.note, 400)].filter(Boolean).join(': '), used_on: ymd(day), week_of: week }, req);
  });
  const n = invFind(p.id); res.json({ ...invOut(n), week, total, received, moves: db.all('SELECT * FROM maint_stock WHERE part_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [n.id]) });
}));
router.delete('/maint/inv/:id', h((req, res) => {
  const p = invFind(req.params.id); db.run('DELETE FROM maint_parts WHERE id = ?', [p.id]); res.status(204).end();
}));

// the issues (open first, then by priority and target), the machines to pick from and the choices
router.get('/prod/maint', h((req, res) => {
  const items = db.all(`${MAINT_SELECT} ORDER BY CASE m.status WHEN 'closed' THEN 1 ELSE 0 END, m.priority DESC, coalesce(m.target_date, '9999'), m.id DESC`).map(maint.shape);
  const machines = [...new Set([...db.all('SELECT name FROM plan_machines WHERE active = 1 ORDER BY sort_order, name'), ...db.all('SELECT name FROM plan_otto_machines WHERE active = 1 ORDER BY sort_order, name'),
    ...db.all('SELECT DISTINCT machine AS name FROM maint_issues WHERE machine IS NOT NULL ORDER BY machine')].map((r) => String(r.name || '').trim()).filter(Boolean))];
  const areas = db.all('SELECT DISTINCT area FROM maint_issues WHERE area IS NOT NULL ORDER BY area').map((r) => r.area);
  const faultTypes = [...new Set([...maint.FAULT_TYPES, ...db.all('SELECT DISTINCT fault_type FROM maint_issues WHERE fault_type IS NOT NULL ORDER BY fault_type').map((r) => r.fault_type)])];
  res.json({ items, machines, areas, fault_types: faultTypes, statuses: maint.STATUS, stages: maint.STAGES, priorities: maint.PRIORITY, required: maint.REQUIRED, today: new Date().toISOString().slice(0, 10),
    form: maintFormMeta(), form_admin: orgCanEdit(req) });
}));
// the paper ticket form (src/maintform.js): an admin uploads the Excel workbook; it's kept here and never handed out,
// only its pages as drawn, to print (two pages: the form's two sides)
const MAINT_FORM = path.join(config.dataDir, 'maintenance', 'ticket-form.xlsx');
const maintForm = require('./maintform');
const maintFormMeta = () => { const m = parseJson(getSetting('maint_form')); return m && fs.existsSync(MAINT_FORM) ? m : null; };
router.get('/prod/maint/form/pages', h((req, res) => {
  const m = maintFormMeta(); if (!m) throw new HttpError(404, 'No ticket form has been uploaded yet');
  res.set('Cache-Control', 'no-store');
  const buf = fs.readFileSync(MAINT_FORM);
  res.json({ ...m, pages: maintForm.pages(buf, m.layout || null), ...(orgCanEdit(req) ? { sheets: maintForm.sheets(buf) } : {}) });
}));
// the admin's pages: which cells make each page ({ layout: [{ sheet, ref: 'A1:K45' }] }; empty: the sheets as they are)
router.put('/prod/maint/form/layout', h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin can change the ticket form');
  const m = maintFormMeta(); if (!m) throw new HttpError(404, 'No ticket form has been uploaded yet');
  let layout; let pages; try { layout = maintForm.cleanLayout(req.body?.layout); pages = maintForm.check(fs.readFileSync(MAINT_FORM), layout); } catch (err) { throw new HttpError(400, err.message); }
  const meta = { ...m, layout, pages: pages.length, sides: pages.map((p) => p.sheet) };
  setSetting('maint_form', JSON.stringify(meta)); res.json(meta);
}));
// where each printed sheet's number and QR code go: a cell on its first page ({ ref: 'J2' }); none: the top right corner
router.put('/prod/maint/form/stamp', h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin can change the ticket form');
  const m = maintFormMeta(); if (!m) throw new HttpError(404, 'No ticket form has been uploaded yet');
  const raw = String(req.body?.ref ?? '').replace(/\$/g, '').trim().toUpperCase();
  let stamp = null;
  if (raw) {
    const mm = raw.match(/^([A-Z]{1,3})(\d{1,5})$/); if (!mm) throw new HttpError(400, 'A cell, like J2');
    const first = maintForm.pages(fs.readFileSync(MAINT_FORM), m.layout || null)[0];
    const [r0, r1] = String(first?.ref || '').split(':');
    const colN = (s) => [...s].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0); const parse = (s) => { const q = String(s || '').match(/^([A-Z]+)(\d+)$/); return q ? [colN(q[1]), Number(q[2])] : null; };
    const a = parse(r0); const b = parse(r1); const c = [colN(mm[1]), Number(mm[2])];
    if (a && b && (c[0] < a[0] || c[0] > b[0] || c[1] < a[1] || c[1] > b[1])) throw new HttpError(400, `${raw} isn't on the first page (${first.ref})`);
    stamp = { ref: raw };
  }
  const meta = { ...m, stamp }; setSetting('maint_form', JSON.stringify(meta)); res.json(meta);
}));
router.post('/prod/maint/form', express.raw({ type: () => true, limit: '20mb' }), h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin can change the ticket form');
  if (!req.body?.length) throw new HttpError(400, 'Choose the form (an Excel workbook)');
  let pages; try { pages = maintForm.check(req.body); } catch (err) { throw new HttpError(400, err.message); }
  // (the pages set for the last one kept, when they still fit this one)
  let layout = maintFormMeta()?.layout || null; if (layout) { try { pages = maintForm.check(req.body, layout); } catch { layout = null; } }
  fs.mkdirSync(path.dirname(MAINT_FORM), { recursive: true }); fs.writeFileSync(MAINT_FORM, req.body);
  const name = String(req.query.name || 'Ticket form.xlsx').replace(/[\\/]/g, ' ').trim().slice(0, 120) || 'Ticket form.xlsx';
  const meta = { name, uploaded_at: nowIso(), by: whoIs(req), pages: pages.length, sides: pages.map((p) => p.sheet), layout, stamp: maintFormMeta()?.stamp || null };
  setSetting('maint_form', JSON.stringify(meta));
  log.info('Maintenance ticket form uploaded', { by: meta.by, pages: meta.pages });
  res.json(meta);
}));
router.delete('/prod/maint/form', h((req, res) => {
  if (!orgCanEdit(req)) throw new HttpError(403, 'Only an admin can change the ticket form');
  try { fs.rmSync(MAINT_FORM, { force: true }); } catch { /* gone already */ }
  setSetting('maint_form', ''); res.json({ ok: true });
}));
// 📄 the paper tickets (src/maintpaper.js): each printed sheet's number, a sheet looked up, its photos, and the import
const paper = require('./maintpaper');
const paperErr = (fn) => { try { return fn(); } catch (err) { if (err instanceof paper.PaperError) throw new HttpError(400, err.message); throw err; } };
const maintLists = () => ({
  machines: [...new Set([...db.all('SELECT name FROM plan_machines WHERE active = 1 ORDER BY sort_order, name'), ...db.all('SELECT name FROM plan_otto_machines WHERE active = 1 ORDER BY sort_order, name'),
    ...db.all('SELECT DISTINCT machine AS name FROM maint_issues WHERE machine IS NOT NULL ORDER BY machine')].map((r) => String(r.name || '').trim()).filter(Boolean))],
  fault_types: [...new Set([...maint.FAULT_TYPES, ...db.all('SELECT DISTINCT fault_type FROM maint_issues WHERE fault_type IS NOT NULL ORDER BY fault_type').map((r) => r.fault_type)])],
});
// 🎯 a ticket's machine, fault type and people as SITHUB writes them ("mx 1" is MX1, "j smith" is J. Smith when that's
// a contact), so the register and Ticket reports count them together
const maintPeople = () => [...new Set(db.all("SELECT DISTINCT name FROM name_list_items WHERE active = 1 AND list_id NOT IN (SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE)").map((r) => r.name))];
function maintCanon(f) {
  const L = maintLists(); const ppl = maintPeople();
  if (f.machine) f.machine = paper.canon(L.machines, f.machine).value;
  if (f.fault_type) f.fault_type = paper.canon(L.fault_types, f.fault_type).value;
  for (const k of ['reported_by', 'owner']) if (f[k]) { const m = ppl.find((n) => n.toLowerCase() === String(f[k]).trim().toLowerCase()); if (m) f[k] = m; }
  return f;
}
// open tickets that may be the same one: on that machine, reported in the 14 days around that day (?machine=&day=&not=)
function maintSimilar(machine, day, not = null) {
  if (!machine) return [];
  const d = day || new Date().toISOString().slice(0, 10); const shift = (n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  return db.all("SELECT id, ref, paper_no, description, reported_date, status FROM maint_issues WHERE lower(machine) = lower(?) AND status <> 'closed' AND reported_date BETWEEN ? AND ? AND id IS NOT ? ORDER BY reported_date DESC, id DESC LIMIT 5",
    [machine, shift(-14), shift(14), not]).map((x) => ({ ...x, description: String(x.description).split('\n')[0].slice(0, 120) }));
}
router.get('/prod/maint/similar', h((req, res) => res.json(maintSimilar(paper.canon(maintLists().machines, String(req.query.machine || '')).value, String(req.query.day || '').slice(0, 10) || null, req.query.not ? Number(req.query.not) : null))));
router.get('/prod/maint/people', h((req, res) => res.json(maintPeople().sort((a, b) => a.localeCompare(b)))));
// numbers for the sheets about to be printed ({ count }): one each, in turn
router.post('/prod/maint/sheets', h((req, res) => res.json({ codes: paperErr(() => paper.reserve(req.body?.count, whoIs(req))) })));
router.get('/prod/maint/sheets/:code', h((req, res) => res.json(paperErr(() => paper.lookup(req.params.code)))));
// the sheet's number given with a ticket (paper_no): checked, the sheet marked entered
const paperNo = (req, issueId = null) => ('paper_no' in (req.body || {}) ? { paper_no: paperErr(() => paper.linkCheck(req.body.paper_no, issueId)) } : {});
router.post('/prod/maint', h((req, res) => {
  const f = { ...maintCanon(maintFields(req.body)), ...paperNo(req) }; f.created_by = req.account?.id ?? null;
  const row = db.tx(() => { const r = insertRow('maint_issues', f); if (f.paper_no) paper.linked(f.paper_no, whoIs(req)); return r; }); // 🔢 its number given with it
  const x = maintOne(row.id); maintTellOwner(x, req);
  res.status(201).json(x);
}));
router.patch('/prod/maint/:id', h((req, res) => {
  const cur = db.get('SELECT * FROM maint_issues WHERE id = ?', [req.params.id]); if (!cur) throw notFound('Maintenance issue');
  const f = { ...maintCanon(maintFields(req.body, cur)), ...paperNo(req, cur.id) };
  db.tx(() => { updateRow('maint_issues', cur.id, f); if (f.paper_no) paper.linked(f.paper_no, whoIs(req)); });
  const x = maintOne(cur.id); maintTellOwner(x, req, cur);
  res.json(x);
}));
// 📷 a ticket's photos (of its paper sheet, or of the fault): added (the image as the body, ?name=), shown, removed
const MAINT_PHOTOS = path.join(config.dataDir, 'maintenance', 'photos');
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
router.get('/prod/maint/:id/photos', h((req, res) => res.json(db.all('SELECT id, name, mime, size, added_by, created_at FROM maint_photos WHERE issue_id = ? ORDER BY id', [req.params.id]))));
router.post('/prod/maint/:id/photos', express.raw({ type: () => true, limit: '15mb' }), h((req, res) => {
  const cur = db.get('SELECT id FROM maint_issues WHERE id = ?', [req.params.id]); if (!cur) throw notFound('Maintenance issue');
  if (!req.body?.length) throw new HttpError(400, 'Choose a photo');
  const mime = String(req.get('Content-Type') || '').split(';')[0].trim().toLowerCase(); const ext = PHOTO_TYPES[mime];
  if (!ext) throw new HttpError(400, 'A photo (JPEG, PNG, WebP, HEIC) or a PDF scan');
  if (db.get('SELECT COUNT(*) AS n FROM maint_photos WHERE issue_id = ?', [cur.id]).n >= 12) throw new HttpError(400, 'That\'s 12 photos on this ticket already');
  fs.mkdirSync(MAINT_PHOTOS, { recursive: true });
  const stored = `${cur.id}-${require('crypto').randomBytes(8).toString('hex')}.${ext}`; fs.writeFileSync(path.join(MAINT_PHOTOS, stored), req.body);
  const name = String(req.query.name || `Photo.${ext}`).replace(/[\\/]/g, ' ').trim().slice(0, 120);
  res.status(201).json(db.get('INSERT INTO maint_photos (issue_id, stored, name, mime, size, added_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING id, name, mime, size, added_by, created_at', [cur.id, stored, name, mime, req.body.length, whoIs(req)]));
}));
router.get('/prod/maint/:id/photos/:pid', h((req, res) => {
  const ph = db.get('SELECT * FROM maint_photos WHERE id = ? AND issue_id = ?', [req.params.pid, req.params.id]); if (!ph) throw notFound('Photo');
  const file = path.join(MAINT_PHOTOS, path.basename(ph.stored)); if (!fs.existsSync(file)) throw notFound('Photo');
  res.setHeader('Content-Type', ph.mime || 'application/octet-stream'); res.setHeader('Cache-Control', 'private, max-age=86400'); res.sendFile(file);
}));
router.delete('/prod/maint/:id/photos/:pid', h((req, res) => {
  const ph = db.get('SELECT * FROM maint_photos WHERE id = ? AND issue_id = ?', [req.params.pid, req.params.id]); if (!ph) throw notFound('Photo');
  db.run('DELETE FROM maint_photos WHERE id = ?', [ph.id]); try { fs.rmSync(path.join(MAINT_PHOTOS, path.basename(ph.stored)), { force: true }); } catch { /* gone */ }
  res.status(204).end();
}));
// ⬆ the import file: the template (Excel), the rules for whoever reads the sheets, and the file itself — what it would do
// first; ?apply=1 does it (only when every row can be read, less the rows left out: ?skip=3,7)
router.get('/prod/maint/import/template.xlsx', h((req, res) => sendFile(res, paper.template(maintLists()), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Paper tickets import.xlsx')));
router.get('/prod/maint/import/rules.md', h((req, res) => sendFile(res, Buffer.from(paper.rules(maintLists()), 'utf8'), 'text/markdown; charset=utf-8', 'Paper tickets - rules for reading the sheets.md')));
router.post('/prod/maint/import', express.raw({ type: () => true, limit: '20mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the import file');
  const rows = paperErr(() => paper.readFile(req.body, String(req.query.name || '')));
  if (!rows.length) throw new HttpError(400, 'There are no tickets in that file');
  if (rows.length > 500) throw new HttpError(400, `That's ${rows.length} rows: 500 at a time`);
  const skip = new Set(String(req.query.skip || '').split(',').map(Number).filter(Boolean));
  const out = paper.preview(rows, { ...maintLists(), people: maintPeople(), similar: maintSimilar });
  const count = (a) => out.filter((x) => x.action === a && !skip.has(x.row)).length;
  const summary = { rows: out, new: count('new'), update: count('update'), same: count('same'), errors: count('error'), skipped: skip.size };
  if (String(req.query.apply || '') !== '1') return res.json(summary);
  if (summary.errors) throw new HttpError(400, `${summary.errors} row${summary.errors === 1 ? '' : 's'} can't be brought in: put ${summary.errors === 1 ? 'it' : 'them'} right in the file, or leave ${summary.errors === 1 ? 'it' : 'them'} out (nothing was saved)`);
  const who = whoIs(req); const made = []; const changed = [];
  db.tx(() => { for (const x of out) {
    if (skip.has(x.row) || !['new', 'update'].includes(x.action)) continue;
    if (x.action === 'new') {
      const f = { ...maintCanon(maintFields({ ...x.fields })), ...(x.sheet ? { paper_no: x.sheet } : {}), created_by: req.account?.id ?? null };
      const r = insertRow('maint_issues', f); if (x.sheet) paper.linked(x.sheet, who); made.push(r.id);
    } else {
      const cur = db.get('SELECT * FROM maint_issues WHERE id = ?', [x.issue.id]);
      const body = Object.fromEntries(Object.entries(x.changes).filter(([k]) => k !== 'paper_no').map(([k, v]) => [k, v[1]]));
      const f = { ...(Object.keys(body).length ? maintCanon(maintFields(body, cur)) : {}), ...(x.changes.paper_no ? { paper_no: x.sheet } : {}) };
      if (Object.keys(f).length) updateRow('maint_issues', cur.id, f); if (x.sheet) paper.linked(x.sheet, who); changed.push(cur.id);
    }
  } });
  for (const id of made) { const x = maintOne(id); maintTellOwner(x, req); }
  log.info('Paper tickets imported', { by: who, new: made.length, updated: changed.length });
  res.json({ ...summary, applied: { new: made.length, updated: changed.length, refs: [...made, ...changed].map((id) => maintOne(id).ref) } });
}));
// deleted by whoever raised it or an admin (the activity log keeps a record)
router.delete('/prod/maint/:id', h((req, res) => {
  const cur = db.get('SELECT * FROM maint_issues WHERE id = ?', [req.params.id]); if (!cur) throw notFound('Maintenance issue');
  if (req.account && req.account.role !== 'admin' && cur.created_by !== req.account.id) throw new HttpError(403, 'Only whoever raised it, or an admin, can delete it: close it instead');
  db.run('DELETE FROM maint_issues WHERE id = ?', [cur.id]); res.status(204).end();
}));
// the register as shown: ?status=open|closed|all, ?machine=, ?q=
function maintList(q) {
  let items = db.all(`${MAINT_SELECT} ORDER BY CASE m.status WHEN 'closed' THEN 1 ELSE 0 END, m.priority DESC, coalesce(m.target_date, '9999'), m.id DESC`);
  const st = q.status || 'all';
  if (st === 'open') items = items.filter((x) => x.status !== 'closed'); else if (st === 'closed') items = items.filter((x) => x.status === 'closed');
  if (q.machine) items = items.filter((x) => String(x.machine || '').toLowerCase() === String(q.machine).toLowerCase());
  if (q.q) { const t = String(q.q).toLowerCase(); items = items.filter((x) => [x.ref, x.paper_no, x.description, x.machine, x.area, x.owner, x.impact, x.root_cause, x.next_action].some((v) => String(v || '').toLowerCase().includes(t))); }
  return items;
}
router.get('/prod/maint/export.xlsx', h((req, res) => sendFile(res, maint.workbook(maintList(req.query), { stamp: capexStamp() }),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `Maintenance issues ${new Date().toISOString().slice(0, 10)}.xlsx`)));
router.get('/prod/maint/list.pdf', h(async (req, res) => {
  const items = maintList(req.query); const st = req.query.status || 'all';
  const sub = `${items.length} ${st === 'open' ? 'open ' : st === 'closed' ? 'closed ' : ''}issue${items.length === 1 ? '' : 's'}${req.query.machine ? ` · ${req.query.machine}` : ''}${req.query.q ? ` · “${req.query.q}”` : ''}`;
  sendFile(res, await maint.listPdf(items, { stamp: capexStamp(), sub }), 'application/pdf', `Maintenance issues ${new Date().toISOString().slice(0, 10)}.pdf`);
}));

// 📊 Ticket reports (src/maintreport.js): ?months=3|6|12|24|0 (all), ?machine=; as figures or an Excel workbook; one machine's history
const maintRep = require('./maintreport');
const maintUsed = () => { const conv = invCostConv(); return db.all(`SELECT s.machine, -s.change AS n, coalesce(s.used_on, substr(s.created_at, 1, 10)) AS day, p.urn, p.name, p.unit_cost, p.currency
  FROM maint_stock s JOIN maint_parts p ON p.id = s.part_id WHERE s.reason = 'used' AND s.change < 0 AND s.machine IS NOT NULL`).map((u) => ({ ...u, unit_cost: conv(u) })); };
const maintReport = (q) => maintRep.report(db.all('SELECT * FROM maint_issues'), maintUsed(), { months: q.months === undefined ? 12 : Number(q.months) || 0, machine: String(q.machine || '').trim().slice(0, 80) });
router.get('/prod/maint/report', h((req, res) => res.json(maintReport(req.query))));
router.get('/prod/maint/report.xlsx', h((req, res) => { const r = maintReport(req.query);
  sendFile(res, maintRep.workbook(r, { stamp: capexStamp() }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `Maintenance ticket report ${r.period.from} to ${r.period.to}${r.period.machine ? ` ${r.period.machine}` : ''}.xlsx`.replace(/[\\/:*?"<>|]/g, ' ')); }));
router.get('/prod/maint/history', h((req, res) => {
  const m = String(req.query.machine || '').trim(); if (!m) throw new HttpError(400, 'Which machine?');
  res.json(maintRep.history(db.all('SELECT * FROM maint_issues'), maintUsed(), m));
}));

router.get('/capex/export.xlsx', h((req, res) => sendFile(res, capex.workbook(capexItems(req.query), { currency: getSettings().currency, stamp: capexStamp() }),
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `CAPEX ${new Date().toISOString().slice(0, 10)}.xlsx`)));
router.get('/capex/overview.pdf', h(async (req, res) => sendFile(res, await capex.overview(capexItems(req.query), { currency: getSettings().currency, stamp: capexStamp() }), 'application/pdf', `CAPEX plan ${new Date().toISOString().slice(0, 10)}.pdf`)));
router.get('/capex/:id/onepager.pdf', h(async (req, res) => {
  const x = db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [req.params.id]); if (!x) throw notFound('Investment');
  sendFile(res, await capex.onePager(x, { currency: getSettings().currency, stamp: capexStamp() }), 'application/pdf', `${x.ref} ${x.title}.pdf`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120));
}));

// ---- 📑 The IR pack: the financial model and IR deck templates, filled in from an investment -----------
// The templates are company documents, so they aren't part of SITHUB: they're read from where they're saved
// (💶 CAPEX ⋯ › IR templates; changing that needs the setup right, as any setting does).
async function irTemplate(kind) {
  const p = cleanPath(getSettings()[kind === 'deck' ? 'capex_ir_deck' : 'capex_ir_model']);
  if (!p) return { path: '', error: `Set where the ${kind === 'deck' ? 'IR deck' : 'financial model'} template is saved (CAPEX ⋯ › IR templates)` };
  try { await netfile.prefetch(p); return { path: p, buf: netfile.readFileSync(p) }; } catch (err) { return { path: p, error: `Can't open ${p}: ${err.code === 'ENOENT' ? 'no such file' : err.message}` }; }
}
// what the templates offer (business units, the checklist) and where they are
router.get('/capex/ir/meta', h(async (req, res) => {
  const [m, d] = await Promise.all([irTemplate('model'), irTemplate('deck')]);
  const model = { path: m.path, error: m.error || null, bus: [] }; const deck = { path: d.path, error: d.error || null, checklist: [] };
  if (m.buf) { try { model.bus = capexIr.modelMeta(m.buf).bus; } catch (err) { model.error = err.message; } }
  if (d.buf) { try { deck.checklist = capexIr.checklistOf(d.buf); if (!deck.checklist.length) deck.error = 'No checklist found in the deck (a slide titled "… checklist" with a # and Questions table)'; } catch (err) { deck.error = `The deck can't be read: ${err.message}`; } }
  res.json({ model, deck, natures: capexIr.NATURES, justifs: capexIr.JUSTIFS, kinds: capexIr.ITEM_KINDS, lines: Object.fromEntries(Object.entries(capexIr.SAVING_LINES).map(([k, [l]]) => [k, l])),
    milestones: capexIr.MILESTONES, answers: capexIr.ANSWERS, bu: getSettings().capex_ir_bu || '', site: getSettings().capex_ir_site || '', name: getSettings().capex_ir_name || capexIr.DEFAULT_NAME });
}));
const capexOne = (id) => { const x = db.get(`${CAPEX_SELECT} WHERE c.id = ?`, [id]); if (!x) throw notFound('Investment'); return x; };
const irName = (x, what, ext) => capexIr.fileName(x, what, ext, getSettings().capex_ir_name); // the site's naming scheme (IR templates)
// how complete the IR pack is, its figures as the model works them out, and the checklist's automatic answers
router.get('/capex/:id/ir', h(async (req, res) => {
  const x = capexOne(req.params.id);
  const out = { ...capexIr.readiness(x), results: null, model_error: null, quote: quoteOf(x.id) };
  const f = capexIr.figures(x);
  out.auto = capexIr.autoAnswers(f);
  const m = await irTemplate('model');
  if (m.buf) { try { const r = capexIr.fillModel(m.buf, x, { figures: f }); out.results = r.results; } catch (err) { out.model_error = err.message; } } else out.model_error = m.error;
  res.json(out);
}));
// 💶 the figures as they'd be with what's typed in so far (not saved): payback, NPV, ROI and IRR, for the step by step
router.post('/capex/ir/preview', h(async (req, res) => {
  const b = req.body || {}; const base = b.id ? capexOne(Number(b.id)) : {};
  const keep = ['title', 'amount', 'planned_date', 'currency', 'annual_saving', 'supplier', 'category', 'ref'];
  const x = { ...base, ...Object.fromEntries(keep.filter((k) => b.capex && k in b.capex).map((k) => [k, b.capex[k]])), ir: JSON.stringify(b.ir || {}) };
  const m = await irTemplate('model');
  if (!m.buf) return res.json({ results: null, model_error: m.error });
  try { const r = capexIr.fillModel(m.buf, x, { figures: capexIr.figures(x) }); const R = r.results || {}; res.json({ results: { payback_years: R.payback_years ?? null, npv: R.npv ?? null, roi: R.roi ?? null, irr: R.irr ?? null } }); }
  catch (err) { res.json({ results: null, model_error: err.message }); }
}));
// 📑 the chosen supplier's quote as a picture, for the supplier selection slide (a PDF is made a picture in the browser)
const QUOTE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpeg' };
const quoteOf = (id, withData = false) => db.get(`SELECT id, file_name, mime, size, created_at${withData ? ', data' : ''} FROM capex_files WHERE capex_id = ? AND kind = 'quote'`, [id]) || null;
router.post('/capex/:id/ir/quote', express.raw({ type: () => true, limit: '15mb' }), h((req, res) => {
  const x = capexOne(req.params.id);
  const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const mime = buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : null;
  if (!mime) throw new HttpError(400, 'A quote is a picture (PNG or JPEG) — a PDF is turned into one in the browser');
  const name = decodeURIComponent(String(req.get('X-File-Name') || `quote.${QUOTE_TYPES[mime]}`)).replace(/[\\/]/g, ' ').slice(0, 200);
  db.run(`INSERT INTO capex_files (capex_id, kind, file_name, mime, size, data) VALUES (?, 'quote', ?, ?, ?, ?)
          ON CONFLICT(capex_id, kind) DO UPDATE SET file_name = excluded.file_name, mime = excluded.mime, size = excluded.size, data = excluded.data, created_at = ${"strftime('%Y-%m-%dT%H:%M:%fZ','now')"}`, [x.id, name, mime, buf.length, buf]);
  res.status(201).json(quoteOf(x.id));
}));
router.get('/capex/:id/ir/quote', h((req, res) => {
  const x = capexOne(req.params.id); const q = quoteOf(x.id, true); if (!q) throw notFound('Quote');
  res.setHeader('Content-Type', q.mime); res.setHeader('Cache-Control', 'no-store'); res.send(Buffer.from(q.data));
}));
router.delete('/capex/:id/ir/quote', h((req, res) => { const x = capexOne(req.params.id); db.run("DELETE FROM capex_files WHERE capex_id = ? AND kind = 'quote'", [x.id]); res.status(204).end(); }));
router.get('/capex/:id/ir/model.xlsx', h(async (req, res) => {
  const x = capexOne(req.params.id); const m = await irTemplate('model'); if (!m.buf) throw new HttpError(400, m.error);
  let r; try { r = capexIr.fillModel(m.buf, x); } catch (err) { throw new HttpError(400, `The financial model couldn't be filled in: ${err.message}`); }
  sendFile(res, r.buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', irName(x, 'Financial model', 'xlsx'));
}));
router.get('/capex/:id/ir/deck.pptx', h(async (req, res) => {
  const x = capexOne(req.params.id); const [m, d] = await Promise.all([irTemplate('model'), irTemplate('deck')]); if (!d.buf) throw new HttpError(400, d.error);
  const f = capexIr.figures(x);
  let model = null; if (m.buf) { try { model = capexIr.fillModel(m.buf, x, { figures: f }); } catch { model = null; } }
  const q = quoteOf(x.id, true);
  let r; try { r = capexIr.fillDeck(d.buf, x, { figures: f, model, quote: q ? { buf: Buffer.from(q.data), mime: q.mime } : null }); } catch (err) { throw new HttpError(400, `The IR deck couldn't be filled in: ${err.message}`); }
  sendFile(res, r.buf, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', irName(x, 'IR deck', 'pptx'));
}));

// ---- 📣 SIM: the day's KPIs for the briefing (sim.js), and the internal reports typed in at it ------------
const simKpis = require('./sim');
// the reports SIM is fed from: read again when they've changed (on opening, and with its ⟳ button)
const SIM_SOURCES = ['shipped', 'perso', 'remakes', 'consumption', 'otd', 'salesforce', 'ehs'];
const simData = (day) => {
  const names = new Map(); try { for (const c of db.all('SELECT trigram, name FROM cpm_customers')) if (c.trigram && c.name) names.set(String(c.trigram).toUpperCase(), c.name); } catch { /* none */ }
  return simKpis.sim(day, { settings: getSettings(), names });
};
router.get('/sim', h(async (req, res) => {
  if (req.query.read !== '0') await refreshSource('shipped', SIM_SOURCES.slice(1));
  res.json(simData(req.query.day));
}));
// 🖼 the SIM as a picture: on demand (a day, or the last working day), and on a schedule into a folder (simauto.js)
const simAuto = require('./simauto');
simAuto.useDeps({ simData, refresh: () => refreshSource('shipped', SIM_SOURCES.slice(1)), log });
simAuto.start();
router.get('/sim/picture.png', h((req, res) => {
  const { png, day } = simAuto.picture(req.query.day || null);
  res.set('Content-Type', 'image/png');
  if (req.query.download) res.set('Content-Disposition', `attachment; filename="SIM ${day}.png"`);
  res.send(png);
}));
router.get('/sim/auto', h((req, res) => res.json(simAuto.overview())));
router.put('/sim/auto', h((req, res) => { siteErr(() => simAuto.save(req.body || {})); res.json(simAuto.overview()); }));
router.post('/sim/auto/run', h(async (req, res) => { const r = await simAuto.run(); res.status(r.ok ? 200 : 502).json({ ...simAuto.overview(), error: r.ok ? undefined : r.error }); }));
// 🎯 the targets SIM colours against, set from SIM too (they're Operations' site KPI targets: the setup right).
// { quality: CPMS, scrap: a share (0.004), otd: a share (0.98) }; null clears one
router.put('/sim/targets', h((req, res) => {
  const map = { quality: 'cpms', scrap: 'wastage', otd: 'otd' }; const kpis = {};
  for (const [k, key] of Object.entries(map)) if (req.body && k in req.body) kpis[key] = { target: req.body[k] === null ? '' : req.body[k] };
  siteErr(() => siteKpis.setConfig({ kpis })); res.json({ ok: true });
}));
router.post('/sim/read', h(async (req, res) => {
  const set = getSettings();
  const results = await bg.run('kpi', { paths: kpiPaths(set), workbook: set.kpi_workbook_path || null, splitWeekends: splitWeekends(), only: SIM_SOURCES, force: !!req.body?.force });
  log.info('SIM: reports read', (Array.isArray(results) ? results : []).map((r) => `${r.source}: ${r.status}${r.rows !== undefined ? ` (${r.rows})` : ''}`).join(', '));
  res.json(Array.isArray(results) ? results.filter((r) => SIM_SOURCES.includes(r.source)) : []);
}));
router.post('/sim/reports', h((req, res) => {
  const day = String(req.body?.day || ''); const text = String(req.body?.text || '').trim().slice(0, 1000);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'Which day is it about?');
  if (!text) throw new HttpError(400, 'Say what the internal report is');
  res.status(201).json(insertRow('sim_reports', { day, text, area: String(req.body?.area || '').trim().slice(0, 120) || null, created_by: whoIs(req) || null }));
}));
router.delete('/sim/reports/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM sim_reports WHERE id = ?', [req.params.id]); if (!changes) throw notFound('Report');
  res.status(204).end();
}));

// ---- 👥 People: each person's open work, their next action and colour --------------------------------

// everyone who has open work or a part in a live project, plus the People contacts list
router.get('/people/overview', h((req, res) => {
  const now = nowIso(); const week = new Date(Date.now() + 7 * 86400000).toISOString();
  const open = tasks("WHERE t.status <> 'done' AND (p.id IS NULL OR p.status IN ('active', 'on_hold')) ORDER BY t.due_at IS NULL, t.due_at, t.priority DESC");
  // 🌳 a manager: the open tasks of the people reporting straight to them — only here, and only as a summary (what it
  // is, its project, status, priority and dates): not opened, and nothing hanging off it (notes, files, history)
  const reportsTasks = db.visibleNow()?.team;
  if (reportsTasks?.size) {
    const ids = [...reportsTasks]; const marks = ids.map(() => '?').join(',');
    for (const t of db.all(`SELECT t.id, t.title, t.status, t.priority, t.due_at, t.start_date, t.owner, t.waiting_on, t.waiting_since, t.recurrence, t.progress, t.project_id, t.parent_id, t.created_at, p.name AS project_name
        FROM main.tasks t LEFT JOIN main.projects p ON p.id = t.project_id
        WHERE t.id IN (${marks}) AND t.status <> 'done' AND (p.id IS NULL OR p.status IN ('active', 'on_hold'))`, ids)) {
      open.push({ ...normTask({ ...t, subtask_count: 0, subtask_done: 0, note_count: 0, attachment_count: 0 }), team_view: true });
    }
    open.sort((a, b) => (!a.due_at - !b.due_at) || String(a.due_at || '').localeCompare(String(b.due_at || '')) || b.priority - a.priority);
  }
  const projs = db.all(`SELECT p.id, p.name, p.status, p.priority, p.due_at, p.leader, p.sponsor, p.next_action,
      (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'done' AND t.due_at < ?) AS overdue_count,
      (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'done') AS open_count
    FROM projects p WHERE p.status IN ('active', 'on_hold') ORDER BY p.due_at IS NULL, p.due_at`, [now]);
  const team = db.all("SELECT m.project_id, m.name, m.role FROM project_team m JOIN projects p ON p.id = m.project_id WHERE p.status IN ('active', 'on_hold')");
  const focus = new Map(db.all('SELECT * FROM people_focus').map((f) => [f.name.toLowerCase(), f]));
  const people = new Map(); const add = (n) => { const name = String(n || '').trim(); if (!name) return null; const k = name.toLowerCase(); return people.get(k) || people.set(k, { name, tasks: [], projects: [] }).get(k); };
  for (const t of open) for (const o of splitOwners(t.owner)) add(o).tasks.push(t);
  for (const p of projs) {
    const role = (n, r) => { for (const o of splitOwners(n)) { const x = add(o); if (!x.projects.some((y) => y.id === p.id && y.role === r)) x.projects.push({ ...p, role: r }); } };
    role(p.leader, 'Leader'); role(p.sponsor, 'Sponsor');
    for (const m of team.filter((x) => x.project_id === p.id)) if (!splitOwners(p.leader).concat(splitOwners(p.sponsor)).some((o) => o.toLowerCase() === m.name.trim().toLowerCase())) role(m.name, m.role || 'Team');
  }
  for (const i of db.all("SELECT i.name FROM name_list_items i JOIN name_lists l ON l.id = i.list_id WHERE lower(l.name) = 'people' AND i.active = 1")) add(i.name);
  for (const f of focus.values()) if (f.next_action) add(f.name);
  const openByProj = new Map(); for (const t of open) if (t.project_id) (openByProj.get(t.project_id) || openByProj.set(t.project_id, []).get(t.project_id)).push(t);
  for (const p of projs) p.next_auto = autoNext(openByProj.get(p.id) || []);
  for (const x of people.values()) for (const pr of x.projects) pr.next_auto = projs.find((p) => p.id === pr.id)?.next_auto || null;
  const cx = capexItems_(); const deptOf = departmentOf();
  const out = [...people.values()].map((x) => { const f = focus.get(x.name.toLowerCase()) || {};
    return { ...x, department: deptOf(x.name), colour: f.colour || null, next_action: f.next_action || null, next_action_at: f.next_action ? f.updated_at : null,
      next_auto: autoNext([...x.tasks, ...cx.filter((c) => ownsTask(c.owner, x.name))]),
      counts: { open: x.tasks.length, overdue: x.tasks.filter((t) => t.due_at && t.due_at < now).length, week: x.tasks.filter((t) => t.due_at && t.due_at >= now && t.due_at < week).length,
        blocked: x.tasks.filter((t) => t.status === 'blocked').length, waiting: x.tasks.filter((t) => t.waiting_on).length, projects: new Set(x.projects.map((p) => p.id)).size } }; })
    .sort((a, b) => b.counts.overdue - a.counts.overdue || b.counts.open - a.counts.open || a.name.localeCompare(b.name));
  res.json(out);
}));
// the colours set by hand (the rest are picked from the name in the browser)
router.get('/people/colours', h((req, res) => res.json(db.all('SELECT name, colour FROM people_focus WHERE colour IS NOT NULL'))));
// a person's next action and/or colour: { name, next_action?, colour? }
router.put('/people/focus', h((req, res) => {
  const name = String(req.body?.name || '').trim(); if (!name) throw new HttpError(400, 'Whose? A name is needed');
  const f = {};
  if (req.body.next_action !== undefined) f.next_action = String(req.body.next_action || '').trim().slice(0, 300) || null;
  if (req.body.colour !== undefined) { const c = String(req.body.colour || '').trim(); if (c && !/^#[0-9a-fA-F]{6}$/.test(c)) throw new HttpError(400, 'A colour is #RRGGBB'); f.colour = c || null; }
  const row = db.get('SELECT * FROM people_focus WHERE name = ?', [name]);
  res.json(row ? fresh('people_focus', updateRow('people_focus', row.id, f)) : fresh('people_focus', insertRow('people_focus', { name, ...f })));
}));

// ---- Settings → People & departments ------------------------------------------------

router.get('/name-lists', h((req, res) => {
  const lists = db.all('SELECT * FROM name_lists ORDER BY sort_order, name');
  // How many open tasks name each entry as an owner (so it's clear what a rename/removal touches).
  const owners = db.all("SELECT owner FROM tasks WHERE owner IS NOT NULL AND status <> 'done'").map((r) => r.owner);
  const depts = departmentsList();
  const all = db.all('SELECT * FROM name_list_items ORDER BY sort_order, name');
  res.json(lists.map((l) => ({ ...l, fixed: isFixedList(l), departments: !!depts && l.id === depts.id, items: all.filter((i) => i.list_id === l.id).map((i) => {
    const item = { ...i, active: !!i.active, open_tasks: owners.filter((o) => ownsTask(o, i.name)).length };
    if (depts && l.id === depts.id) {
      // A department's open tasks: ones it owns itself, plus ones owned by anyone in it.
      const members = dedupeNames(all.filter((m) => m.list_id !== l.id && m.department && m.department.toLowerCase() === i.name.toLowerCase()).map((m) => m.name));
      item.members = members;
      item.dept_open_tasks = owners.filter((o) => ownsTask(o, i.name) || members.some((m) => ownsTask(o, m))).length;
    }
    return item;
  }) })));
}));

router.post('/name-lists', h((req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) throw new HttpError(400, 'List name is required');
  if (db.get('SELECT 1 FROM name_lists WHERE name = ?', [name])) throw new HttpError(400, `There's already a list called "${name}"`);
  const sort = db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM name_lists').n;
  res.status(201).json(insertRow('name_lists', { name, sort_order: sort }));
}));

// The two built-in lists, People and Departments, keep their names (people's departments
// come from the Departments list), so they can't be renamed or deleted. Lists you add can.
const FIXED_LISTS = ['people', 'departments'];
const isFixedList = (l) => !!l && FIXED_LISTS.includes(String(l.name).toLowerCase());
const lockedList = (id) => {
  const l = db.get('SELECT * FROM name_lists WHERE id = ?', [id]);
  if (isFixedList(l)) throw new HttpError(400, `The ${l.name} list is built in, so it can't be renamed or deleted`);
};

router.patch('/name-lists/:id', h((req, res) => {
  const f = {};
  if ('name' in req.body) {
    lockedList(req.params.id);
    f.name = String(req.body.name || '').trim();
    if (!f.name) throw new HttpError(400, 'List name is required');
    if (db.get('SELECT 1 FROM name_lists WHERE name = ? AND id <> ?', [f.name, req.params.id])) throw new HttpError(400, `There's already a list called "${f.name}"`);
    if (FIXED_LISTS.includes(f.name.toLowerCase())) throw new HttpError(400, `"${f.name}" is the name of a built-in list`);
  }
  if ('sort_order' in req.body) f.sort_order = Number(req.body.sort_order) || 0;
  const row = fresh('name_lists', updateRow('name_lists', req.params.id, f));
  if (!row) throw notFound('List');
  res.json(row);
}));

router.delete('/name-lists/:id', h((req, res) => {
  lockedList(req.params.id);
  if (!db.run('DELETE FROM name_lists WHERE id = ?', [req.params.id]).changes) throw notFound('List');
  res.status(204).end();
}));

// Add one entry ({ name, detail }) or several at once ({ names: "one per line" }).
router.post('/name-lists/:id/items', h((req, res) => {
  if (!db.get('SELECT 1 FROM name_lists WHERE id = ?', [req.params.id])) throw notFound('List');
  const names = req.body.names !== undefined ? String(req.body.names).split(/\r?\n/) : [req.body.name];
  const wanted = dedupeNames(names.map((n) => String(n ?? '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim()));
  if (!wanted.length) throw new HttpError(400, 'Name is required');
  const added = db.tx(() => {
    let sort = db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM name_list_items WHERE list_id = ?', [req.params.id]).n;
    return wanted.filter((name) => !db.get('SELECT 1 FROM name_list_items WHERE list_id = ? AND name = ?', [req.params.id, name]))
      .map((name) => insertRow('name_list_items', { list_id: Number(req.params.id), name,
        detail: wanted.length === 1 ? (String(req.body.detail || '').trim() || null) : null,
        department: cleanDepartment(req.body.department), sort_order: sort++ }));
  });
  if (!added.length) throw new HttpError(400, wanted.length === 1 ? `"${wanted[0]}" is already in this list` : 'Those names are all in the list already');
  res.status(201).json({ added: added.length, skipped: wanted.length - added.length });
}));

// A contact's new name, carried everywhere the old one is used, so nothing loses its link:
// task and action owners, meeting attendees, project teams, leaders and sponsors.
// Returns how many tasks changed.
function renameEverywhere(from, to) {
  const same = (n) => String(n || '').trim().toLowerCase() === from.toLowerCase();
  const swap = (list) => normOwners(splitOwners(list).map((o) => (same(o) ? to : o)));
  let tasks = 0;
  for (const t of db.all('SELECT id, owner FROM tasks WHERE owner IS NOT NULL')) {
    if (!ownsTask(t.owner, from)) continue;
    db.run('UPDATE tasks SET owner = ? WHERE id = ?', [swap(t.owner), t.id]);
    tasks++;
  }
  for (const t of db.all('SELECT id, waiting_on FROM tasks WHERE waiting_on IS NOT NULL')) {
    if (ownsTask(t.waiting_on, from)) db.run('UPDATE tasks SET waiting_on = ? WHERE id = ?', [swap(t.waiting_on), t.id]);
  }
  for (const m of db.all('SELECT id, attendees FROM meetings WHERE attendees IS NOT NULL')) {
    if (ownsTask(m.attendees, from)) db.run('UPDATE meetings SET attendees = ? WHERE id = ?', [swap(m.attendees), m.id]);
  }
  for (const m of db.all('SELECT id, name FROM project_team')) if (same(m.name)) db.run('UPDATE project_team SET name = ? WHERE id = ?', [to, m.id]);
  for (const l of db.all('SELECT id, person, manager FROM org_links')) { if (same(l.person)) db.run('UPDATE org_links SET person = ? WHERE id = ?', [to, l.id]); if (same(l.manager)) db.run('UPDATE org_links SET manager = ? WHERE id = ?', [to, l.id]); } // 🌳
  for (const p of db.all('SELECT id, leader, sponsor FROM projects')) {
    if (same(p.leader)) db.run('UPDATE projects SET leader = ? WHERE id = ?', [to, p.id]);
    if (same(p.sponsor)) db.run('UPDATE projects SET sponsor = ? WHERE id = ?', [to, p.id]);
  }
  return tasks;
}

// Renaming an entry renames it everywhere it's used (see renameEverywhere).
router.patch('/name-list-items/:id', h((req, res) => {
  const item = db.get('SELECT * FROM name_list_items WHERE id = ?', [req.params.id]);
  if (!item) throw notFound('Entry');
  const f = {};
  if ('name' in req.body) {
    f.name = String(req.body.name || '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!f.name) throw new HttpError(400, 'Name is required');
    if (db.get('SELECT 1 FROM name_list_items WHERE list_id = ? AND name = ? AND id <> ?', [item.list_id, f.name, item.id])) {
      throw new HttpError(400, `"${f.name}" is already in this list`);
    }
  }
  if ('detail' in req.body) f.detail = String(req.body.detail || '').trim() || null;
  if ('active' in req.body) f.active = req.body.active ? 1 : 0;
  if ('department' in req.body) f.department = cleanDepartment(req.body.department);
  // 👔 a manager sees the open tasks of everyone in their department: only an admin says who (with accounts on)
  if ('manager' in req.body) {
    if (req.account && req.account.role !== 'admin') throw new HttpError(403, 'Only an admin chooses who manages a department');
    f.manager = req.body.manager ? 1 : 0;
  }
  let renamed = 0;
  let moved = 0;
  db.tx(() => {
    updateRow('name_list_items', item.id, f);
    // Renaming a department moves everyone in it to the new name.
    if (f.name && f.name !== item.name && item.list_id === departmentsList()?.id) {
      for (const m of db.all('SELECT id FROM name_list_items WHERE department = ? AND list_id <> ?', [item.name, item.list_id])) {
        updateRow('name_list_items', m.id, { department: f.name });
        moved++;
      }
    }
    if (f.name && f.name !== item.name) renamed = db.asSystem(() => renameEverywhere(item.name, f.name)); // everywhere, not only what this account sees
  });
  res.json({ ...fresh('name_list_items', item), renamed_tasks: renamed, moved_people: moved });
}));

router.delete('/name-list-items/:id', h((req, res) => {
  const item = db.get('SELECT * FROM name_list_items WHERE id = ?', [req.params.id]);
  if (!item) throw notFound('Entry');
  if (item.list_id === departmentsList()?.id) {
    const people = db.get('SELECT count(*) AS n FROM name_list_items WHERE department = ? AND list_id <> ?', [item.name, item.list_id]).n;
    if (people) throw new HttpError(400, `${people} ${people === 1 ? 'person is' : 'people are'} in ${item.name} — give them another department first, or untick Active to stop offering it`);
  }
  db.run('DELETE FROM name_list_items WHERE id = ?', [item.id]);
  res.status(204).end();
}));

router.get('/tasks/waiting-names', h((req, res) => {
  res.json(db.all(`SELECT waiting_on AS name, max(coalesce(waiting_since, updated_at)) AS last FROM tasks
    WHERE waiting_on IS NOT NULL GROUP BY waiting_on COLLATE NOCASE ORDER BY last DESC LIMIT 50`).map((r) => r.name));
}));

router.post('/tasks', h((req, res) => {
  const fields = taskProgress(pick(req.body, TASK_FIELDS));
  applyTaskRules(null, fields);
  if (!fields.title || !String(fields.title).trim()) throw new HttpError(400, 'Task title is required');
  // No project = a standalone task in the Tasks list.
  let projectId = req.body.project_id || null;
  if (fields.parent_id) {
    const parent = db.get('SELECT project_id, phase_id FROM tasks WHERE id = ?', [fields.parent_id]);
    if (!parent) throw notFound('Parent task');
    projectId = parent.project_id;
    fields.phase_id = parent.phase_id; // subtasks follow their parent's phase
  }
  if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
  checkPhase(fields.phase_id, projectId);
  if (fields.sort_order === undefined) fields.sort_order = nextSortOrder(projectId);
  const toHold = fields.status === 'on_hold' ? holdReason(req.body) : null;
  const task = fresh('tasks', insertRow('tasks', { ...fields, project_id: projectId }));
  if (toHold) holdNote(req, task, toHold);
  res.status(201).json(normTask(task));
}));

router.get('/tasks/:id', h((req, res) => {
  const [task] = tasks('WHERE t.id = ?', [req.params.id]);
  if (!task) throw notFound('Task');
  const history = db.all(
    "SELECT * FROM audit_log WHERE table_name = 'tasks' AND record_id = ? ORDER BY changed_at DESC, id DESC", [task.id])
    .map(normAudit);
  res.json({
    ...task,
    depends_on: db.all(`SELECT l.id AS link_id, t.id, t.title, t.status, t.due_at FROM task_links l
      JOIN tasks t ON t.id = l.depends_on_id WHERE l.task_id = ? ORDER BY t.sort_order, t.id`, [task.id]),
    blocking: db.all(`SELECT l.id AS link_id, t.id, t.title, t.status, t.start_date FROM task_links l
      JOIN tasks t ON t.id = l.task_id WHERE l.depends_on_id = ? ORDER BY t.sort_order, t.id`, [task.id]),
    subtasks: tasks('WHERE t.parent_id = ? ORDER BY t.sort_order, t.id', [task.id]),
    notes: db.all('SELECT * FROM notes WHERE task_id = ? ORDER BY created_at DESC', [task.id]),
    attachments: db.all('SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at, id', [task.id]),
    meeting: task.meeting_id ? db.get('SELECT id, title, held_at FROM meetings WHERE id = ?', [task.meeting_id]) || null : null,
    notebook: task.notebook_id ? db.get('SELECT id, title FROM notebook WHERE id = ?', [task.notebook_id]) || null : null, // 📓 made from this note (when it's yours)
    notebook_links: db.all("SELECT n.id, n.title FROM notebook_links l JOIN notebook n ON n.id = l.note_id WHERE l.kind = 'task' AND l.ref_id = ? ORDER BY n.title", [task.id]),
    meetings: meetingList('m.task_id = ?', [task.id]),
    reminders: db.all('SELECT * FROM reminders WHERE task_id = ? ORDER BY remind_at', [task.id]),
    history: history.map((e) => ({ at: e.changed_at, text: describeAudit(e) })).filter((e) => e.text),
  });
}));

// ⏸ putting a task on hold takes a reason (hold_reason), kept in the task's notes
const holdReason = (body) => { const r = String(body?.hold_reason || '').trim().slice(0, 1000); if (!r) throw new HttpError(400, 'Say why it\'s on hold (the reason is kept in the task\'s notes)'); return r; };
const holdNote = (req, task, reason) => insertRow('notes', { task_id: task.id, project_id: task.project_id || null, body: `⏸ Put on hold${whoIs(req) ? ` by ${whoIs(req)}` : ''}: ${reason}`, created_by: req.account?.id || null });
router.patch('/tasks/:id', h((req, res) => {
  const fields = taskProgress(pick(req.body, TASK_FIELDS));
  let nextOcc = null;
  const task = db.tx(() => {
    const current = db.get('SELECT * FROM tasks WHERE id = ?', [req.params.id]);
    if (!current) throw notFound('Task');
    const toHold = fields.status === 'on_hold' && current.status !== 'on_hold' ? holdReason(req.body) : null;
    if (toHold) holdNote(req, current, toHold);
    applyTaskRules(current, fields);
    if ('project_id' in req.body) moveTask(current.id, req.body.project_id || null);
    const projectId = db.get('SELECT project_id FROM tasks WHERE id = ?', [current.id]).project_id;
    if (fields.parent_id) fields.phase_id = db.get('SELECT phase_id FROM tasks WHERE id = ?', [fields.parent_id])?.phase_id ?? null;
    else if ('phase_id' in fields && current.parent_id && !('parent_id' in fields)) {
      throw new HttpError(400, 'Subtasks follow their parent task\'s phase; change the parent task instead');
    }
    checkPhase(fields.phase_id, projectId);
    const row = updateRow('tasks', req.params.id, fields);
    // The whole subtree moves with a task's phase.
    if ('phase_id' in fields) {
      const ids = subtreeIds(row.id).filter((x) => x !== row.id);
      if (ids.length) db.run(`UPDATE tasks SET phase_id = ? WHERE id IN (${ids.map(() => '?').join(', ')})`, [fields.phase_id, ...ids]);
    }
    // Optionally complete / reopen all subtasks along with the parent.
    if (req.body.cascade && fields.status) {
      db.run(`
        WITH RECURSIVE sub(id) AS (
          SELECT id FROM tasks WHERE parent_id = ?
          UNION ALL SELECT t.id FROM tasks t JOIN sub ON t.parent_id = sub.id)
        UPDATE tasks SET status = ? WHERE id IN (SELECT id FROM sub) AND status <> ?`,
      [row.id, fields.status, fields.status]);
    }
    if (fields.status === 'done') nextOcc = spawnNextOccurrence(row.id);
    return fresh('tasks', row);
  });
  res.json({ ...normTask(task), next_occurrence: nextOcc });
}));

// New order for some tasks of one list ({ ids } in the order wanted): subtasks of one
// task, or the top-level tasks of one project (or of the standalone Tasks list).
// The list may be filtered (completed hidden, one phase), so the given tasks take
// the places they already occupied among all their siblings; then all are renumbered.
router.post('/tasks/reorder', h((req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number);
  if (!ids.length || new Set(ids).size !== ids.length) throw new HttpError(400, 'Give each task to reorder once');
  const rows = ids.map((id) => db.get('SELECT id, project_id, parent_id FROM tasks WHERE id = ?', [id]));
  if (rows.some((r) => !r)) throw notFound('Task');
  const { project_id: projectId, parent_id: parentId } = rows[0];
  if (rows.some((r) => r.parent_id !== parentId || (!parentId && r.project_id !== projectId))) {
    throw new HttpError(400, 'Only tasks in the same list can be reordered together');
  }
  db.tx(() => {
    const order = (parentId
      ? db.all('SELECT id FROM tasks WHERE parent_id = ? ORDER BY sort_order, id', [parentId])
      : db.all('SELECT id FROM tasks WHERE parent_id IS NULL AND project_id IS ? ORDER BY sort_order, id', [projectId])).map((r) => r.id);
    const moved = new Set(ids);
    order.map((id, i) => (moved.has(id) ? i : -1)).filter((i) => i >= 0).forEach((slot, k) => { order[slot] = ids[k]; });
    order.forEach((id, i) => db.run('UPDATE tasks SET sort_order = ? WHERE id = ? AND sort_order IS NOT ?', [i, id, i]));
  });
  res.json({ ok: true });
}));

// Dependencies (for the Gantt chart): task :id can't start until depends_on_id is done.
router.post('/tasks/:id/dependencies', h((req, res) => {
  const link = db.tx(() => {
    const t = db.get('SELECT id, project_id FROM tasks WHERE id = ?', [req.params.id]);
    const dep = db.get('SELECT id, project_id FROM tasks WHERE id = ?', [req.body.depends_on_id]);
    if (!t || !dep) throw notFound('Task');
    if (t.id === dep.id) throw new HttpError(400, 'A task can\'t depend on itself');
    if (!t.project_id || !dep.project_id) throw new HttpError(400, 'Dependencies are for tasks in projects');
    if (t.project_id !== dep.project_id) throw new HttpError(400, 'Dependencies must be in the same project');
    // Refuse loops: walk everything `dep` already waits for.
    const seen = new Set();
    const queue = [dep.id];
    while (queue.length) {
      const id = queue.shift();
      if (id === t.id) throw new HttpError(400, 'That would create a loop of dependencies');
      if (seen.has(id)) continue;
      seen.add(id);
      for (const l of db.all('SELECT depends_on_id FROM task_links WHERE task_id = ?', [id])) queue.push(l.depends_on_id);
    }
    if (db.get('SELECT 1 FROM task_links WHERE task_id = ? AND depends_on_id = ?', [t.id, dep.id])) {
      throw new HttpError(400, 'That dependency already exists');
    }
    return insertRow('task_links', { project_id: t.project_id, task_id: t.id, depends_on_id: dep.id });
  });
  res.status(201).json(link);
}));

// Turns a standalone task into a project (the charter is required). Its subtasks become
// the project's tasks and its notes and reminders move across.
router.post('/tasks/:id/promote', h((req, res) => {
  const project = db.tx(() => {
    const t = db.get('SELECT * FROM tasks WHERE id = ?', [req.params.id]);
    if (!t) throw notFound('Task');
    if (t.project_id) throw new HttpError(400, 'Only standalone tasks can be promoted to a project');
    const p = createProject({
      priority: t.priority, due_at: t.due_at, start_date: t.start_date, ...req.body,
      name: req.body.name || t.title, set_baseline: false,
    });
    for (const child of db.all('SELECT id FROM tasks WHERE parent_id = ? ORDER BY sort_order, id', [t.id])) moveTask(child.id, p.id);
    db.run('UPDATE notes SET project_id = ?, task_id = NULL WHERE task_id = ?', [p.id, t.id]);
    db.run('UPDATE reminders SET project_id = ?, task_id = NULL WHERE task_id = ?', [p.id, t.id]);
    db.run('UPDATE meetings SET project_id = ?, task_id = NULL WHERE task_id = ?', [p.id, t.id]);
    insertRow('notes', { project_id: p.id,
      body: `Promoted from the task "${t.title}" (added ${new Date(t.created_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}).` });
    db.run('DELETE FROM tasks WHERE id = ?', [t.id]);
    return req.body.set_baseline === false ? p : setBaseline(p.id);
  });
  res.status(201).json(normProject(project));
}));

router.delete('/task-links/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM task_links WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Dependency');
  res.status(204).end();
}));

router.delete('/tasks/:id', h((req, res) => {
  const changes = db.tx(() => {
    // Meetings on a standalone task go with it; on a project task they stay on the project.
    const ids = subtreeIds(Number(req.params.id));
    db.run(`DELETE FROM meetings WHERE project_id IS NULL AND task_id IN (${ids.map(() => '?').join(', ')})`, ids);
    return db.run('DELETE FROM tasks WHERE id = ?', [req.params.id]).changes;
  });
  if (!changes) throw notFound('Task');
  res.status(204).end();
}));

// ------------------------------------------------------------------ calendars
// A calendar of someone's own making (Audits, Training…): its entries are meetings with calendar_id. The owner names it,
// colours it, and shares it with a person or a department (everyone in it, as it changes), to read or to add and change
// entries. Who sees which is visibility.js's (calendarAccess); a meeting seen only through a calendar shared to read is
// read-only (meetings_ro: refused here with a reason, and by db.js's triggers underneath).
const CAL_SWATCH = ['#2f80ed', '#16a085', '#e67e22', '#c0392b', '#7b4fd6', '#d4a017', '#2c7a7b', '#d35400', '#8e44ad', '#5d6d7e'];
const calOwner = (req) => req.account?.id || 0;
const calQ = (sql, ...p) => { try { return db.all(sql, p); } catch { return []; } };
const calAccess = (req) => VISJ.calendarAccess(calQ, calOwner(req), req.account?.person);
const calNeedAccounts = (req) => { if (!calOwner(req)) throw new HttpError(400, 'Sharing needs accounts (the shared server): here, your calendars are only yours'); };
const calOwn = (req, id) => { const c = db.get('SELECT * FROM calendars WHERE id = ? AND owner = ?', [Number(id), calOwner(req)]); if (!c) throw notFound('Calendar'); return c; };
// a calendar the account may add entries to (its own, or shared with it to edit): its id
function calCanAdd(req, id) {
  const a = calAccess(req); const n = Number(id);
  if (!a.cal_read.has(n)) throw notFound('Calendar');
  if (!a.cal_edit.has(n)) throw new HttpError(403, 'That calendar is shared with you to read: ask its owner to let you add to it');
  return n;
}
const meetingRo = (id) => !!db.visibleNow()?.meetings_ro?.has(Number(id));
function meetingWritable(id) {
  if (!meetingRo(id)) return;
  const c = db.get('SELECT c.name, c.owner FROM meetings m JOIN calendars c ON c.id = m.calendar_id WHERE m.id = ?', [Number(id)]);
  throw new HttpError(403, `It's on ${c ? `${nbAccountName(c.owner) || 'someone'}'s calendar “${c.name}”` : 'a calendar'}, shared with you to read: only its owner and those it's shared with to edit can change it`);
}
// all day: { all_day, end_day } into fields (held_at: the first day's start). An all-day entry runs to end_day (included).
function meetingSpan(body, fields, heldAt, was = {}) {
  if ('all_day' in body) fields.all_day = body.all_day && body.all_day !== '0' && body.all_day !== 'false' ? 1 : 0;
  if ('end_day' in body) { const d = String(body.end_day || '').trim(); if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'The last day should be a date'); fields.end_day = d || null; }
  const allDay = 'all_day' in fields ? fields.all_day : was.all_day; if (!allDay) return;
  const first = String(heldAt || '').slice(0, 10); const end = 'end_day' in fields ? fields.end_day : was.end_day;
  if (!end) fields.end_day = first;
  else if (first && end < first) throw new HttpError(400, 'The last day is before the first');
  fields.duration_min = 1440;
}
function calList(req) {
  const a = calAccess(req); const ids = [...a.cal_read]; if (!ids.length) return [];
  const me = calOwner(req);
  return db.all(`SELECT c.*, (SELECT count(*) FROM cal_shares s WHERE s.calendar_id = c.id) AS shares FROM calendars c WHERE c.id IN (${ids.map(() => '?').join(',')}) ORDER BY c.owner <> ?, c.name COLLATE NOCASE`, [...ids, me])
    .map((c) => { const own = c.owner === me; const via = a.cal_via.get(c.id);
      return { id: c.id, name: c.name, color: c.color || CAL_SWATCH[0], mine: own, role: own ? 'owner' : via?.role || 'read', from: own ? null : nbAccountName(c.owner) || 'Someone', team: own ? null : via?.department || null, shares: own ? c.shares : null }; });
}
const calShareRows = (c) => db.all('SELECT * FROM cal_shares WHERE calendar_id = ? AND owner = ? ORDER BY department IS NOT NULL, id', [c.id, c.owner])
  .map((x) => ({ id: x.id, account_id: x.account_id, department: x.department, role: x.role, name: x.account_id ? nbAccountName(x.account_id) || 'An account no longer there' : x.department }));
const calName = (body) => { const n = String(body?.name || '').replace(/\s+/g, ' ').trim().slice(0, 60); if (!n) throw new HttpError(400, 'Give the calendar a name'); return n; };
const calColor = (body, fallback) => (/^#[0-9a-f]{6}$/i.test(String(body?.color || '')) ? String(body.color) : fallback);

router.get('/calendars', h((req, res) => res.json({ calendars: calList(req), sharing: !!calOwner(req), swatch: CAL_SWATCH })));
router.post('/calendars', h((req, res) => {
  const n = db.get('SELECT count(*) AS n FROM calendars WHERE owner = ?', [calOwner(req)]).n;
  const c = insertRow('calendars', { owner: calOwner(req), name: calName(req.body), color: calColor(req.body, CAL_SWATCH[n % CAL_SWATCH.length]) });
  res.status(201).json({ id: c.id, calendars: calList(req) });
}));
router.patch('/calendars/:id', h((req, res) => {
  const c = calOwn(req, req.params.id); const f = {};
  if ('name' in (req.body || {})) f.name = calName(req.body);
  if ('color' in (req.body || {})) f.color = calColor(req.body, c.color);
  if (Object.keys(f).length) db.run(`UPDATE calendars SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...Object.values(f), nowIso(), c.id]);
  res.json({ calendars: calList(req) });
}));
// deleting a calendar deletes its entries (the actions agreed at them stay, as tasks) and who it was shared with
router.delete('/calendars/:id', h((req, res) => {
  const c = calOwn(req, req.params.id);
  db.tx(() => { db.run('DELETE FROM main.meetings WHERE calendar_id = ?', [c.id]); db.run('DELETE FROM cal_shares WHERE calendar_id = ?', [c.id]); db.run('DELETE FROM calendars WHERE id = ?', [c.id]); });
  res.json({ calendars: calList(req) });
}));
router.get('/calendars/:id/shares', h((req, res) => { calNeedAccounts(req); const c = calOwn(req, req.params.id); res.json({ id: c.id, shares: calShareRows(c) }); }));
router.post('/calendars/:id/shares', h((req, res) => {
  calNeedAccounts(req); const c = calOwn(req, req.params.id); const b = req.body || {}; const owner = calOwner(req);
  const role = b.role === 'read' ? 'read' : 'edit'; let to = null; let dept = null;
  if (b.account_id) { to = db.get('SELECT id, person, username FROM accounts WHERE id = ? AND active = 1', [Number(b.account_id)]); if (!to) throw new HttpError(400, 'That account isn\'t there'); if (to.id === owner) throw new HttpError(400, 'It\'s yours already'); }
  else { dept = String(b.department || '').replace(/\s+/g, ' ').trim().slice(0, 80); if (!dept) throw new HttpError(400, 'Pick a person or a team'); }
  const was = db.get(`SELECT * FROM cal_shares WHERE calendar_id = ? AND owner = ? AND ${to ? 'account_id = ?' : 'department = ? COLLATE NOCASE'}`, [c.id, owner, to ? to.id : dept]);
  if (was) db.run('UPDATE cal_shares SET role = ? WHERE id = ?', [role, was.id]);
  else insertRow('cal_shares', { owner, calendar_id: c.id, account_id: to ? to.id : null, department: dept, role });
  // the people it's shared with are told (a team: everyone in it with an account)
  if (!was) {
    const me = req.account?.person || req.account?.username || 'Someone';
    const deptOf = departmentOf(); const people = to ? [to.person || to.username] : db.all('SELECT person FROM accounts WHERE active = 1 AND training = 0 AND id <> ? AND person IS NOT NULL', [owner]).map((a) => a.person).filter((p) => (deptOf(p) || '').toLowerCase() === dept.toLowerCase());
    for (const p of people.filter(Boolean)) { try { insertRow('messages', { to_person: p, kind: 'message', title: `${me} shared the calendar “${c.name}” with you${dept ? ` (${dept})` : ''}`, body: role === 'read' ? 'Its entries show in your Calendar.' : 'Its entries show in your Calendar, and you can add to it and change them.', from_person: me, link: '#/calendar' }); } catch (err) { log.warn('Calendar share message', err.message); } }
  }
  res.status(was ? 200 : 201).json({ id: c.id, shares: calShareRows(c), calendars: calList(req) });
}));
const calShareOwn = (req) => { calNeedAccounts(req); const x = db.get('SELECT * FROM cal_shares WHERE id = ? AND owner = ?', [Number(req.params.sid), calOwner(req)]); if (!x) throw notFound('Share'); return x; };
router.patch('/calendars/shares/:sid', h((req, res) => {
  const x = calShareOwn(req); db.run('UPDATE cal_shares SET role = ? WHERE id = ?', [req.body?.role === 'read' ? 'read' : 'edit', x.id]);
  const c = calOwn(req, x.calendar_id); res.json({ id: c.id, shares: calShareRows(c), calendars: calList(req) });
}));
router.delete('/calendars/shares/:sid', h((req, res) => {
  const x = calShareOwn(req); db.run('DELETE FROM cal_shares WHERE id = ?', [x.id]);
  const c = calOwn(req, x.calendar_id); res.json({ id: c.id, shares: calShareRows(c), calendars: calList(req) });
}));

// ------------------------------------------------------------------ meetings

const MEETING_FIELDS = ['title', 'held_at', 'location', 'attendees', 'notes', 'duration_min'];
const MEETING_SELECT = `
  SELECT m.*, p.name AS project_name, t.title AS task_title,
    (SELECT count(*) FROM main.tasks a WHERE a.meeting_id = m.id) AS action_count,
    (SELECT count(*) FROM main.tasks a WHERE a.meeting_id = m.id AND a.status = 'done') AS actions_done,
    c.name AS calendar_name, c.color AS calendar_color
  FROM meetings m LEFT JOIN projects p ON p.id = m.project_id LEFT JOIN tasks t ON t.id = m.task_id LEFT JOIN calendars c ON c.id = m.calendar_id`;
const meetingList = (where, params = [], order = 'm.held_at DESC, m.id DESC') =>
  db.all(`${MEETING_SELECT} WHERE ${where} ORDER BY ${order}`, params);

// 📅 the actions agreed at a meeting, for everyone who sees the meeting: each one's owner, state and updates (its notes),
// whoever owns it. Only its owners (and those it's otherwise theirs: shared, on their project) have it as a task to
// open and change (open: true); the rest follow it here.
function meetingActions(meetingId) {
  const vis = db.visibleNow(); const canOpen = (id) => !vis || vis.tasks.has(id);
  const list = db.all(`SELECT t.id, t.title, t.owner, t.status, t.priority, t.due_at, t.progress, t.waiting_on, t.completed_at, t.created_at, t.updated_at, t.project_id, t.parent_id
    FROM main.tasks t WHERE t.meeting_id = ? ORDER BY t.created_at, t.id`, [meetingId]);
  if (!list.length) return [];
  const notes = db.all(`SELECT n.id, n.task_id, n.body, a.person AS author, n.created_at FROM main.notes n LEFT JOIN main.accounts a ON a.id = n.created_by WHERE n.task_id IN (${list.map(() => '?').join(',')}) ORDER BY n.created_at, n.id`, list.map((t) => t.id));
  return list.map((t) => ({ ...normTask({ ...t, subtask_count: 0, subtask_done: 0, note_count: 0, attachment_count: 0 }), open: canOpen(t.id),
    updates: notes.filter((n) => n.task_id === t.id).map((n) => ({ id: n.id, body: n.body, author: n.author || null, at: n.created_at })) }));
}

function getMeeting(id) {
  const m = db.get(`${MEETING_SELECT} WHERE m.id = ?`, [id]);
  if (!m) throw notFound('Meeting');
  return { ...m, read_only: meetingRo(m.id), calendar_owner: m.calendar_id ? nbAccountName(db.get('SELECT owner FROM calendars WHERE id = ?', [m.calendar_id])?.owner) : null, actions: meetingActions(m.id),
    attachments: db.all('SELECT * FROM attachments WHERE meeting_id = ? ORDER BY created_at, id', [m.id]),
    // 📓 your Notebook notes linked to it (only yours: db.js's views)
    notebook: db.all("SELECT n.id, n.title, n.category, n.updated_at FROM notebook_links l JOIN notebook n ON n.id = l.note_id WHERE l.kind = 'meeting' AND l.ref_id = ? ORDER BY n.updated_at DESC", [m.id]) };
}

router.get('/meetings', h((req, res) => {
  // For the calendar: meetings starting in [from, to) (plus the day before, which may run over).
  if (req.query.from && req.query.to) {
    const from = toIso(req.query.from, 'from');
    const to = toIso(req.query.to, 'to');
    const dayBefore = new Date(new Date(from).getTime() - 86400000).toISOString();
    // (an all-day entry over several days that started before: still on, so in)
    const ro = db.visibleNow()?.meetings_ro;
    return res.json(meetingList(`((m.held_at >= ? AND m.held_at < ?) OR (m.all_day = 1 AND m.held_at < ? AND m.end_day >= ?)) AND (p.id IS NULL OR p.status <> 'archived')`, [dayBefore, to, to, dayBefore.slice(0, 10)], 'm.held_at, m.id')
      .map((m) => ({ ...m, read_only: !!ro?.has(m.id) })));
  }
  if (req.query.project_id) return res.json(meetingList('m.project_id = ?', [req.query.project_id]));
  if (req.query.task_id) return res.json(meetingList('m.task_id = ?', [req.query.task_id]));
  res.json(meetingList('1', [], 'm.held_at DESC, m.id DESC LIMIT 200'));
}));

router.get('/meetings/:id', h((req, res) => res.json(getMeeting(req.params.id))));

// A meeting on a project ({ project_id }) or a task ({ task_id }).
router.post('/meetings', h((req, res) => {
  const fields = pick(req.body, MEETING_FIELDS);
  if (!String(fields.title || '').trim()) throw new HttpError(400, 'Meeting title is required');
  if (!fields.held_at) throw new HttpError(400, 'Meeting date and time are required');
  let projectId = req.body.project_id || null;
  const taskId = req.body.task_id || null;
  if (taskId) {
    const t = db.get('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
    if (!t) throw notFound('Task');
    projectId = t.project_id;
  } // neither: a meeting of its own (e.g. created on the calendar)
  if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
  const calendarId = req.body.calendar_id ? calCanAdd(req, req.body.calendar_id) : null;
  meetingSpan(req.body, fields, fields.held_at);
  // made from one of the person's Outlook events ('o12'): linked to it, so the Outlook copy goes from the calendar
  const ol = /^o\d+$/.test(String(req.body.outlook_ev || '')) ? db.get('SELECT uid, starts_at, ends_at FROM outlook_events WHERE id = ? AND owner = ?', [Number(String(req.body.outlook_ev).slice(1)), nbOwner(req)]) : null;
  const m = insertRow('meetings', { ...fields, title: String(fields.title).trim(), project_id: projectId, task_id: taskId, calendar_id: calendarId,
    ...(ol ? { outlook_uid: ol.uid || null, outlook_start: ol.starts_at, outlook_end: ol.ends_at } : {}) });
  res.status(201).json(getMeeting(m.id));
}));

router.patch('/meetings/:id', h((req, res) => {
  const fields = pick(req.body, MEETING_FIELDS);
  if ('title' in fields && !String(fields.title || '').trim()) throw new HttpError(400, 'Meeting title is required');
  if ('held_at' in fields && !fields.held_at) throw new HttpError(400, 'Meeting date and time are required');
  meetingWritable(req.params.id);
  if ('calendar_id' in req.body) fields.calendar_id = req.body.calendar_id ? calCanAdd(req, req.body.calendar_id) : null;
  const was = db.get('SELECT held_at, all_day, end_day FROM meetings WHERE id = ?', [req.params.id]); if (!was) throw notFound('Meeting');
  meetingSpan(req.body, fields, fields.held_at || was.held_at, was);
  if (!updateRow('meetings', req.params.id, fields)) throw notFound('Meeting');
  res.json(getMeeting(req.params.id));
}));

// Deleting a meeting keeps the actions agreed at it (as ordinary tasks).
router.delete('/meetings/:id', h((req, res) => {
  meetingWritable(req.params.id);
  if (!db.run('DELETE FROM meetings WHERE id = ?', [req.params.id]).changes) throw notFound('Meeting');
  res.status(204).end();
}));

// An agreed action: a task on the meeting's project, or a subtask of the meeting's task.
// The title understands the quick-add syntax (!high @fri *weekly).
router.post('/meetings/:id/actions', h((req, res) => {
  meetingWritable(req.params.id);
  const m = db.get('SELECT * FROM meetings WHERE id = ?', [req.params.id]);
  if (!m) throw notFound('Meeting');
  const q = parseQuick(String(req.body.title || '').trim());
  if (!q.title) throw new HttpError(400, 'Action text is required');
  const extra = pick(req.body, ['owner', 'due_at']);
  const parent = m.task_id ? db.get('SELECT id, project_id, phase_id FROM tasks WHERE id = ?', [m.task_id]) : null;
  const projectId = parent ? parent.project_id : m.project_id;
  const when = new Date(m.held_at).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const task = insertRow('tasks', {
    project_id: projectId, parent_id: parent?.id ?? null, phase_id: parent?.phase_id ?? null, meeting_id: m.id,
    title: q.title, priority: q.priority, recurrence: q.recurrence, owner: extra.owner ?? null,
    due_at: extra.due_at ?? toDueIso(q.due_at), description: `Agreed at the meeting "${m.title}" on ${when}.`,
    sort_order: nextSortOrder(projectId),
  });
  // as the meeting shows it (an action for someone else is theirs: its maker follows it from the meeting)
  res.status(201).json(tasks('WHERE t.id = ?', [task.id])[0] || meetingActions(m.id).find((x) => x.id === task.id) || { id: task.id });
}));

// ------------------------------------------------------------------ attachments

const ATTACH_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  avif: 'image/avif', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', log: 'text/plain', mp4: 'video/mp4', mp3: 'audio/mpeg',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', msg: 'application/vnd.ms-outlook', zip: 'application/zip' };
// Shown in the browser; everything else (including HTML/SVG, which could carry script) downloads.
const ATTACH_INLINE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'pdf', 'txt', 'csv', 'log', 'mp4', 'mp3']);
const attachExt = (name) => (String(name).match(/\.([a-z0-9]{1,8})$/i) || [])[1]?.toLowerCase() || '';

function saveAttachment(req, owner) {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No file received');
  const name = path.basename(fileNameHeader(req, 'file')).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
  const safe = name.replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(-80) || 'file';
  const stored = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
  fs.mkdirSync(config.attachDir, { recursive: true });
  fs.writeFileSync(path.join(config.attachDir, stored), req.body);
  try {
    return insertRow('attachments', { ...owner, name, stored, size: req.body.length, mime: ATTACH_MIME[attachExt(name)] || 'application/octet-stream' });
  } catch (err) { fs.rmSync(path.join(config.attachDir, stored), { force: true }); throw err; }
}

const uploadBody = express.raw({ type: () => true, limit: '100mb' });
router.post('/tasks/:id/attachments', uploadBody, h((req, res) => {
  const t = db.get('SELECT id, project_id FROM tasks WHERE id = ?', [req.params.id]);
  if (!t) throw notFound('Task');
  res.status(201).json(saveAttachment(req, { task_id: t.id, project_id: t.project_id }));
}));
router.post('/meetings/:id/attachments', uploadBody, h((req, res) => {
  meetingWritable(req.params.id);
  const m = db.get('SELECT id, project_id FROM meetings WHERE id = ?', [req.params.id]);
  if (!m) throw notFound('Meeting');
  res.status(201).json(saveAttachment(req, { meeting_id: m.id, project_id: m.project_id }));
}));

router.get('/attachments/:id/file', h((req, res) => {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', [req.params.id]);
  if (!a) throw notFound('Attachment');
  // The live folder, or the copy in the backups folder (e.g. after restoring a backup).
  const file = [path.join(config.attachDir, a.stored), path.join(backup.FILES_DIR, a.stored)].find((f) => fs.existsSync(f));
  if (!file || path.basename(a.stored) !== a.stored) throw notFound('The attachment’s file');
  const inline = ATTACH_INLINE.has(attachExt(a.name)) && req.query.download !== '1';
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Type', inline ? a.mime : (ATTACH_MIME[attachExt(a.name)] || 'application/octet-stream'));
  res.set('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`);
  res.sendFile(file);
}));

router.patch('/attachments/:id', h((req, res) => {
  const name = String(req.body.name || '').replace(/[\\/\u0000-\u001f]/g, '').trim().slice(0, 200);
  if (!name) throw new HttpError(400, 'Name is required');
  const row = fresh('attachments', updateRow('attachments', req.params.id, { name }));
  if (!row) throw notFound('Attachment');
  res.json(row);
}));

router.delete('/attachments/:id', h((req, res) => {
  const a = db.get('SELECT * FROM attachments WHERE id = ?', [req.params.id]);
  if (!a) throw notFound('Attachment');
  db.run('DELETE FROM attachments WHERE id = ?', [a.id]);
  // The file goes at the next backup, once it has been copied to the backups folder.
  res.status(204).end();
}));

// ------------------------------------------------------------------ 🎫 tickets
// Bug reports, feature requests and questions from 💬 in the top bar. Anyone can send one and see them all;
// the status and the answer are set by someone with the "Handle tickets" right (anyone, with accounts off).
const TICKET_DIR = path.join(config.dataDir, 'tickets');
const TICKET_KINDS = ['bug', 'feature', 'question'];
const TICKET_STATUS = ['new', 'triaged', 'in_progress', 'done', 'wont_do'];
const ticketRef = (id) => `TCK-${String(id).padStart(4, '0')}`;
const appVersion = (() => { // the version and the commit it was installed from, for the ticket
  let v = ''; try { v = require('../package.json').version; } catch { /* none */ }
  try { const head = fs.readFileSync(path.join(config.ROOT, '.git', 'HEAD'), 'utf8').trim(); const ref = head.startsWith('ref:') ? fs.readFileSync(path.join(config.ROOT, '.git', head.slice(5).trim()), 'utf8').trim() : head; v += ` (${ref.slice(0, 7)})`; } catch { /* not a clone */ }
  return v;
})();
const normTicket = (t) => t && { ...t, ref: ticketRef(t.id), context: parseJson(t.context) || {}, has_screenshot: !!t.screenshot, screenshot: undefined };
// who's asking: the account's person, or (accounts off) the name this browser was given
const whoIs = (req) => { let who = String(req.get('X-User-Name') || ''); try { who = decodeURIComponent(who); } catch { /* as sent */ } return (req.account?.person || who || '').trim().slice(0, 80) || null; };
const ticketReporter = (req) => { let who = String(req.get('X-User-Name') || ''); try { who = decodeURIComponent(who); } catch { /* as sent */ } return (req.account?.person || who || '').slice(0, 80) || null; };

// ---- ✉ Messages: what's been sent to you (a poke about a task, news on your ticket) ----------
const msgOut = (m) => ({ ...m, read: !!m.read_at });
router.get('/messages', h((req, res) => {
  const me = whoIs(req);
  if (!me) return res.json({ person: null, unread: 0, messages: [] });
  const messages = db.all(`SELECT m.*, t.title AS task_title, t.status AS task_status, k.title AS ticket_title FROM messages m
    LEFT JOIN tasks t ON t.id = m.task_id LEFT JOIN tickets k ON k.id = m.ticket_id
    WHERE m.to_person = ? COLLATE NOCASE ORDER BY m.created_at DESC, m.id DESC LIMIT 100`, [me]).map(msgOut);
  res.json({ person: me, unread: db.get('SELECT count(*) AS n FROM messages WHERE to_person = ? COLLATE NOCASE AND read_at IS NULL', [me]).n, messages });
}));
// { ids } read (none: all of them)
router.post('/messages/read', h((req, res) => {
  const me = whoIs(req); if (!me) throw new HttpError(400, 'Say who you are first');
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : null;
  db.run(`UPDATE messages SET read_at = ? WHERE to_person = ? COLLATE NOCASE AND read_at IS NULL${ids ? ` AND id IN (${ids.map(() => '?').join(',') || 'NULL'})` : ''}`, [nowIso(), me, ...(ids || [])]);
  res.json({ ok: true });
}));
router.delete('/messages/:id', h((req, res) => {
  const me = whoIs(req);
  if (!me || !db.run('DELETE FROM messages WHERE id = ? AND to_person = ? COLLATE NOCASE', [req.params.id, me]).changes) throw notFound('Message');
  res.status(204).end();
}));
// 👉 Poke: a nudge about a task to the people it's given to — by someone with the "Poke people"
// right (accounts off: anyone), or the leader or sponsor of the task's project. { note }
router.post('/tasks/:id/poke', h((req, res) => {
  const t = db.get('SELECT t.*, p.leader, p.sponsor, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?', [req.params.id]);
  if (!t) throw notFound('Task');
  const me = whoIs(req);
  if (!me) throw new HttpError(400, 'Say who you are first (⋯ menu), so they know who poked them');
  const leads = [...splitOwners(t.leader), ...splitOwners(t.sponsor)].some((o) => o.toLowerCase() === me.toLowerCase());
  if (!accounts.hasRight(req, 'poke') && !leads) throw new HttpError(403, 'Poking needs the “Poke people” right, or to lead or sponsor the task\'s project — ask an admin');
  if (t.status === 'done') throw new HttpError(400, 'The task is done already');
  const to = splitOwners(t.owner).filter((o) => o.toLowerCase() !== me.toLowerCase());
  if (!to.length) throw new HttpError(400, t.owner ? 'The task is only yours' : 'The task isn\'t given to anyone yet');
  // not twice in a row: once a quarter of an hour per person and task
  const since = new Date(Date.now() - 15 * 60000).toISOString();
  const recent = to.filter((o) => db.get("SELECT 1 FROM messages WHERE kind = 'poke' AND task_id = ? AND to_person = ? COLLATE NOCASE AND created_at > ?", [t.id, o, since]));
  if (recent.length === to.length) throw new HttpError(429, `${recent.join(', ')} ${recent.length > 1 ? 'were' : 'was'} poked about it in the last 15 minutes`);
  const note = String(req.body?.note || '').trim().slice(0, 2000) || null;
  const sent = to.filter((o) => !recent.includes(o));
  for (const o of sent) insertRow('messages', { to_person: o, kind: 'poke', title: `${me} poked you about “${t.title}”`, body: note, from_person: me, task_id: t.id });
  // 👉 kept with the task too: a note in its notes (and so its history), so the nudge and its words aren't lost
  insertRow('notes', { task_id: t.id, project_id: t.project_id || null, body: `👉 ${me} poked ${sent.join(', ')}${note ? `: “${note}”` : ''}` });
  log.info(`${me} poked ${sent.join(', ')} about task ${t.id}`);
  res.status(201).json({ sent, skipped: recent });
}));

router.get('/tickets', h((req, res) => res.json({
  tickets: db.all('SELECT * FROM tickets ORDER BY id DESC').map(normTicket),
  can_handle: accounts.hasRight(req, 'tickets'),
})));
router.post('/tickets', h((req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim().slice(0, 200);
  if (!title) throw new HttpError(400, 'Give the ticket a short title');
  const kind = TICKET_KINDS.includes(b.kind) ? b.kind : 'bug';
  const context = { version: appVersion, browser: String(b.browser || req.get('User-Agent') || '').slice(0, 300), screen: String(b.screen || '').slice(0, 40),
    user: ticketReporter(req), computer: collab.isLocal(req) ? os.hostname() : req.ip, errors: Array.isArray(b.errors) ? b.errors.slice(-5).map((x) => String(x).slice(0, 300)) : [] };
  const t = insertRow('tickets', { kind, title, description: String(b.description || '').trim().slice(0, 20000) || null, reporter: ticketReporter(req),
    page: String(b.page || '').slice(0, 300) || null, context: JSON.stringify(context), priority: kind === 'bug' && b.blocking ? 3 : 2 });
  // a pasted or chosen screenshot (data:image/png;base64,…), kept as a file
  const m = String(b.screenshot || '').match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
  if (m) {
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 15 * 1024 * 1024) throw new HttpError(400, 'The screenshot is too large (15 MB at most)');
    fs.mkdirSync(TICKET_DIR, { recursive: true });
    const file = `${ticketRef(t.id)}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
    fs.writeFileSync(path.join(TICKET_DIR, file), buf);
    updateRow('tickets', t.id, { screenshot: file });
  }
  log.info(`Ticket ${ticketRef(t.id)} (${kind}) from ${context.user || 'someone'}: ${title}`);
  ticketArrived(fresh('tickets', t));
  res.status(201).json(normTicket(fresh('tickets', t)));
}));
router.patch('/tickets/:id', h((req, res) => {
  if (!accounts.hasRight(req, 'tickets')) throw new HttpError(403, 'Handling tickets needs the “Handle tickets” right — ask an admin');
  const f = pick(req.body, ['status', 'priority', 'reply', 'kind']);
  if (f.status !== undefined && !TICKET_STATUS.includes(f.status)) throw new HttpError(400, 'Invalid status');
  if (f.kind !== undefined && !TICKET_KINDS.includes(f.kind)) throw new HttpError(400, 'Invalid kind');
  const before = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  const row = fresh('tickets', updateRow('tickets', req.params.id, f));
  if (!row) throw notFound('Ticket');
  ticketNews(req, before, row);
  res.json(normTicket(row));
}));
// ✉ A new ticket: a message to everyone who handles tickets (the "Handle tickets" right: admins have it), not to
// whoever sent it. Opens the Tickets page.
function ticketArrived(t) {
  try {
    const from = (t.reporter || '').trim();
    const to = accounts.peopleWithRight('tickets').filter((p) => p.toLowerCase() !== from.toLowerCase());
    if (!to.length) return;
    const what = { bug: 'bug report', feature: 'feature request', question: 'question' }[t.kind] || 'ticket';
    const title = `🎫 New ${what}${from ? ` from ${from}` : ''}: “${t.title}”${t.priority >= 3 ? ' (stops them working)' : ''}`;
    const desc = t.description ? String(t.description) : '';
    const body = [desc ? desc.slice(0, 600) + (desc.length > 600 ? '…' : '') : null, t.screenshot ? '📷 With a screenshot.' : null].filter(Boolean).join('\n\n') || null;
    for (const p of to) insertRow('messages', { to_person: p, kind: 'ticket', title, body, from_person: from || null, ticket_id: t.id });
  } catch (err) { log.warn(`Ticket ${ticketRef(t.id)}: the message to whoever handles tickets wasn't sent: ${err.message}`); }
}
// ✉ The person who sent a ticket hears when it's answered or its status changes (not when it's
// themselves): one message per ticket while they haven't read it, brought up to date.
const TICKET_STATUS_SAID = { new: 'back to new', triaged: 'seen and planned', in_progress: 'being worked on', done: 'done', wont_do: 'not going to be done' };
function ticketNews(req, before, row) {
  const to = row.reporter; if (!to || !before) return;
  const by = whoIs(req);
  if (by && by.toLowerCase() === to.trim().toLowerCase()) return;
  const status = before.status !== row.status; const reply = (before.reply || '') !== (row.reply || '') && !!row.reply;
  if (!status && !reply) return;
  const what = { bug: 'bug report', feature: 'feature request', question: 'question' }[row.kind] || 'ticket';
  const title = `Your ${what} “${row.title}”: ${status ? TICKET_STATUS_SAID[row.status] : 'answered'}${status && reply ? ', with an answer' : ''}`;
  const open = db.get('SELECT id FROM messages WHERE ticket_id = ? AND read_at IS NULL AND to_person = ? COLLATE NOCASE', [row.id, to]);
  if (open) db.run('UPDATE messages SET title = ?, body = ?, from_person = ?, created_at = ? WHERE id = ?', [title, row.reply || null, by, nowIso(), open.id]);
  else insertRow('messages', { to_person: to, kind: 'ticket', title, body: row.reply || null, from_person: by, ticket_id: row.id });
}
router.delete('/tickets/:id', h((req, res) => {
  if (!accounts.hasRight(req, 'tickets')) throw new HttpError(403, 'Handling tickets needs the “Handle tickets” right — ask an admin');
  const t = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  if (!t) throw notFound('Ticket');
  db.run('DELETE FROM tickets WHERE id = ?', [t.id]);
  if (t.screenshot) fs.rmSync(path.join(TICKET_DIR, t.screenshot), { force: true });
  res.status(204).end();
}));
router.get('/tickets/:id/screenshot', h((req, res) => {
  const t = db.get('SELECT screenshot FROM tickets WHERE id = ?', [req.params.id]);
  if (!t?.screenshot) throw notFound('Screenshot');
  res.sendFile(path.join(TICKET_DIR, path.basename(t.screenshot)));
}));
// all tickets as an Excel sheet, to work through them elsewhere
router.get('/tickets/export.xlsx', h((req, res) => {
  const rows = db.all('SELECT * FROM tickets ORDER BY id').map(normTicket);
  const head = ['Ref', 'Kind', 'Title', 'Status', 'Priority', 'Reporter', 'Sent', 'Page', 'Description', 'Answer', 'Version', 'Browser'];
  const data = rows.map((t) => [t.ref, t.kind, t.title, t.status.replace('_', ' '), ['', 'Low', 'Medium', 'High', 'Critical'][t.priority], t.reporter || '', t.created_at.slice(0, 16).replace('T', ' '),
    t.page || '', t.description || '', t.reply || '', t.context.version || '', t.context.browser || '']);
  const file = `SITHUB tickets ${dateKey(new Date())}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"; filename*=UTF-8''${encodeURIComponent(file)}`);
  const W = [11, 9, 40, 11, 9, 18, 16, 22, 60, 40, 16, 40];
  res.send(buildXlsx([{ name: 'Tickets', columns: head.map((h, i) => ({ header: h, width: W[i] })), rows: data }, howList('Tickets', ['The tickets as shown on the Tickets page when exported: one row per ticket, with who raised it, what it\'s about, its status and dates.'])]));
}));
// one ticket, for the popout a message about it opens (whoever sent it may not use the Tickets page)
router.get('/tickets/:id', h((req, res) => {
  const t = db.get('SELECT * FROM tickets WHERE id = ?', [req.params.id]);
  if (!t) throw notFound('Ticket');
  res.json({ ...normTicket(t), can_handle: accounts.hasRight(req, 'tickets') });
}));

// ------------------------------------------------------------------ notes

router.post('/notes', h((req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw new HttpError(400, 'Note text is required');
  let projectId = req.body.project_id || null;
  const taskId = req.body.task_id || null;
  // A note can start a new task: { new_task: { title: 'Call supplier !high @fri', project_id } }.
  const newTask = req.body.new_task && typeof req.body.new_task === 'object' ? req.body.new_task : null;
  if (newTask) {
    const q = parseQuick(String(newTask.title || '').trim());
    if (!q.title) throw new HttpError(400, 'The new task needs a title');
    projectId = newTask.project_id || null;
    if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
    const result = db.tx(() => {
      const task = insertRow('tasks', { project_id: projectId, title: q.title, priority: q.priority, recurrence: q.recurrence,
        due_at: toDueIso(q.due_at), sort_order: nextSortOrder(projectId) });
      const { text, created } = tasksFromNote(body, projectId, task.id);
      const note = insertRow('notes', { project_id: projectId, task_id: task.id, body: text });
      return { ...note, created_tasks: created, task: normTask(fresh('tasks', task)) };
    });
    return res.status(201).json(result);
  }
  // 📝 a quick note: kept on Home until it's assigned to a task or project ([ ] lines become tasks then)
  if (req.body.inbox) {
    const title = String(req.body.title || '').trim().slice(0, 200) || null;
    return res.status(201).json(insertRow('notes', { project_id: null, task_id: null, title, body }));
  }
  if (taskId) {
    const t = db.get('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
    if (!t) throw notFound('Task');
    projectId = t.project_id;
  }
  if (!projectId && !taskId) throw new HttpError(400, 'Choose a task, a new task or a project for the note');
  if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
  const result = db.tx(() => {
    const { text, created } = tasksFromNote(body, projectId, taskId);
    return { ...insertRow('notes', { project_id: projectId, task_id: taskId, body: text }), created_tasks: created };
  });
  res.status(201).json(result);
}));

// "[ ] Chase finance !high @fri" lines in a note become tasks (subtasks when the
// note is on a task). The line is kept, marked "[→ task]" so it isn't re-created.
const CHECKLIST_LINE = /^(\s*(?:[-*•]\s*)?)\[\s?\]\s+(.+?)\s*$/;
function tasksFromNote(body, projectId, parentId) {
  const created = [];
  const today = new Date().toLocaleDateString(undefined, { dateStyle: 'medium' });
  const lines = body.split(/\r?\n/).map((line) => {
    const m = line.match(CHECKLIST_LINE);
    if (!m) return line;
    const q = parseQuick(m[2]);
    if (!q.title) return line;
    const t = insertRow('tasks', {
      project_id: projectId, parent_id: parentId, title: q.title, priority: q.priority, recurrence: q.recurrence,
      due_at: toDueIso(q.due_at), description: `Created from a note on ${today}.`, sort_order: nextSortOrder(projectId),
    });
    created.push(normTask(t));
    return `${m[1]}[→ task] ${m[2]}`;
  });
  return { text: lines.join('\n'), created };
}

// ------------------------------------------------------------------ 📓 Notebook
// A person's own notes (only theirs: db.js's views, by created_by), from a template or blank, with a priority, a
// category and a pin; linked to other notes, tasks and meetings; and tasks made from it (tasks.notebook_id), which are
// ordinary tasks in the Tasks list, linked back to the note.
const NBT = require('./nbtemplates');
const NB_FIELDS = ['title', 'template', 'category', 'priority', 'pinned', 'fields', 'person', 'project_ref', 'section_id', 'parent_id', 'sort'];
// a note's answers: as kept, or (a note from before the forms: its text) in Blank's one box
const nbAnswers = (n) => { let f = null; try { f = n.fields ? JSON.parse(n.fields) : null; } catch { f = null; } return NBT.clean(n.fields ? n.template : 'blank', f || { notes: n.body || '' }); };
const nbTemplateKey = (n) => (n.fields ? NBT.templateOf(n.template).key : 'blank');
function nbFields(body, creating, existing = null) {
  const f = pick(body || {}, NB_FIELDS); const b = body || {};
  if ('template' in f || creating) f.template = NBT.templateOf(String(f.template || '').trim()).key;
  const tpl = f.template || (existing ? nbTemplateKey(existing) : 'blank');
  if ('title' in f || creating) { f.title = String(f.title ?? '').trim().slice(0, 200) || (creating ? NBT.titleOf(tpl) : ''); if (!f.title) throw new HttpError(400, 'Give the note a title'); }
  if ('category' in f) f.category = String(f.category || '').trim().slice(0, 60) || null;
  if ('priority' in f) { const p = Number(f.priority); if (![1, 2, 3, 4].includes(p)) throw new HttpError(400, 'Priority is 1 to 4'); f.priority = p; }
  if ('pinned' in f) f.pinned = f.pinned ? 1 : 0;
  if ('sort' in f) { f.sort = Number(f.sort); if (!Number.isFinite(f.sort)) throw new HttpError(400, 'Not a place in the section'); }
  // who and which project it's about (both optional): a contact's name; a project this account can see
  if ('person' in f) f.person = String(f.person || '').split(',')[0].trim().slice(0, 120) || null;
  if ('project_ref' in f) { f.project_ref = f.project_ref ? Number(f.project_ref) : null; if (f.project_ref && !db.get('SELECT 1 FROM projects WHERE id = ?', [f.project_ref])) throw new HttpError(400, 'That project isn\'t there (or you can\'t see it)'); }
  // the answers: a new note starts from the template's (with any given, e.g. a meeting's date and attendees); a change
  // replaces them; the body follows, as their plain text
  if (creating || 'fields' in f) {
    const given = typeof b.fields === 'string' ? (() => { try { return JSON.parse(b.fields); } catch { return {}; } })() : (b.fields || {});
    const answers = creating ? NBT.defaultsOf(tpl, given) : NBT.clean(tpl, given);
    // (the tasks made from its checklist items stay with them: a change from the page can't drop a task_id)
    if (existing) { const old = nbAnswers(existing); for (const fd of NBT.templateOf(tpl).fields) if (fd.kind === 'checklist') (answers[fd.key] || []).forEach((it, k) => { const was = (old[fd.key] || []).find((o) => o.task_id && o.text === it.text) || old[fd.key]?.[k]; if (!it.task_id && was?.task_id && was.text === it.text) it.task_id = was.task_id; }); }
    f.fields = JSON.stringify(answers); f.body = NBT.toText(tpl, answers);
  }
  return f;
}
const nbSnippet = (body) => String(body || '').replace(/\s+/g, ' ').trim().slice(0, 160);
const nbGet = (id) => { const n = db.get('SELECT * FROM notebook WHERE id = ?', [Number(id)]); if (!n) throw notFound('Note'); return n; };
router.get('/notebook/templates', h((req, res) => res.json(NBT.TEMPLATES)));
// 📄 notes to PDF or Word (?ids=3,1,7&format=pdf|docx): in the order given, each on its own page (only your own: the
// views leave out anyone else's, so an id that isn't yours is just not in it)
router.get('/notebook/export', h(async (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
  const notes = ids.map((id) => db.get('SELECT * FROM notebook WHERE id = ?', [id])).filter(Boolean).map(nbFull);
  if (!notes.length) throw new HttpError(400, 'Pick at least one of your notes to export');
  const word = req.query.format === 'docx'; const NBX = require('./nbexport');
  const stamp = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const name = (notes.length === 1 ? notes[0].title : `Notebook - ${notes.length} notes - ${new Date().toISOString().slice(0, 10)}`).replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 110) || 'Note';
  sendFile(res, word ? NBX.toDocx(notes, { stamp }) : await NBX.toPdf(notes, { stamp }),
    word ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf', `${name}.${word ? 'docx' : 'pdf'}`);
}));
// ---- 📓 books and sections (OneNote-style): each person's own
const NB_COLORS = ['#7b4fd6', '#2f80ed', '#16a085', '#e67e22', '#c0392b', '#d4a017', '#8e44ad', '#2c7a7b', '#d35400', '#5d6d7e'];
const nbColor = (v, i = 0) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : NB_COLORS[i % NB_COLORS.length]);
const nbName = (v, what) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80); if (!s) throw new HttpError(400, `Give the ${what} a name`); return s; };
const nbBook = (req, id) => { const b = db.get('SELECT * FROM nb_books WHERE id = ? AND owner = ?', [Number(id), nbOwner(req)]); if (!b) throw notFound('Notebook'); return b; };
// a section of theirs, to change it (rename, move, delete, share)
const nbOwnSection = (req, id) => { const s = db.get('SELECT * FROM nb_sections WHERE id = ? AND owner = ?', [Number(id), nbOwner(req)]); if (!s) throw notFound('Section'); return s; };
// 🤝 what the account may read and change in the Notebook: its own sections, and those shared with it (with accounts off,
// everything is the one person's)
const nbAccess = (req) => {
  const acc = nbOwner(req);
  if (!acc) { const own = new Set(db.all('SELECT id FROM nb_sections WHERE owner = 0').map((r) => r.id)); return { nb_read: own, nb_edit: own, nb_via: new Map() }; }
  return VISJ.notebookAccess((sql, ...p) => db.all(sql, p), acc, req.account?.person);
};
// a section to put a page in: theirs, or one shared with them to edit
const nbSection = (req, id) => {
  const s = db.get('SELECT * FROM nb_sections WHERE id = ?', [Number(id)]); if (!s) throw notFound('Section');
  if (s.owner === nbOwner(req)) return s;
  const A = nbAccess(req); if (A.nb_edit.has(s.id)) return s;
  if (A.nb_read.has(s.id)) throw new HttpError(403, 'That section is shared with you to read only');
  throw notFound('Section');
};
const nbAccountName = (id) => { const a = id ? db.get('SELECT person, username FROM accounts WHERE id = ?', [id]) : null; return a ? a.person || a.username : null; };
// a page they may change: their own, or in a section they may edit (accounts off: all)
const nbCanEdit = (req, n) => { const acc = nbOwner(req); if (!acc) return true; const fa = db.get("SELECT min(id) AS id FROM accounts WHERE role = 'admin'")?.id;
  return (n.created_by ?? fa) === acc || nbAccess(req).nb_edit.has(n.section_id); };
// deleting a page: the notebook's owner, or whoever made the page (someone it's shared with can't delete the owner's pages)
const nbCanDelete = (req, n) => { const acc = nbOwner(req); if (!acc) return true; const fa = db.get("SELECT min(id) AS id FROM accounts WHERE role = 'admin'")?.id;
  return (n.created_by ?? fa) === acc || (!!n.section_id && db.get('SELECT owner FROM nb_sections WHERE id = ?', [n.section_id])?.owner === acc); };
const nbMustEdit = (req, n) => { if (!nbCanEdit(req, n)) throw new HttpError(403, 'This page is shared with you to read only'); };
// a page as sent: its note, and what sharing means for it (who shared it, read or edit, who changed it last)
const nbOut = (req, n) => {
  const full = nbFull(n); const acc = nbOwner(req);
  const sec = n.section_id ? db.get('SELECT owner FROM nb_sections WHERE id = ?', [n.section_id]) : null;
  const via = acc ? nbAccess(req).nb_via.get(n.section_id) : null;
  const shares = sec && sec.owner === acc && acc ? db.get("SELECT count(*) AS n FROM nb_shares WHERE owner = ? AND ((kind = 'section' AND ref_id = ?) OR (kind = 'book' AND ref_id = (SELECT book_id FROM nb_sections WHERE id = ?)))", [acc, n.section_id, n.section_id]).n : 0;
  if (via && full.book_name) full.book_name = `${nbAccountName(via.owner) || 'Shared'}: ${full.book_name}`; // whose notebook it's in
  return { ...full, can_edit: nbCanEdit(req, n), can_delete: nbCanDelete(req, n), shared_from: via ? nbAccountName(via.owner) : null, shared_role: via ? via.role : null, shared_count: shares,
    edited_by_name: n.edited_by && n.edited_by !== acc ? nbAccountName(n.edited_by) : null, made_by_name: n.created_by && acc && n.created_by !== acc ? nbAccountName(n.created_by) : null };
};
const nbNextSort = (sql, args) => (db.get(`SELECT max(sort) AS m FROM ${sql}`, args)?.m ?? 0) + 1;
// their books, with a first one made when there's none (My notebook, a section for each category their notes have, or
// Quick notes), and every note not yet in one of their sections filed: in the section named as its category, else the first
function nbEnsure(req) {
  const owner = nbOwner(req);
  let books = db.all('SELECT * FROM nb_books WHERE owner = ? ORDER BY sort, id', [owner]);
  if (!books.length) {
    db.tx(() => {
      const b = insertRow('nb_books', { owner, name: 'My notebook', color: NB_COLORS[0], sort: 1 });
      const cats = db.all("SELECT DISTINCT category FROM notebook WHERE category IS NOT NULL AND trim(category) <> '' ORDER BY category COLLATE NOCASE").map((r) => r.category.trim());
      const names = cats.length ? [...new Set(cats)] : ['Quick notes'];
      if (cats.length && db.get("SELECT 1 FROM notebook WHERE category IS NULL OR trim(category) = '' LIMIT 1")) names.push('Unsorted');
      names.forEach((name, i) => insertRow('nb_sections', { owner, book_id: b.id, name: name.slice(0, 80), color: NB_COLORS[(i + 1) % NB_COLORS.length], sort: i + 1 }));
    });
    books = db.all('SELECT * FROM nb_books WHERE owner = ? ORDER BY sort, id', [owner]);
  }
  for (const b of books) if (!db.get('SELECT 1 FROM nb_sections WHERE book_id = ? LIMIT 1', [b.id])) insertRow('nb_sections', { owner, book_id: b.id, name: 'New section', color: NB_COLORS[1], sort: 1 });
  const secs = db.all('SELECT s.* FROM nb_sections s JOIN nb_books b ON b.id = s.book_id WHERE s.owner = ? ORDER BY b.sort, b.id, s.sort, s.id', [owner]);
  const mine = new Set([...secs.map((s) => s.id), ...nbAccess(req).nb_read]); // their sections, and those shared with them
  const loose = db.all('SELECT id, category, section_id FROM notebook ORDER BY updated_at, id').filter((n) => !mine.has(n.section_id));
  if (loose.length) {
    const byName = new Map(); for (const s of secs) if (!byName.has(s.name.toLowerCase())) byName.set(s.name.toLowerCase(), s.id);
    const unsorted = byName.get('unsorted');
    db.tx(() => {
      for (const n of loose) {
        const sec = byName.get(String(n.category || '').trim().toLowerCase()) || (!n.category && unsorted) || secs[0].id;
        db.run('UPDATE notebook SET section_id = ?, parent_id = NULL, sort = ? WHERE id = ?', [sec, nbNextSort('notebook WHERE section_id = ?', [sec]), n.id]);
      }
    });
  }
  return { books, sections: secs };
}
const nbTree = (req) => {
  const { books, sections } = nbEnsure(req); const acc = nbOwner(req);
  const out = new Map(); if (acc) for (const r of db.all('SELECT kind, ref_id, count(*) AS n FROM nb_shares WHERE owner = ? GROUP BY kind, ref_id', [acc])) out.set(`${r.kind}:${r.ref_id}`, r.n);
  const own = books.map((b) => ({ id: b.id, name: b.name, color: b.color, sort: b.sort, shared: out.get(`book:${b.id}`) || 0,
    sections: sections.filter((s) => s.book_id === b.id).map((s) => ({ id: s.id, name: s.name, color: s.color, sort: s.sort, shared: out.get(`section:${s.id}`) || 0 })) }));
  if (!acc) return own;
  // 🤝 shared with them: a whole notebook as itself; single sections in one "Shared by …" notebook per person
  const via = nbAccess(req).nb_via; if (!via.size) return own;
  const rows = db.all(`SELECT s.id, s.name, s.color, s.sort, s.book_id, s.owner, b.name AS book_name, b.color AS book_color, b.sort AS book_sort FROM nb_sections s JOIN nb_books b ON b.id = s.book_id WHERE s.id IN (${[...via.keys()].map(() => '?').join(',')}) ORDER BY b.sort, b.id, s.sort, s.id`, [...via.keys()]);
  const shared = new Map();
  for (const r of rows) {
    const v = via.get(r.id); const whole = v.kind === 'book'; const key = whole ? `b${r.book_id}` : `o${r.owner}`; const from = nbAccountName(r.owner) || 'someone';
    if (!shared.has(key)) shared.set(key, { id: whole ? r.book_id : -r.owner, name: whole ? r.book_name : `Shared by ${from}`, color: whole ? r.book_color : '#5d6d7e', sort: 1e9, from, shared_with_me: true, single: !whole, sections: [] });
    shared.get(key).sections.push({ id: r.id, name: r.name, color: r.color, sort: r.sort, role: v.role, from });
  }
  for (const b of shared.values()) b.role = b.sections.every((x) => x.role === 'read') ? 'read' : 'edit';
  return [...own, ...shared.values()];
};
// a page's section and parent, as asked: a section of theirs; a parent that's a top page of that same section
function nbPlace(req, f, existing) {
  if ('section_id' in f) { if (!f.section_id) delete f.section_id; else f.section_id = nbSection(req, f.section_id).id; }
  const sec = f.section_id ?? existing?.section_id;
  if ('parent_id' in f) {
    f.parent_id = f.parent_id ? Number(f.parent_id) : null;
    if (f.parent_id) {
      const p = db.get('SELECT id, section_id, parent_id FROM notebook WHERE id = ?', [f.parent_id]);
      if (!p || p.id === existing?.id) throw new HttpError(400, 'That page can\'t hold it');
      if (p.parent_id) throw new HttpError(400, 'A subpage can\'t have subpages of its own');
      if (existing && db.get('SELECT 1 FROM notebook WHERE parent_id = ? LIMIT 1', [existing.id])) throw new HttpError(400, 'It has subpages of its own: move them first');
      if (sec && p.section_id !== sec) throw new HttpError(400, 'A subpage is in the same section as its page');
    }
  } else if (existing && 'section_id' in f && f.section_id !== existing.section_id && existing.parent_id) f.parent_id = null; // moved out from under its page
  return f;
}
router.post('/notebook/books', h((req, res) => {
  nbEnsure(req); const owner = nbOwner(req); const n = db.get('SELECT count(*) AS n FROM nb_books WHERE owner = ?', [owner]).n;
  const b = insertRow('nb_books', { owner, name: nbName(req.body?.name, 'notebook'), color: nbColor(req.body?.color, n), sort: nbNextSort('nb_books WHERE owner = ?', [owner]) });
  insertRow('nb_sections', { owner, book_id: b.id, name: 'New section', color: NB_COLORS[(n + 1) % NB_COLORS.length], sort: 1 });
  res.status(201).json({ id: b.id, books: nbTree(req) });
}));
router.patch('/notebook/books/:id', h((req, res) => {
  const b = nbBook(req, req.params.id); const x = req.body || {}; const f = {};
  if ('name' in x) f.name = nbName(x.name, 'notebook'); if ('color' in x) f.color = nbColor(x.color);
  if ('sort' in x) { f.sort = Number(x.sort); if (!Number.isFinite(f.sort)) throw new HttpError(400, 'Not a place in the list'); }
  if (Object.keys(f).length) updateRow('nb_books', b.id, { ...f, updated_at: nowIso() });
  res.json({ books: nbTree(req) });
}));
// a book deleted: its pages too (asked for: ?pages=delete when it has any), never the last one
router.delete('/notebook/books/:id', h((req, res) => {
  const b = nbBook(req, req.params.id);
  if (db.get('SELECT count(*) AS n FROM nb_books WHERE owner = ?', [nbOwner(req)]).n < 2) throw new HttpError(400, 'Your last notebook can\'t be deleted: rename it, or add another first');
  const ids = db.all('SELECT n.id FROM notebook n JOIN nb_sections s ON s.id = n.section_id WHERE s.book_id = ?', [b.id]).map((r) => r.id);
  if (ids.length && req.query.pages !== 'delete') throw new HttpError(409, `It holds ${ids.length} page${ids.length === 1 ? '' : 's'}`);
  db.tx(() => { for (const id of ids) nbDeletePage(id); db.run("DELETE FROM nb_shares WHERE (kind = 'book' AND ref_id = ?) OR (kind = 'section' AND ref_id IN (SELECT id FROM nb_sections WHERE book_id = ?))", [b.id, b.id]); db.run('DELETE FROM nb_books WHERE id = ?', [b.id]); });
  res.json({ books: nbTree(req) });
}));
router.post('/notebook/sections', h((req, res) => {
  const b = nbBook(req, req.body?.book_id); const n = db.get('SELECT count(*) AS n FROM nb_sections WHERE book_id = ?', [b.id]).n;
  const s = insertRow('nb_sections', { owner: nbOwner(req), book_id: b.id, name: nbName(req.body?.name, 'section'), color: nbColor(req.body?.color, n + 1), sort: nbNextSort('nb_sections WHERE book_id = ?', [b.id]) });
  res.status(201).json({ id: s.id, books: nbTree(req) });
}));
// renamed, its colour, its place, or moved to another of their books (its pages go with it)
router.patch('/notebook/sections/:id', h((req, res) => {
  const s = nbOwnSection(req, req.params.id); const x = req.body || {}; const f = {};
  if ('name' in x) f.name = nbName(x.name, 'section'); if ('color' in x) f.color = nbColor(x.color);
  if ('book_id' in x && Number(x.book_id) !== s.book_id) {
    if (db.get('SELECT count(*) AS n FROM nb_sections WHERE book_id = ?', [s.book_id]).n < 2) throw new HttpError(400, 'A notebook keeps at least one section');
    f.book_id = nbBook(req, x.book_id).id; f.sort = nbNextSort('nb_sections WHERE book_id = ?', [f.book_id]);
  }
  if ('sort' in x) { f.sort = Number(x.sort); if (!Number.isFinite(f.sort)) throw new HttpError(400, 'Not a place in the notebook'); }
  if (Object.keys(f).length) updateRow('nb_sections', s.id, { ...f, updated_at: nowIso() });
  res.json({ books: nbTree(req) });
}));
// a section deleted: its pages moved to another section (?move_to=id) or deleted with it (?pages=delete); a book keeps one
router.delete('/notebook/sections/:id', h((req, res) => {
  const s = nbOwnSection(req, req.params.id);
  if (db.get('SELECT count(*) AS n FROM nb_sections WHERE book_id = ?', [s.book_id]).n < 2) throw new HttpError(400, 'A notebook keeps at least one section: delete the notebook instead');
  const ids = db.all('SELECT id FROM notebook WHERE section_id = ? ORDER BY parent_id IS NOT NULL, sort, id', [s.id]).map((r) => r.id);
  const to = req.query.move_to ? nbOwnSection(req, req.query.move_to) : null;
  if (to && to.id === s.id) throw new HttpError(400, 'Move its pages to another section');
  if (ids.length && !to && req.query.pages !== 'delete') throw new HttpError(409, `It holds ${ids.length} page${ids.length === 1 ? '' : 's'}`);
  db.tx(() => {
    if (to) { let k = nbNextSort('notebook WHERE section_id = ?', [to.id]); for (const id of ids) db.run('UPDATE notebook SET section_id = ?, sort = ? WHERE id = ?', [to.id, k++, id]); } else for (const id of ids) nbDeletePage(id);
    db.run("DELETE FROM nb_shares WHERE kind = 'section' AND ref_id = ?", [s.id]); db.run('DELETE FROM nb_sections WHERE id = ?', [s.id]);
  });
  res.json({ books: nbTree(req) });
}));
// 🤝 sharing a notebook or a section (theirs): with an account or a department, to read or to edit
const nbShareRef = (req, kind, id) => (kind === 'book' ? nbBook(req, id) : nbOwnSection(req, id));
const nbShareRows = (owner, kind, id) => db.all('SELECT * FROM nb_shares WHERE owner = ? AND kind = ? AND ref_id = ? ORDER BY department IS NOT NULL, id', [owner, kind, id])
  .map((x) => ({ id: x.id, account_id: x.account_id, department: x.department, role: x.role, name: x.account_id ? nbAccountName(x.account_id) || 'An account no longer there' : x.department }));
const nbNeedAccounts = (req) => { if (!nbOwner(req)) throw new HttpError(400, 'Sharing needs accounts (the shared server): here, the Notebook is only yours'); };
// who it can be shared with: the active accounts (not training ones, not their own) and the departments
router.get('/notebook/share-targets', h((req, res) => {
  nbNeedAccounts(req);
  const accounts = db.all('SELECT id, person, username FROM accounts WHERE active = 1 AND training = 0 AND id <> ? ORDER BY coalesce(person, username) COLLATE NOCASE', [nbOwner(req)]).map((a) => ({ id: a.id, name: a.person || a.username }));
  const deptOf = departmentOf(); const byDept = new Map();
  for (const a of db.all('SELECT person FROM accounts WHERE active = 1 AND training = 0 AND person IS NOT NULL')) { const dpt = deptOf(a.person); if (dpt) byDept.set(dpt, (byDept.get(dpt) || 0) + 1); }
  const depts = [...new Set([...(departmentsList() ? db.all('SELECT name FROM name_list_items WHERE list_id = ? AND active = 1 ORDER BY sort_order, name', [departmentsList().id]).map((r) => r.name) : []), ...byDept.keys()])];
  res.json({ accounts, departments: depts.map((n) => ({ name: n, accounts: byDept.get(n) || 0 })) });
}));
router.get('/notebook/shares', h((req, res) => {
  nbNeedAccounts(req); const kind = req.query.kind === 'book' ? 'book' : 'section'; const r = nbShareRef(req, kind, req.query.id);
  res.json({ kind, id: r.id, shares: nbShareRows(nbOwner(req), kind, r.id) });
}));
router.post('/notebook/shares', h((req, res) => {
  nbNeedAccounts(req); const b = req.body || {}; const kind = b.kind === 'book' ? 'book' : 'section'; const r = nbShareRef(req, kind, b.id); const owner = nbOwner(req);
  const role = b.role === 'read' ? 'read' : 'edit'; let to = null; let dept = null;
  if (b.account_id) { to = db.get('SELECT id, person, username FROM accounts WHERE id = ? AND active = 1', [Number(b.account_id)]); if (!to) throw new HttpError(400, 'That account isn\'t there'); if (to.id === owner) throw new HttpError(400, 'It\'s yours already'); }
  else { dept = String(b.department || '').replace(/\s+/g, ' ').trim().slice(0, 80); if (!dept) throw new HttpError(400, 'Pick a person or a team'); }
  const was = db.get(`SELECT * FROM nb_shares WHERE owner = ? AND kind = ? AND ref_id = ? AND ${to ? 'account_id = ?' : 'department = ? COLLATE NOCASE'}`, [owner, kind, r.id, to ? to.id : dept]);
  if (was) db.run('UPDATE nb_shares SET role = ? WHERE id = ?', [role, was.id]);
  else insertRow('nb_shares', { owner, kind, ref_id: r.id, account_id: to ? to.id : null, department: dept, role });
  // the people it's shared with are told (a team: everyone in it with an account)
  if (!was) {
    const me = req.account?.person || req.account?.username || 'Someone'; const what = `${kind === 'book' ? 'notebook' : 'section'} “${r.name}”`;
    const deptOf = departmentOf(); const people = to ? [to.person || to.username] : db.all('SELECT person FROM accounts WHERE active = 1 AND training = 0 AND id <> ? AND person IS NOT NULL', [owner]).map((a) => a.person).filter((p) => (deptOf(p) || '').toLowerCase() === dept.toLowerCase());
    for (const p of people.filter(Boolean)) { try { insertRow('messages', { to_person: p, kind: 'message', title: `${me} shared the ${what} with you${dept ? ` (${dept})` : ''}`, body: role === 'read' ? 'You can read it in your Notebook.' : 'You can read and add to it in your Notebook.', from_person: me, link: '#/notebook' }); } catch (err) { log.warn('Notebook share message', err.message); } }
  }
  res.status(was ? 200 : 201).json({ kind, id: r.id, shares: nbShareRows(owner, kind, r.id), books: nbTree(req) });
}));
router.patch('/notebook/shares/:id', h((req, res) => {
  nbNeedAccounts(req); const x = db.get('SELECT * FROM nb_shares WHERE id = ? AND owner = ?', [Number(req.params.id), nbOwner(req)]); if (!x) throw notFound('Share');
  db.run('UPDATE nb_shares SET role = ? WHERE id = ?', [req.body?.role === 'read' ? 'read' : 'edit', x.id]);
  res.json({ kind: x.kind, id: x.ref_id, shares: nbShareRows(x.owner, x.kind, x.ref_id), books: nbTree(req) });
}));
router.delete('/notebook/shares/:id', h((req, res) => {
  nbNeedAccounts(req); const x = db.get('SELECT * FROM nb_shares WHERE id = ? AND owner = ?', [Number(req.params.id), nbOwner(req)]); if (!x) throw notFound('Share');
  db.run('DELETE FROM nb_shares WHERE id = ?', [x.id]);
  res.json({ kind: x.kind, id: x.ref_id, shares: nbShareRows(x.owner, x.kind, x.ref_id), books: nbTree(req) });
}));
function nbDeletePage(id) {
  // its own links go first, while the page is still there: with accounts on, the guard on notebook_links only lets a link
  // go if its note can be seen, so the cascade that follows the page's delete would be ignored and fail as a foreign key
  db.run('DELETE FROM notebook_links WHERE note_id = ?', [id]);
  db.run('UPDATE tasks SET notebook_id = NULL WHERE notebook_id = ?', [id]); db.run("DELETE FROM notebook_links WHERE kind = 'note' AND ref_id = ?", [id]);
  db.run('UPDATE notebook SET parent_id = NULL WHERE parent_id = ?', [id]); db.run('DELETE FROM notebook WHERE id = ?', [id]);
}
router.get('/notebook', h((req, res) => {
  const books = nbTree(req);
  const notes = db.all(`SELECT n.id, n.title, n.body, n.template, n.category, n.priority, n.pinned, n.person, n.project_ref, n.section_id, n.parent_id, n.sort, n.created_at, n.updated_at, n.created_by, n.edited_by,
      (SELECT name FROM projects p WHERE p.id = n.project_ref) AS project_name, (SELECT project_code FROM projects p WHERE p.id = n.project_ref) AS project_code,
      (SELECT count(*) FROM tasks t WHERE t.notebook_id = n.id) AS tasks_total, (SELECT count(*) FROM tasks t WHERE t.notebook_id = n.id AND t.status <> 'done') AS tasks_open,
      (SELECT count(*) FROM notebook_links l WHERE l.note_id = n.id) AS links
    FROM notebook n ORDER BY n.pinned DESC, n.updated_at DESC, n.id DESC`).map(({ body, ...n }) => ({ ...n, pinned: !!n.pinned, snippet: nbSnippet(body) }));
  { const acc = nbOwner(req); const fa = db.get("SELECT min(id) AS id FROM accounts WHERE role = 'admin'")?.id; // a shared page only its notebook's owner (or whoever made it) moves
    const own = new Set(acc ? db.all('SELECT id FROM nb_sections WHERE owner = ?', [acc]).map((x) => x.id) : []);
    for (const n of notes) n.can_move = !acc || (n.created_by ?? fa) === acc || own.has(n.section_id); }
  res.json({ books, notes, categories: [...new Set(notes.map((n) => n.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)) });
}));
// 📓 People in the Notebook (Team): a manager's overview of each of their people — what SITHUB knows (department and role
// from the contacts, their manager and people from the 🌳 tree, their open work this account sees) and what the manager
// keeps about them: objectives, to-dos with them, start date, next review, notes. Only the account that keeps it sees
// it, as their notes (owner = the account; 0 with accounts off).
const nbOwner = (req) => req.account?.id || 0;
const nbNorm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
const NB_OBJ_STATUS = ['not_started', 'on_track', 'at_risk', 'done'];
// my people: those reporting straight to me in the 🌳 tree
const nbMyPeople = (req) => { const me = nbNorm(whoIs(req)); return me ? db.all('SELECT person, manager FROM main.org_links').filter((l) => nbNorm(l.manager) === me).map((l) => l.person).sort((a, b) => a.localeCompare(b)) : []; };
router.get('/notebook/people', h((req, res) => {
  const profiles = db.all('SELECT person, updated_at FROM nb_people WHERE owner = ? ORDER BY person', [nbOwner(req)]);
  res.json({ me: whoIs(req), reports: nbMyPeople(req), profiles });
}));
// a kept overview, its to-dos with the state of the tasks made from them (a task done: the to-do done)
function nbProfileOut(row) {
  const fields = parseJson(row.fields) || {};
  for (const t of fields.todos || []) {
    if (!t.task_id) continue;
    const task = db.get('SELECT status FROM tasks WHERE id = ?', [t.task_id]);
    t.task_status = task ? task.status : null; if (!task) t.task_id = null; else if (task.status === 'done') t.done = true;
  }
  return { department: row.department, role: row.role, fields, updated_at: row.updated_at };
}
function nbPersonOf(req, name) {
  const person = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!person) throw new HttpError(400, 'Who?');
  const contact = db.get(`SELECT i.name, i.detail, i.department FROM main.name_list_items i JOIN main.name_lists l ON l.id = i.list_id
    WHERE i.name = ? COLLATE NOCASE ORDER BY CASE WHEN l.name = 'People' THEN 0 ELSE 1 END, i.id LIMIT 1`, [person]);
  const links = db.all('SELECT person, manager FROM main.org_links');
  const manager = links.find((l) => nbNorm(l.person) === nbNorm(person))?.manager || null;
  const reports = links.filter((l) => nbNorm(l.manager) === nbNorm(person)).map((l) => l.person).sort((a, b) => a.localeCompare(b));
  // their open work, of what this account sees (a manager sees their people's on 👥 People)
  const tasks = db.all("SELECT owner, status, due_at FROM tasks WHERE status <> 'done' AND owner IS NOT NULL").filter((t) => String(t.owner).split(/\s*(?:[,;/&]|\band\b)\s*/i).some((o) => nbNorm(o) === nbNorm(person)));
  const today = new Date().toISOString().slice(0, 10);
  const row = db.get('SELECT * FROM nb_people WHERE owner = ? AND person = ? COLLATE NOCASE', [nbOwner(req), person]);
  const notes = db.all('SELECT id, title, category, updated_at FROM notebook WHERE person = ? COLLATE NOCASE ORDER BY updated_at DESC, id DESC', [person]);
  return {
    person: contact?.name || row?.person || person,
    sithub: { department: contact?.department || null, role: contact?.detail || null, manager, reports, in_contacts: !!contact,
      account: !!db.get('SELECT 1 FROM main.accounts WHERE active = 1 AND lower(trim(person)) = ?', [nbNorm(person)]),
      open_tasks: tasks.length, overdue_tasks: tasks.filter((t) => t.due_at && String(t.due_at).slice(0, 10) < today).length,
      reports_to_me: nbNorm(manager) === nbNorm(whoIs(req)) && !!whoIs(req) },
    profile: row ? nbProfileOut(row) : null,
    notes,
  };
}
router.get('/notebook/person/:name', h((req, res) => res.json(nbPersonOf(req, req.params.name))));
// keeps what's written about a person: { department, role, fields: { objectives: [{ text, due, status }], todos: [{ text,
// done, task_id }], start_date, review_date, about } }
router.put('/notebook/person/:name', h((req, res) => {
  const cur = nbPersonOf(req, req.params.name);
  const b = req.body || {};
  const str = (v, max) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).replace(/\r\n?/g, '\n').slice(0, max));
  const date = (v) => { const d = String(v || '').slice(0, 10); if (!d) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'Dates as YYYY-MM-DD'); return d; };
  const f = b.fields || {};
  if (typeof f !== 'object' || Array.isArray(f)) throw new HttpError(400, 'Not a person\'s overview');
  const list = (v, max) => { if (v === undefined || v === null) return []; if (!Array.isArray(v) || v.length > max) throw new HttpError(400, `At most ${max}`); return v; };
  const fields = {
    objectives: list(f.objectives, 50).map((o) => ({ text: str(o?.text, 1000) || '', due: date(o?.due), status: NB_OBJ_STATUS.includes(o?.status) ? o.status : 'not_started' })),
    todos: list(f.todos, 100).map((t) => ({ text: str(t?.text, 500) || '', done: !!t?.done, task_id: Number.isInteger(t?.task_id) && db.get('SELECT 1 FROM tasks WHERE id = ?', [t.task_id]) ? t.task_id : null })),
    start_date: date(f.start_date), review_date: date(f.review_date), about: str(f.about, 20000),
  };
  const row = db.get('SELECT id FROM nb_people WHERE owner = ? AND person = ? COLLATE NOCASE', [nbOwner(req), cur.person]);
  const vals = { department: str(String(b.department ?? '').trim(), 120), role: str(String(b.role ?? '').trim(), 120), fields: JSON.stringify(fields), updated_at: nowIso() };
  if (row) updateRow('nb_people', row.id, vals); else insertRow('nb_people', { owner: nbOwner(req), person: cur.person, ...vals });
  res.json(nbPersonOf(req, cur.person));
}));
// the person's overview no longer kept (their notes stay)
router.delete('/notebook/person/:name', h((req, res) => {
  db.run('DELETE FROM nb_people WHERE owner = ? AND person = ? COLLATE NOCASE', [nbOwner(req), String(req.params.name || '').trim()]);
  res.json({});
}));

// one note: its template's answers, its links (with the title and state of what they point to — what this account can't
// see is left out), the tasks made from it, and the notes linking to it
function nbFull(n) {
  const links = db.all('SELECT * FROM notebook_links WHERE note_id = ? ORDER BY kind, id', [n.id]).map((l) => {
    const r = l.kind === 'note' ? db.get('SELECT id, title, category, priority FROM notebook WHERE id = ?', [l.ref_id])
      : l.kind === 'task' ? db.get('SELECT t.id, t.title, t.status, t.due_at, t.priority, t.owner, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id WHERE t.id = ?', [l.ref_id])
        : db.get('SELECT id, title, held_at, location FROM meetings WHERE id = ?', [l.ref_id]);
    return r ? { id: l.id, kind: l.kind, ref: r } : null;
  }).filter(Boolean);
  const backlinks = db.all("SELECT n.id, n.title FROM notebook_links l JOIN notebook n ON n.id = l.note_id WHERE l.kind = 'note' AND l.ref_id = ? ORDER BY n.title", [n.id]);
  const made = tasks('WHERE t.notebook_id = ? ORDER BY t.status = \'done\', t.due_at IS NULL, t.due_at, t.id', [n.id]);
  const { fields, ...rest } = n;
  const proj = n.project_ref ? db.get('SELECT name, project_code FROM projects WHERE id = ?', [n.project_ref]) : null;
  const sec = n.section_id ? db.get('SELECT s.name, s.color, b.name AS book FROM nb_sections s JOIN nb_books b ON b.id = s.book_id WHERE s.id = ?', [n.section_id]) : null;
  return { ...rest, template: nbTemplateKey(n), answers: nbAnswers(n), pinned: !!n.pinned, links, backlinks, tasks: made, project_name: proj?.name || null, project_code: proj?.project_code || null,
    section_name: sec?.name || null, section_color: sec?.color || null, book_name: sec?.book || null };
}
router.get('/notebook/:id', h((req, res) => res.json(nbOut(req, nbGet(req.params.id)))));
// a meeting note made from a meeting (from_meeting: its id): what was written in the meeting's notes and its actions
// (each ticked when its task is done, and opening that task), beside the title, date and attendees given
function nbFromMeeting(b) {
  const id = Number(b?.from_meeting); if (!id) return b;
  const m = db.get('SELECT * FROM meetings WHERE id = ?', [id]); if (!m) return b;
  const given = typeof b.fields === 'string' ? (() => { try { return JSON.parse(b.fields); } catch { return {}; } })() : { ...(b.fields || {}) };
  if (!given.attendees && m.attendees) given.attendees = m.attendees;
  if (!given.notes && m.notes) given.notes = m.notes;
  const acts = meetingActions(m.id);
  if (acts.length && !(Array.isArray(given.actions) && given.actions.length)) given.actions = acts.map((a) => ({ text: a.title, done: a.status === 'done', task_id: a.id }));
  return { ...b, fields: given };
}
router.post('/notebook', h((req, res) => {
  const { sections } = nbEnsure(req); const f = nbPlace(req, nbFields(nbFromMeeting(req.body), true), null);
  // made elsewhere (a meeting, a task): the section named as its category (Meetings…), else their first
  if (!f.section_id) f.section_id = f.parent_id ? db.get('SELECT section_id FROM notebook WHERE id = ?', [f.parent_id]).section_id
    : (f.category && sections.find((s) => s.name.toLowerCase() === f.category.toLowerCase())?.id) || sections[0].id;
  if (!('sort' in f)) f.sort = f.parent_id ? (db.get('SELECT max(sort) AS m FROM notebook WHERE parent_id = ? OR id = ?', [f.parent_id, f.parent_id])?.m ?? 0) + 0.001 : nbNextSort('notebook WHERE section_id = ?', [f.section_id]);
  if (nbOwner(req)) f.edited_by = nbOwner(req);
  res.status(201).json(nbOut(req, insertRow('notebook', f)));
}));
router.patch('/notebook/:id', h((req, res) => {
  const old = nbGet(req.params.id); nbMustEdit(req, old); const f = nbPlace(req, nbFields(req.body, false, old), old); if (!Object.keys(f).length) return res.json(nbOut(req, old));
  // moving or ordering a page isn't changing it: its "last changed" stays
  const moveOnly = Object.keys(f).every((k) => ['section_id', 'parent_id', 'sort'].includes(k));
  // moving or ordering a shared page is the owner's, like deleting it (a page someone added themselves stays theirs to move)
  const moves = ['section_id', 'parent_id', 'sort'].some((k) => k in f && (f[k] ?? null) !== (old[k] ?? null));
  if (moves && !nbCanDelete(req, old)) throw new HttpError(403, 'Only the owner of this notebook can move its pages');
  if (moves && 'section_id' in f && f.section_id !== old.section_id && db.all('SELECT * FROM notebook WHERE parent_id = ?', [old.id]).some((c) => !nbCanDelete(req, c))) throw new HttpError(403, 'Its subpages are the notebook owner\'s: only the owner can move them');
  // 🤝 a shared page changed by someone else since it was opened: not saved over (base: its last change as the page had it)
  const acc = nbOwner(req);
  if (!moveOnly && acc && req.body?.base && old.updated_at !== req.body.base && old.edited_by && old.edited_by !== acc) {
    throw new HttpError(409, `${nbAccountName(old.edited_by) || 'Someone'} changed this page at ${new Date(old.updated_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}: reload it to see their changes before you carry on`);
  }
  if (!moveOnly && acc) f.edited_by = acc;
  const n = db.tx(() => {
    const r = updateRow('notebook', Number(req.params.id), moveOnly ? f : { ...f, updated_at: nowIso() });
    if ('section_id' in f && f.section_id !== old.section_id) db.run('UPDATE notebook SET section_id = ? WHERE parent_id = ?', [f.section_id, old.id]); // its subpages go with it
    return r;
  });
  res.json(nbOut(req, n));
}));
router.delete('/notebook/:id', h((req, res) => {
  const n = nbGet(req.params.id); nbMustEdit(req, n);
  if (!nbCanDelete(req, n)) throw new HttpError(403, 'Only the owner of this notebook can delete its pages');
  db.tx(() => nbDeletePage(n.id)); // its subpages become pages of the section
  res.status(204).end();
}));
// a link to another note, a task or a meeting (one it can see)
router.post('/notebook/:id/links', h((req, res) => {
  nbMustEdit(req, nbGet(req.params.id));
  const n = nbGet(req.params.id); const kind = String(req.body?.kind || ''); const ref = Number(req.body?.ref_id);
  if (!['note', 'task', 'meeting'].includes(kind) || !Number.isInteger(ref)) throw new HttpError(400, 'A note, a task or a meeting to link to');
  if (kind === 'note' && ref === n.id) throw new HttpError(400, 'A note can\'t link to itself');
  const there = kind === 'note' ? db.get('SELECT id FROM notebook WHERE id = ?', [ref]) : kind === 'task' ? db.get('SELECT id FROM tasks WHERE id = ?', [ref]) : db.get('SELECT id FROM meetings WHERE id = ?', [ref]);
  if (!there) throw notFound(kind === 'note' ? 'Note' : kind === 'task' ? 'Task' : 'Meeting');
  db.run('INSERT OR IGNORE INTO notebook_links (note_id, kind, ref_id) VALUES (?, ?, ?)', [n.id, kind, ref]);
  db.run('UPDATE notebook SET updated_at = ? WHERE id = ?', [nowIso(), n.id]);
  res.status(201).json(nbOut(req, nbGet(n.id)));
}));
router.delete('/notebook/:id/links/:linkId', h((req, res) => {
  nbMustEdit(req, nbGet(req.params.id));
  const n = nbGet(req.params.id); db.run('DELETE FROM notebook_links WHERE id = ? AND note_id = ?', [Number(req.params.linkId), n.id]);
  res.json(nbOut(req, nbGet(n.id)));
}));
// ✅ tasks from a note: one (title, due date, priority, owner, project), or each ☐ line not made into one yet (its
// [→ task] mark then); ordinary tasks, in the Tasks list, linked back to the note
router.post('/notebook/:id/tasks', h((req, res) => {
  nbMustEdit(req, nbGet(req.params.id));
  const n = nbGet(req.params.id); const b = req.body || {};
  // checklist items: every open one with no task yet, or the one given ({ field, index }) — each a task, the item
  // then linked to it (its !priority and @date kept)
  if (b.from_checklist || b.item) {
    const tpl = nbTemplateKey(n); const answers = nbAnswers(n); const made = [];
    const items = NBT.checklistItems(tpl, answers).filter(({ field, index, item }) => String(item.text).trim() && !item.task_id && (b.item ? b.item.field === field && Number(b.item.index) === index : !item.done));
    if (!items.length) throw new HttpError(400, b.item ? 'That item is empty, or already a task' : 'No open checklist items to make into tasks (fill one in, or untick it)');
    db.tx(() => {
      for (const { label, item } of items) {
        const q = parseQuick(item.text.trim());
        const t = insertRow('tasks', { title: q.title || item.text.trim(), priority: q.priority, recurrence: q.recurrence, due_at: toDueIso(q.due_at), description: `From the note “${n.title}” (📓 Notebook) — ${label}.`, sort_order: nextSortOrder(null), notebook_id: n.id });
        item.task_id = t.id; made.push(normTask(t));
      }
      updateRow('notebook', n.id, { fields: JSON.stringify(answers), body: NBT.toText(tpl, answers), updated_at: nowIso() });
    });
    return res.status(201).json({ ...nbOut(req, nbGet(n.id)), made });
  }
  const title = String(b.title || '').trim(); if (!title) throw new HttpError(400, 'Give the task a title');
  const q = parseQuick(title); const projectId = b.project_id ? Number(b.project_id) : null;
  if (projectId && !db.get('SELECT id FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
  const t = insertRow('tasks', { title: q.title || title, priority: [1, 2, 3, 4].includes(Number(b.priority)) ? Number(b.priority) : q.priority, recurrence: q.recurrence,
    due_at: toDueIso(b.due_at || q.due_at), owner: String(b.owner || '').trim() || undefined, project_id: projectId, sort_order: nextSortOrder(projectId),
    description: String(b.description || '').trim() || `From the note “${n.title}” (📓 Notebook).`, notebook_id: n.id });
  db.run('UPDATE notebook SET updated_at = ? WHERE id = ?', [nowIso(), n.id]);
  res.status(201).json({ ...nbOut(req, nbGet(n.id)), made: [normTask(t)] });
}));

// 📝 quick notes still to sort (on neither a task nor a project)
router.get('/notes/inbox', h((req, res) => {
  res.json(db.all('SELECT * FROM notes WHERE project_id IS NULL AND task_id IS NULL ORDER BY created_at DESC'));
}));

// 📝 a quick note assigned: onto a task, a project, or as a new task ({ task_id } | { project_id } | { new_task: { title, project_id } }).
// A title of its own goes into the note's first line ('Quick Note …' adds nothing: the note keeps its time);
// [ ] lines become tasks, as for a note written there.
const AUTO_NOTE_TITLE = /^Quick Note \d{2}\/\d{2}\/\d{2} \d{2}:\d{2}$/;
router.post('/notes/:id/assign', h((req, res) => {
  const n = db.get('SELECT * FROM notes WHERE id = ?', [req.params.id]);
  if (!n) throw notFound('Note');
  const body = n.title && !AUTO_NOTE_TITLE.test(n.title) ? `${n.title}\n${n.body}` : n.body;
  const newTask = req.body.new_task && typeof req.body.new_task === 'object' ? req.body.new_task : null;
  const result = db.tx(() => {
    let projectId = null; let taskId = null; let task = null;
    if (newTask) {
      const q = parseQuick(String(newTask.title || '').trim());
      if (!q.title) throw new HttpError(400, 'The new task needs a title');
      projectId = newTask.project_id || null;
      if (projectId && !db.get('SELECT 1 FROM projects WHERE id = ?', [projectId])) throw notFound('Project');
      task = insertRow('tasks', { project_id: projectId, title: q.title, priority: q.priority, recurrence: q.recurrence, due_at: toDueIso(q.due_at), sort_order: nextSortOrder(projectId) });
      taskId = task.id;
    } else if (req.body.task_id) {
      const t = db.get('SELECT id, project_id FROM tasks WHERE id = ?', [req.body.task_id]);
      if (!t) throw notFound('Task');
      taskId = t.id; projectId = t.project_id;
    } else if (req.body.project_id) {
      if (!db.get('SELECT 1 FROM projects WHERE id = ?', [req.body.project_id])) throw notFound('Project');
      projectId = Number(req.body.project_id);
    } else throw new HttpError(400, 'Choose a task, a new task or a project for the note');
    const { text, created } = tasksFromNote(body, projectId, taskId);
    const note = fresh('notes', updateRow('notes', n.id, { project_id: projectId, task_id: taskId, body: text }));
    return { ...note, created_tasks: created, task: task ? normTask(fresh('tasks', task)) : null };
  });
  res.json(result);
}));

router.patch('/notes/:id', h((req, res) => {
  const f = pick(req.body, ['body', 'title']);
  if ('body' in f) { f.body = String(f.body ?? '').replace(/\r\n?/g, '\n').trim(); if (!f.body) throw new HttpError(400, 'A note needs some text (delete it instead)'); }
  const row = fresh('notes', updateRow('notes', req.params.id, f));
  if (!row) throw notFound('Note');
  res.json(row);
}));

router.delete('/notes/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM notes WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Note');
  res.status(204).end();
}));

// ------------------------------------------------------------------ reminders

const REMINDER_SELECT = `
  SELECT r.*, t.title AS task_title, t.due_at AS task_due_at, t.status AS task_status,
         p.name AS project_name
  FROM reminders r
  LEFT JOIN tasks t ON t.id = r.task_id
  LEFT JOIN projects p ON p.id = r.project_id`;

router.get('/reminders', h((req, res) => {
  res.json(db.all(`${REMINDER_SELECT} WHERE r.status = 'pending' ORDER BY r.remind_at`));
}));

router.post('/reminders', h((req, res) => {
  const remindAt = toIso(req.body.remind_at, 'remind_at');
  if (!remindAt) throw new HttpError(400, 'remind_at is required');
  let projectId = req.body.project_id || null;
  const taskId = req.body.task_id || null;
  if (taskId) {
    const t = db.get('SELECT project_id FROM tasks WHERE id = ?', [taskId]);
    if (!t) throw notFound('Task');
    projectId = t.project_id;
  }
  res.status(201).json(insertRow('reminders', {
    project_id: projectId, task_id: taskId, remind_at: remindAt, message: req.body.message || null,
  }));
}));

// Body: { action: 'dismiss' } or { action: 'snooze', minutes: 10 }
router.patch('/reminders/:id', h((req, res) => {
  let row;
  if (req.body.action === 'dismiss') {
    row = updateRow('reminders', req.params.id, { status: 'dismissed' });
  } else if (req.body.action === 'snooze') {
    const minutes = Math.max(1, Number(req.body.minutes) || 10);
    row = db.get(`UPDATE reminders SET remind_at = ?, snooze_count = snooze_count + 1, status = 'pending'
                  WHERE id = ? RETURNING *`, [nowIso(minutes * 60000), req.params.id]);
  } else {
    row = updateRow('reminders', req.params.id, pick(req.body, ['remind_at', 'message']));
  }
  if (!row) throw notFound('Reminder');
  res.json(fresh('reminders', row));
}));

router.delete('/reminders/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM reminders WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Reminder');
  res.status(204).end();
}));

// Polled by the browser: reminders that are due now, plus task due-date alerts.
router.get('/alerts', h((req, res) => {
  const now = nowIso();
  res.json({
    now,
    reminders: db.all(`${REMINDER_SELECT} WHERE r.status = 'pending' AND r.remind_at <= ? ORDER BY r.remind_at`, [now]),
    due_tasks: ownWork(tasks(`WHERE t.status <> 'done' AND (p.id IS NULL OR p.status IN ('active', 'on_hold'))
      AND t.due_at IS NOT NULL AND t.due_at <= ? ORDER BY t.due_at`, [nowIso(24 * 3600 * 1000)])),
  });
}));

// ------------------------------------------------------------------ dashboard

router.get('/dashboard', h((req, res) => {
  // Day boundaries in the PC's local time zone.
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dayStart = (n) => new Date(today.getTime() + n * 86400000).toISOString();
  const now = nowIso();
  const base = "WHERE t.status <> 'done' AND (p.id IS NULL OR p.status IN ('active', 'on_hold'))";
  res.json({
    overdue: ownWork(tasks(`${base} AND t.due_at < ? ORDER BY t.due_at`, [now])),
    today: ownWork(tasks(`${base} AND t.due_at >= ? AND t.due_at < ? ORDER BY t.due_at`, [now, dayStart(1)])),
    week: ownWork(tasks(`${base} AND t.due_at >= ? AND t.due_at < ? ORDER BY t.due_at`, [dayStart(1), dayStart(8)])),
    high_priority: ownWork(tasks(`${base} AND t.priority >= 3 ORDER BY t.priority DESC, t.due_at IS NULL, t.due_at`)),
    blocked: ownWork(tasks(`${base} AND t.status = 'blocked' ORDER BY t.priority DESC, t.due_at IS NULL, t.due_at`)),
    waiting: ownWork(tasks(`${base} AND t.waiting_on IS NOT NULL ORDER BY t.waiting_on COLLATE NOCASE, t.waiting_since`)),
    ideas: db.get(`SELECT count(*) AS open, coalesce(sum(cost), 0) AS cost FROM ideas
      WHERE status IN ('new', 'reviewing', 'approved')`),
    meetings: meetingList(`m.held_at >= ? AND m.held_at < ? AND (p.id IS NULL OR p.status <> 'archived')`,
      [dayStart(0), dayStart(8)], 'm.held_at, m.id'),
    // 🗓 this week's meetings, Monday to Sunday (Home's focus shows today's and the rest of the week's)
    // (the week and day picked on Home's focus: this week and today unless others are asked for)
    meetings_week: (() => { const mon = new Date(`${fxDate(req.query.fx_week) ? mondayOf(new Date(`${req.query.fx_week}T12:00:00`)) : mondayOf()}T00:00:00`); const sun = new Date(mon); sun.setDate(sun.getDate() + 7);
      return meetingList(`m.held_at >= ? AND m.held_at < ? AND (p.id IS NULL OR p.status <> 'archived')`, [mon.toISOString(), sun.toISOString()], 'm.held_at, m.id'); })(),
    meetings_day: (() => { const d0 = new Date(`${fxDate(req.query.fx_day) || localDay()}T00:00:00`); const d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
      return meetingList(`m.held_at >= ? AND m.held_at < ? AND (p.id IS NULL OR p.status <> 'archived')`, [d0.toISOString(), d1.toISOString()], 'm.held_at, m.id'); })(),
    // 📅 the account's own Outlook events (if a calendar is linked), the same day and week
    outlook_week: (() => { const mon = new Date(`${fxDate(req.query.fx_week) ? mondayOf(new Date(`${req.query.fx_week}T12:00:00`)) : mondayOf()}T00:00:00`); const sun = new Date(mon); sun.setDate(sun.getDate() + 7);
      return outlookFor(nbOwner(req), mon.toISOString(), sun.toISOString()); })(),
    outlook_day: (() => { const d0 = new Date(`${fxDate(req.query.fx_day) || localDay()}T00:00:00`); const d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
      return outlookFor(nbOwner(req), d0.toISOString(), d1.toISOString()); })(),
    // 🎯 the focus typed in: the person shown (or the account's own), for the day and week picked
    focus_items: focusItems(focusPerson(req, req.query.focus_person || undefined), { day: req.query.fx_day, week: req.query.fx_week }),
    recent_notes: db.all(`SELECT n.*, p.name AS project_name, t.title AS task_title FROM notes n
      LEFT JOIN projects p ON p.id = n.project_id LEFT JOIN tasks t ON t.id = n.task_id
      WHERE n.project_id IS NOT NULL OR n.task_id IS NOT NULL ORDER BY n.created_at DESC LIMIT 15`),
    // 📝 quick notes still to sort
    quick_notes: db.all('SELECT * FROM notes WHERE project_id IS NULL AND task_id IS NULL ORDER BY created_at DESC'),
    reminders: db.all(`${REMINDER_SELECT} WHERE r.status = 'pending' ORDER BY r.remind_at LIMIT 20`),
    focus: focusFor(req.query.focus_person || null),
  });
}));
// 🎯 today's and this week's focus — everyone's, or one person's (the tasks they own, the projects they lead)
function focusFor(person) {
  const all = tasks("WHERE t.status <> 'done' AND (p.id IS NULL OR p.status = 'active')");
  const projs = db.all(`SELECT p.*, (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'done' AND t.due_at < ?) AS overdue_count,
      (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'blocked') AS blocked_count,
      (SELECT json_object('name', ph.name, 'due_at', ph.due_at) FROM project_phases ph WHERE ph.project_id = p.id AND ph.status = 'open' ORDER BY ph.sort_order, ph.id LIMIT 1) AS current_phase
    FROM projects p WHERE p.status = 'active'`, [nowIso()]).map((p) => ({ ...p, current_phase: parseJson(p.current_phase) }));
  const mine = (owner) => !person || ownsTask(owner, person);
  const openByProj = new Map(); for (const t of all) if (t.project_id) (openByProj.get(t.project_id) || openByProj.set(t.project_id, []).get(t.project_id)).push(t);
  const f = focusOf({ tasks: all.filter((t) => mine(t.owner)), projects: projs.filter((p) => !person || ownsTask(p.leader, person)) });
  for (const x of f.week) if (x.kind === 'project' && !x.next_action) x.next_auto = autoNext(openByProj.get(x.id) || []);
  return { person, ...f };
}

// ------------------------------------------------------------------ ideation

const IDEA_FIELDS = ['title', 'description', 'submitted_by', 'area_id', 'priority', 'due_at', 'cost', 'status', 'impact', 'effort', 'proposed_solution', 'resolution', 'benefit'];
const IDEA_SELECT = `
  SELECT i.*, a.name AS area_name, p.name AS project_name,
         (SELECT count(*) FROM idea_notes n WHERE n.idea_id = i.id) AS note_count,
         (SELECT max(created_at) FROM idea_notes n WHERE n.idea_id = i.id) AS last_note_at
  FROM ideas i LEFT JOIN areas a ON a.id = i.area_id LEFT JOIN projects p ON p.id = i.project_id`;
const OPEN_IDEA = "i.status IN ('new', 'reviewing', 'approved')";

// The submission date (created_at) can be set back: a date keeps the time of day it had (now
// for a new idea); not in the future.
function submittedAt(v, current) {
  const s = String(v ?? '').trim();
  if (!s) throw new HttpError(400, 'The submission date can\'t be blank');
  let at;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const t = current ? new Date(current) : new Date();
    const [y, m, d] = s.split('-').map(Number);
    at = new Date(y, m - 1, d, t.getHours(), t.getMinutes(), t.getSeconds());
  } else at = new Date(s);
  if (Number.isNaN(at.getTime())) throw new HttpError(400, 'Invalid submission date');
  if (at > new Date(Date.now() + 60000)) throw new HttpError(400, 'The submission date can\'t be in the future');
  return at.toISOString();
}
function ideaFields(body, current = null) {
  const f = pick(body, IDEA_FIELDS);
  if (body.submitted_at !== undefined) f.created_at = submittedAt(body.submitted_at, current);
  if (f.status === 'escalated') throw new HttpError(400, 'Use "Escalate to project" to escalate an idea');
  if (f.title !== undefined && !String(f.title || '').trim()) throw new HttpError(400, 'Idea name is required');
  return f;
}

router.get('/ideas', h((req, res) => {
  const where = [];
  const params = [];
  const status = req.query.status || 'open';
  if (status === 'open') where.push(OPEN_IDEA);
  else if (status !== 'all') { where.push('i.status = ?'); params.push(status); }
  if (req.query.area_id) { where.push('i.area_id = ?'); params.push(req.query.area_id); }
  if (req.query.q) {
    const q = `%${String(req.query.q).trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push("(i.title LIKE ? ESCAPE '\\' OR i.description LIKE ? ESCAPE '\\' OR i.proposed_solution LIKE ? ESCAPE '\\' OR i.ref LIKE ? ESCAPE '\\' OR i.submitted_by LIKE ? ESCAPE '\\')");
    params.push(q, q, q, q, q);
  }
  res.json(db.all(`${IDEA_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY i.id DESC`, params));
}));

// Distinct submitters, for the "Submitted by" suggestions.
router.get('/ideas/submitters', h((req, res) => {
  res.json(db.all(`SELECT submitted_by AS name, max(created_at) AS last FROM ideas
    WHERE coalesce(trim(submitted_by), '') <> '' GROUP BY submitted_by COLLATE NOCASE ORDER BY last DESC`).map((r) => r.name));
}));

router.post('/ideas', h((req, res) => {
  const fields = ideaFields(req.body);
  if (!fields.title) throw new HttpError(400, 'Idea name is required');
  if (req.body.submitted_at !== undefined && !String(req.body.submitted_at).trim()) delete fields.created_at;
  const idea = fresh('ideas', insertRow('ideas', fields));
  res.status(201).json(db.get(`${IDEA_SELECT} WHERE i.id = ?`, [idea.id]));
}));

router.get('/ideas/:id', h((req, res) => {
  const idea = db.get(`${IDEA_SELECT} WHERE i.id = ?`, [req.params.id]);
  if (!idea) throw notFound('Idea');
  const history = db.all(
    "SELECT * FROM audit_log WHERE table_name = 'ideas' AND record_id = ? ORDER BY changed_at DESC, id DESC", [idea.id])
    .map(normAudit);
  res.json({
    ...idea,
    notes: db.all('SELECT * FROM idea_notes WHERE idea_id = ? ORDER BY created_at DESC, id DESC', [idea.id]),
    history: history.map((e) => ({ at: e.changed_at, text: describeAudit(e) })).filter((e) => e.text),
  });
}));

router.patch('/ideas/:id', h((req, res) => {
  const current = db.get('SELECT status, created_at FROM ideas WHERE id = ?', [req.params.id]);
  if (!current) throw notFound('Idea');
  const fields = ideaFields(req.body, current.created_at);
  if (current.status === 'escalated' && fields.status) throw new HttpError(400, 'This idea has already been escalated to a project');
  updateRow('ideas', req.params.id, fields);
  res.json(db.get(`${IDEA_SELECT} WHERE i.id = ?`, [req.params.id]));
}));

router.delete('/ideas/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM ideas WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Idea');
  res.status(204).end();
}));

router.post('/ideas/:id/notes', h((req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw new HttpError(400, 'Note text is required');
  if (!db.get('SELECT 1 FROM ideas WHERE id = ?', [req.params.id])) throw notFound('Idea');
  res.status(201).json(insertRow('idea_notes', { idea_id: req.params.id, body }));
}));

// ✎ an idea's note, changed (its history keeps what it said)
router.patch('/idea-notes/:id', h((req, res) => {
  const body = String(req.body?.body ?? '').replace(/\r\n?/g, '\n').trim();
  if (!body) throw new HttpError(400, 'A note needs some text (delete it instead)');
  const row = fresh('idea_notes', updateRow('idea_notes', req.params.id, { body }));
  if (!row) throw notFound('Note');
  res.json(row);
}));

router.delete('/idea-notes/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM idea_notes WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Note');
  res.status(204).end();
}));

// Turns an idea into a full project: copies its details and notes, and links the two.
router.post('/ideas/:id/escalate', h((req, res) => {
  const project = db.tx(() => {
    const idea = db.get(`${IDEA_SELECT} WHERE i.id = ?`, [req.params.id]);
    if (!idea) throw notFound('Idea');
    if (idea.status === 'escalated') throw new HttpError(400, `${idea.ref} has already been escalated`);
    const currency = getSettings().currency;
    const summary = [
      `Escalated from ${idea.ref} "${idea.title}".`,
      idea.submitted_by && `Submitted by: ${idea.submitted_by}`,
      idea.proposed_solution && `Proposed solution: ${idea.proposed_solution}`,
      idea.benefit && `Benefit: ${idea.benefit}`,
      idea.area_name && `Area: ${idea.area_name}`,
      idea.cost !== null && `Estimated cost: ${currency}${idea.cost.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      `Raised: ${new Date(idea.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
    ].filter(Boolean).join('\n');
    const p = createProject({
      ...Object.fromEntries(CHARTER_TEXT.map((k) => [k, req.body[k]])),
      problem: req.body.problem !== undefined ? req.body.problem : idea.description,
      name: req.body.name || idea.title,
      description: req.body.description !== undefined ? req.body.description : idea.description,
      priority: req.body.priority || idea.priority,
      due_at: req.body.due_at !== undefined ? req.body.due_at : idea.due_at,
      budget: req.body.budget !== undefined ? req.body.budget : idea.cost,
      start_date: req.body.start_date,
      baseline_tasks: req.body.baseline_tasks,
      set_baseline: req.body.set_baseline,
    });
    // Notes keep their original time stamps so the project history reads in order.
    db.run('INSERT INTO notes (project_id, body, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [p.id, summary, idea.created_at, idea.created_at]);
    if (req.body.copy_notes !== false) {
      for (const n of db.all('SELECT * FROM idea_notes WHERE idea_id = ? ORDER BY created_at, id', [idea.id])) {
        db.run('INSERT INTO notes (project_id, body, created_at, updated_at) VALUES (?, ?, ?, ?)',
          [p.id, `[${idea.ref}] ${n.body}`, n.created_at, n.created_at]);
      }
    }
    db.run("UPDATE ideas SET status = 'escalated', project_id = ? WHERE id = ?", [p.id, idea.id]);
    return p;
  });
  log.info(`Idea ${req.params.id} escalated to project ${project.id}`);
  res.status(201).json(normProject(project));
}));

// ------------------------------------------------------------------ weekly KPIs

const kpi = require('./kpi');
const a3layout = require('./a3layout');
const zlibSync = require('zlib');
const kpiMeta = (r) => ({ id: r.id, week: r.week, year: r.year, month: r.month, source_name: r.source_name, source_modified: r.source_modified,
  loaded_at: r.updated_at, exported_at: r.exported_at, exported_to: r.exported_to, origin: r.origin === 'ci' ? 'ci' : 'excel' });
// The last workbook loaded is kept as the template for A3s SITHUB builds itself.
const KPI_TEMPLATE = path.join(config.dataDir, 'kpi', 'template.xlsm');

function storeWeek(buf, sourceName, sourceModified) {
  const set = getSettings();
  let w;
  try {
    w = kpi.loadWeek(buf, { a3Sheet: set.kpi_a3_sheet, dbSheet: set.kpi_db_sheet, weekCell: set.kpi_week_cell });
  } catch (err) { throw new HttpError(400, err.message); }
  const row = {
    week: w.week, year: w.year, month: w.month, source_name: sourceName || null, source_modified: sourceModified || null,
    model: zlibSync.gzipSync(JSON.stringify({ views: w.views, values: w.values, sheets: w.sheets, errors: w.errors })).toString('base64'),
    pkg: w.pkg.toString('base64'), updated_at: nowIso(),
  };
  const old = db.get('SELECT id FROM kpi_snapshots WHERE week = ?', [w.week]);
  const saved = old ? fresh('kpi_snapshots', updateRow('kpi_snapshots', old.id, { ...row, origin: 'excel', exported_at: null, exported_to: null })) : insertRow('kpi_snapshots', { ...row, origin: 'excel' });
  try { fs.mkdirSync(path.dirname(KPI_TEMPLATE), { recursive: true }); fs.writeFileSync(KPI_TEMPLATE, buf); setSetting('kpi_template_week', w.week); } catch (err) { log.warn('Could not keep the workbook as the A3 template', err.message); }
  log.info(`KPI week ${w.week} ${old ? 'reloaded' : 'loaded'}`, { from: sourceName });
  return { ...kpiMeta(saved), replaced: !!old, errors: w.errors };
}

router.get('/kpi/snapshots', h((req, res) => {
  res.json(db.all('SELECT * FROM kpi_snapshots ORDER BY year DESC, week DESC').map(kpiMeta));
}));

router.get('/kpi/snapshots/:id', h((req, res) => {
  const r = db.get('SELECT * FROM kpi_snapshots WHERE id = ?', [req.params.id]);
  if (!r) throw notFound('Week');
  const edits = kpiEdits(r.week);
  // a week with no typed text of its own can start from the last earlier week that has some
  const textFrom = Object.values(edits).some((e) => e.text !== null) ? null
    : db.get("SELECT week FROM kpi_edits WHERE text IS NOT NULL AND week < ? ORDER BY week DESC LIMIT 1", [r.week])?.week || null;
  const notes = db.get('SELECT text, updated_at FROM kpi_notes WHERE week = ?', [r.week]);
  const model = JSON.parse(zlibSync.gunzipSync(Buffer.from(r.model, 'base64')).toString('utf8'));
  if (model.views?.a3) model.views.a3 = a3View(model.views.a3, r.week);
  // 📰 the commentary: its boxes edited in the commentary editor; laid out from what was written there, when it was
  let commentary = null; let shownEdits = edits;
  if (model.views?.a3?.edit) {
    try {
      const w = weekA3(r); const c = w.commentary();
      const rects = a3layout.areas(c.doc);
      if (rects.length) {
        const patch = c.stored ? kpi.packageCells(c.laidOut().pkg, model.views.a3) : { cells: model.views.a3.cells.filter(() => true), styles: model.views.a3.styles };
        model.views.a3 = a3layout.mergeView(model.views.a3, patch, rects);
        // 📝 the complaints written up: their box drawn even when empty (a week with none), to be written in
        const wus = c.doc.columns.flatMap((col) => col.sections.flatMap((s) => s.items.filter((it) => it.writeup).map((it) => it.writeup.ref)));
        const v = model.views.a3;
        const missing = wus.filter((ref) => !v.cells.some((x) => `${kpi.colLettersOf(x[1])}${x[0]}` === ref));
        if (missing.length) {
          const pc = kpi.packageCells(w.laid, v, new Set(missing));
          for (const cell of pc.cells.filter((x) => missing.includes(`${kpi.colLettersOf(x[1])}${x[0]}`))) {
            let si = v.styles.indexOf(pc.styles[cell[3]]); if (si < 0) { si = v.styles.length; v.styles.push(pc.styles[cell[3]]); }
            v.cells.push([...cell.slice(0, 3), si, ...cell.slice(4)]);
          }
        }
        for (const ref of wus) v.edit[ref] = 'c';
        if (c.stored) { const owns = a3layout.owns(c.doc); shownEdits = Object.fromEntries(Object.entries(edits).filter(([ref]) => !owns(ref))); }
        commentary = { stored: !!c.stored, stale: c.stale, overflow: c.stored ? c.laidOut().overflow : [], updated_at: c.stored?.updated_at || null, updated_by: c.stored?.updated_by || null };
      }
    } catch (err) { log.warn(`The commentary of ${r.week} couldn't be read`, err.message); }
  }
  res.json({ ...kpiMeta(r), ...model, edits: shownEdits, commentary, text_from: textFrom,
    notes: notes ? { text: notes.text, updated_at: notes.updated_at } : null });
}));

// ---- changes made by hand on a week's A3 (typed text, KPI colours) ----
const KPI_COLORS = { green: '00B050', yellow: 'FFC000', orange: 'FFC000', red: 'FF0000' };
// ➕ Rows added to lists on a week's A3, in the order added.
const addedRows = (week) => db.all('SELECT src_row, row, col_left, col_right FROM kpi_rows_added WHERE week = ? ORDER BY id', [week]);
const snapshotA3Raw = (r) => JSON.parse(zlibSync.gunzipSync(Buffer.from(r.model, 'base64')).toString('utf8')).views?.a3 || null;
const snapshotA3 = (week) => {
  const r = db.get('SELECT model FROM kpi_snapshots WHERE week = ?', [week]);
  const a3 = r ? JSON.parse(zlibSync.gunzipSync(Buffer.from(r.model, 'base64')).toString('utf8')).views?.a3 : null;
  return a3 ? a3View(a3, week) : null;
};
// ⇔ Boxes joined by hand on the A3 (for the template, so every week): ['D40:H40', …]
const kpiJoins = () => { const j = parseJson(getSetting('kpi_a3_joins')); return Array.isArray(j) ? j : []; };
// The A3 as edited: the joins, the rows added this week (laid out like the list's last row, joins and
// all), then the joins again for the added rows themselves.
const a3View = (a3, week) => kpi.withJoins(kpi.withAddedRows(kpi.withJoins(a3, kpiJoins()), addedRows(week)), kpiJoins());
const kpiEdits = (week) => Object.fromEntries(db.all('SELECT ref, text, color, size FROM kpi_edits WHERE week = ? ORDER BY ref', [week]).map((e) => [e.ref.toUpperCase(), { text: e.text, color: e.color, ...(e.size ? { size: e.size } : {}) }]));
function setKpiEdit(week, ref, f) {
  const old = db.get('SELECT * FROM kpi_edits WHERE week = ? AND ref = ?', [week, ref]);
  // the workbook's text back: no size of its own either
  if ('text' in f && f.text === null && !('size' in f)) f = { ...f, size: null };
  const next = { text: old?.text ?? null, color: old?.color ?? null, size: old?.size ?? null, ...f };
  if (next.text === null && next.color === null && next.size === null) { if (old) db.run('DELETE FROM kpi_edits WHERE id = ?', [old.id]); return; }
  if (old) updateRow('kpi_edits', old.id, f); else insertRow('kpi_edits', { week, ref, ...next });
}
const editWeek = (raw) => {
  const week = String(raw).trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  if (!db.get('SELECT id FROM kpi_snapshots WHERE week = ?', [week])) throw notFound('Week');
  return week;
};
// { ref, text } changes a typed box (null puts the workbook's text back); { ref, color }
// sets a KPI's colour: green, orange or red (null: as its conditional format gives).
router.put('/kpi/edits/:week', h((req, res) => {
  const week = editWeek(req.params.week);
  const ref = String(req.body.ref || '').trim().toUpperCase();
  if (!/^[A-Z]{1,3}[1-9]\d{0,5}$/.test(ref)) throw new HttpError(400, 'Not a cell reference');
  const f = {};
  if ('text' in req.body) {
    if (req.body.text !== null && typeof req.body.text !== 'string') throw new HttpError(400, 'Text must be text');
    if (req.body.text && req.body.text.length > 5000) throw new HttpError(400, 'That text is too long (5,000 characters at most)');
    f.text = req.body.text === null ? null : req.body.text.replace(/\r\n?/g, '\n');
  }
  if ('color' in req.body) {
    const c = req.body.color === null ? null : KPI_COLORS[String(req.body.color).toLowerCase()] || (Object.values(KPI_COLORS).includes(String(req.body.color).toUpperCase()) ? String(req.body.color).toUpperCase() : undefined);
    if (c === undefined) throw new HttpError(400, 'Colour must be green, yellow or red');
    f.color = c;
  }
  // the size the text is shrunk to so it fits its box (worked out by the page, which measures it)
  if ('size' in req.body) {
    const sz = req.body.size === null || req.body.size === '' ? null : Number(req.body.size);
    if (sz !== null && !(sz >= 4 && sz <= 100)) throw new HttpError(400, 'Font size must be between 4 and 100 pt');
    f.size = sz === null ? null : Math.round(sz * 2) / 2;
  }
  if (!Object.keys(f).length) throw new HttpError(400, 'Nothing to change');
  setKpiEdit(week, ref, f);
  res.json(kpiEdits(week));
}));
// A week's notes (empty text removes them).
router.put('/kpi/notes/:week', h((req, res) => {
  const week = String(req.params.week).trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  const text = typeof req.body.text === 'string' ? req.body.text.replace(/\r\n?/g, '\n') : '';
  if (text.length > 20000) throw new HttpError(400, 'Notes are limited to 20,000 characters');
  const old = db.get('SELECT id FROM kpi_notes WHERE week = ?', [week]);
  if (!text.trim()) { if (old) db.run('DELETE FROM kpi_notes WHERE id = ?', [old.id]); return res.json(null); }
  const row = old ? fresh('kpi_notes', updateRow('kpi_notes', old.id, { text })) : fresh('kpi_notes', insertRow('kpi_notes', { week, text }));
  res.json({ text: row.text, updated_at: row.updated_at });
}));

// Puts the whole week back as it was worked out.
router.delete('/kpi/edits/:week', h((req, res) => {
  const week = editWeek(req.params.week);
  for (const e of db.all('SELECT id FROM kpi_edits WHERE week = ?', [week])) db.run('DELETE FROM kpi_edits WHERE id = ?', [e.id]);
  res.json({});
}));
// (Phase 5 of the A3 revision: adding rows to a list, joining boxes and copying another week's text by hand are gone —
// the commentary editor does them. What was done with them is still read: kpi_rows_added and the kpi_a3_joins setting
// lay out the weeks that used them, and the commentary saved for those weeks has them.)

// 📰 Weeks whose commentary was written with the old tools (text typed in its boxes, rows added) and never opened in
// the commentary editor: their commentary saved as topics, once — only where laying it out again gives the same A3.
// → { converted: [weeks], skipped: [{ week, why }] }. Run when SITHUB starts (and by POST /kpi/commentary-convert).
function convertOldCommentary() {
  const out = { converted: [], skipped: [] };
  for (const r of db.all('SELECT * FROM kpi_snapshots WHERE week NOT IN (SELECT week FROM kpi_commentary) ORDER BY week')) {
    try {
      const w = weekA3(r);
      const c = w.commentary();
      if (!c.doc.columns.length) continue;
      const owns = a3layout.owns(c.doc);
      if (!Object.keys(w.edits).some(owns) && !addedRows(r.week).length) continue; // nothing written with the old tools
      const before = w.edited();
      const rest = Object.fromEntries(Object.entries(w.edits).filter(([ref]) => !owns(ref)));
      const laid = c.laidOut().pkg;
      const diff = a3layout.compare(before, Object.keys(rest).length ? kpi.applyEdits(laid, rest, w.kinds) : laid);
      if (diff.length || c.laidOut().overflow.length) { out.skipped.push({ week: r.week, why: diff.length ? `${diff.length} difference${diff.length === 1 ? '' : 's'}` : 'too long for its column' }); continue; }
      const doc = a3layout.stamp(JSON.parse(JSON.stringify(c.doc)), r.week);
      for (const t of a3layout.topics(doc)) t.it.updated = t.it.updated || r.week;
      insertRow('kpi_commentary', { week: r.week, doc: JSON.stringify({ version: 1, columns: doc.columns }), updated_by: 'SITHUB (from the old editor)', updated_at: nowIso() });
      out.converted.push(r.week);
    } catch (err) { out.skipped.push({ week: r.week, why: err.message }); }
  }
  if (out.converted.length || out.skipped.length) log.info('A3 commentary written with the old tools, saved as topics', out);
  return out;
}
router.post('/kpi/commentary-convert', h((req, res) => res.json(convertOldCommentary())));
setTimeout(() => { try { db.asSystem(() => convertOldCommentary()); } catch (err) { log.warn('Converting the old A3 commentary', err.message); } }, 4000).unref();

// 📦 Reporting history: every week's report as it was (the A3 and Database of each week, loaded or
// built), what was typed and coloured on them, rows added, notes, the figures typed in or adjusted
// by hand, the logged late deliveries, the A3 template and the Quality targets — to move them to
// another install (a new server) without missing a week. Importing only adds and updates: a week the
// install doesn't have is added; one it has too keeps whichever copy was changed last. Nothing is
// removed. (The figures read from the source exports aren't in it: the install reads those itself.)
const KPI_HISTORY_TABLES = {
  kpi_edits: ['week', 'ref'], kpi_notes: ['week'], kpi_rows_added: ['week', 'row', 'col_left'], kpi_commentary: ['week'],
  kpi_manual: ['week'], kpi_overrides: ['week', 'col'],
};
const KPI_HISTORY_SETTINGS = /^(kpi_a3_joins|kpi_a3_labels|kpi_template_week|quality_target_[a-z_]+|quality_title_[a-z_]+)$/;
router.get('/kpi/history', h((req, res) => {
  const tables = Object.fromEntries(Object.keys(KPI_HISTORY_TABLES).map((t) => [t, db.all(`SELECT * FROM ${t} ORDER BY id`).map(({ id, ...rest }) => rest)]));
  const settings = Object.fromEntries(db.all('SELECT key, value FROM settings').filter((r) => KPI_HISTORY_SETTINGS.test(r.key) && r.value !== null && r.value !== '').map((r) => [r.key, r.value]));
  let template = null;
  try { if (fs.existsSync(KPI_TEMPLATE)) template = fs.readFileSync(KPI_TEMPLATE).toString('base64'); } catch { /* none */ }
  const body = {
    kind: 'sithub-reporting-history', version: 1, exported_at: new Date().toISOString(),
    snapshots: db.all('SELECT * FROM kpi_snapshots ORDER BY year, week').map(({ id, ...rest }) => rest),
    tables, otd_entries: db.all('SELECT * FROM otd_entries ORDER BY id').map(({ id, ...rest }) => rest), settings, template,
  };
  res.set('Content-Disposition', `attachment; filename="sithub-reporting-history-${new Date().toISOString().slice(0, 10)}.json"`);
  res.type('application/json').send(JSON.stringify(body));
}));
const newer = (a, b) => String(a || '') > String(b || '');
function mergeKpiHistory(b) {
  if (b?.kind !== 'sithub-reporting-history' || !Array.isArray(b.snapshots)) throw new HttpError(400, 'Not a Reporting history file (export it from Reporting › ⋯ › Export all weeks)');
  const out = { weeks_added: 0, weeks_updated: 0, weeks_kept: 0, rows: 0, otd: 0, settings: 0, template: false };
  const pick = (t, row) => { const cols = new Set(db.all(`PRAGMA table_info(${t})`).map((c) => c.name)); return Object.fromEntries(Object.entries(row || {}).filter(([k]) => cols.has(k) && k !== 'id')); };
  db.tx(() => {
    for (const s of b.snapshots) {
      const row = pick('kpi_snapshots', s);
      if (!row.week || !kpiData.WEEK_RE.test(row.week) || !row.model || !row.pkg) continue;
      const old = db.get('SELECT id, updated_at FROM kpi_snapshots WHERE week = ?', [row.week]);
      if (!old) { insertRow('kpi_snapshots', row); out.weeks_added++; } else if (newer(row.updated_at, old.updated_at)) {
        const { created_at, ...rest } = row; updateRow('kpi_snapshots', old.id, rest); out.weeks_updated++;
      } else out.weeks_kept++;
    }
    for (const [t, key] of Object.entries(KPI_HISTORY_TABLES)) {
      for (const r of Array.isArray(b.tables?.[t]) ? b.tables[t] : []) {
        const row = pick(t, r);
        if (key.some((k) => row[k] === undefined || row[k] === null)) continue;
        const old = db.get(`SELECT id, updated_at FROM ${t} WHERE ${key.map((k) => `${k} = ?`).join(' AND ')}`, key.map((k) => row[k]));
        if (!old) { insertRow(t, row); out.rows++; } else if (newer(row.updated_at, old.updated_at)) { const { created_at, ...rest } = row; updateRow(t, old.id, rest); out.rows++; }
      }
    }
    for (const r of Array.isArray(b.otd_entries) ? b.otd_entries : []) {
      const row = pick('otd_entries', r);
      if (!row.wo || !row.week || !row.type || !row.reason || !row.created_at || !Number.isFinite(Number(row.qty))) continue;
      if (db.get('SELECT 1 FROM otd_entries WHERE wo = ? AND week = ? AND type = ? AND created_at = ?', [row.wo, row.week, row.type, row.created_at])) continue;
      insertRow('otd_entries', row); out.otd++;
    }
    for (const [k, v] of Object.entries(b.settings || {})) {
      if (!KPI_HISTORY_SETTINGS.test(k) || v === null || v === '') continue;
      if (db.get("SELECT 1 FROM settings WHERE key = ? AND value IS NOT NULL AND value <> ''", [k])) continue; // this install's own is kept
      db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, String(v)]); out.settings++;
    }
  });
  if (b.template && !fs.existsSync(KPI_TEMPLATE)) {
    try { fs.mkdirSync(path.dirname(KPI_TEMPLATE), { recursive: true }); fs.writeFileSync(KPI_TEMPLATE, Buffer.from(b.template, 'base64')); out.template = true; } catch (err) { log.warn('Could not keep the imported A3 template', err.message); }
  }
  if (out.otd) otdEntry.sync();
  log.info('Reporting history imported', out);
  return out;
}
// (weeks brought in with commentary written the old way are saved as topics straight away)
router.post('/kpi/history', express.json({ limit: '1gb' }), h((req, res) => { const r = mergeKpiHistory(req.body); convertOldCommentary(); res.json(r); }));

router.delete('/kpi/snapshots/:id', h((req, res) => {
  if (!db.run('DELETE FROM kpi_snapshots WHERE id = ?', [req.params.id]).changes) throw notFound('Week');
  res.status(204).end();
}));

// Load the week the workbook is showing: an uploaded copy…
router.post('/kpi/load', express.raw({ type: '*/*', limit: '200mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the workbook to load');
  const name = fileNameHeader(req, 'workbook.xlsm');
  if (!/\.xls[xm]$/i.test(name)) throw new HttpError(400, 'Choose an Excel workbook (.xlsx or .xlsm)');
  res.status(201).json(storeWeek(req.body, name, req.get('X-File-Modified') || null));
}));

// …or straight from where it's saved (e.g. on the S: drive).
router.post('/kpi/load-path', h((req, res) => {
  const file = String(req.body.path || getSettings().kpi_workbook_path || '').trim().replace(/^"|"$/g, '');
  if (!file) throw new HttpError(400, 'Set where the workbook is saved first');
  if (!/\.xls[xm]$/i.test(file)) throw new HttpError(400, 'That isn\'t an Excel workbook (.xlsx or .xlsm)');
  let buf; let stat;
  try { stat = fs.statSync(file); buf = fs.readFileSync(file); } catch (err) {
    throw new HttpError(400, err.code === 'ENOENT' ? `Can't find ${file}` : err.code === 'EBUSY' || err.code === 'EPERM' ? `${file} is locked — close it in Excel, or save and try again` : `Can't open ${file}: ${err.message}`);
  }
  res.status(201).json(storeWeek(buf, path.basename(file), stat.mtime.toISOString()));
}));

// ---- KPIs worked out from the source files ------------------------------------------------

const kpiData = require('./kpidata');
// ♻ scrap from consumption or machine rejections: automatic only takes consumption while its export is linked
kpiData.useScrapPref(() => { const s = getSettings(); const p = s.kpi_scrap_from || 'auto'; return p === 'auto' && !String(s.kpi_src_consumption || '').trim() ? 'remakes' : p; });
const splitWeekends = () => getSettings().kpi_split_weekends === '1';
// 🚚 OTD delays: the OTD tab (Despatch), filled by the Excel OTD report while it's kept, and by delays logged there
const otdEntry = require('./otdentry');
otdEntry.useCalendar(() => { const s = getSettings(); return { workDays: new Set(String(s.plan_days || '1,2,3,4,5').split(',').map(Number).filter((d) => d >= 0 && d <= 6)),
  holidays: new Set(String(s.cpm_holidays || '').split(/[\s,;]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))) }; });
// customer names from the card database (trigram → name), for pages that show the planner's codes
function customerNames() {
  const set = getSettings(); const names = new Map();
  try {
    const cards = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
    if (cards.status === 'ok') for (const c of cards.cards.values()) if (c.trigram && c.customer && !names.has(c.trigram.toUpperCase())) names.set(c.trigram.toUpperCase(), c.customer);
  } catch { /* no card database: codes only */ }
  return names;
}

// 🧪 Quality and ⛑ EHS (the Quality module): a month (YYYY-MM) at a time. Each reads its own source file
// first when it's changed (a quick look at the file's date otherwise), so the page is up to date when it opens.
const qualityPages = require('./quality');
// Reporting's sources, read again when they've changed: in the reading thread (bgread.js), so the app keeps answering
// while a large workbook is read off the network. Waited for up to 15 s; longer, the page shows what's there and
// the new rows are there the next time it's opened.
const kpiPaths = (set) => ({ salesforce: set.kpi_src_salesforce, ehs: set.kpi_src_ehs, shipped: set.kpi_src_shipped, otd: set.kpi_src_otd,
  perso: set.kpi_src_perso, remakes: set.kpi_src_remakes, consumption: set.kpi_src_consumption });
async function refreshSource(name, also = []) {
  const set = getSettings();
  try {
    const res = await bg.within(bg.run('kpi', { paths: kpiPaths(set), workbook: set.kpi_workbook_path || null, splitWeekends: splitWeekends(), only: [name, ...also] }), 15000);
    if (!res) return { source: name, status: 'reading', note: 'The newest file is still being read; it\'s shown the next time this is opened' };
    if (!Array.isArray(res)) return { source: name, ...res };
    return res.find((r) => r.source === name) || null;
  } catch (err) { return { source: name, status: 'error', error: err.message }; }
}
// 🏭 Operations (Prod Management): the month's OTD, production and scrap, and the planner's work orders on time
const operationsPage = require('./operations');
const optimise = require('./optimise');
const siteKpis = require('./sitekpis');
router.get('/kpi/operations', h(async (req, res) => {
  const read = await refreshSource('perso', ['shipped', 'otd', 'remakes', 'consumption']);
  const ops = operationsPage.operations(req.query.month, { names: customerNames() });
  res.json({ ...ops, site: siteKpis.siteKpis(ops), read });
}));
// the site KPIs: which are shown, their targets, how OTD is counted (the setup right), and the figures typed in each month
const siteErr = (fn) => { try { return fn(); } catch (err) { throw err.status ? new HttpError(err.status, err.message) : err; } };
router.put('/kpi/operations/config', h((req, res) => res.json(siteErr(() => siteKpis.setConfig(req.body)))));
router.put('/kpi/operations/value', h((req, res) => res.json(siteErr(() => siteKpis.setValue(String(req.body?.kpi || ''), String(req.body?.month || ''), req.body?.value)))));

// 🚚 OTD (the Despatch module): late deliveries logged against a work order the planner knows; the rest
// (customer, cards, due out, week) comes from the planner. The tab is the OTD source; the OTD report fills it.
const who = (req) => req.account?.person || req.account?.username || null;
router.get('/kpi/otd', h(async (req, res) => {
  await refreshSource('otd', ['shipped']); // the OTD report onto the tab first, when it's changed
  res.json(otdEntry.page(req.query.week, { names: customerNames() }));
}));
router.get('/kpi/otd/wo', h((req, res) => res.json(otdEntry.search(req.query.q, { names: customerNames() }))));
router.get('/kpi/otd/wo/:wo', h((req, res) => {
  const w = otdEntry.woOf(req.params.wo);
  if (!w) return res.status(404).json({ error: 'The planner doesn\'t know that work order' });
  res.json({ ...w, name: customerNames().get(w.customer) || null, week: otdEntry.weekOfDay(w.due) });
}));
router.post('/kpi/otd', h((req, res) => res.status(201).json(otdEntry.add(req.body || {}, who(req)))));
router.post('/kpi/otd/many', h((req, res) => res.status(201).json(otdEntry.addMany(req.body || {}, who(req)))));
router.post('/kpi/otd/lookup', h((req, res) => res.json(otdEntry.lookup(req.body?.text, { names: customerNames() }))));
router.patch('/kpi/otd/:id', h((req, res) => res.json(otdEntry.update(Number(req.params.id), req.body || {}, who(req)))));
router.delete('/kpi/otd/:id', h((req, res) => {
  const old = otdEntry.remove(Number(req.params.id));
  if (!old) return res.status(404).json({ error: 'That delay isn\'t there any more' });
  res.json({ ok: true, removed: old });
}));
router.get('/kpi/quality', h(async (req, res) => {
  const read = await refreshSource('salesforce', ['shipped', 'otd']); // the pack's OTD and CPMS need the cards shipped and the delays
  res.json({ ...qualityPages.quality(req.query.month), read, path_set: !!String(getSettings().kpi_src_salesforce || '').trim() });
}));
// the quality pack's targets: { otd: 0.98 (or 98), cpms, contain, communicate } — the Quality team's own, so their module sets them
// 🧪 a complaint's 8D summary: the export's fields, and what's written in SITHUB (D3, D5&6, more on the problem, any
// wording changed). Anyone with Quality reads and writes it.
const Q8D_FIELDS = ['d1', 'd1_more', 'd3', 'occurrence', 'non_detection', 'd56'];
function q8dOf(ref) {
  const c = qualityPages.caseByRef(ref);
  if (!c) throw new HttpError(404, `No complaint ${ref} in the Salesforce export`);
  const row = db.get('SELECT fields, updated_at, updated_by FROM q_8d WHERE ref = ?', [c.ref]);
  return { case: c, saved: row ? { ...(parseJson(row.fields) || {}), updated_at: row.updated_at, updated_by: row.updated_by } : null };
}
router.get('/kpi/quality/8d/:ref', h((req, res) => res.json(q8dOf(req.params.ref))));
router.put('/kpi/quality/8d/:ref', h((req, res) => {
  const { case: c } = q8dOf(req.params.ref);
  const b = req.body || {}; const f = {};
  for (const k of Q8D_FIELDS) {
    if (b[k] === undefined || b[k] === null) continue;
    const v = String(b[k]).replace(/\r\n?/g, '\n').slice(0, 8000);
    f[k] = v;
  }
  const who = whoIs(req);
  db.run(`INSERT INTO q_8d (ref, fields, updated_at, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(ref) DO UPDATE SET fields = excluded.fields, updated_at = excluded.updated_at, updated_by = excluded.updated_by`, [c.ref, JSON.stringify(f), nowIso(), who]);
  res.json(q8dOf(c.ref));
}));

router.put('/kpi/quality/targets', h((req, res) => {
  const b = req.body || {};
  for (const k of Object.keys(qualityPages.PACK_TARGETS)) {
    if (b[k] === undefined) continue;
    if (b[k] === null || b[k] === '') { db.run('DELETE FROM settings WHERE key = ?', [`quality_target_${k}`]); continue; }
    let v = Number(String(b[k]).replace(',', '.').replace('%', ''));
    if (k === 'otd' && v > 1) v /= 100; // 98 → 0.98
    if (!Number.isFinite(v) || v < 0 || (k === 'otd' && v > 1)) throw new HttpError(400, `That isn't a target for ${k === 'otd' ? 'OTD (a percentage)' : k}`);
    db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [`quality_target_${k}`, String(v)]);
  }
  for (const k of ['otd', 'cpms', 'lead']) {
    if (b.titles?.[k] === undefined) continue;
    const v = String(b.titles[k] || '').trim().slice(0, 120);
    if (v) db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [`quality_title_${k}`, v]); else db.run('DELETE FROM settings WHERE key = ?', [`quality_title_${k}`]);
  }
  const pk = qualityPages.quality(String(b.month || '')).pack;
  res.json({ targets: pk.targets, titles: pk.titles });
}));
router.get('/kpi/ehs', h(async (req, res) => {
  const read = await refreshSource('ehs');
  res.json({ ...qualityPages.ehs(req.query.month), read, path_set: !!String(getSettings().kpi_src_ehs || '').trim() });
}));

// 🔎 Where the CI workbook takes its forecasts from: every formula that reads a forecast sheet, the formulas behind the
// Database's Top 10 (month and year to date) and forecast rows, the top of its Amex Forecast sheet, and SITHUB's own
// reading of the Amex file in use. A CSV to send to whoever maintains SITHUB, so the A3 can be fed the forecast directly.
router.get('/kpi/forecast-trace.csv', h((req, res) => {
  const buf = templateWorkbook(); if (!buf) throw new HttpError(400, 'No CI workbook loaded yet');
  const { readBook } = require('./xlsxread');
  const book = readBook(buf); const out = [['section', 'sheet', 'cell', 'formula', 'value']];
  const FC = /amex forecast|sittard|benelux forecast|forecastimport/i;
  const sheetOf = (n) => { try { return book.sheet(n); } catch { return null; } };
  for (const info of book.sheets) {
    const sh = sheetOf(info.name); if (!sh) continue;
    for (const c of sh.cells.values()) if (c.f && FC.test(c.f) && out.length < 4000) out.push(['reads a forecast', info.name, c.r, `=${c.f}`, c.v]);
  }
  const L = (n) => { let x = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) x = String.fromCharCode(65 + ((n - 1) % 26)) + x; return x; };
  const N = (letters) => [...letters].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const block = (section, sheetName, c1, c2, r1, r2) => { const sh = book.sheets.find((x) => x.name.toLowerCase() === sheetName.toLowerCase()); const s2 = sh && sheetOf(sh.name); if (!s2) return;
    for (let r = r1; r <= r2; r++) for (let c = N(c1); c <= N(c2); c++) { const x = s2.cells.get(`${L(c)}${r}`); if (x && (x.f || (x.v !== null && x.v !== undefined && x.v !== ''))) out.push([section, sh.name, `${L(c)}${r}`, x.f ? `=${x.f}` : '', x.v]); } };
  const set = getSettings(); const dbName = set.kpi_db_sheet || 'Database';
  block('Database: days and month', dbName, 'A', 'Z', 1, 5);
  block('Database: Top 10 (MTD L-Q, YTD S-X)', dbName, 'L', 'X', 6, 15);
  block('Database: forecast and budget rows', dbName, 'A', 'Q', 20, 30);
  block('Amex Forecast sheet (top)', 'Amex Forecast', 'A', 'R', 1, 45);
  try { for (const t of book.tables()) if (FC.test(`${t.name} ${t.sheet}`)) out.push(['table', t.sheet, `${L(t.range.left)}${t.range.top}:${L(t.range.right)}${t.range.bottom}`, t.name, '']); } catch { /* none */ }
  // SITHUB's own reading of the Amex file in use (fixed rows), month by month
  try {
    const c = currentForecast('amex', { withData: true, set });
    if (c.buf) for (const r of cpm.parseAmex(c.buf)) out.push(['SITHUB reads the Amex file', c.file || '', `${r.year}-${String(r.month).padStart(2, '0')}`, r.tech || 'total', r.qty]);
  } catch (err) { out.push(['SITHUB reads the Amex file', '', '', `couldn't: ${err.message}`, '']); }
  const q = (v) => { const t = v === null || v === undefined ? '' : String(v); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="forecast-formulas.csv"');
  res.send(`﻿${out.map((r) => r.map(q).join(',')).join('\r\n')}`);
}));
router.get('/kpi/calc', h((req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  const vol = kpiData.weeklyVolumes(year);
  res.json({ year, ...vol, sources: kpiData.sourcesStatus(), forecasts: forecastStatus(), split_weekends: splitWeekends(),
    volume_ext: volumeExt.appliedBetween(`${year}-01-01`, `${year}-12-31`) }); // 📦 OTD counts against the final due date
}));

// Reads the source files that changed (all of them with force). Sources without a file of
// their own come from the CI workbook's import sheets.
router.post('/kpi/calc/import', h(async (req, res) => {
  const set = getSettings();
  const results = await bg.run('kpi', {
    paths: { perso: set.kpi_src_perso, shipped: set.kpi_src_shipped, remakes: set.kpi_src_remakes, consumption: set.kpi_src_consumption, otd: set.kpi_src_otd, salesforce: set.kpi_src_salesforce, ehs: set.kpi_src_ehs },
    workbook: set.kpi_workbook_path || null, force: !!req.body.force, splitWeekends: splitWeekends(),
  });
  log.info('KPI sources imported', results.map((r) => `${r.source}: ${r.status}${r.rows !== undefined ? ` (${r.rows})` : ''}`).join(', '));
  res.json(results);
}));

// Refresh, on every Reporting dashboard (Weekly SC, Database, Operations, OTD, Quality, EHS): the source files and the
// forecasts that changed since they were last read are read again, waiting for the whole read (not the 15 seconds a
// dashboard waits when it opens), so the dashboard is drawn again from them. Anyone with a Reporting tab, not only those
// with Config; never everything again (that stays on Config's Read all again).
// The same reading behind Production's and Capacity's Refresh, which also read the ⏱ timing reports (DailyPersoTiming,
// Matching's, DailyPersoData) rather than waiting for the next 10-minute read. → { read, forecasts, runs }
async function readChanged(req, what, { runs = false } = {}) {
  const set = getSettings();
  const read = await bg.run('kpi', { paths: kpiPaths(set), workbook: set.kpi_workbook_path || null, force: false, splitWeekends: splitWeekends() });
  let fc = null; try { fc = cpmRefresh(false); } catch (err) { log.warn('Refresh: forecasts', err.message); }
  // (the forecasts actually read: new or changed since last time)
  const forecasts = Object.entries(fc?.read || {}).filter(([, f]) => f && !f.error).map(([key, f]) => ({ key, file: f.file }));
  let reports = [];
  if (runs) { try { reports = (await readProdReports()) || []; } catch (err) { reports = [{ source: 'runs', status: 'error', error: err.message }]; } }
  const changed = (Array.isArray(read) ? read : []).filter((r) => r.status === 'imported').map((r) => r.source);
  const runsRead = reports.filter((r) => r.status === 'read').map((r) => r.source);
  log.info(`${what} refreshed${req.account ? ` by ${req.account.username}` : ''}: ${[...changed, ...runsRead.map((s) => `${s} timing`)].join(', ') || 'no source changed'}${forecasts.length ? `; forecasts: ${forecasts.map((f) => f.key).join(', ')}` : ''}`);
  return { read: Array.isArray(read) ? read : [], forecasts, runs: reports.map(({ source, status, rows, added, error, file }) => ({ source, status, rows, added, error, file })) };
}
router.post('/kpi/refresh', h(async (req, res) => res.json(await readChanged(req, 'Reporting'))));
// Production › Refresh: the timing reports and the sources read now; the exports (open work orders, Matching, Dispatch)
// are read again as the page is drawn, if they changed
router.post('/plan/refresh', h(async (req, res) => res.json(await readChanged(req, 'Production', { runs: true }))));
// Capacity › Refresh: the same, then the tab is worked out again (the page asks for it)
router.post('/cpm/refresh', h(async (req, res) => { const out = await readChanged(req, 'Capacity', { runs: true });
  if (out.read.some((r) => r.status === 'imported') || out.forecasts.length || out.runs.some((r) => r.status === 'read')) cpmStale(); res.json(out); }));

// 🗄 The report vault (vault.js): Reporting's sources kept month by month, so last year's figures outlive files that
// start again on 1 January. Sealed a few days into each month (the source read once more first); kept the moment a
// file stops covering a month that isn't sealed; by hand. Seeing it: anyone with Reporting; sealing and reopening:
// the setup right.
const vault = require('./vault');
const needSetupRight = (req) => { if (accounts.enabled() && !accounts.hasRight(req, 'setup')) throw new HttpError(403, 'Sealing and reopening months needs the “Change the setup” right'); };
router.get('/vault', h((req, res) => {
  const year = Number(req.query.year) || new Date().getFullYear();
  res.json({ ...vault.overview(year), can_edit: !accounts.enabled() || accounts.hasRight(req, 'setup') });
}));
router.get('/vault/files/:id', h((req, res) => {
  const f = vault.fileOf(Number(req.params.id)); if (!f) throw notFound('File');
  res.set('Content-Type', 'application/octet-stream');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(f.buf);
}));
// a sealed month's rows, as SITHUB read them (CSV, opens in Excel)
router.get('/vault/:id/rows.csv', h((req, res) => {
  const p = db.get('SELECT source, period FROM vault_periods WHERE id = ?', [Number(req.params.id)]); if (!p) throw notFound('Month');
  const q = (v) => (v === null || v === undefined ? '' : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = ['day,week,customer,type,qty,scrap,extra', ...vault.rowsOf(Number(req.params.id)).map((r) => [r.day, r.week, r.customer, r.type, r.qty, r.scrap, r.extra].map(q).join(','))];
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${p.source}-${p.period}-sealed.csv"`);
  res.send(`\ufeff${lines.join('\r\n')}`);
}));
// { source, period }: seal a month now (the source read first, so it's the newest)
router.post('/vault/seal', h(async (req, res) => {
  needSetupRight(req);
  const source = String(req.body.source || ''); const period = String(req.body.period || '');
  if (!/^\d{4}-\d{2}$/.test(period)) throw new HttpError(400, 'A month is YYYY-MM');
  if (period >= new Date().toISOString().slice(0, 7)) throw new HttpError(400, 'Only a month that\'s over can be sealed');
  await refreshSource(source);
  const n = vault.seal(source, [period], { how: 'by hand', by: req.account?.person || 'this PC' });
  res.json({ sealed: n });
}));
// ⬆ an old report into the vault: ?source=perso&dry=1 (what it would do) · &replace=1 (over months already sealed) · &year=2025
// (OTD's weeks typed without a year). The body is the file.
router.post('/vault/upload', express.raw({ type: () => true, limit: '80mb' }), h((req, res) => {
  needSetupRight(req);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No file received');
  const name = path.basename(fileNameHeader(req, 'report.xlsx'));
  if (!/\.(xlsx|xlsm|xls)$/i.test(name)) throw new HttpError(400, 'Upload the report as an Excel workbook (.xlsx / .xlsm)');
  const year = Number(req.query.year) || null;
  const out = vault.upload(String(req.query.source || ''), req.body, { name, modified: String(req.get('X-File-Modified') || '') || null, by: req.account?.person || 'this PC',
    year, replace: req.query.replace === '1', dry: req.query.dry === '1', splitWeekends: splitWeekends() });
  res.json(out);
}));
router.post('/vault/:id/reopen', h(async (req, res) => {
  needSetupRight(req);
  const v = vault.reopen(Number(req.params.id), req.account?.person || 'this PC'); if (!v) throw notFound('Month');
  // the file read again straight away (even unchanged), so its figures replace the sealed ones now
  const set = getSettings();
  try {
    await bg.run('kpi', { paths: kpiPaths(set), workbook: set.kpi_workbook_path || null, splitWeekends: splitWeekends(), only: [v.source], force: true });
    if (v.source === 'otd') otdEntry.sync(); // OTD: the tab's entries written in again (also when the report isn't linked any more)
  } catch (err) { log.warn('🗄 Report vault: reading after reopening', err.message); }
  res.json({ ok: true });
}));
// sealed again from the rows there now (a reopened month, after the file's been corrected)
router.post('/vault/:id/seal', h(async (req, res) => {
  needSetupRight(req);
  const p = db.get('SELECT source, period FROM vault_periods WHERE id = ?', [Number(req.params.id)]); if (!p) throw notFound('Month');
  await refreshSource(p.source);
  res.json({ sealed: vault.seal(p.source, [p.period], { how: 'by hand', by: req.account?.person || 'this PC' }) });
}));
// the month-end seal: hourly, whatever is due (the sources read once more first)
async function vaultMonthEnd() {
  if (config.mode === 'planner' || !vault.due().length) return;
  const srcs = [...new Set(vault.due().map((x) => x.source))];
  const set = getSettings();
  try { await bg.run('kpi', { paths: kpiPaths(set), workbook: set.kpi_workbook_path || null, splitWeekends: splitWeekends(), only: srcs }); } catch (err) { log.warn('🗄 Report vault: reading the sources first', err.message); }
  for (const s of srcs) { const ps = vault.due().filter((x) => x.source === s).map((x) => x.period); if (ps.length) { try { vault.seal(s, ps, { how: 'month end' }); } catch (err) { log.warn(`🗄 Report vault: sealing ${s}`, err.message); } } }
}
const vaultMonthEndSafe = () => vaultMonthEnd().catch((err) => log.warn('🗄 Report vault', err.message));
if (process.env.VAULT_AUTO !== '0') { // (the smoke test seals by hand)
  setTimeout(vaultMonthEndSafe, 90 * 1000).unref();
  setInterval(vaultMonthEndSafe, 60 * 60 * 1000).unref();
}

// A week's typed-in figures. protime: the Sun–Fri "present" counts (hours are worked out from them).
router.put('/kpi/manual/:week', h((req, res) => {
  const week = String(req.params.week).trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code (e.g. W2639 or W2640_1)');
  const num = (v, label, int) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${label} must be a number of 0 or more`);
    return int ? Math.round(n) : n;
  };
  const f = {};
  if ('protime' in req.body) {
    const days = Array.isArray(req.body.protime) ? req.body.protime.slice(0, 6).map((v, i) => num(v, `Protime ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'][i]}`)) : [];
    f.protime = days.some((v) => v !== null) ? JSON.stringify(days) : null;
    if (f.protime) f.hours = kpiData.hoursFromProtime(days);
  }
  if ('hours' in req.body && !f.protime) f.hours = num(req.body.hours, 'Working hours');
  if ('contract' in req.body) f.contract = num(req.body.contract, 'Contract');
  if ('temps' in req.body) f.temps = num(req.body.temps, 'Temps');
  for (const k of ['cc_critical', 'cc_major', 'cc_minor']) if (k in req.body) f[k] = num(req.body[k], 'Complaints', true);
  const old = db.get('SELECT * FROM kpi_manual WHERE week = ?', [week]);
  const row = old ? fresh('kpi_manual', updateRow('kpi_manual', old.id, f)) : insertRow('kpi_manual', { week, ...f });
  res.json(row);
}));

// ✎ Adjusting a figure worked out from the sources, for one week: { value, reason } (value in the
// Database table's own units: kU for volumes, units for scrap, a fraction for the % KPIs). The
// figures worked out from it follow; the computed value is kept alongside. DELETE puts it back.
const overrideTarget = (req) => {
  const week = String(req.params.week || '').trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  const col = String(req.params.col || '');
  if (!kpiData.ADJUSTABLE.includes(col)) throw new HttpError(400, `${col} can't be adjusted here${kpiData.MANUAL_FIELDS.includes(col) ? ' — it\'s typed in with on the week' : ''}`);
  const year = 2000 + Number(week.slice(1, 3));
  if (!kpiData.weeksOf(year).some((w) => w.week === week)) throw new HttpError(400, `${week} isn't a reporting week${kpiData.weeksOf(year).some((w) => w.week === `${week}_1`) ? ` — it's split: ${week}_1 / ${week}_2` : ''}`);
  return { week, col, year };
};
router.put('/kpi/overrides/:week/:col', h((req, res) => {
  const { week, col, year } = overrideTarget(req);
  const value = Number(String(req.body.value ?? '').replace(',', '.').trim());
  if (String(req.body.value ?? '').trim() === '' || !Number.isFinite(value)) throw new HttpError(400, 'The adjusted figure must be a number');
  const reason = String(req.body.reason || '').trim();
  if (!reason) throw new HttpError(400, 'Say why it\'s adjusted — it shows with the figure');
  if (reason.length > 500) throw new HttpError(400, 'The reason is limited to 500 characters');
  const f = { value, reason, by_name: collab.whoOf(req) };
  const old = db.get('SELECT id FROM kpi_overrides WHERE week = ? AND col = ?', [week, col]);
  if (old) updateRow('kpi_overrides', old.id, f); else insertRow('kpi_overrides', { week, col, ...f });
  res.json(kpiData.weeklyVolumes(year).weeks.find((w) => w.week === week) || null);
}));
router.delete('/kpi/overrides/:week/:col', h((req, res) => {
  const { week, col, year } = overrideTarget(req);
  if (!db.run('DELETE FROM kpi_overrides WHERE week = ? AND col = ?', [week, col]).changes) throw notFound('Adjustment');
  res.json(kpiData.weeklyVolumes(year).weeks.find((w) => w.week === week) || null);
}));

// The customer forecast files, as set (they're read when an A3 is built).
const cleanPath = (p) => String(p || '').trim().replace(/^"|"$/g, '');
// the card database's AX Ref column, when it isn't called "AX Ref" (plan_db_key)
const cardKeyCols = (set) => (String(set.plan_db_key || '').trim() ? { key: String(set.plan_db_key).trim() } : {});
// 📈 Each customer forecast as it stands now: the file linked in Sources, or the newest sent in (📈 Forecast,
// forecasts.js) when it came after that file was saved. Everything using the forecast reads it through here: the
// A3 build (and so the A3 and the Database's report tables), Capacity planning, and the status on Config and
// Prepare. withData: the workbook itself (buf), else only where it comes from.
function currentForecast(key, { withData = false, set = getSettings() } = {}) {
  const p = cleanPath(set[`kpi_fc_${key}`]);
  let linked = { path: p || null, found: false };
  if (p) { try { linked = { ...linked, file: path.basename(p), found: true, modified: fs.statSync(p).mtime.toISOString() }; } catch (err) {
    linked = { ...linked, file: path.basename(p), error: err.code === 'ENOENT' ? `can't find ${p}` : err.code === 'EBUSY' ? 'the file is locked (open in Excel?) — try again in a moment' : err.message }; } }
  let up = null; try { up = require('./forecasts').latestInfo(key); } catch { /* none */ }
  if (up && (!linked.found || up.created_at > linked.modified)) {
    return { ...linked, from: 'sent_in', file: `${up.file_name} (sent in by ${up.submitter})`, modified: up.created_at, error: undefined,
      sent_in: { id: up.id, file_name: up.file_name, submitter: up.submitter, created_at: up.created_at }, ...(withData ? { buf: require('./forecasts').dataOf(up.id) } : {}) };
  }
  let buf;
  if (withData && linked.found) { try { buf = fs.readFileSync(p); } catch (err) { return { ...linked, from: 'file', found: false, error: err.code === 'EBUSY' ? 'the file is locked (open in Excel?) — try again in a moment' : err.message }; } }
  return { ...linked, from: p ? 'file' : 'workbook', ...(buf ? { buf } : {}) };
}
function forecastStatus() {
  const set = getSettings();
  return Object.entries(kpiData.FORECASTS).map(([key, spec]) => {
    const c = currentForecast(key, { set });
    return { key, label: spec.label, default_file: spec.file, sheet: spec.sheet, workbook_sheet: spec.workbook, path: c.path, found: c.found || c.from === 'sent_in', modified: c.modified || null, from: c.from, sent_in: c.sent_in || null };
  });
}
// 📈 Amex for the A3 (kpi.js feedAmex): row 42 of the forecast in use, month by month, for a year
function amexFeedFor(year, set = getSettings()) {
  try {
    const c = currentForecast('amex', { withData: true, set }); if (!c.buf) return null;
    const months = {}; for (const r of require('./cpm').parseAmex(c.buf)) if (!r.tech && r.year === year) months[r.month] = (months[r.month] || 0) + r.qty;
    return Object.keys(months).length ? { year, months, file: c.file } : null;
  } catch { return null; }
}
function forecastFiles() {
  const set = getSettings();
  return Object.entries(kpiData.FORECASTS).map(([key, spec]) => {
    const c = currentForecast(key, { withData: true, set });
    if (c.from === 'workbook') return { spec };
    // 📈 BeNeLux summed by SITHUB (cpm.beneluxCompact): the workbook's formulas get SITHUB's reading; the file itself if that fails
    let sheet = null; if (key === 'benelux' && c.buf) { try { sheet = require('./cpm').beneluxCompact(c.buf); } catch { sheet = null; } }
    return { spec, file: c.file, modified: c.modified, ...(sheet ? { sheet } : {}), ...(c.buf ? { buf: c.buf } : { error: c.error || 'can\'t be opened' }) };
  });
}

// ▶ Prepare this week: where each step stands for a week (by default the last one finished).
router.get('/kpi/prepare', h((req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const thisYear = new Date().getFullYear();
  const list = [...(new Date().getMonth() === 0 ? kpiData.weeksOf(thisYear - 1).slice(-6) : []), ...kpiData.weeksOf(thisYear)]
    .map((w) => ({ ...w, end: kpiData.weekEnd(w.week) }));
  const done = list.filter((w) => w.end && w.end < today);
  const fallback = done[done.length - 1]?.week || list[0]?.week;
  let week = String(req.query.week || '').trim().toUpperCase() || fallback;
  if (!kpiData.WEEK_RE.test(week)) week = fallback;
  const year = 2000 + Number(week.slice(1, 3));
  const vol = kpiData.weeklyVolumes(year);
  const figures = vol.weeks.find((w) => w.week === week) || null;
  const sources = kpiData.sourcesStatus();
  const lastRead = sources.map((x) => x.imported_at).filter(Boolean).sort().pop() || null;
  const manual = db.get('SELECT * FROM kpi_manual WHERE week = ?', [week]);
  const r = db.get('SELECT * FROM kpi_snapshots WHERE week = ?', [week]);
  let snap = null;
  if (r) {
    const model = JSON.parse(zlibSync.gunzipSync(Buffer.from(r.model, 'base64')).toString('utf8'));
    const edits = kpiEdits(week);
    const lastEdit = db.get('SELECT MAX(updated_at) AS t FROM kpi_edits WHERE week = ?', [week])?.t || null;
    const textEdited = Object.values(edits).filter((e) => e.text !== null && !/^[▲▼▬]$/.test(e.text)).length;
    const changed = [lastEdit, r.updated_at].filter(Boolean).sort().pop();
    snap = {
      ...kpiMeta(r), flags: model.flags || [], errors: model.errors || [], template_week: model.template_week || null,
      // built before the latest figures were read or typed in
      stale: r.origin === 'ci' && [lastRead, manual?.updated_at, db.get("SELECT MAX(changed_at) AS t FROM audit_log WHERE table_name = 'kpi_overrides' AND upper(json_extract(coalesce(new_data, old_data), '$.week')) = ?", [week])?.t].some((t) => t && t > r.updated_at),
      text_edited: textEdited, edits: Object.keys(edits).length,
      text_from: textEdited ? null : db.get('SELECT week FROM kpi_edits WHERE text IS NOT NULL AND week < ? ORDER BY week DESC LIMIT 1', [week])?.week || null,
      saved_current: !!r.exported_at && r.exported_at >= changed,
    };
    // 📰 the commentary, section by section: written, carried on and not updated yet, or empty
    try {
      const c = weekA3(r).commentary();
      if (c.doc.columns.length) {
        const cr = db.get('SELECT updated_at FROM kpi_commentary WHERE week = ?', [week]);
        snap.commentary = { stored: !!c.stored, from_week: db.get('SELECT week FROM kpi_commentary WHERE week < ? ORDER BY week DESC LIMIT 1', [week])?.week || null, ...a3layout.summary(c.doc, week) };
        if (cr && r.exported_at && cr.updated_at > r.exported_at) snap.saved_current = false;
      }
    } catch (err) { log.warn(`The commentary of ${week} couldn't be read`, err.message); }
  }
  const target = kpi.exportTarget(getSettings(), week);
  res.json({
    week, today, default_week: fallback, weeks: list.filter((w) => !w.end || w.end <= today || w.week === week).slice(-12).reverse(),
    figures, manual: manual ? { ...manual, protime: parseJson(manual.protime), hours: manual.protime ? kpiData.hoursFromProtime(parseJson(manual.protime)) ?? manual.hours : manual.hours } : null,
    sources, forecasts: forecastStatus(), last_read: lastRead,
    otd: { uncounted: vol.otd_uncounted.length, checks: vol.otd_checks.filter((c) => c.typed_week === week).length },
    snap, template: hasTemplate(), export_path: target?.path || null,
  });
}));

// The reporting weeks of a year, with the A3 each has (loaded from Excel or built here).
// The workbook a week is built from: the last one loaded, or (loaded before templates were
// kept) the one at the saved workbook path, which is then kept as the template.
const workbookPath = () => String(getSettings().kpi_workbook_path || '').trim().replace(/^"|"$/g, '');
const hasTemplate = () => fs.existsSync(KPI_TEMPLATE) || (!!workbookPath() && fs.existsSync(workbookPath()));
function templateWorkbook() {
  if (fs.existsSync(KPI_TEMPLATE)) return fs.readFileSync(KPI_TEMPLATE);
  const file = workbookPath();
  if (!file || !fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  try { fs.mkdirSync(path.dirname(KPI_TEMPLATE), { recursive: true }); fs.writeFileSync(KPI_TEMPLATE, buf); } catch (err) { log.warn('Could not keep the workbook as the A3 template', err.message); }
  return buf;
}

router.get('/kpi/weeks', h((req, res) => {
  const tw = String(getSetting('kpi_template_week') || '').match(/^W(\d\d)/i);
  const year = Number(req.query.year) || (tw ? 2000 + Number(tw[1]) : null)
    || db.get('SELECT year FROM kpi_snapshots WHERE year IS NOT NULL ORDER BY updated_at DESC LIMIT 1')?.year || new Date().getFullYear();
  const have = new Map(db.all('SELECT * FROM kpi_snapshots WHERE year = ?', [year]).map((r) => [r.week.toUpperCase(), kpiMeta(r)]));
  res.json({ year, template_week: getSetting('kpi_template_week') || null, template: hasTemplate(),
    weeks: kpiData.weeksOf(year).map((w) => ({ ...w, a3: have.get(w.week) || null })) });
}));

// SITHUB's own A3 for a week: the workbook's formulas re-run on the figures
// worked out from the source files (see kpi.buildWeek). A week loaded from Excel is only
// replaced when asked (replace: true).
router.post('/kpi/build', h((req, res) => {
  const week = String(req.body.week || '').trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  const template = templateWorkbook();
  if (!template) throw new HttpError(400, 'Load the workbook once (Load this week) — its A3 and Database sheets are the template for the weeks SITHUB builds');
  const old = db.get('SELECT * FROM kpi_snapshots WHERE week = ?', [week]);
  if (old && (old.origin || 'excel') === 'excel' && !req.body.replace) throw new HttpError(409, `${week} was loaded from Excel — confirm to replace it with SITHUB's own figures`);
  const year = kpi.weekParts(week).year;
  const set = getSettings();
  let w;
  try {
    w = kpi.buildWeek(template, week, {
      weeks: kpiData.weeklyVolumes(year).weeks, topScrap: kpiData.topScrap, shippedFor: kpiData.shippedFor, weekEnd: kpiData.weekEnd, columns: kpiData.DATABASE_COLUMNS,
      forecasts: forecastFiles(), complaints: kpiData.complaintsOf, amexFeed: amexFeedFor(year, set),
    }, { a3Sheet: set.kpi_a3_sheet, dbSheet: set.kpi_db_sheet, weekCell: set.kpi_week_cell });
  } catch (err) { throw new HttpError(400, err.message); }
  const row = {
    week, year: w.year, month: w.month, source_name: 'SITHUB', source_modified: null, origin: 'ci', updated_at: nowIso(), exported_at: null, exported_to: null,
    model: zlibSync.gzipSync(JSON.stringify({ views: w.views, values: w.values, sheets: w.sheets, errors: w.errors, flags: w.flags, template_week: w.template_week, writeups: w.writeups })).toString('base64'),
    pkg: w.pkg.toString('base64'),
  };
  const saved = old ? fresh('kpi_snapshots', updateRow('kpi_snapshots', old.id, row)) : insertRow('kpi_snapshots', row);
  if (w.template_week && !getSetting('kpi_template_week')) setSetting('kpi_template_week', w.template_week);
  log.info(`A3 for ${week} built from the source figures`);
  res.status(201).json({ ...kpiMeta(saved), flags: w.flags });
}));

// 🔎 The detail behind one figure of the Database table (?week=W2639&col=perso_ps).
router.get('/kpi/calc/detail', h((req, res) => {
  if (!kpiData.WEEK_RE.test(String(req.query.week || ''))) throw new HttpError(400, 'Which week?');
  if (!/^[a-z_]+$/.test(String(req.query.col || ''))) throw new HttpError(400, 'Which figure?');
  res.json(kpiData.figureDetail(req.query.week, req.query.col));
}));
router.get('/kpi/calc/otd', h((req, res) => {
  const week = String(req.query.week || '').trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  res.json(kpiData.otdRows(week));
}));

router.post('/kpi/calc/weekends', h((req, res) => {
  const split = !!req.body.split;
  setSetting('kpi_split_weekends', split ? '1' : '0');
  kpiData.rewriteWeeks(split);
  res.json({ split_weekends: split });
}));

// Where the A3s would be saved, for a few kinds of week (the latest, a split one, a single-digit one).
router.get('/kpi/export-preview', h((req, res) => {
  const set = getSettings();
  const last = db.get('SELECT week FROM kpi_snapshots ORDER BY year DESC, week DESC LIMIT 1')?.week;
  const yy = last ? last.slice(1, 3) : String(new Date().getFullYear()).slice(2);
  const split = kpiData.weeksOf(2000 + Number(yy)).find((w) => /_1$/.test(w.week) && w.week.slice(3, 5) !== '01')?.week;
  const weeks = [...new Set([last, `W${yy}04`, split].filter(Boolean))];
  res.json(weeks.map((week) => ({ week, path: kpi.exportTarget(set, week)?.path || null })));
}));

// A week's A3 package as laid out (the joins, then the rows added, then the joins of the added rows) and
// what's typed on it: { laid, edits, kinds, writeups } — and edited(), the A3 as saved: its commentary laid out
// from what was written in the commentary editor (when it has been), the other changes made on it written in.
function weekA3(r) {
  const edits = kpiEdits(r.week);
  const view = snapshotA3(r.week);
  const joined = view?.joins || [];
  let laid = kpi.joinsToPackage(Buffer.from(r.pkg, 'base64'), kpi.withJoins(snapshotA3Raw(r), kpiJoins())?.joins);
  laid = kpi.joinsToPackage(kpi.addRowsToPackage(laid, addedRows(r.week)), joined);
  // what was typed in a box before it was joined into the one on its left isn't written (it'd be hidden)
  for (const j of joined) for (let c = j.left + 1; c <= j.right; c++) delete edits[`${kpi.colLettersOf(c)}${j.row}`];
  const model = JSON.parse(zlibSync.gunzipSync(Buffer.from(r.model, 'base64')).toString('utf8'));
  const kinds = model.views?.a3?.edit || {};
  const w = { laid, edits, kinds: { ...kinds, ...(view?.edit || {}) }, writeups: model.writeups || [], view };
  let cm = null;
  w.commentary = () => (cm = cm || weekCommentary(r.week, w));
  w.edited = () => {
    const c = w.commentary();
    if (!c.stored) return Object.keys(edits).length ? kpi.applyEdits(laid, edits, kinds) : laid;
    const owns = a3layout.owns(c.doc);
    const rest = Object.fromEntries(Object.entries(edits).filter(([ref]) => !owns(ref)));
    const out = c.laidOut();
    return Object.keys(rest).length ? kpi.applyEdits(out.pkg, rest, kinds) : out.pkg;
  };
  return w;
}

// 📰 A week's commentary: the one written in the commentary editor (stored, as long as it still fits the A3: the
// same columns in the same place), else read from its A3 as it's edited today. → { doc, fresh, stored, stale,
// laidOut() } — laidOut: the doc laid out on the A3 (cached).
function weekCommentary(week, w) {
  const fresh = a3layout.read(w.laid, { edits: w.edits, kinds: w.kinds, writeups: w.writeups });
  const row = db.get('SELECT * FROM kpi_commentary WHERE week = ?', [week]);
  let doc = fresh; let stored = null; let stale = null;
  if (row && fresh.columns.length) {
    const d = a3layout.withColumns(parseJson(row.doc), fresh);
    stale = a3layout.check(d, fresh, a3layout.styleCount(w.laid));
    if (!stale) { doc = a3layout.withKept(d, fresh); stored = row; }
  }
  let out = null;
  return { doc, fresh, stored, stale, laidOut: () => (out = out || a3layout.write(w.laid, doc)) };
}
// What the commentary editor works with: the doc, where each heading and topic is on the A3, the font size of
// each style (to shrink text from), the A3's cells in the commentary's areas, and what doesn't fit.
function commentaryReply(week, w) {
  const c = w.commentary();
  const out = c.laidOut();
  const rects = a3layout.areas(c.doc);
  const base = w.view || { rows: [], cols: [] };
  const fromWeek = db.get('SELECT week FROM kpi_commentary WHERE week < ? ORDER BY week DESC LIMIT 1', [week])?.week || null;
  return { week, doc: c.doc, stored: !!c.stored, from_week: fromWeek, labels: a3Labels(), version: c.stored?.version || 0, updated_at: c.stored?.updated_at || null, updated_by: c.stored?.updated_by || null,
    stale: c.stale, overflow: out.overflow, placed: out.placed, areas: rects, fonts: a3layout.fontSizes(w.laid, c.doc),
    patch: rects.length && base.rows.length ? kpi.packageCells(out.pkg, base) : { cells: [], styles: [] } };
}
// 📰 The labels always on the A3's commentary (Config): { section heading: [label] }
const a3Labels = () => { const v = parseJson(getSetting('kpi_a3_labels')); return v && typeof v === 'object' && !Array.isArray(v) ? v : a3layout.DEFAULT_LABELS; };
router.get('/kpi/a3-labels', h((req, res) => res.json({ labels: a3Labels(), default: a3layout.DEFAULT_LABELS, can_edit: !accounts.enabled() || accounts.hasRight(req, 'setup') })));
router.put('/kpi/a3-labels', h((req, res) => {
  if (accounts.enabled() && !accounts.hasRight(req, 'setup')) throw new HttpError(403, 'Changing the A3\'s fixed labels needs the “Change the setup” right');
  const v = req.body?.labels;
  if (v === null) { db.run("DELETE FROM settings WHERE key = 'kpi_a3_labels'"); return res.json({ labels: a3Labels() }); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new HttpError(400, 'Labels per section, please');
  const clean = {};
  for (const [heading, list] of Object.entries(v)) {
    const hd = String(heading).trim().slice(0, 80);
    if (!hd || !Array.isArray(list)) continue;
    const ls = [...new Set(list.map((x) => String(x).trim().replace(/\s*:$/, '').slice(0, 80)).filter(Boolean))].slice(0, 30);
    if (ls.length) clean[hd] = ls;
  }
  setSetting('kpi_a3_labels', JSON.stringify(clean));
  res.json({ labels: a3Labels() });
}));
// 📰 A topic's history: each week's commentary it's in (by its id), oldest first → [{ week, status, label, text, updated }]
router.get('/kpi/commentary-topic/:id', h((req, res) => {
  const id = String(req.params.id);
  const out = [];
  for (const row of db.all('SELECT week, doc FROM kpi_commentary ORDER BY week')) {
    const d = parseJson(row.doc);
    const t = d && a3layout.topics(d).find((x) => x.it.id === id);
    if (t) out.push({ week: row.week, section: t.s.heading, status: t.it.status || null, label: a3layout.labelOf(t.it) || null, text: t.it.text === undefined ? null : t.it.values[t.it.text], updated: t.it.updated || null });
  }
  res.json(out);
}));
const commentaryWeek = (raw) => { const week = editWeek(raw); return { week, r: db.get('SELECT * FROM kpi_snapshots WHERE week = ?', [week]) }; };
router.get('/kpi/commentary/:week', h((req, res) => {
  const { week, r } = commentaryWeek(req.params.week);
  const w = weekA3(r);
  const reply = commentaryReply(week, w);
  // not written in the editor yet: whether laying it out gives the A3 as it's saved today
  if (!reply.stored) {
    const owns = a3layout.owns(reply.doc);
    const rest = Object.fromEntries(Object.entries(w.edits).filter(([ref]) => !owns(ref)));
    const out = w.commentary().laidOut().pkg;
    const differences = a3layout.compare(w.edited(), Object.keys(rest).length ? kpi.applyEdits(out, rest, w.kinds) : out);
    Object.assign(reply, { matches: !differences.length && !reply.overflow.length, differences: differences.slice(0, 50) });
  }
  res.json(reply);
}));
// Saves the week's commentary ({ doc, version }: the version it was read at; 409 when someone saved since).
router.put('/kpi/commentary/:week', h((req, res) => {
  const { week, r } = commentaryWeek(req.params.week);
  const w = weekA3(r);
  const fresh = w.commentary().fresh;
  if (!fresh.columns.length) throw new HttpError(400, `This A3 has no commentary columns to write in${fresh.errors ? ` (${fresh.errors.join('; ')})` : ''}`);
  const doc = a3layout.withColumns(req.body?.doc, fresh);
  const bad = a3layout.check(doc, fresh, a3layout.styleCount(w.laid));
  if (bad) throw new HttpError(400, bad);
  a3layout.stamp(doc, week);
  // the labels always there stay (Config)
  const gone = a3layout.missingFixed(w.commentary().doc, doc, a3Labels());
  if (gone.length) throw new HttpError(400, `${gone.map((l) => `“${String(l).trim()}”`).join(', ')} ${gone.length === 1 ? 'is' : 'are'} always on the A3 (the fixed labels on Config), so ${gone.length === 1 ? 'it stays' : 'they stay'}: clear ${gone.length === 1 ? 'its' : 'their'} text instead`);
  const old = db.get('SELECT * FROM kpi_commentary WHERE week = ?', [week]);
  if (old && Number(req.body.version) !== old.version) throw new HttpError(409, `${old.updated_by || 'Someone'} changed ${week}'s commentary since you opened it — open it again to see theirs`);
  const json = JSON.stringify({ version: 1, columns: doc.columns });
  if (json.length > 2000000) throw new HttpError(400, 'That commentary is too big');
  const fields = { doc: json, updated_by: whoIs(req), updated_at: nowIso() };
  if (old) updateRow('kpi_commentary', old.id, { ...fields, version: old.version + 1 }); else insertRow('kpi_commentary', { week, ...fields });
  res.json(commentaryReply(week, weekA3(r)));
}));
// 💡 Suggestions for the week's commentary (Delays, Scraps, Volumes), from the OTD tab, goods consumption and the
// volumes read: offered in the commentary editor, never written in by themselves (src/a3suggest.js).
router.get('/kpi/suggestions/:week', h((req, res) => {
  const week = String(req.params.week).trim().toUpperCase();
  if (!kpiData.WEEK_RE.test(week)) throw new HttpError(400, 'Not a week code');
  res.json({ week, suggestions: require('./a3suggest').suggestions(week) });
}));
// Back to the A3 as it was before the commentary editor (its typed text and added rows as they were).
router.delete('/kpi/commentary/:week', h((req, res) => {
  const { week } = commentaryWeek(req.params.week);
  db.run('DELETE FROM kpi_commentary WHERE week = ?', [week]);
  res.json({});
}));
// Starts a week's commentary from another week's (from): its sections as written there — when both A3s have the
// same columns in the same place. The figures stay this week's.
router.post('/kpi/commentary/:week/copy', h((req, res) => {
  const { week, r } = commentaryWeek(req.params.week);
  const from = String(req.body?.from || '').trim().toUpperCase();
  const fr = db.get('SELECT * FROM kpi_snapshots WHERE week = ?', [from]);
  if (!fr || from === week) throw notFound('Week to start from');
  const src = weekA3(fr).commentary();
  const w = weekA3(r);
  const fresh = w.commentary().fresh;
  src.doc = a3layout.withColumns(src.doc, fresh);
  const moved = a3layout.check(src.doc, fresh, a3layout.styleCount(w.laid));
  if (moved) throw new HttpError(400, `${from}'s commentary doesn't fit ${week}'s A3: ${moved}`);
  // its open topics carried on (closed ones and those for that week only drop off)
  const { doc, dropped } = a3layout.carry(src.doc, fresh, { from, week, labels: a3Labels() });
  const bad = a3layout.check(doc, fresh, a3layout.styleCount(w.laid));
  if (bad) throw new HttpError(400, `${from}'s commentary doesn't fit ${week}'s A3: ${bad}`);
  const old = db.get('SELECT * FROM kpi_commentary WHERE week = ?', [week]);
  const fields = { doc: JSON.stringify({ version: 1, columns: doc.columns }), updated_by: whoIs(req), updated_at: nowIso() };
  if (old) updateRow('kpi_commentary', old.id, { ...fields, version: old.version + 1 }); else insertRow('kpi_commentary', { week, ...fields });
  res.json({ ...commentaryReply(week, weekA3(r)), dropped });
}));

// The disconnected A3: chart pictures come from the page (PNG, base64). With save,
// it's also written to the export folder for the week.
router.post('/kpi/snapshots/:id/export', h((req, res) => {
  const r = db.get('SELECT * FROM kpi_snapshots WHERE id = ?', [req.params.id]);
  if (!r) throw notFound('Week');
  const images = {};
  for (const [index, data] of Object.entries(req.body.charts || {})) {
    const m = String(data || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (m) images[index] = Buffer.from(m[1], 'base64');
  }
  const file = kpi.exportA3(weekA3(r).edited(), images);
  const set = getSettings();
  const target = kpi.exportTarget(set, r.week);
  const name = target?.name || kpi.exportTarget({ ...set, kpi_export_dir: '.' }, r.week).name;
  let savedTo = null;
  if (req.body.save) {
    if (!target) throw new HttpError(400, 'Set the folder the A3 is saved to first');
    const { dir } = target;
    try {
      fs.mkdirSync(dir, { recursive: true });
      savedTo = path.join(dir, name);
      fs.writeFileSync(savedTo, file);
    } catch (err) {
      throw new HttpError(400, err.code === 'EBUSY' || err.code === 'EPERM' ? `${path.join(dir, name)} is open in Excel — close it and try again` : `Couldn't save to ${dir}: ${err.message}`);
    }
    updateRow('kpi_snapshots', r.id, { exported_at: nowIso(), exported_to: savedTo });
    log.info(`A3 for ${r.week} saved`, { to: savedTo });
  }
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  if (savedTo) res.set('X-Saved-To', encodeURIComponent(savedTo));
  res.send(file);
}));

// ------------------------------------------------------------------ 🏭 production planning

const planning = require('./planning');
const PLAN_UPLOAD = path.join(config.dataDir, 'plan', 'open-workorders.xlsx');
const OTTO_UPLOAD = path.join(config.dataDir, 'plan', 'otto.xlsx');
const DISP_UPLOAD = path.join(config.dataDir, 'plan', 'dispatch.xlsx');
const planHistory = require('./planhistory');
const volumeExt = require('./volumeext');
// Matching (the other half of production): its export, open jobs in plan-date order, linked to the
// perso jobs by work order. Finished and test jobs are counted but not listed.
// Max age (days) of what's shown: older is likely an error (0 = show everything).
const planMaxAge = (set) => { const v = String(set.plan_max_age ?? '').trim(); return v === '' ? 30 : Math.max(0, Number(v) || 0); };
const nowLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const localYmd = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// Overdue work (past its deadline now), what's hidden as too old, and the catch-up estimate.
function backlogOf(jobs, hidden, record, capacity, maxAge) {
  const now = nowLocal();
  const over = jobs.filter((j) => j.deadline && j.deadline < now);
  return {
    max_age: maxAge, hidden_jobs: hidden.length, hidden_qty: hidden.reduce((t, j) => t + j.qty, 0),
    overdue_jobs: over.length, overdue_qty: over.reduce((t, j) => t + j.qty, 0), oldest_due: over.map((j) => j.due).filter(Boolean).sort()[0] || null,
    catch_up: planning.catchUp({ overdue: over.reduce((t, j) => t + j.qty, 0), ...record, days: 7, workDays: capacity.days }),
  };
}
// 🥈 the work orders with metal cards: any of its lines' card is metal — its material, its tag in the card
// database, or the tag set on it in the priority modifiers (each read as containing "metal")
function metalWosOf(wos) {
  const out = new Set(); if (!wos.length) return out;
  let cards = null; try { cards = cpmCards(); } catch { /* not linked */ }
  const tagBy = new Map(db.all('SELECT ax, tag FROM plan_card_tags').map((t) => [planning.axKey(t.ax), t.tag]));
  const metal = new Map(); const isMetal = (ax) => { const k = planning.axKey(ax); if (!metal.has(k)) { const c = cards?.get(k); metal.set(k, /metal/i.test([c?.material, c?.tag, tagBy.get(k)].filter(Boolean).join(' '))); } return metal.get(k); };
  for (let i = 0; i < wos.length; i += 400) {
    const part = wos.slice(i, i + 400);
    for (const l of db.all(`SELECT DISTINCT upper(wo) AS wo, article FROM plan_history_lines WHERE upper(wo) IN (${part.map(() => '?').join(',')})`, part)) if (isMetal(l.article)) out.add(l.wo);
  }
  return out;
}
function ottoOf(set, persoJobs, capacity) {
  const o = planning.readSource({ file: cleanPath(set.plan_otto_src) || null, uploaded: OTTO_UPLOAD, parser: planning.parseOtto });
  recordOtto(o);
  const source = { status: o.status, file: o.file || null, name: o.name || null, uploaded: !!o.uploaded, modified: o.modified || null, error: o.error || null, skipped: o.skipped || [] };
  const machines = db.all('SELECT * FROM plan_otto_machines ORDER BY sort_order, id');
  const speeds = db.all('SELECT * FROM plan_otto_speeds ORDER BY customer');
  if (o.status !== 'ok') return { source, machines, speeds, customers: [], running: [], queue: [], done: 0, tests: 0, load: [], projected: false, backlog: null };
  const maxAge = planMaxAge(set);
  const openAll = o.jobs.filter((j) => !j.done && !j.test);
  const hidden = openAll.filter((j) => planning.tooOld(j.due, maxAge));
  const open = openAll.filter((j) => !planning.tooOld(j.due, maxAge)).map((j) => ({ ...j }));
  // the shipper and cut-off from the perso work orders (open, else from the plan history)
  const wos = [...new Set(open.map((j) => String(j.wo || '').toUpperCase()).filter(Boolean))];
  const past = [];
  for (let i = 0; i < wos.length; i += 400) {
    const part = wos.slice(i, i + 400);
    for (const r of db.all(`SELECT wo, shipper, deadline FROM plan_history_jobs WHERE upper(wo) IN (${part.map(() => '?').join(',')})`, part)) {
      const t = /T(\d{2}):(\d{2})/.exec(r.deadline || '');
      const cutoff = t ? Number(t[1]) * 60 + Number(t[2]) : null;
      past.push({ wo: r.wo, shipper: r.shipper, cutoff: cutoff !== null && cutoff < 23 * 60 + 59 ? cutoff : null });
    }
  }
  planning.shipFromPerso(open, persoJobs, past);
  planning.linkOtto(persoJobs, open);
  const metalWos = metalWosOf(wos); for (const j of open) j.metal = metalWos.has(String(j.wo || '').toUpperCase()) || (persoJobs.some((p) => String(p.wo).toUpperCase() === String(j.wo || '').toUpperCase() && (p.articles || []).some((a) => /metal/i.test([a.card?.material, a.card?.tag].filter(Boolean).join(' ')))));
  const running = planning.orderOtto(open.filter((j) => j.running)); const queue = planning.orderOtto(open.filter((j) => !j.running));
  const load = planning.projectOtto(running, queue, machines, speeds, capacity, new Date());
  // customers for the speeds table: those in the open Matching jobs, and any with a speed set before
  const cust = new Map();
  for (const j of open) if (j.customer) { const c = cust.get(j.customer) || { customer: j.customer, name: j.customer_name, items: 0, jobs: 0 }; c.items += j.qty; c.jobs++; cust.set(j.customer, c); }
  for (const r of speeds) if (!cust.has(r.customer.toUpperCase())) cust.set(r.customer.toUpperCase(), { customer: r.customer.toUpperCase(), name: null, items: 0, jobs: 0 });
  const customers = [...cust.values()].map((c) => ({ ...c, speed: speeds.find((r) => r.customer.toUpperCase() === c.customer)?.speed ?? null })).sort((a, b) => b.items - a.items || a.customer.localeCompare(b.customer));
  // the pace: finished jobs (by End Date) and all work due (by Plan Date) in the export
  const real = o.jobs.filter((j) => !j.test);
  const backlog = backlogOf(open, hidden, { done: real.filter((j) => j.done && j.end_date).map((j) => ({ date: j.end_date, qty: j.qty })),
    due: real.filter((j) => j.due).map((j) => ({ date: j.due, qty: j.qty })) }, capacity, maxAge);
  return { source, machines, speeds, customers, running, queue, load: load || [], projected: !!load, backlog,
    done: o.jobs.filter((j) => j.done && !j.test).length, tests: o.jobs.filter((j) => j.test).length };
}
// 🚚 Dispatch: the open dispatch jobs (those due long ago hidden, as elsewhere), each linked to its work
// order's perso jobs and Matching jobs — where it is in the chain — in due order, then priority.
const DISP_PRIO = (p) => (/urgent/i.test(p || '') ? 0 : /high/i.test(p || '') ? 1 : /low/i.test(p || '') ? 3 : 2);
function dispOf(set, persoJobs, ottoOpen) {
  const d = planning.readSource({ file: cleanPath(set.plan_disp_src) || null, uploaded: DISP_UPLOAD, parser: planning.parseDisp });
  recordDisp(d);
  const source = { status: d.status, file: d.file || null, name: d.name || null, uploaded: !!d.uploaded, modified: d.modified || null, error: d.error || null, skipped: d.skipped || [] };
  if (d.status !== 'ok') return { source, jobs: [], done: 0, hidden: 0, hidden_qty: 0, max_age: planMaxAge(set) };
  const maxAge = planMaxAge(set);
  const openAll = d.jobs.filter((j) => !j.done);
  const hidden = openAll.filter((j) => planning.tooOld(j.due, maxAge));
  const open = openAll.filter((j) => !planning.tooOld(j.due, maxAge)).map((j) => ({ ...j }));
  // Matching: the open jobs (with their projected finish) and the finished ones still in its export
  const o = planning.readSource({ file: cleanPath(set.plan_otto_src) || null, uploaded: OTTO_UPLOAD, parser: planning.parseOtto });
  const ottoDone = o.status === 'ok' ? o.jobs.filter((j) => j.done && !j.test) : [];
  planning.linkDisp(open, persoJobs, [...ottoOpen, ...ottoDone]);
  attachDelays(open);
  open.sort((a, b) => ((a.due || '9') !== (b.due || '9') ? ((a.due || '9') < (b.due || '9') ? -1 : 1) : DISP_PRIO(a.prio) - DISP_PRIO(b.prio) || a.name.localeCompare(b.name)));
  lastDisp = { at: new Date().toISOString(), jobs: open };
  return { source, jobs: open, done: d.jobs.filter((j) => j.done).length, hidden: hidden.length, hidden_qty: hidden.reduce((t, j) => t + j.qty, 0), max_age: maxAge };
}
// ⏱ Dispatch delays: each job's new expected date — its own (set on the job) or its customer's and original
// due date's together: delay { new_date, reason, from: 'job' | 'group', group_date, group_reason }.
let lastDisp = null; // the open dispatch jobs as last worked out (for the delay report)
function attachDelays(jobs) {
  const groups = new Map(db.all('SELECT * FROM plan_disp_delays').map((r) => [`${String(r.customer).toUpperCase()}|${r.due}`, r]));
  const own = new Map(db.all('SELECT * FROM plan_disp_delay_jobs').map((r) => [String(r.key).toUpperCase(), r]));
  for (const j of jobs) {
    const g = groups.get(`${String(j.customer || '').toUpperCase()}|${j.due}`); const o = own.get(String(j.key).toUpperCase());
    j.delay = g || o ? { new_date: o?.new_date || g?.new_date || null, reason: (o?.new_date || o?.reason ? o?.reason : null) || g?.reason || null, from: o?.new_date ? 'job' : g?.new_date ? 'group' : null,
      group_date: g?.new_date || null, group_reason: g?.reason || null, job_date: o?.new_date || null, job_reason: o?.reason || null } : null;
  }
  const n = new Date(); const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  for (const j of jobs) j.delayed = isDelayed(j, today);
  return jobs;
}
function recordDisp(d) {
  if (d.status !== 'ok' || d.uploaded) return;
  try { const r = planHistory.ingestDisp(d.jobs, d.modified, d.file); if (r) log.info('Planning: Dispatch export recorded', r); } catch (err) { log.warn('Planning: Dispatch history not recorded', err.message); }
}
// Each new version of the linked export goes into the plan history (an uploaded copy doesn't).
function recordPlan(src) {
  if (src.status !== 'ok' || src.uploaded) return;
  try { const r = planHistory.ingest(src.lines, src.modified, src.file); if (r) { log.info('Planning: export recorded', r); volumeExt.syncHistory(); } } catch (err) { log.warn('Planning: history not recorded', err.message); }
}
// …and each new version of the Matching export into its own (📆 D+ due out, when Matching jobs were done).
function recordOtto(o) {
  if (o.status !== 'ok' || o.uploaded) return;
  try { const r = planHistory.ingestOtto(o.jobs, o.modified, o.file); if (r) log.info('Planning: Matching export recorded', r); } catch (err) { log.warn('Planning: Matching history not recorded', err.message); }
}
// Hourly exports are caught even with Planning closed, and the files Planning reads are read in
// the background (at start-up and whenever one is saved again), so opening the tab finds them
// ready instead of reading them from the network then. Checking is cheap: a file is only read
// again when it has changed.
// first, in the background: the shares answer, and changed files read (netfile.js), so a slow network can't freeze the app
const prefetchAll = (files) => Promise.all(files.filter(Boolean).map((f) => netfile.prefetch(f).catch(() => false)));
async function checkPlanExport() {
  const set = getSettings();
  const file = cleanPath(set.plan_src);
  await prefetchAll([file, cleanPath(set.plan_db), cleanPath(set.plan_otto_src), cleanPath(set.plan_disp_src)]);
  try {
    if (file) recordPlan(planning.readSource({ file }));
    if (cleanPath(set.plan_db)) planning.readCards({ file: cleanPath(set.plan_db), table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
    if (cleanPath(set.plan_otto_src)) recordOtto(planning.readSource({ file: cleanPath(set.plan_otto_src), parser: planning.parseOtto }));
    if (cleanPath(set.plan_disp_src)) recordDisp(planning.readSource({ file: cleanPath(set.plan_disp_src), parser: planning.parseDisp }));
  } catch (err) { log.warn('Planning: reading ahead', err.message); }
}
const checkPlanExportSafe = () => checkPlanExport().catch((err) => log.warn('Planning: reading ahead', err.message));
setTimeout(checkPlanExportSafe, 3000).unref();
setInterval(checkPlanExportSafe, 2 * 60 * 1000).unref();
const planTime = (s, fallback) => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : fallback; };
// The open work orders, as jobs in order (mode fifo | bau), with the capacity projection.
function planData(modeQ) {
  const set = getSettings();
  const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
  recordPlan(src);
  const capacity = { rate: Number(set.plan_rate) || null, lines: Number(set.plan_lines) || 1, start: planTime(set.plan_day_start, 360), end: planTime(set.plan_day_end, 1320),
    days: String(set.plan_days || '1,2,3,4,5').split(',').map(Number).filter((d) => d >= 0 && d <= 6),
    buffer: Math.max(0, Number(set.plan_buffer) || 0), changeover: Math.max(0, Number(set.plan_changeover) || 0) };
  const source = { status: src.status, file: src.file || null, name: src.name || null, uploaded: !!src.uploaded, modified: src.modified || null, read_at: src.read_at || null, error: src.error || null,
    lines: src.lines?.length || 0, skipped: src.skipped || [] };
  const db_ = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cardsDb = { status: db_.status, file: db_.file || null, name: db_.name || null, modified: db_.modified || null, table: db_.table || null, count: db_.count || 0, error: db_.error || null, columns: db_.columns || null };
  const rules = db.all('SELECT * FROM plan_speeds ORDER BY type, material, sides');
  let sharedSetup = null; try { sharedSetup = JSON.parse(metaGet('shared_setup_info') || 'null'); } catch { /* none */ }
  // working time for the next two weeks (the Gantt's shading; available hours a day)
  const now = new Date();
  const windows = planning.workingWindows(now, new Date(now.getTime() + 14 * 86400000), capacity).map((w) => ({ start: w.start.toISOString(), end: w.end.toISOString() }));
  const available = planning.minutesByDay(now, new Date(now.getTime() + 14 * 86400000), capacity);
  if (src.status !== 'ok') { const otto0 = ottoOf(set, [], capacity); return ({ shared_setup: sharedSetup, windows, available, now: now.toISOString(), otto: otto0, disp: dispOf(set, [], [...otto0.running, ...otto0.queue]), machines: db.all('SELECT * FROM plan_machines ORDER BY sort_order, id'), machine_load: [], capacity_by_type: [], product_types: [], source, cards_db: cardsDb, rules, combos: [], capacity, mode: (['bau', 'score', 'mitigation'].includes(modeQ) ? modeQ : 'fifo'), running: [], queue: [], slots: [] }); }
  const mode = (['bau', 'score', 'mitigation'].includes(modeQ) ? modeQ : 'fifo');
  const oeeRows = db.all('SELECT customer, oee FROM plan_oee ORDER BY customer');
  const oeeDefault = Number(set.plan_oee_default) > 0 && Number(set.plan_oee_default) <= 100 ? Number(set.plan_oee_default) / 100 : null;
  const maxAge = planMaxAge(set);
  const hiddenJobs = planning.jobsOf(src.lines.filter((l) => planning.tooOld(l.due, maxAge)));
  // 🔬 learned run times (Setup › Run times): each card line timed from the history of that card
  const learnOn = set.plan_learned_times === '1';
  const model = learnOn ? planLearn.modelFor({ cards: db_.status === 'ok' ? db_.cards : null, cardsKey: `${db_.file}|${db_.modified}|${db_.count}` }) : null;
  const kindKey = (c) => [c.type, c.material, c.sides].map((v) => String(v ?? '').trim().toLowerCase()).join('|');
  const learned = model ? (l, withRule) => planLearn.predict(model, { article: l.article, qty: l.qty, customer: l.customer, kindKey: l.card ? kindKey(l.card) : null }, { withRule }) : null;
  const lines = planning.withSpeeds(src.lines.filter((l) => !planning.tooOld(l.due, maxAge)).map((l) => ({ ...l })), db_.status === 'ok' ? db_.cards : null, rules, capacity.rate,
    { by: new Map(oeeRows.map((r) => [r.customer.toUpperCase(), r.oee])), fallback: oeeDefault }, learned);
  // customers for the OEE table: those in the open work orders (name from the card database) and any set before
  const custNames = new Map();
  if (db_.status === 'ok') for (const c of db_.cards.values()) if (c.trigram && c.customer && !custNames.has(c.trigram.toUpperCase())) custNames.set(c.trigram.toUpperCase(), c.customer);
  const custCards = new Map();
  for (const l of lines) if (l.customer) custCards.set(l.customer.toUpperCase(), (custCards.get(l.customer.toUpperCase()) || 0) + l.qty);
  const oeeList = [...new Set([...custCards.keys(), ...oeeRows.map((r) => r.customer.toUpperCase())])].map((c) => ({
    customer: c, name: custNames.get(c) || null, cards: custCards.get(c) || 0, oee: oeeRows.find((r) => r.customer.toUpperCase() === c)?.oee ?? null,
  })).sort((a, b) => b.cards - a.cards || a.customer.localeCompare(b.customer));
  const unknown = db_.status === 'ok' ? [...new Set(lines.filter((l) => !l.card).map((l) => l.article))] : [];
  const jobs = volumeExt.applyToJobs(planning.jobsOf(lines)); // 📦 applied volume extensions: the final due date
  const modifiers = modifiersOf(set);
  const scored = planning.scoreJobs(jobs, { now: new Date(), deadline: modifiers.deadline, rules: modifiers.rules, shifts: modifiers.shifts, shiftStarts: modifiers.shift_starts, off: modifiers.off,
    tagOf: (ax) => modifiers.tagBy.get(planning.axKey(ax)) || null });
  modifiers.current_shift = scored.shift;
  const running = planning.order(jobs.filter((j) => j.running), mode === 'score' ? 'score' : 'fifo');
  // pins for jobs no longer in the export are cleared
  const keys = new Set(jobs.map((j) => j.key));
  const pinRows = db.all('SELECT * FROM plan_pins ORDER BY id');
  for (const pr of pinRows) if (!keys.has(pr.key)) db.run('DELETE FROM plan_pins WHERE id = ?', [pr.id]);
  let queue = planning.order(jobs.filter((j) => !j.running), mode === 'mitigation' ? 'fifo' : mode, pinRows.filter((pr) => keys.has(pr.key)).map((pr) => pr.key));
  const machines = db.all('SELECT * FROM plan_machines ORDER BY sort_order, id');
  // 🛟 mitigation: what can still be on time first, with the plan deciding what can't
  const mitiDays = Math.max(0, Number(set.plan_miti_days ?? 5) || 0);
  const mitigation = { days: mitiDays, horizon: mitiDays ? planning.workingDaysAhead(new Date(), mitiDays, capacity.days) : null };
  if (mode === 'mitigation') {
    const useM = machines.some((m) => m.active);
    const at = new Date();
    queue = planning.mitigate(running, queue, { now: at, horizon: mitigation.horizon,
      stepper: (r, q) => (useM ? planning.machineStepper(r, q, machines, capacity, at) : planning.lineStepper(r, q, capacity, at)) });
  }
  // with machines: each card line planned on a machine that runs its type; else spread over the lines running
  const machineLoad = machines.some((m) => m.active) ? planning.projectMachines(running, queue, machines, capacity, new Date()) : false;
  const projected = machineLoad ? true : planning.project(running, queue, capacity, new Date());
  const types = [...new Set(db_.status === 'ok' ? [...db_.cards.values()].map((c) => c.type).filter(Boolean) : [])].sort();
  const otto = ottoOf(set, [...running, ...queue], capacity);
  const disp = dispOf(set, [...running, ...queue], [...otto.running, ...otto.queue]);
  // the pace from the plan history: jobs done (when they left the export) and all jobs due
  const since = new Date(Date.now() - 10 * 86400000);
  const histFirst = db.get('SELECT MIN(file_modified) AS f FROM plan_history_reads')?.f || null;
  // the pace: from the timing report (cards persoed, and the jobs due, by day) — the same on every PC; until
  // there is one, from this PC's own plan history
  const pace = planHistory.persoPace(localYmd(since), [...running, ...queue]);
  const backlog = backlogOf([...running, ...queue], hiddenJobs, pace.any ? { done: pace.done, due: pace.due, from: pace.from } : {
    done: planHistory.donePerDay(since.toISOString(), localYmd),
    due: db.all('SELECT due, qty FROM plan_history_jobs WHERE due >= ?', [localYmd(since)]).map((r) => ({ date: r.due, qty: r.qty })),
    from: histFirst }, capacity, maxAge);
  backlog.pace_from = pace.any ? 'runs' : 'history';
  delete modifiers.tagBy;
  const pdataStatus = (() => { const f = cleanPath(set.kpi_perso_data) || null; if (!f) return null; let st; try { st = require('./persodata').stamp(); } catch { st = {}; }
    return { status: fs.existsSync(f) ? 'ok' : 'missing', rows: st.n || 0, first: st.first || null, last: st.last || null }; })();
  return ({ volume: volumeOf(set, custNames), pdata: pdataStatus, shared_setup: sharedSetup, mitigation, modifiers, backlog, otto, disp, oee: oeeList, oee_default: oeeDefault, windows, available, machines, machine_load: machineLoad || [], capacity_by_type: planning.capacityByType(lines, machines, capacity), product_types: types,
    source, cards_db: cardsDb, rules, combos: planning.combos(lines, rules), unknown_articles: unknown, no_speed: lines.filter((l) => l.speed === null || l.speed_from === 'average').length,
    learned_times: { on: learnOn, runs: model?.runs || 0, setup: model ? Math.round(model.setup * 10) / 10 : null, lines: lines.length,
      card: lines.filter((l) => l.speed_from === 'learned:card').length, kind: lines.filter((l) => l.speed_from === 'learned:kind').length, all: lines.filter((l) => l.speed_from === 'learned:all').length }, averaged: lines.some((l) => l.speed_from === 'average'),
    capacity, mode, projected, now: new Date().toISOString(), running, queue, slots: planning.loadByDeadline([...running, ...queue]) });
}
router.get('/plan', h((req, res) => res.json(planData(req.query.mode))));

// 🗂 Adding cards to the card database (Access) from SITHUB (cardwrite.js): for people without Access or an
// inventory management account. The cards to add are those the open work orders or the production reports name but
// the database doesn't have, started with what the reports know (customer, item name); the rest is typed in.
const cardWrite = require('./cardwrite');
let cardSchemaCache = null; // { sig, value }
async function cardSchema(file, table) {
  const st = fs.statSync(file); const sig = `${file}|${table}|${st.mtimeMs}|${st.size}`;
  if (cardSchemaCache?.sig === sig) return cardSchemaCache.value;
  const v = await bg.within(bg.run('cardSchema', { file, table }), 45000);
  if (!v) return null; // still being read
  if (v.status === 'error') throw new HttpError(400, v.error);
  cardSchemaCache = { sig, value: v };
  return v;
}
// 🔽 the fixed answers (cardwrite.js): the defaults until an admin changes them
function cardChoices() { try { const v = JSON.parse(db.get("SELECT value FROM settings WHERE key = 'card_choices'")?.value || 'null'); if (v && typeof v === 'object') return v; } catch { /* the defaults */ } return { ...cardWrite.DEFAULT_CHOICES }; }
function cardDbOf() {
  const set = getSettings();
  const file = cleanPath(set.plan_db) || null; const table = set.plan_db_table || 'Cards';
  const r = planning.readCards({ file, table, columns: cardKeyCols(set) });
  return { file, table, r, writable: cardWrite.writable(file) };
}
// the columns the reports' figures go into (the table's own, by name)
function cardPrefillCols(schema, used) {
  const has = (n) => (n && schema.columns.some((c) => c.name === n) ? n : null);
  const find = (re) => schema.columns.find((c) => c.writable && re.test(c.name))?.name || null;
  return { key: has(used?.key) || find(/^ax ?ref$/i), name: has(used?.name) || find(/item ?name|cardbody ?name|card ?name/i), customer: find(/^customer( ?name)?$/i) || has(used?.customer), trigram: has(used?.trigram) || find(/^trigram$/i) };
}
// AX Refs the work orders or production name that the card database hasn't got, with what the reports know of them
function cardsMissing(known) {
  const set = getSettings(); const names = customerNames(); const out = new Map();
  const at = (ax) => { const k = planning.axKey(ax); if (!k || known.has(k)) return null; if (!out.has(k)) out.set(k, { ax: String(ax).trim(), item_name: null, customer: null, trigram: null, open_qty: 0, wos: new Set(), produced: 0, last_run: null }); return out.get(k); };
  try {
    const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
    for (const l of src.lines || []) { const m = at(l.article); if (!m) continue; m.open_qty += Number(l.qty) || 0; m.wos.add(l.wo); m.trigram ||= l.customer || null; }
  } catch { /* no open work orders */ }
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const prod = [...db.all('SELECT item, item_name, customer, trigram, max(start_at) AS last, sum(qty) AS q FROM prod_runs WHERE item IS NOT NULL AND start_at >= ? GROUP BY item, item_name, customer, trigram', [since]),
    ...db.all('SELECT item, item_name, customer, trigram, max(day) AS last, sum(qty) AS q FROM perso_output WHERE item IS NOT NULL AND day >= ? GROUP BY item, item_name, customer, trigram', [since])];
  for (const r of prod) {
    const m = at(r.item); if (!m) continue;
    m.produced += Number(r.q) || 0;
    if (!m.last_run || r.last > m.last_run) { m.last_run = r.last; m.item_name = r.item_name || m.item_name; m.customer = r.customer || m.customer; m.trigram = r.trigram || m.trigram; }
  }
  return [...out.values()].map((m) => ({ ...m, customer: m.customer || (m.trigram ? names.get(String(m.trigram).toUpperCase()) || null : null), wos: [...m.wos].slice(0, 8), wo_count: m.wos.size }))
    .sort((a, b) => b.open_qty - a.open_qty || b.produced - a.produced).slice(0, 200);
}
router.get('/plan/cards', h(async (req, res) => {
  const { file, table, r, writable } = cardDbOf();
  const base = { file, name: file ? path.basename(file) : null, table, writable, status: r.status, count: r.count || 0, error: r.error || null,
    additions: db.all("SELECT id, ax_ref, item_name, fields, by_name, account_id, created_at, status, checked_by, checked_at, undone_by, undone_at, reason FROM card_additions WHERE status = 'new' OR created_at >= ? ORDER BY id DESC LIMIT 200",
      [new Date(Date.now() - 60 * 86400000).toISOString()]).map((x) => ({ ...x, fields: Object.fromEntries(JSON.parse(x.fields || '[]')), mine: !!req.account && x.account_id === req.account.id })),
    engine_url: cardWrite.ENGINE_URL, choices: cardChoices(), can_edit_choices: canReviewCards(req) || !accounts.enabled() || accounts.hasRight(req, 'setup'),
    can_review: canReviewCards(req), me: req.account?.person || null };
  if (r.status !== 'ok' || !writable) return res.json({ ...base, schema: null, missing: r.status === 'ok' ? cardsMissing(r.cards) : [] });
  const schema = await cardSchema(file, table);
  if (!schema) return res.json({ ...base, schema: null, reading: true, missing: cardsMissing(r.cards) });
  res.json({ ...base, schema, prefill: cardPrefillCols(schema, r.columns), missing: cardsMissing(r.cards) });
}));
// { column, answers: [...] }: a column's fixed answers (none: typed freely again); the setup right
router.put('/plan/cards/choices', h((req, res) => {
  if (accounts.enabled() && !accounts.hasRight(req, 'setup') && !accounts.hasRight(req, 'cards')) throw new HttpError(403, 'Changing the answers needs the “Approve new cards” right');
  const column = String(req.body?.column || '').trim().slice(0, 64);
  if (!column) throw new HttpError(400, 'Which column?');
  const seen = new Set(); const answers = [];
  for (const a of Array.isArray(req.body?.answers) ? req.body.answers : []) { const t = String(a ?? '').trim().slice(0, 255); if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); answers.push(t); } }
  if (answers.length > 100) throw new HttpError(400, 'At most 100 answers');
  const all = cardChoices(); const k = Object.keys(all).find((x) => x.toLowerCase() === column.toLowerCase()) || column;
  if (answers.length) all[k] = answers; else delete all[k];
  db.run("INSERT INTO settings (key, value) VALUES ('card_choices', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [JSON.stringify(all)]);
  log.info(`🗂 Card database: ${k}'s answers ${answers.length ? `set to ${answers.join(', ')}` : 'removed (typed freely)'} by ${req.account?.person || 'this PC'}`);
  res.json({ choices: all });
}));
// a change that touches no row, rolled back: the engine, its bitness and write access, nothing changed
router.post('/plan/cards/test', h(async (req, res) => {
  const { file, table, r, writable } = cardDbOf();
  if (!writable) throw new HttpError(400, 'The card database isn\'t an Access file (.accdb / .mdb)');
  if (r.status !== 'ok') throw new HttpError(400, r.error || 'The card database can\'t be read');
  const schema = await cardSchema(file, table); if (!schema) throw new HttpError(503, 'The card database is still being read: try again in a moment');
  const out = await cardWrite.test({ file, table: schema.table, key: cardPrefillCols(schema, r.columns).key });
  res.status(out.ok ? 200 : 400).json(out.ok ? out : { ...out, error: out.error });
}));
// 🗂 Adding a card: live at once (anyone with Production), then reviewed. Everyone with the "Review new cards" right
// (admins too) gets a ✉ message; they mark it checked, or undo it: taken out of the Access file again, with why, and
// whoever added it is told. Nothing waits for anyone: an absent reviewer never holds a card up.
const canReviewCards = (req) => !accounts.enabled() || accounts.hasRight(req, 'cards');
const whoOf = (req) => req.account?.person || String(req.get('X-User-Name') || '').slice(0, 60) || null;
const cardNote = (to, title, body, id) => { if (!to) return; try { db.run('INSERT INTO messages (to_person, kind, title, body, from_person, topic, link) VALUES (?, ?, ?, ?, ?, ?, ?)', [to, 'message', title, body, 'SITHUB', `card-added-${id}`, '#/cards']); } catch (err) { log.warn('🗂 Card message', err.message); } };
// the values checked against the table and the answers now: { file, schema, cols, fields, ax }
async function cardCheck(values) {
  const { file, table, r, writable } = cardDbOf();
  if (!writable) throw new HttpError(400, 'The card database isn\'t an Access file (.accdb / .mdb)');
  if (r.status !== 'ok') throw new HttpError(400, r.error || 'The card database can\'t be read');
  const schema = await cardSchema(file, table); if (!schema) throw new HttpError(503, 'The card database is still being read: try again in a moment');
  const cols = cardPrefillCols(schema, r.columns);
  if (!cols.key) throw new HttpError(400, `The ${schema.table} table has no AX Ref column`);
  const { fields, errors } = cardWrite.prepare(schema, values || {}, cols.key, cardChoices());
  if (errors.length) throw new HttpError(400, errors.join(' · '));
  const ax = String(fields.find((f) => f.name === cols.key).value);
  if (r.cards.has(planning.axKey(ax))) throw new HttpError(409, `${ax} is already in the card database`);
  return { file, schema, cols, fields, ax };
}
// { values }: written into the Access file now; the reviewers are told
router.post('/plan/cards/add', h(async (req, res) => {
  const { file, schema, cols, fields, ax } = await cardCheck(req.body?.values);
  const out = await cardWrite.write({ file, table: schema.table, key: cols.key, fields });
  if (!out.ok) throw new HttpError(out.exists ? 409 : 400, out.error);
  const by = whoOf(req);
  const id = Number(db.run('INSERT INTO card_additions (ax_ref, item_name, fields, by_name, account_id, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [ax, cols.name ? fields.find((f) => f.name === cols.name)?.value ?? null : null, JSON.stringify(fields.map((f) => [f.name, f.value])), by, req.account?.id ?? null, out.provider || null, new Date().toISOString()]).lastInsertRowid);
  log.info(`🗂 Card ${ax} added to the card database by ${by || '?'} (${fields.length} fields, ${out.provider || ''})`);
  for (const p of accounts.peopleWithRight('cards')) if (p.toLowerCase() !== String(by || '').toLowerCase()) cardNote(p, `🗂 New card to check: ${ax}`, `${by || 'Someone'} added ${ax} to the card database. It's live; check it on 🗂 Card database, and undo it there if it's wrong.`, id);
  planning.forgetCards(); cardSchemaCache = null;
  res.status(201).json({ ok: true, id, ax_ref: ax });
}));
// ✓ checked: off the list to check
router.post('/plan/cards/additions/:id/checked', h((req, res) => {
  if (!canReviewCards(req)) throw new HttpError(403, 'Checking new cards needs the “Review new cards” right');
  const a = db.get("SELECT * FROM card_additions WHERE id = ? AND status = 'new'", [Number(req.params.id)]);
  if (!a) throw new HttpError(404, 'That card isn\'t waiting to be checked');
  db.run("UPDATE card_additions SET status = 'checked', checked_by = ?, checked_at = ? WHERE id = ?", [whoOf(req), new Date().toISOString(), a.id]);
  res.json({ ok: true });
}));
// { reason }: undone — the row taken out of the Access file again (a copy of the database kept first)
router.post('/plan/cards/additions/:id/undo', h(async (req, res) => {
  if (!canReviewCards(req)) throw new HttpError(403, 'Undoing a card needs the “Review new cards” right');
  const a = db.get("SELECT * FROM card_additions WHERE id = ? AND status <> 'undone'", [Number(req.params.id)]);
  if (!a) throw new HttpError(404, 'That card has already been undone');
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (!reason) throw new HttpError(400, 'Say why, so whoever added it can put it right');
  const { file, table, r, writable } = cardDbOf();
  if (!writable || r.status !== 'ok') throw new HttpError(400, r.error || 'The card database can\'t be written to');
  const schema = await cardSchema(file, table); if (!schema) throw new HttpError(503, 'The card database is still being read: try again in a moment');
  const cols = cardPrefillCols(schema, r.columns);
  const keyCol = schema.columns.find((c) => c.name === cols.key);
  const out = await cardWrite.remove({ file, table: schema.table, key: cols.key, value: a.ax_ref, oledb: keyCol?.oledb || 'VarWChar' });
  if (!out.ok) throw new HttpError(out.gone ? 409 : 400, out.error);
  const by = whoOf(req);
  db.run("UPDATE card_additions SET status = 'undone', undone_by = ?, undone_at = ?, reason = ? WHERE id = ?", [by, new Date().toISOString(), reason, a.id]);
  log.info(`🗂 Card ${a.ax_ref} undone by ${by || '?'} (taken out of the card database): ${reason}`);
  cardNote(a.by_name, `🗂 ${a.ax_ref} was taken out of the card database`, `${by || 'Someone'} undid the card ${a.ax_ref} you added: “${reason}”. Add it again from 🗂 Card database once it's put right.`, a.id);
  planning.forgetCards(); cardSchemaCache = null;
  res.json({ ok: true });
}));
// The machines and the product types each runs ("DOD, Laser"; blank = any).
const machineFields = (b) => {
  const f = {};
  if ('name' in b) { f.name = String(b.name || '').trim(); if (!f.name) throw new HttpError(400, 'Give the machine a name'); }
  if ('types' in b) f.types = String(b.types || '').split(/[,;]/).map((t) => t.trim()).filter(Boolean).join(', ') || null;
  if ('active' in b) f.active = b.active ? 1 : 0;
  return f;
};
router.post('/plan/machines', h((req, res) => {
  const f = machineFields({ name: req.body.name, types: req.body.types, active: req.body.active ?? true });
  const order = (db.get('SELECT MAX(sort_order) AS m FROM plan_machines')?.m ?? -1) + 1;
  res.status(201).json(fresh('plan_machines', insertRow('plan_machines', { ...f, sort_order: order })));
}));
router.patch('/plan/machines/:id', h((req, res) => {
  const old = db.get('SELECT * FROM plan_machines WHERE id = ?', [req.params.id]);
  if (!old) throw notFound('Machine');
  res.json(fresh('plan_machines', updateRow('plan_machines', old.id, machineFields(req.body))));
}));
router.delete('/plan/machines/:id', h((req, res) => {
  if (!db.run('DELETE FROM plan_machines WHERE id = ?', [req.params.id]).changes) throw notFound('Machine');
  res.status(204).end();
}));

// ⚖ Priority modifiers: the rule lists, the shift table, card tags, which modules are off, and the
// deadline module's numbers.
const hm = (s, fallback) => { const m = String(s ?? '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : fallback; };
const modNum = (v, d) => (String(v ?? '').trim() === '' || Number.isNaN(Number(v)) ? d : Number(v));
function modifiersOf(set) {
  const tags = db.all('SELECT * FROM plan_card_tags ORDER BY tag, ax');
  const rules = db.all('SELECT * FROM plan_modifiers ORDER BY list, customer, tag, type, id');
  const D = planning.DEADLINE_DEFAULTS;
  return {
    rules, shifts: db.all('SELECT * FROM plan_mod_shifts ORDER BY customer'), tags, tagBy: new Map(tags.map((t) => [planning.axKey(t.ax), t.tag])),
    lists: [...new Set(['Matching', 'Dispatch', 'Manual', ...rules.map((r) => r.list)])],
    off: String(set.plan_mod_off || '').split(',').map((x) => x.trim()).filter(Boolean),
    shift_starts: { night: hm(set.plan_shift_night, 21 * 60 + 45), morning: hm(set.plan_shift_morning, 5 * 60 + 45), afternoon: hm(set.plan_shift_afternoon, 13 * 60 + 45) },
    deadline: { base: modNum(set.plan_dl_base, D.base), per_day: modNum(set.plan_dl_per_day, D.per_day), max_extra: modNum(set.plan_dl_max, D.max_extra), lead: modNum(set.plan_dl_lead, D.lead) },
  };
}
const modText = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const modFields = (b) => {
  const f = {};
  if ('list' in b) { f.list = String(b.list || '').trim(); if (!f.list) throw new HttpError(400, 'Name the list'); }
  if ('customer' in b) f.customer = modText(b.customer)?.toUpperCase() || null;
  for (const k of ['tag', 'type', 'note', 'authoriser']) if (k in b) f[k] = modText(b[k]);
  if ('tag' in b && f.tag) f.tag = f.tag.toUpperCase();
  if ('until' in b) { f.until = modText(b.until); if (f.until && !/^\d{4}-\d{2}-\d{2}$/.test(f.until)) throw new HttpError(400, 'Until must be a date'); }
  if ('value' in b) { f.value = Number(String(b.value ?? '').replace(',', '.')); if (String(b.value ?? '').trim() === '' || Number.isNaN(f.value)) throw new HttpError(400, 'The modifier must be a number'); }
  return f;
};
router.post('/plan/modifiers', h((req, res) => {
  const f = modFields({ list: req.body.list, customer: req.body.customer, tag: req.body.tag, type: req.body.type, value: req.body.value, note: req.body.note, authoriser: req.body.authoriser, until: req.body.until });
  res.status(201).json(fresh('plan_modifiers', insertRow('plan_modifiers', f)));
}));
router.patch('/plan/modifiers/:id', h((req, res) => {
  const old = db.get('SELECT * FROM plan_modifiers WHERE id = ?', [req.params.id]);
  if (!old) throw notFound('Modifier');
  res.json(fresh('plan_modifiers', updateRow('plan_modifiers', old.id, modFields(req.body))));
}));
router.delete('/plan/modifiers/:id', h((req, res) => {
  if (!db.run('DELETE FROM plan_modifiers WHERE id = ?', [req.params.id]).changes) throw notFound('Modifier');
  res.status(204).end();
}));
// The shift values for a customer ({ night, morning, afternoon }; all blank removes the row).
router.put('/plan/mod-shifts/:customer', h((req, res) => {
  const customer = String(req.params.customer || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(customer)) throw new HttpError(400, 'Not a customer code');
  const old = db.get('SELECT * FROM plan_mod_shifts WHERE customer = ?', [customer]);
  const f = {};
  for (const k of planning.SHIFTS) {
    const raw = k in req.body ? String(req.body[k] ?? '').replace(',', '.').trim() : old?.[k] ?? '';
    const v = raw === '' || raw === null ? null : Number(raw);
    if (v !== null && Number.isNaN(v)) throw new HttpError(400, 'The modifier must be a number');
    f[k] = v;
  }
  if (planning.SHIFTS.every((k) => !f[k])) { if (old) db.run('DELETE FROM plan_mod_shifts WHERE id = ?', [old.id]); return res.json(null); }
  res.json(old ? fresh('plan_mod_shifts', updateRow('plan_mod_shifts', old.id, f)) : fresh('plan_mod_shifts', insertRow('plan_mod_shifts', { customer, ...f })));
}));
// Card tags: one ({ ax, tag }; blank tag removes it) or pasted lines "AX<tab>Tag" ({ text }).
function setTag(ax, tag) {
  ax = String(ax ?? '').trim(); tag = String(tag ?? '').trim().toUpperCase();
  if (!ax) return 0;
  const old = db.get('SELECT * FROM plan_card_tags WHERE ax = ?', [ax]);
  if (!tag) { if (old) db.run('DELETE FROM plan_card_tags WHERE id = ?', [old.id]); return 0; }
  if (old) { if (old.tag !== tag) updateRow('plan_card_tags', old.id, { tag }); } else insertRow('plan_card_tags', { ax, tag });
  return 1;
}
router.post('/plan/card-tags', h((req, res) => {
  if (typeof req.body.text === 'string') {
    let n = 0;
    db.tx(() => { for (const line of req.body.text.split(/\r?\n/)) { const [ax, tag] = line.split(/\t|;|,/).map((x) => x?.trim()); if (ax && tag && !/^ax/i.test(ax)) n += setTag(ax, tag); } });
    return res.json({ saved: n });
  }
  res.json({ saved: setTag(req.body.ax, req.body.tag) });
}));
// Brings the modifier pages over from the Production Planning workbook: ShiftLookup, ManualLookup,
// MatchingLookup and DispatchLookup, and the Cards sheet's AX / Tag list. The lists it brings
// replace those of the same name.
router.post('/plan/modifiers/import', express.raw({ type: '*/*', limit: '50mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the Production Planning workbook');
  const { readBook } = require('./xlsxread');
  let book;
  try { book = readBook(req.body); } catch (err) { throw new HttpError(400, `Can't read it: ${err.message}`); }
  const rowsOf = (name) => {
    const info = book.sheets.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!info) return null;
    const sh = book.sheet(info.name); const grid = [];
    for (const c of sh.cells.values()) { (grid[c.row] = grid[c.row] || [])[c.col] = c.v; }
    return grid;
  };
  const num = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : Number(v));
  const got = { lists: {}, shifts: 0, tags: 0 };
  db.tx(() => {
    for (const [sheet, list] of [['MatchingLookup', 'Matching'], ['DispatchLookup', 'Dispatch'], ['ManualLookup', 'Manual']]) {
      const g = rowsOf(sheet); if (!g) continue;
      const head = (g[1] || []).map((x) => String(x ?? '').trim().toLowerCase());
      const col = (n) => head.indexOf(n);
      db.run('DELETE FROM plan_modifiers WHERE list = ?', [list]);
      let n = 0;
      for (let r = 2; r < g.length; r++) {
        const row = g[r] || []; const v = num(row[col('modifier')]);
        if (!row[col('customer')] || !v) continue; // a customer with no modifier set adds nothing
        insertRow('plan_modifiers', { list, customer: String(row[col('customer')]).trim().toUpperCase(), tag: modText(row[col('tag')])?.toUpperCase() || null, value: v,
          note: modText(row[col(list === 'Manual' ? 'reason' : 'additional steps')]), authoriser: col('authoriser') >= 0 ? modText(row[col('authoriser')]) : null });
        n++;
      }
      got.lists[list] = n;
    }
    const sg = rowsOf('ShiftLookup');
    if (sg) {
      const head = (sg[1] || []).map((x) => String(x ?? '').trim().toLowerCase());
      for (let r = 2; r < sg.length; r++) {
        const row = sg[r] || []; const customer = String(row[head.indexOf('customer')] ?? '').trim().toUpperCase();
        if (!customer) continue;
        const f = Object.fromEntries(planning.SHIFTS.map((k) => [k, num(row[head.indexOf(k)]) || null]));
        const old = db.get('SELECT id FROM plan_mod_shifts WHERE customer = ?', [customer]);
        if (planning.SHIFTS.every((k) => !f[k])) { if (old) db.run('DELETE FROM plan_mod_shifts WHERE id = ?', [old.id]); continue; }
        if (old) updateRow('plan_mod_shifts', old.id, f); else insertRow('plan_mod_shifts', { customer, ...f });
        got.shifts++;
      }
    }
    const cg = rowsOf('Cards');
    if (cg) { // the AX / Tag list beside the card table
      const head = (cg[1] || []).map((x) => String(x ?? '').trim().toLowerCase());
      const ax = head.lastIndexOf('ax'); const tag = head.lastIndexOf('tag');
      if (ax >= 0 && tag >= 0) for (let r = 2; r < cg.length; r++) { const row = cg[r] || []; if (row[ax] !== null && row[ax] !== undefined && row[tag]) got.tags += setTag(planning.axKey(row[ax]), row[tag]); }
    }
  });
  if (!Object.keys(got.lists).length && !got.shifts && !got.tags) throw new HttpError(400, 'No modifier pages found (MatchingLookup, DispatchLookup, ManualLookup, ShiftLookup)');
  res.json(got);
}));

// 📄 Generate plan: the operator sheets as a PDF. The page sends what to draw; the PDF is kept a
// few minutes so the browser can open it by address (and save it with a proper name).
const { renderPlanPdf } = require('./plansheet');
const planPdfs = new Map(); // id → { buf, name, at }
router.post('/plan/sheet', express.json({ limit: '10mb' }), h(async (req, res) => {
  const m = req.body || {};
  if (!Array.isArray(m.pages)) throw new HttpError(400, 'Nothing to draw');
  const buf = await renderPlanPdf(m);
  const now = Date.now();
  for (const [k, v] of planPdfs) if (now - v.at > 15 * 60000) planPdfs.delete(k);
  while (planPdfs.size >= 30) planPdfs.delete(planPdfs.keys().next().value);
  const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const d = new Date();
  const name = `${String(m.file_label || 'Plan').replace(/[^\w .-]/g, '').trim() || 'Plan'} ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.pdf`;
  planPdfs.set(id, { buf, name, at: now });
  res.status(201).json({ url: `api/plan/sheet/${id}/${encodeURIComponent(name)}`, name, bytes: buf.length });
}));
// 📄 Automatic plans (Production › Config): the plan made on a schedule into a set file, overwritten each time
const planAuto = require('./planauto');
planAuto.useDeps({ planData, renderPlanPdf, log });
planAuto.start();
router.get('/plan/auto', h((req, res) => res.json({ plans: planAuto.overview() })));
router.put('/plan/auto', h((req, res) => { planAuto.save(req.body?.plans); res.json({ plans: planAuto.overview() }); }));
router.post('/plan/auto/:id/run', h(async (req, res) => {
  const s = planAuto.list().find((x) => x.id === req.params.id);
  if (!s) throw notFound('Automatic plan');
  const r = await planAuto.run(s);
  res.status(r.ok ? 200 : 502).json({ ...r, error: r.error || undefined, plans: planAuto.overview() });
}));
// the file it last wrote, to check it
router.get('/plan/auto/:id/file', h((req, res) => {
  const s = planAuto.list().find((x) => x.id === req.params.id);
  if (!s) throw notFound('Automatic plan');
  const file = planAuto.target(s);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Not made yet (or the folder can\'t be reached from the server)');
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${path.basename(file).replace(/"/g, '')}"`);
  res.sendFile(path.resolve(file));
}));
router.get('/plan/sheet/:id/:name?', h((req, res) => {
  const f = planPdfs.get(req.params.id);
  if (!f) throw new HttpError(404, 'That plan has expired — generate it again');
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `inline; filename="${f.name}"`);
  res.send(f.buf);
}));

// 📦 The planning setup on its own — to move it to a planner on a server (or back): the plan_*
// settings and the machines, speeds, OEE, Matching machines and speeds, modifiers, shift values, card
// tags and pins. With ?history=1 also the history built up from the exports (each export read and
// each job seen, for the pace and on-time figures) and the ⏱ Production runs — merged on import.
const SETUP_TABLES = ['plan_machines', 'plan_speeds', 'plan_oee', 'plan_otto_machines', 'plan_otto_speeds', 'plan_modifiers', 'plan_mod_shifts', 'plan_card_tags', 'plan_pins', 'plan_volume_rules'];
router.get('/plan/setup', h((req, res) => {
  const settings = Object.fromEntries(db.all("SELECT key, value FROM settings WHERE key LIKE 'plan\\_%' ESCAPE '\\'").map((r) => [r.key, r.value]));
  const tables = Object.fromEntries(SETUP_TABLES.map((t) => [t, db.all(`SELECT * FROM ${t} ORDER BY id`).map(({ id, created_at, updated_at, ...rest }) => rest)]));
  const withHistory = req.query.history === '1';
  const history = withHistory ? {
    reads: db.all('SELECT file_modified, file, read_at, jobs, cards, running, done FROM plan_history_reads ORDER BY id'),
    jobs: db.all('SELECT * FROM plan_history_jobs ORDER BY id').map(({ id, ...rest }) => rest),
    lines: db.all('SELECT key, wo, article, qty FROM plan_history_lines ORDER BY id'),
    otto_reads: db.all('SELECT file_modified, file, read_at, jobs FROM plan_otto_reads ORDER BY id'),
    otto_jobs: db.all('SELECT * FROM plan_otto_jobs ORDER BY id').map(({ id, ...rest }) => rest),
    disp_reads: db.all('SELECT file_modified, file, read_at, jobs FROM plan_disp_reads ORDER BY id'),
    disp_jobs: db.all('SELECT * FROM plan_disp_jobs ORDER BY id').map(({ id, ...rest }) => rest),
    prod_runs: db.all('SELECT * FROM prod_runs ORDER BY id').map(({ id, ...rest }) => rest),
  } : undefined;
  res.set('Content-Disposition', `attachment; filename="planning-setup${withHistory ? '-with-history' : ''}-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({ kind: 'ci-planning-setup', version: 1, exported_at: new Date().toISOString(), settings, tables, ...(history ? { history } : {}) });
}));
function importSetup(b) {
  if (b?.kind !== 'ci-planning-setup' || !b.tables) throw new HttpError(400, 'Not a planning setup file');
  const got = {};
  db.tx(() => {
    for (const t of SETUP_TABLES) {
      if (!Array.isArray(b.tables[t])) continue;
      const cols = new Set(db.all(`PRAGMA table_info(${t})`).map((c) => c.name));
      db.run(`DELETE FROM ${t}`);
      for (const row of b.tables[t]) insertRow(t, Object.fromEntries(Object.entries(row).filter(([k]) => cols.has(k) && !['id', 'created_at', 'updated_at'].includes(k))));
      got[t] = b.tables[t].length;
    }
    for (const [k, v] of Object.entries(b.settings || {})) if (/^plan_[a-z0-9_]+$/.test(k) && k in SETTING_DEFAULTS) db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v === null ? null : String(v)]);
  });
  return { tables: got, settings: Object.keys(b.settings || {}).filter((k) => /^plan_/.test(k)).length };
}
router.post('/plan/setup', express.json({ limit: '400mb' }), h((req, res) => {
  const b = req.body || {};
  const r = importSetup(b);
  res.json({ ok: true, ...r, history: b.history ? mergeHistory(b.history) : null });
}));

// 📦 Handed out on the network: the newest planning-setup*.json next to CIManager-Setup.bat
// (config.sharedDir), applied by itself when a new one appears — its history merged (only ever
// adds), its setup only on an install that has no planning setup yet (never over one in use).
function sharedSetupFile(pattern = /^planning-setup.*\.json$/i) {
  try {
    const dir = config.sharedDir;
    if (!dir || !fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).filter((f) => pattern.test(f))
      .map((f) => { const st = fs.statSync(path.join(dir, f)); return { file: path.join(dir, f), mtime: st.mtimeMs, size: st.size }; })
      .sort((a, b) => b.mtime - a.mtime);
    return files[0] || null;
  } catch { return null; }
}
function applySharedSetup() {
  const f = sharedSetupFile();
  if (!f) return null;
  const sig = `${path.basename(f.file)}|${f.mtime}|${f.size}`;
  if (metaGet('shared_setup_applied') === sig) return null;
  const b = JSON.parse(fs.readFileSync(f.file, 'utf8').replace(/^\uFEFF/, ''));
  if (b?.kind !== 'ci-planning-setup') throw new Error('not a planning setup file');
  const empty = !db.get('SELECT 1 FROM plan_machines UNION ALL SELECT 1 FROM plan_speeds UNION ALL SELECT 1 FROM plan_otto_machines LIMIT 1');
  const setup = empty && b.tables ? importSetup(b) : null;
  const history = b.history ? mergeHistory(b.history) : null;
  metaSet('shared_setup_applied', sig);
  metaSet('shared_setup_info', JSON.stringify({ file: f.file, at: new Date().toISOString(), setup: !!setup, kept_own: !empty, history }));
  return { file: f.file, setup, kept_own: !empty, history };
}
// 📦 Team pack: what everyone on the team shares, handed out the same way — the contacts lists
// (People with their roles, Departments and any lists added) and the project categories and
// policy deployment lists. Applying it only ever adds: missing lists, names and entries; a
// person's details or department filled in only where they're blank here.
const TEAM_PATTERN = /^cimanager-team.*\.json$/i;
router.get('/team-pack', h((req, res) => {
  const lists = db.all('SELECT * FROM name_lists ORDER BY sort_order, id');
  const pack = {
    kind: 'ci-team-pack', version: 1, exported_at: new Date().toISOString(),
    contacts: lists.map((l) => ({ name: l.name, sort_order: l.sort_order,
      items: db.all('SELECT name, detail, department, active, sort_order FROM name_list_items WHERE list_id = ? ORDER BY sort_order, id', [l.id]).map((i) => ({ ...i, active: !!i.active })) })),
    lookups: db.all('SELECT list, name, active, sort_order FROM lookups ORDER BY list, sort_order, id').map((l) => ({ ...l, active: !!l.active })),
  };
  res.set('Content-Disposition', `attachment; filename="cimanager-team-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(pack);
}));
function mergeTeamPack(b) {
  if (b?.kind !== 'ci-team-pack') throw new HttpError(400, 'Not a SITHUB team pack');
  const out = { lists: 0, names: 0, filled: 0, lookups: 0 };
  db.tx(() => {
    for (const l of Array.isArray(b.contacts) ? b.contacts : []) {
      const name = String(l?.name || '').trim(); if (!name) continue;
      let list = db.get('SELECT * FROM name_lists WHERE name = ?', [name]);
      if (!list) { db.run('INSERT INTO name_lists (name, sort_order) VALUES (?, ?)', [name, Number(l.sort_order) || 0]); list = db.get('SELECT * FROM name_lists WHERE name = ?', [name]); out.lists++; }
      for (const i of Array.isArray(l.items) ? l.items : []) {
        const n = String(i?.name || '').trim(); if (!n) continue;
        const mine = db.get('SELECT * FROM name_list_items WHERE list_id = ? AND name = ?', [list.id, n]);
        if (!mine) {
          db.run('INSERT INTO name_list_items (list_id, name, detail, department, active, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
            [list.id, n, i.detail || null, i.department || null, i.active === false ? 0 : 1, Number(i.sort_order) || 0]);
          out.names++;
        } else if ((!mine.detail && i.detail) || (!mine.department && i.department)) {
          db.run('UPDATE name_list_items SET detail = coalesce(detail, ?), department = coalesce(department, ?) WHERE id = ?', [i.detail || null, i.department || null, mine.id]);
          out.filled++;
        }
      }
    }
    for (const l of Array.isArray(b.lookups) ? b.lookups : []) {
      const name = String(l?.name || '').trim();
      if (!name || !LOOKUP_LISTS.includes(l.list) || db.get('SELECT 1 FROM lookups WHERE list = ? AND name = ?', [l.list, name])) continue;
      db.run('INSERT INTO lookups (list, name, active, sort_order) VALUES (?, ?, ?, ?)', [l.list, name, l.active === false ? 0 : 1, Number(l.sort_order) || 0]);
      out.lookups++;
    }
  });
  return out;
}
router.post('/team-pack', express.json({ limit: '20mb' }), h((req, res) => res.json(mergeTeamPack(req.body))));
function applySharedTeam() {
  const f = sharedSetupFile(TEAM_PATTERN);
  if (!f) return null;
  const sig = `${path.basename(f.file)}|${f.mtime}|${f.size}`;
  if (metaGet('shared_team_applied') === sig) return null;
  const added = mergeTeamPack(JSON.parse(fs.readFileSync(f.file, 'utf8').replace(/^\uFEFF/, '')));
  metaSet('shared_team_applied', sig);
  metaSet('shared_team_info', JSON.stringify({ file: f.file, at: new Date().toISOString(), added }));
  return { file: f.file, added };
}
router.get('/team-pack/status', h((req, res) => {
  let info = null; try { info = JSON.parse(metaGet('shared_team_info') || 'null'); } catch { /* none */ }
  res.json({ dir: config.sharedDir, applied: info });
}));
const applySharedTeamSafe = () => { try { return applySharedTeam(); } catch (err) { return { error: err.message }; } };
setInterval(async () => { if (!(await netfile.reach(config.sharedDir))) return; const r = applySharedTeamSafe(); if (r?.file) log.info(`Team pack ${r.file} applied`, r.added); }, 30 * 60 * 1000).unref();

const applySharedSetupSafe = () => { try { return applySharedSetup(); } catch (err) { return { error: err.message }; } };
setInterval(async () => { if (!(await netfile.reach(config.sharedDir))) return; const r = applySharedSetupSafe(); if (r?.file) log.info(`Planning: shared setup ${r.file} applied`, r); }, 30 * 60 * 1000).unref();
router.get('/plan/setup/shared', h((req, res) => {
  let info = null; try { info = JSON.parse(metaGet('shared_setup_info') || 'null'); } catch { /* none */ }
  res.json({ dir: config.sharedDir, file: sharedSetupFile()?.file || null, applied: info });
}));

// History from another install, merged into this one's (nothing here is lost):
// - exports read: added where not here yet (same saved time = same export); they're filed under this
//   install's own export path, so the next read isn't taken for a different file being linked;
// - jobs: added where not here yet; where both have one, the one seen more recently wins (the
//   earliest first sighting kept);
// - Production runs: added where not here yet.
function mergeHistory(h) {
  const out = { reads: 0, jobs: 0, jobs_updated: 0, prod_runs: 0 };
  const ownFile = cleanPath(getSettings().plan_src) || null;
  db.tx(() => {
    // the newest export read must be the last one (by id): the next export is compared with it
    for (const r of Array.isArray(h.reads) ? h.reads : []) {
      if (!r?.file_modified || db.get('SELECT 1 FROM plan_history_reads WHERE file_modified = ?', [r.file_modified])) continue;
      db.run('INSERT INTO plan_history_reads (file_modified, file, read_at, jobs, cards, running, done) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [r.file_modified, ownFile || r.file || null, r.read_at || new Date().toISOString(), r.jobs || 0, r.cards || 0, r.running || 0, r.done || 0]);
      out.reads++;
    }
    const last = db.get('SELECT * FROM plan_history_reads ORDER BY file_modified DESC LIMIT 1');
    if (last && last.id !== db.get('SELECT max(id) AS m FROM plan_history_reads').m) {
      // move the latest export read to the end, filed under this install's export
      db.run('DELETE FROM plan_history_reads WHERE id = ?', [last.id]);
      db.run('INSERT INTO plan_history_reads (file_modified, file, read_at, jobs, cards, running, done) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [last.file_modified, ownFile || last.file, last.read_at, last.jobs, last.cards, last.running, last.done]);
    }
    const cols = ['key', 'wo', 'per', 'customer', 'qty', 'due', 'deadline', 'prio', 'shipper', 'first_seen', 'last_seen', 'started_at', 'done_at', 'late_minutes'];
    for (const j of Array.isArray(h.jobs) ? h.jobs : []) {
      if (!j?.key || !j.wo || !j.first_seen || !j.last_seen) continue;
      const mine = db.get('SELECT * FROM plan_history_jobs WHERE key = ?', [j.key]);
      if (!mine) { db.run(`INSERT INTO plan_history_jobs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => j[c] ?? null)); out.jobs++; continue; }
      const first = j.first_seen < mine.first_seen ? j.first_seen : mine.first_seen;
      if (j.last_seen > mine.last_seen) {
        db.run(`UPDATE plan_history_jobs SET ${cols.slice(1).map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.slice(1).map((c) => (c === 'first_seen' ? first : j[c] ?? null)), mine.id]);
        out.jobs_updated++;
      } else if (first !== mine.first_seen) db.run('UPDATE plan_history_jobs SET first_seen = ? WHERE id = ?', [first, mine.id]);
    }
    for (const l of Array.isArray(h.lines) ? h.lines : []) if (l?.key && l.wo && l.article) db.run('INSERT OR IGNORE INTO plan_history_lines (key, wo, article, qty) VALUES (?, ?, ?, ?)', [l.key, l.wo, l.article, Number(l.qty) || 0]);
    for (const r of Array.isArray(h.otto_reads) ? h.otto_reads : []) if (r?.file_modified) db.run('INSERT OR IGNORE INTO plan_otto_reads (file_modified, file, read_at, jobs) VALUES (?, ?, ?, ?)', [r.file_modified, r.file || null, r.read_at || new Date().toISOString(), r.jobs || 0]);
    const ocols = ['key', 'wo', 'customer', 'qty', 'due', 'deadline', 'prio', 'machine', 'first_seen', 'last_seen', 'done_at', 'late_minutes'];
    for (const j of Array.isArray(h.otto_jobs) ? h.otto_jobs : []) if (j?.key && j.first_seen && j.last_seen) db.run(`INSERT OR IGNORE INTO plan_otto_jobs (${ocols.join(', ')}) VALUES (${ocols.map(() => '?').join(', ')})`, ocols.map((c) => j[c] ?? null));
    for (const r of Array.isArray(h.disp_reads) ? h.disp_reads : []) if (r?.file_modified) db.run('INSERT OR IGNORE INTO plan_disp_reads (file_modified, file, read_at, jobs) VALUES (?, ?, ?, ?)', [r.file_modified, r.file || null, r.read_at || new Date().toISOString(), r.jobs || 0]);
    for (const j of Array.isArray(h.disp_jobs) ? h.disp_jobs : []) if (j?.key && j.first_seen && j.last_seen) db.run(`INSERT OR IGNORE INTO plan_disp_jobs (${ocols.join(', ')}) VALUES (${ocols.map(() => '?').join(', ')})`, ocols.map((c) => j[c] ?? null));
    const pcols = ['source', 'job', 'machine', 'station', 'start_at', 'end_at', 'qty', 'job_qty', 'remake', 'mode', 'product', 'item', 'item_name', 'customer', 'trigram', 'due', 'imported', 'file', 'read_at'];
    // runs only for the days this PC has none of (its own report reads are the record for theirs)
    const haveDay = new Set(db.all("SELECT DISTINCT source || '|' || substr(start_at, 1, 10) AS k FROM prod_runs").map((x) => x.k));
    for (const r of Array.isArray(h.prod_runs) ? h.prod_runs : []) {
      if (!r?.source || !r.job || !r.start_at || !prod.counted(r.job)) continue;
      if (haveDay.has(`${r.source}|${String(r.start_at).slice(0, 10)}`)) continue;
      const ch = db.run(`INSERT INTO prod_runs (${pcols.join(', ')}) VALUES (${pcols.map(() => '?').join(', ')})`, pcols.map((c) => (c === 'machine' ? r.machine ?? '' : c === 'remake' ? (r.remake ? 1 : 0) : c === 'read_at' ? r.read_at || new Date().toISOString() : r[c] ?? null)));
      if (ch?.changes) out.prod_runs++;
    }
  });
  return out;
}

// Matching machines: name, items per hour, how the export's Machine column names it (optional).
const ottoMachineFields = (b) => {
  const f = {};
  if ('name' in b) { f.name = String(b.name || '').trim(); if (!f.name) throw new HttpError(400, 'Give the machine a name'); }
  if ('match' in b) f.match = String(b.match || '').trim() || null;
  if ('speed' in b) {
    const raw = String(b.speed ?? '').replace(',', '.').trim();
    f.speed = raw ? Number(raw) : null;
    if (f.speed !== null && !(f.speed > 0)) throw new HttpError(400, 'Speed must be a number of items per hour above 0');
  }
  if ('active' in b) f.active = b.active ? 1 : 0;
  if ('metal' in b) f.metal = b.metal ? 1 : 0; // it can match metal cards
  if ('hand' in b) f.hand = b.hand ? 1 : 0; // a hand-match station (not an OTTO)
  if ('metal_speed' in b) {
    const raw = String(b.metal_speed ?? '').replace(',', '.').trim();
    f.metal_speed = raw ? Number(raw) : null;
    if (f.metal_speed !== null && !(f.metal_speed > 0)) throw new HttpError(400, 'The metal speed must be a number of items per hour above 0');
  }
  return f;
};
router.post('/plan/otto/machines', h((req, res) => {
  const f = ottoMachineFields({ name: req.body.name, match: req.body.match, speed: req.body.speed, active: req.body.active ?? true, ...('metal' in req.body ? { metal: req.body.metal } : {}), ...('metal_speed' in req.body ? { metal_speed: req.body.metal_speed } : {}), ...('hand' in req.body ? { hand: req.body.hand } : {}) });
  const order = (db.get('SELECT MAX(sort_order) AS m FROM plan_otto_machines')?.m ?? -1) + 1;
  res.status(201).json(fresh('plan_otto_machines', insertRow('plan_otto_machines', { ...f, sort_order: order })));
}));
router.patch('/plan/otto/machines/:id', h((req, res) => {
  const old = db.get('SELECT * FROM plan_otto_machines WHERE id = ?', [req.params.id]);
  if (!old) throw notFound('Machine');
  res.json(fresh('plan_otto_machines', updateRow('plan_otto_machines', old.id, ottoMachineFields(req.body))));
}));
router.delete('/plan/otto/machines/:id', h((req, res) => {
  if (!db.run('DELETE FROM plan_otto_machines WHERE id = ?', [req.params.id]).changes) throw notFound('Machine');
  res.status(204).end();
}));
// Matching items per hour for a customer (trigram); blank removes it (the machine's speed is used).
router.put('/plan/otto/speeds/:customer', h((req, res) => {
  const customer = String(req.params.customer || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(customer)) throw new HttpError(400, 'Not a customer code');
  const raw = String(req.body.speed ?? '').replace(',', '.').trim();
  const old = db.get('SELECT id FROM plan_otto_speeds WHERE customer = ?', [customer]);
  if (!raw) { if (old) db.run('DELETE FROM plan_otto_speeds WHERE id = ?', [old.id]); return res.json(null); }
  const speed = Number(raw);
  if (!(speed > 0)) throw new HttpError(400, 'Speed must be a number of items per hour above 0');
  res.json(old ? fresh('plan_otto_speeds', updateRow('plan_otto_speeds', old.id, { speed })) : fresh('plan_otto_speeds', insertRow('plan_otto_speeds', { customer, speed })));
}));

// Production speeds by kind of card (type × material × print sides; blank = any).
const speedFields = (b) => {
  const t = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
  const speed = Number(String(b.speed ?? '').replace(',', '.'));
  if (!(speed > 0)) throw new HttpError(400, 'Speed must be a number of cards per hour above 0');
  return { type: t(b.type), material: t(b.material), sides: t(b.sides), speed, machine: t(b.machine) };
};
router.post('/plan/speeds', h((req, res) => {
  const f = speedFields(req.body);
  const old = db.get('SELECT id FROM plan_speeds WHERE type IS ? AND material IS ? AND sides IS ?', [f.type, f.material, f.sides]);
  res.status(old ? 200 : 201).json(fresh('plan_speeds', old ? updateRow('plan_speeds', old.id, f) : insertRow('plan_speeds', f)));
}));
router.patch('/plan/speeds/:id', h((req, res) => {
  const old = db.get('SELECT * FROM plan_speeds WHERE id = ?', [req.params.id]);
  if (!old) throw notFound('Speed');
  res.json(fresh('plan_speeds', updateRow('plan_speeds', old.id, speedFields({ ...old, ...req.body }))));
}));
router.delete('/plan/speeds/:id', h((req, res) => {
  if (!db.run('DELETE FROM plan_speeds WHERE id = ?', [req.params.id]).changes) throw notFound('Speed');
  res.status(204).end();
}));

// ---- 📦 Volume extensions: the rules (setup) and the decisions on what they suggest ---------------
const planWorkDays = (set) => new Set(String(set.plan_days || '1,2,3,4,5').split(',').map(Number).filter((d) => d >= 0 && d <= 6));
// for the Production page: the rules, what's waiting to be applied or dismissed, and the last decisions
function volumeOf(set, custNames = new Map()) {
  const workDays = planWorkDays(set);
  const name = (c) => custNames.get(String(c).toUpperCase()) || null;
  const pend = volumeExt.pending({ workDays }).map((x) => ({ ...x, name: name(x.customer) }));
  const recent = volumeExt.decisions().slice(0, 40).map((x) => ({ ...x, name: name(x.customer) }));
  return { rules: volumeExt.rules().map((r) => ({ ...r, name: name(r.customer) })), pending: pend, recent };
}
router.get('/plan/volume', h((req, res) => res.json(volumeOf(getSettings()))));
// { customer, notice: '0' | '1' | 'both', min_cards, extra_days, note }
router.post('/plan/volume-rules', h((req, res) => {
  const b = req.body || {};
  const customer = String(b.customer || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(customer)) throw new HttpError(400, 'Pick a customer (its code, e.g. ABC)');
  const notice = ['0', '1', 'both'].includes(String(b.notice)) ? String(b.notice) : 'both';
  const min = Math.round(Number(String(b.min_cards ?? '').replace(/[ ,.]/g, '')));
  if (!(min > 0)) throw new HttpError(400, 'Give the number of cards over which the due date can move');
  const extra = Number(b.extra_days);
  if (![1, 2, 3, 4, 5].includes(extra)) throw new HttpError(400, 'The extension is 1 to 5 working days');
  res.status(201).json(fresh('plan_volume_rules', insertRow('plan_volume_rules', { customer, notice, min_cards: min, extra_days: extra, note: String(b.note || '').trim().slice(0, 300) || null })));
}));
router.delete('/plan/volume-rules/:id', h((req, res) => {
  if (!db.run('DELETE FROM plan_volume_rules WHERE id = ?', [req.params.id]).changes) throw notFound('Rule');
  res.status(204).end();
}));
// Apply or dismiss what a rule suggests for one customer's submissions: { customer, arrived, due, action: 'apply' | 'dismiss', note }
router.post('/plan/volume-ext', h((req, res) => {
  const b = req.body || {};
  const set = getSettings(); const workDays = planWorkDays(set);
  const s = volumeExt.submissions({ workDays, days: 60 }).find((x) => x.customer === String(b.customer || '').toUpperCase() && x.arrived === b.arrived && x.due === b.due);
  if (!s) throw notFound('Submission');
  if (!s.rule) throw new HttpError(400, 'No rule for this customer is met by that submission');
  if (s.decision) throw new HttpError(409, `Already ${s.decision.status}${s.decision.decided_by ? ` by ${s.decision.decided_by}` : ''} — undo that first`);
  const apply = b.action !== 'dismiss';
  const row = insertRow('plan_volume_ext', { customer: s.customer, arrived: s.arrived, due: s.due, cards: s.cards, extra_days: apply ? s.rule.extra_days : 0,
    new_due: apply ? s.new_due : null, status: apply ? 'applied' : 'dismissed', rule_id: s.rule.id, decided_by: whoIs(req), note: String(b.note || '').trim().slice(0, 300) || null });
  const moved = apply ? volumeExt.syncHistory() : 0;
  log.info(`Planning: volume extension ${apply ? `applied (${s.customer}, due ${s.due} → ${s.new_due})` : `dismissed (${s.customer}, due ${s.due})`} by ${whoIs(req) || 'someone'}`);
  res.status(201).json({ ...fresh('plan_volume_ext', row), history_updated: moved });
}));
// Undo a decision: an applied extension's work orders are due on the export's date again
router.delete('/plan/volume-ext/:id', h((req, res) => {
  const r = db.get('SELECT * FROM plan_volume_ext WHERE id = ?', [req.params.id]);
  if (!r) throw notFound('Decision');
  db.run('DELETE FROM plan_volume_ext WHERE id = ?', [r.id]);
  volumeExt.syncHistory();
  log.info(`Planning: volume extension decision undone (${r.customer}, due ${r.due}) by ${whoIs(req) || 'someone'}`);
  res.status(204).end();
}));

// Estimated OEE for a customer (trigram), in % (blank removes it: the default is used).
router.put('/plan/oee/:customer', h((req, res) => {
  const customer = String(req.params.customer || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,6}$/.test(customer)) throw new HttpError(400, 'Not a customer code');
  const raw = String(req.body.oee ?? '').replace('%', '').replace(',', '.').trim();
  const old = db.get('SELECT id FROM plan_oee WHERE customer = ?', [customer]);
  if (!raw) { if (old) db.run('DELETE FROM plan_oee WHERE id = ?', [old.id]); return res.json(null); }
  const pct = Number(raw);
  if (!(pct > 0 && pct <= 100)) throw new HttpError(400, 'OEE must be a percentage above 0 and up to 100');
  const row = old ? fresh('plan_oee', updateRow('plan_oee', old.id, { oee: pct / 100 })) : fresh('plan_oee', insertRow('plan_oee', { customer, oee: pct / 100 }));
  res.json(row);
}));

// 📌 Pinning a job puts it at the front of the queue (in pin order) until it's unpinned or done.
router.post('/plan/pins', h((req, res) => {
  const key = String(req.body.key || '').trim();
  if (!/^\S+\/\S*$/.test(key)) throw new HttpError(400, 'Not a job (work order / job)');
  if (!db.get('SELECT id FROM plan_pins WHERE key = ?', [key])) insertRow('plan_pins', { key });
  res.status(201).json({ ok: true });
}));
router.delete('/plan/pins', h((req, res) => {
  db.run('DELETE FROM plan_pins WHERE key = ?', [String(req.query.key || '')]);
  res.status(204).end();
}));

// What's been done: completions per day (on time or late), the week, the latest jobs done.
// 🔬 Learned from the production runs: speeds, OEE, accuracy, patterns and findings (see planlearn.js).
function learnNow(daysQ, toQ) {
  const set = getSettings();
  const dbc = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cards = dbc.status === 'ok' ? dbc.cards : null;
  const custNames = new Map();
  if (cards) for (const c of cards.values()) if (c.trigram && c.customer && !custNames.has(c.trigram.toUpperCase())) custNames.set(c.trigram.toUpperCase(), c.customer);
  const hm = (v, d) => planTime(v, d);
  const oeeDefault = Number(set.plan_oee_default) > 0 && Number(set.plan_oee_default) <= 100 ? Number(set.plan_oee_default) / 100 : null;
  return { ...planLearn.learn({
    days: [30, 60, 90, 180, 365].includes(Number(daysQ)) ? Number(daysQ) : 90,
    // the window ends now, or at the end of a day asked for (?to=YYYY-MM-DD)
    now: /^\d{4}-\d{2}-\d{2}$/.test(String(toQ || '')) ? new Date(`${toQ}T23:59:59`) : new Date(),
    cards, custNames, rules: db.all('SELECT * FROM plan_speeds'), rate: Number(set.plan_rate) || null,
    oee: { by: new Map(db.all('SELECT customer, oee FROM plan_oee').map((r) => [r.customer.toUpperCase(), r.oee])), fallback: oeeDefault },
    shiftStarts: { night: hm(set.plan_shift_night, 21 * 60 + 45), morning: hm(set.plan_shift_morning, 5 * 60 + 45), afternoon: hm(set.plan_shift_afternoon, 13 * 60 + 45) },
    ottoSpeeds: new Map(db.all('SELECT customer, speed FROM plan_otto_speeds').map((r) => [r.customer.toUpperCase(), r.speed])),
    ottoMachines: db.all('SELECT name, speed FROM plan_otto_machines WHERE active = 1'),
  }), learned_on: set.plan_learned_times === '1', cards_status: dbc.status, oee_default: oeeDefault ? Math.round(oeeDefault * 100) : null };
}
router.get('/plan/learn', h((req, res) => res.json(learnNow(req.query.days, req.query.to))));
// 🔍 Planning search: a work order or card looked up in the exports, the plan history, the runs and the card database.
function findCtx(withModel = false) {
  const set = getSettings();
  const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
  const o = planning.readSource({ file: cleanPath(set.plan_otto_src) || null, uploaded: OTTO_UPLOAD, parser: planning.parseOtto });
  const dbc = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cards = dbc.status === 'ok' ? dbc.cards : null;
  const dsp = planning.readSource({ file: cleanPath(set.plan_disp_src) || null, uploaded: DISP_UPLOAD, parser: planning.parseDisp });
  return { lines: src.status === 'ok' ? src.lines : [], otto: o.status === 'ok' ? o.jobs : [], disp: dsp.status === 'ok' ? dsp.jobs : [], cards,
    linked: { open: src.status === 'ok', otto: o.status === 'ok', disp: dsp.status === 'ok' },
    ...(withModel ? { model: planLearn.modelFor({ cards, cardsKey: `${dbc.file}|${dbc.modified}|${dbc.count}` }), predict: planLearn.predict } : {}) };
}
router.get('/plan/find', h((req, res) => res.json(planFind.suggest(String(req.query.q || '').slice(0, 60), findCtx()))));
// 📷 a work order's barcode, scanned: the work order it's for
router.get('/plan/find/scan', h((req, res) => {
  const wo = planFind.fromScan(String(req.query.code || ''), findCtx());
  if (!wo) throw new HttpError(404, `No work order found for “${String(req.query.code || '').slice(0, 60)}”`);
  res.json({ wo });
}));
router.get('/plan/find/wo/:wo', h((req, res) => res.json(planFind.workorder(req.params.wo, findCtx()))));
router.get('/plan/find/item/:ax', h((req, res) => res.json(planFind.item(req.params.ax, findCtx(true)))));
// 🔎 Explode: one of its tables opened up over any dates, grouped by anything, with each row's share.
router.get('/plan/learn/explode', h((req, res) => {
  const set = getSettings();
  const dbc = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cards = dbc.status === 'ok' ? dbc.cards : null;
  const custNames = new Map();
  if (cards) for (const c of cards.values()) if (c.trigram && c.customer && !custNames.has(c.trigram.toUpperCase())) custNames.set(c.trigram.toUpperCase(), c.customer);
  let filter = {};
  try { const f = JSON.parse(String(req.query.filter || '{}')); if (f && typeof f === 'object' && !Array.isArray(f)) filter = f; } catch { /* none */ }
  res.json(planLearn.explode({ from: req.query.from, to: req.query.to, by: req.query.by, source: req.query.source, compare: req.query.compare === '1', filter, cards, custNames,
    shiftStarts: { night: planTime(set.plan_shift_night, 21 * 60 + 45), morning: planTime(set.plan_shift_morning, 5 * 60 + 45), afternoon: planTime(set.plan_shift_afternoon, 13 * 60 + 45) } }));
}));
// The same as a workbook, to share or work on further.
router.get('/plan/learn.xlsx', h((req, res) => {
  const L = learnNow(req.query.days, req.query.to);
  const c = (header, width = 12, type) => ({ header, width, ...(type ? { type } : {}) });
  const pace = (title, rows) => ({ name: title, columns: [c(title.replace(/^By /, '').replace(/^./, (x) => x.toUpperCase()), 22), c('Name', 24), c('Runs', 8), c('Cards', 11), c('Hours', 9), c('Cards/h', 9), c('Pace %', 9)],
    rows: rows.map((r) => [r.label, r.name || '', r.runs, r.cards, r.hours, r.per_hour, r.pace]) });
  const sheets = [
    { name: 'Findings', columns: [c('Kind', 10), c('Finding', 120)], rows: [
      ['Window', `${L.days} days: ${L.runs.used} runs, ${L.runs.cards} cards over ${L.runs.days} days (${L.runs.anomalies} anomalies left out)`],
      ['Accuracy', `Planned within 25%: ${L.accuracy.now?.within ?? '—'}% now, ${L.accuracy.learned?.within ?? '—'}% with learned speeds + OEE, ${L.accuracy.items?.within ?? '—'}% card by card`],
      ...L.findings.map((f) => [f.kind, f.text])] },
    { name: 'Speeds', columns: [c('Type', 16), c('Material', 14), c('Print sides', 11), c('Runs', 8), c('Cards', 11), c('Learned cards/h', 14), c('From', 9), c('To', 9), c('Planned now', 12), c('Planned from', 22), c('Change %', 10), c('Confidence', 11)],
      rows: L.speeds.map((x) => [x.type, x.material, x.sides, x.runs, x.cards, x.speed, x.p25, x.p75, x.current, x.current_from, x.change, x.confidence]) },
    { name: 'OEE', columns: [c('Customer', 10), c('Name', 26), c('Runs', 8), c('Cards', 11), c('Measured %', 11), c('Suggested %', 11), c('Planned now %', 13), c('Confidence', 11)],
      rows: L.oee.map((x) => [x.customer, x.name, x.runs, x.cards, x.oee, x.suggested, x.current, x.confidence]) },
    pace('By shift', L.patterns.shift), pace('By job size', L.patterns.size), pace('By machine', L.patterns.machine), pace('By weekday', L.patterns.weekday),
    pace('By customer', L.patterns.customer), pace('By week', L.patterns.week),
    { name: 'Cards off their kind', columns: [c('Card AX', 14), c('Name', 26), c('Customer', 10), c('Type', 14), c('Material', 12), c('Print sides', 10), c('Runs', 8), c('Cards', 11), c('Its cards/h', 11), c('Kind cards/h', 11), c('Relative %', 10)],
      rows: L.cards.map((x) => [x.item, x.name, x.customer, x.type, x.material, x.sides, x.runs, x.cards, x.speed, x.kind_speed, Math.round(x.ratio * 100)]) },
    { name: 'Jobs over', columns: [c('Job', 18), c('Customer', 10), c('Started', 18), c('Runs', 8), c('Cards', 11), c('Machines', 16), c('Usual min', 10), c('Took min', 10), c('Over min', 10)],
      rows: L.overruns.map((x) => [x.job, x.customer, x.first.replace('T', ' '), x.runs, x.cards, x.machines, x.expected, x.actual, x.over]) },
    { name: 'Remakes', columns: [c('Customer', 10), c('Name', 26), c('Cards', 11), c('Remade', 10), c('Share %', 9)], rows: L.remakes.map((x) => [x.customer, x.name, x.cards, x.remade, x.pct]) },
    { name: 'Late', columns: [c('By', 10), c('Customer / shipper', 22), c('Jobs', 8), c('Late', 8), c('Share %', 9), c('Average late min', 15)],
      rows: [...L.lateness.customer.map((x) => ['customer', x.label, x.jobs, x.late, x.late_pct, x.avg_late]), ...L.lateness.shipper.map((x) => ['shipper', x.label, x.jobs, x.late, x.late_pct, x.avg_late])] },
    { name: 'Matching speeds', columns: [c('Customer', 10), c('Name', 26), c('Runs', 8), c('Items', 11), c('Learned items/h', 14), c('Planned now', 12), c('Change %', 10), c('Confidence', 11)],
      rows: L.matching.customers.map((x) => [x.customer, x.name, x.runs, x.items, x.speed, x.current ?? x.machine_avg, x.change, x.confidence]) },
  ];
  const file = `Planning learned ${new Date().toISOString().slice(0, 10)} (${L.days} days).xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"; filename*=UTF-8''${encodeURIComponent(file)}`);
  sheets.push(howList('What Planning has learned', ['What Production has learned from the history: a sheet per finding (Findings first) — machine speeds, OEE, cards off their kind, jobs over their time, remakes, what ran late and Matching speeds — with the figures behind each.', 'Use it to check a speed or OEE before setting it in Production › Config.']));
  res.send(buildXlsx(sheets));
}));
// 👷 Production › Personnel: teams (shifts), and each person's speciality, permanent or agency, joined / left, long-term
// sick and notes; the people from the contacts in the chosen departments (src/personnel.js)
const personnel = require('./personnel');
const persErr = (fn) => { try { return fn(); } catch (err) { if (err instanceof personnel.PersonnelError) throw new HttpError(400, err.message); throw err; } };
router.get('/prod/personnel', h((req, res) => res.json(personnel.overview(dateKey(new Date())))));
router.get('/prod/personnel/headcount', h((req, res) => {
  const d = String(req.query.day || dateKey(new Date())); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new HttpError(400, 'A day (YYYY-MM-DD)');
  res.json(personnel.headcountOn(d));
}));
router.post('/prod/personnel/people', h((req, res) => res.status(201).json(persErr(() => personnel.addPerson(req.body || {})))));
router.put('/prod/personnel/person', h((req, res) => res.json(persErr(() => personnel.savePerson(req.body?.person, req.body || {})))));
router.delete('/prod/personnel/person', h((req, res) => { personnel.removePerson(req.query.person); res.status(204).end(); }));
router.put('/prod/personnel/place', h((req, res) => res.json(persErr(() => personnel.placePeople(req.body?.team_id ?? null, req.body?.people)))));
// (from: Reporting's start day; capacity: Capacity's start month; each null to stop it, left out to leave it)
router.put('/prod/personnel/feed', h((req, res) => res.json(persErr(() => {
  const b = req.body || {};
  if ('from' in b) personnel.setFeed(b.from);
  if ('capacity' in b) personnel.setFeedCpm(b.capacity);
  return { feed: personnel.feed(), feed_cpm: personnel.feedCpm() };
}))));
router.put('/prod/personnel/departments', h((req, res) => res.json(persErr(() => personnel.setDepartments(req.body?.departments)))));
router.post('/prod/personnel/teams', h((req, res) => res.status(201).json(persErr(() => personnel.addTeam(req.body || {})))));
router.patch('/prod/personnel/teams/:id', h((req, res) => res.json(persErr(() => personnel.changeTeam(req.params.id, req.body || {})))));
router.delete('/prod/personnel/teams/:id', h((req, res) => { personnel.removeTeam(req.params.id); res.status(204).end(); }));
// 👷 Personnel › Recruitment: positions, candidates, interviews; hiring puts a candidate on the board (src/recruit.js)
const recruit = require('./recruit');
const recErr = (fn) => { try { return fn(); } catch (err) { if (err instanceof recruit.RecruitError) throw new HttpError(400, err.message); throw err; } };
router.get('/prod/personnel/recruit', h((req, res) => res.json(recruit.overview())));
router.post('/prod/personnel/recruit/positions', h((req, res) => res.status(201).json(recErr(() => recruit.addVacancy(req.body || {}, whoIs(req))))));
router.patch('/prod/personnel/recruit/positions/:id', h((req, res) => res.json(recErr(() => recruit.changeVacancy(req.params.id, req.body || {})))));
router.delete('/prod/personnel/recruit/positions/:id', h((req, res) => { recruit.removeVacancy(req.params.id); res.status(204).end(); }));
router.post('/prod/personnel/recruit/candidates', h((req, res) => res.status(201).json(recErr(() => recruit.addCandidate(req.body || {}, whoIs(req))))));
router.patch('/prod/personnel/recruit/candidates/:id', h((req, res) => res.json(recErr(() => recruit.changeCandidate(req.params.id, req.body || {})))));
router.delete('/prod/personnel/recruit/candidates/:id', h((req, res) => { recruit.removeCandidate(req.params.id); res.status(204).end(); }));
router.post('/prod/personnel/recruit/candidates/:id/hire', h((req, res) => res.json(recErr(() => recruit.hire(req.params.id, req.body || {})))));
router.post('/prod/personnel/recruit/candidates/:id/interviews', h((req, res) => res.status(201).json(recErr(() => recruit.addInterview(req.params.id, req.body || {})))));
router.patch('/prod/personnel/recruit/interviews/:id', h((req, res) => res.json(recErr(() => recruit.changeInterview(req.params.id, req.body || {})))));
router.delete('/prod/personnel/recruit/interviews/:id', h((req, res) => { recruit.removeInterview(req.params.id); res.status(204).end(); }));

// 📊 Production's Dashboard tab: done today (and yesterday), today's output by the hour, the KPI wastage (src/proddash.js)
const prodDash = require('./proddash');
router.get('/plan/dashboard', h(async (req, res) => {
  const half = String(req.query.half || 'perso');
  if (half !== 'disp') { try { await refreshSource('perso', ['remakes', 'consumption']); } catch { /* the figures as last read */ } }
  res.json(prodDash.dashboard(half, { operations: (m) => operationsPage.operations(m, { names: customerNames(), who: false }) }));
}));
router.get('/plan/history', h((req, res) => {
  res.json(planHistory.summary({ days: Math.min(366, Math.max(7, Number(req.query.days) || 14)), half: String(req.query.half || 'perso') }));
}));

// A copy of the export, to try it out before linking the file itself.
router.post('/plan/upload', express.raw({ type: '*/*', limit: '50mb' }), h((req, res) => {
  const half = ['otto', 'disp'].includes(req.query.half) ? req.query.half : 'perso';
  if (!req.body?.length) throw new HttpError(400, { otto: 'Choose the Matching export', disp: 'Choose the Dispatch export', perso: 'Choose the open work orders export' }[half]);
  try { ({ otto: planning.parseOtto, disp: planning.parseDisp, perso: planning.parse }[half])(req.body); } catch (err) { throw new HttpError(400, err.message); }
  const to = { otto: OTTO_UPLOAD, disp: DISP_UPLOAD, perso: PLAN_UPLOAD }[half];
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, req.body);
  res.status(201).json({ ok: true });
}));

// ------------------------------------------------------------------ settings & areas

const SETTING_DEFAULTS = {
  currency: '€', fx_rates: '{}', report_last_sent: '',
  // Weekly KPIs: where the CI workbook is, its sheets, and where the A3 copy is saved
  // ({year} {yy} {wk} {week} are filled in from the reporting week).
  kpi_workbook_path: '', kpi_a3_sheet: 'A3 Weekly Report', kpi_db_sheet: 'Database', kpi_week_cell: 'B2',
  kpi_export_dir: '', kpi_export_sub: 'WK{wk}', kpi_export_name: 'A3 {year} WK{wk}.xlsx',
  // The source files the KPIs are worked out from (blank: use the workbook's import sheets),
  // and whether weekend days in a week split across two months count in their month's part.
  kpi_src_perso: '', kpi_src_shipped: '', kpi_src_remakes: '', kpi_src_consumption: '', kpi_scrap_from: 'auto', kpi_src_otd: '', kpi_src_salesforce: '', kpi_src_ehs: '', kpi_split_weekends: '0',
  // The customer forecast files (blank: the workbook's copy of them).
  kpi_fc_benelux: '', kpi_fc_amex: '', plan_db_key: '',
  // ⏱ The daily timing reports (each job's start and end on its machine), perso and Matching.
  kpi_time_perso: '', kpi_time_otto: '', cpm_weekly_campaigns: '[]', cpm_weekly_external: '{}', cpm_shifts: '3', cpm_hours: '6', cpm_holidays: '', cpm_oee_default: '0.35', cpm_machines: '{}', cpm_rnw_hours: '{}', cpm_rnw_bonus: '0.05', cpm_rnw_share: '{}', cpm_campaigns: '[]', cpm_shift_hours: '8', cpm_match_oee: '0.6', cpm_match_ratio: '{}', cpm_match_oee_machines: '[]', cpm_match_cust_oee: '{}', cpm_prio_mix: '{}', cpm_fc_ignore: '[]', cpm_peak_cap: '3', cpm_match_metal: '{}', cpm_match_hand: '{}', cpm_match_line_of: '{}', cpm_hour_full: '1', cpm_day_profile: 'arrival', cpm_day_shape: 'typical', cpm_cutoffs: '', cpm_cutoff_default: '17:00', cpm_cutoff_cust: '{}', cpm_day_manual: '{}', kpi_perso_data: '', kpi_pdata_remakes: '1', kpi_pdata_live: '0', kpi_pdata_m: '1',
  // 🏭 Planning: the open work orders export, and the capacity the plan is projected with
  // (cards per hour per line × lines, working hours and days 0 = Sun … 6 = Sat).
  // 📑 💶 CAPEX's IR pack: where the corporate templates are saved, and the business unit and site they're filled in with
  // 📣 SIM: the amber band of each topic, a share of its target (blank: 0.1, 10%)
  sim_band_quality: '', sim_band_scrap: '', sim_band_otd: '',
  // 🖥 the layout: choose (each person, starting on the current one), choose_new (each person, starting on the new one),
  // current or new (everyone, no choice)
  ui_layout: 'choose',
  capex_ir_model: '', capex_ir_deck: '', capex_ir_bu: '', capex_ir_site: '', capex_ir_name: 'InvestCo {project} {ref}',
  plan_src: '', planner_url: '', plan_db: '', plan_db_table: 'Cards', plan_rate: '', plan_lines: '1', plan_buffer: '0', plan_changeover: '0', plan_learned_times: '0', plan_oee_default: '', plan_otto_src: '', plan_disp_src: '', plan_max_age: '30', plan_miti_days: '5', plan_mod_off: '', plan_shift_night: '21:45', plan_shift_morning: '05:45', plan_shift_afternoon: '13:45', plan_dl_base: '100', plan_dl_per_day: '20', plan_dl_max: '100', plan_dl_lead: '10', plan_day_start: '06:00', plan_day_end: '22:00', plan_days: '1,2,3,4,5',
};
function getSettings() {
  const out = { ...SETTING_DEFAULTS };
  for (const r of db.all('SELECT key, value FROM settings')) if (r.key in SETTING_DEFAULTS) out[r.key] = r.value;
  return out;
}

router.get('/settings', h((req, res) => res.json(getSettings())));

router.patch('/settings', h((req, res) => {
  db.tx(() => {
    for (const key of Object.keys(SETTING_DEFAULTS)) {
      if (req.body[key] === undefined) continue;
      db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, String(req.body[key]).trim()]);
    }
  });
  res.json(getSettings());
}));

// ---- ⏱ Production actuals: the daily timing reports, kept as they roll over --------------------
const prodFile = (source) => cleanPath(getSettings()[`kpi_time_${source}`]) || null;
const prodSource = (v) => (v === 'otto' ? 'otto' : 'perso');
// Read every 10 minutes (and at start-up) so no day is missed even with the page closed.
const pdataFile = () => cleanPath(getSettings().kpi_perso_data) || null;
// in the reading thread (bgread.js): hundreds of thousands of rows, which used to hold the app up for a minute or more
async function readProdReports() {
  const results = await bg.run('prod', { pdata: pdataFile(), ...Object.fromEntries(Object.keys(prod.SOURCES).map((s) => [s, prodFile(s)])) });
  for (const r of results) {
    const what = r.source === 'pdata' ? 'DailyPersoData' : `Production ${r.source}`;
    if (r.status === 'read') log.info(r.source === 'pdata' ? `${what}: read ${r.rows} rows` : `${what}: read ${r.rows} runs (${r.added} new)`);
    else if (r.status === 'error') log.warn(`${what}: ${r.error}`);
  }
  return results;
}
const readProdReportsSafe = () => readProdReports().catch((err) => log.warn('Production: reading the reports', err.message));
setTimeout(() => { try { prod.purgeUncounted(); } catch (err) { log.warn('Production: tidying', err.message); } readProdReportsSafe(); }, 4000).unref();
setInterval(readProdReportsSafe, 10 * 60 * 1000).unref();

// The runs from a day (from=YYYY-MM-DD, days=1..31): Gantt, load, totals and anomalies.
// 📐 CPM — capacity planning (Prod Management): forecasts against actuals, flex, capacity and scenarios (cpm.js).
const cpm = require('./cpm');
function cpmCards() { const set = getSettings(); const c = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) }); return c.status === 'ok' ? c.cards : null; }
function cpmRefresh(force = false) {
  const set = getSettings();
  // 📈 the file linked in Sources, or the newest forecast sent in after it (currentForecast)
  const files = Object.keys(kpiData.FORECASTS).map((key) => {
    // its name and date first (quick on the share); the file itself only when it's new, or asked to read again
    const head = currentForecast(key, { set });
    if (head.from === 'workbook') return { key };
    const info = { key, file: head.from === 'sent_in' ? `📈 ${head.file}` : head.path, modified: head.modified };
    if (!force && !head.error && cpm.forecastUnchanged(info)) return { ...info, unchanged: true, ...(head.sent_in ? { sent_in: head.sent_in.id } : {}) };
    const c = currentForecast(key, { withData: true, set });
    return { key, file: c.from === 'sent_in' ? `📈 ${c.file}` : c.path, modified: c.modified, ...(c.buf ? { buf: c.buf } : { error: c.error }), ...(c.sent_in ? { sent_in: c.sent_in.id } : {}) };
  });
  let read = null; try { read = cpm.refreshForecasts(files, force); } catch (err) { log.warn('CPM forecasts', err.message); }
  return { files: files.map(({ buf, unchanged, ...f }) => f), read };
}
// 📐 Capacity planning's views as last generated (cpm_cache), as the weekly report keeps its snapshots: a view is worked
// out when it's first asked for, or on ⟳ Regenerate (?regen=1), and kept until then — not on every visit. ?live=1:
// worked out and not kept (the editing tabs' own checks). Anything it's worked out from changing marks them stale.
function cpmCached(req, kind, work) {
  const q = new URLSearchParams(Object.entries(req.query).filter(([k]) => !['regen', 'reread', 'live', 'view'].includes(k)).map(([k, v]) => [k, String(v)])); q.sort();
  const key = `${kind}?${q}`;
  if (req.query.live === '1') return work();
  if (req.query.regen !== '1' && req.query.reread !== '1') {
    const row = db.get('SELECT data, stale, generated_at FROM cpm_cache WHERE key = ?', [key]);
    if (row) { try { return { ...JSON.parse(row.data), generated: { at: row.generated_at, stale: !!row.stale, kept: true } }; } catch { /* worked out again */ } }
  }
  const data = work(); const at = nowIso();
  db.run('INSERT INTO cpm_cache (key, data, stale, generated_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, stale = 0, generated_at = excluded.generated_at', [key, JSON.stringify(data), at]);
  db.run("DELETE FROM cpm_cache WHERE generated_at < ?", [new Date(Date.now() - 60 * 86400000).toISOString()]); // views not looked at for two months
  return { ...data, generated: { at, stale: false, kept: false } };
}

// 📈 Forecast: forecasts sent in (forecasts.js); each new one is read into Capacity planning straight away
const forecasts = require('./forecasts');
forecasts.useRefresh(() => cpmRefresh());
router.use(forecasts.router);
// 📈 the forecast to draw: each kind as it stands now (currentForecast: the linked file or the newest sent in), per
// year, month and customer (its trigram's name when it's linked to one on 📐 Capacity › Customers); and, to compare,
// an earlier forecast sent in (?compare=<id>) the same way
router.get('/forecasts/view', h((req, res) => {
  const set = getSettings();
  const names = cpm.nameMap(); const custName = new Map(cpm.customers().map((c) => [c.trigram, c.name || c.trigram]));
  const who = (kind, r) => { const tri = kind === 'amex' ? (names.get('amex') || 'AES') : names.get(String(r.name || '').trim().toLowerCase()); return tri ? (custName.get(tri) || (kind === 'amex' ? 'Amex' : tri)) : String(r.name || '').trim() || '(no name)'; };
  const parse = (kind, buf) => (kind === 'amex' ? cpm.parseAmex(buf) : cpm.parseBenelux(buf));
  const fold = (kind, rows) => { const m = new Map(); for (const r of rows) { const c = who(kind, r); const k = `${r.year}|${r.month}|${c}`; m.set(k, (m.get(k) || 0) + (Number(r.qty) || 0)); }
    return [...m].map(([k, qty]) => { const [y, mo, cust] = k.split('|'); return { kind, year: +y, month: +mo, cust, qty }; }); };
  const current = {}; let rows = [];
  for (const kind of Object.keys(kpiData.FORECASTS)) {
    const c = currentForecast(kind, { withData: true, set });
    current[kind] = { from: c.from, file: c.file || null, modified: c.modified || null, sent_in: c.sent_in || null, error: c.error || null };
    if (!c.buf) continue;
    try { rows = rows.concat(fold(kind, parse(kind, c.buf).filter((r) => !r.tech))); } catch (err) { current[kind].error = err.message; } // (the technology rows are the total's split)
  }
  let compare = null;
  if (req.query.compare) {
    const id = Number(req.query.compare); const info = db.get('SELECT id, kind, file_name, submitter, created_at FROM forecast_uploads WHERE id = ?', [id]);
    if (info) { try { compare = { ...info, rows: fold(info.kind, parse(info.kind, forecasts.dataOf(id)).filter((r) => !r.tech)) }; } catch (err) { compare = { ...info, rows: [], error: err.message }; } }
  }
  res.json({ kinds: Object.fromEntries(Object.entries(kpiData.FORECASTS).map(([k, x]) => [k, x.label])), current, rows, compare,
    versions: db.all('SELECT id, kind, file_name, submitter, created_at FROM forecast_uploads ORDER BY created_at DESC, id DESC LIMIT 100') });
}));
const cpmOwner = (req) => (req.account ? String(req.account.id) : 'local');
const cpmScenario = (req, id) => {
  if (!id) return null;
  const sc = db.get('SELECT * FROM cpm_scenarios WHERE id = ?', [id]);
  if (!sc || (sc.owner !== cpmOwner(req) && !sc.shared)) throw new HttpError(404, 'No such scenario');
  return { ...sc, changes: JSON.parse(sc.changes || '[]'), shared: !!sc.shared, mine: sc.owner === cpmOwner(req) };
};
const CPM_SETTINGS = ['cpm_shifts', 'cpm_hours', 'cpm_holidays', 'cpm_oee_default', 'cpm_machines', 'cpm_rnw_hours', 'cpm_rnw_bonus', 'cpm_rnw_share', 'cpm_hour_full', 'cpm_day_profile', 'cpm_day_shape', 'cpm_cutoffs', 'cpm_cutoff_default', 'cpm_cutoff_cust', 'cpm_day_manual', 'cpm_campaigns', 'cpm_weekly_campaigns', 'cpm_weekly_external', 'cpm_shift_hours', 'cpm_match_oee', 'cpm_match_ratio', 'cpm_match_oee_machines', 'cpm_match_cust_oee', 'cpm_prio_mix', 'cpm_fc_ignore', 'cpm_peak_cap', 'cpm_match_metal', 'cpm_match_hand', 'cpm_match_line_of', 'cpm_match_rnw_share', 'cpm_match_prio_mix', 'cpm_match_day_manual', 'cpm_match_rnw_bonus', 'cpm_match_force'];
router.get('/cpm/overview', h((req, res) => {
  // the scenarios asked for must be ones this person may see, whether worked out now or kept
  String(req.query.scenarios || '').split(',').filter(Boolean).slice(0, 2).forEach((id) => cpmScenario(req, Number(id)));
  res.json(cpmCached(req, 'overview', () => cpmOverviewOf(req)));
}));
function cpmOverviewOf(req) {
  const files = cpmRefresh(req.query.reread === '1');
  const year = Number(req.query.year) || new Date().getFullYear();
  const period = req.query.period === 'week' ? 'week' : 'month';
  const useFlex = req.query.flex !== '0'; const cards = cpmCards();
  const base = cpm.compute({ year, period, useFlex, cards });
  const scenarios = String(req.query.scenarios || '').split(',').filter(Boolean).slice(0, 2).map((id) => cpmScenario(req, Number(id)));
  return { ...base, files: files.files, forecast_status: cpm.forecastStatus(), cards: !!cards, settings: Object.fromEntries(CPM_SETTINGS.map((k) => [k, getSettings()[k]])),
    scenarios: scenarios.map((sc) => ({ id: sc.id, name: sc.name, ...cpm.compute({ year, period, useFlex, cards, changes: sc.changes }) })) };
}
// 📐 Matching's capacity planning (src/cpmmatch.js): the month view, a day by the hour, and its configuration
router.get('/cpm/match/monthly', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  res.json(cpmCached(req, 'match-monthly', () => { cpmRefresh(); return require('./cpmmatch').monthly({ year: Number(req.query.year) || new Date().getFullYear(), useFlex: req.query.flex !== '0', cards: cpmCards(), changes: sc?.changes || [] }); }));
}));
const cpmMatchDayOf = (req) => { const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  return { ...cpmCached(req, 'match-day', () => { cpmRefresh(); return require('./cpmmatch').day({ year: Number(req.query.year) || new Date().getFullYear(), month: Math.min(12, Math.max(1, Number(req.query.month) || new Date().getMonth() + 1)), useFlex: req.query.flex !== '0', cards: cpmCards(), changes: sc?.changes || [] }); }), scenario: sc ? { id: sc.id, name: sc.name } : null }; };
// 🔗 Matching by month as a workbook (formulas over the hours and the capacity an hour, with its charts)
router.get('/cpm/match/monthly.xlsx', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  const d = cpmCached(req, 'match-monthly', () => { cpmRefresh(); return require('./cpmmatch').monthly({ year: Number(req.query.year) || new Date().getFullYear(), useFlex: req.query.flex !== '0', cards: cpmCards(), changes: sc?.changes || [] }); });
  // a scenario: the base plan beside it, to compare
  const base = sc ? require('./cpmmatch').monthly({ year: d.year, useFlex: req.query.flex !== '0', cards: cpmCards(), changes: [] }) : null;
  sendXlsx(res, `CPM monthly Matching ${d.year}${sc ? ` - ${sc.name}` : ''}`, require('./cpmexport').buildMatchMonthWorkbook(d, { scenario: sc?.name || null, base }));
}));
router.get('/cpm/match/day', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  res.json(cpmCached(req, 'match-day', () => { cpmRefresh(); return require('./cpmmatch').day({ year: Number(req.query.year) || new Date().getFullYear(), month: Math.min(12, Math.max(1, Number(req.query.month) || new Date().getMonth() + 1)), useFlex: req.query.flex !== '0', cards: cpmCards(), changes: sc?.changes || [] }); }));
}));
router.get('/cpm/match/config', h((req, res) => res.json(require('./cpmmatch').config((() => { try { return cpmCards(); } catch { return null; } })()))));
// 🔎 the forecast check: for a month, each customer and technology from the forecast line(s) to the capacity a
// day 🕐 Day by hour counts — the customer's forecast, flex, split, cards, a working day, renewals, OEE, the worst
// case factor — beside what really ran (the last 3 full months), with what looks out of line flagged
router.get('/cpm/check', h((req, res) => {
  cpmRefresh(); const cards = cpmCards(); const useFlex = req.query.flex !== '0';
  const year = Number(req.query.year) || new Date().getFullYear(); const month = Math.min(12, Math.max(1, Number(req.query.month) || new Date().getMonth() + 1));
  const day = require('./cpmday').day({ year, month, useFlex, cards, full: true });
  const plan = cpm.compute({ year, period: 'month', useFlex: false, cards }); // the forecast as read (no flex), to show the flex apart
  const names = cpm.forecastNames(year, month);
  const now = new Date(); const to = new Date(now.getFullYear(), now.getMonth(), 0, 12); const from = new Date(to.getFullYear(), to.getMonth() - 2, 1, 12);
  const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const act = new Map(); const actDays = new Set();
  for (const a of cpm.actuals(ymdOf(from), ymdOf(to), cards)) { if (!a.trigram) continue; actDays.add(a.day); for (const k of [`${a.trigram}|${a.tech || '?'}`, a.trigram]) act.set(k, (act.get(k) || 0) + a.qty); }
  const raw = new Map(plan.detail.map((D) => [`${D.trigram || D.name}|${D.tech}`, D.months[month]]));
  const rows = day.rows.filter((r) => !r.added).map((r) => {
    const key = `${r.trigram || r.name}|${r.tech}`; const x0 = raw.get(key); const custFc = x0 ? x0.raw : null; // the customer's forecast (all technologies)
    const cardsMonth = r.month_volume; const noFlex = x0 ? x0.fc * x0.split : null; const flexF = noFlex ? cardsMonth / noFlex : null;
    const actM = (act.get(`${r.trigram}|${r.tech}`) || 0) / 3; const actAll = (act.get(r.trigram) || 0) / 3;
    const ratio = actM > 0 ? cardsMonth / actM : null; const peak = r.peak?.factor || 1;
    const flags = [];
    if (ratio !== null && ratio > 3) flags.push(`forecast ${ratio.toFixed(1)}× what ran`);
    if (ratio !== null && ratio < 1 / 3) flags.push(`forecast ${Math.round(ratio * 100)}% of what ran`);
    if (!actM && cardsMonth >= 1000) flags.push('nothing of it ran lately');
    if (flexF !== null && (flexF > 2 || flexF < 0.5)) flags.push(`flex ×${flexF.toFixed(2)}`);
    if (r.oee < 0.15) flags.push(`OEE ${Math.round(r.oee * 100)}% → ×${(1 / r.oee).toFixed(0)} capacity needed`);
    if (peak > 3) flags.push(`worst case ×${peak.toFixed(1)}`);
    if (!r.trigram) flags.push('forecast name not linked to a customer');
    return { trigram: r.trigram, name: r.name, tech: r.tech, names: names.get(r.trigram || `~${r.name}`) || [], cust_fc: custFc, split: x0 ? x0.split : null, flex: flexF, cards_month: cardsMonth,
      per_day: cardsMonth / (day.workdays || 1), rnw_pct: r.rnw_pct, oee: r.oee, peak, daily: r.daily, renew: r.renew, need_day: r.need_daily + r.need_rnw,
      act_month: actM, act_cust_month: actAll, act_day: actDays.size ? (act.get(`${r.trigram}|${r.tech}`) || 0) / actDays.size : null, ratio, flags };
  }).sort((a, b) => b.flags.length - a.flags.length || b.need_day - a.need_day);
  res.json({ year, month, label: day.label, workdays: day.workdays, day_shape: day.day_shape, flex: useFlex, act_from: ymdOf(from), act_to: ymdOf(to), act_days: actDays.size, rows });
}));
// a scenario change (a customer volume) on its own against the base plan, month by month: the numbers it moves —
// cards, capacity needed and the load, per technology (a GET, worked out live: it changes nothing)
router.get('/cpm/scenario-preview', h((req, res) => {
  let change; try { change = JSON.parse(String(req.query.change || '{}')); } catch { throw new HttpError(400, 'Which change?'); }
  const ch = cpmChanges([change])[0]; if (!ch) throw new HttpError(400, 'Not a change that can be previewed');
  cpmRefresh(); const cards = cpmCards(); const useFlex = req.query.flex !== '0';
  const year = Number(String(ch.from || '').slice(0, 4)) || Number(req.query.year) || new Date().getFullYear();
  const base = cpm.compute({ year, period: 'month', useFlex, cards }); const withIt = cpm.compute({ year, period: 'month', useFlex, cards, changes: [ch] });
  const months = base.periods.map((p, i) => { const q = withIt.periods[i];
    const techs = Object.fromEntries(base.techs.map((t) => { const a = p.techs[t]; const b = q.techs[t];
      return [t, { cards0: a.demand, cards1: b.demand, need0: a.need, need1: b.need, capacity: b.capacity, load0: a.capacity ? a.need / a.capacity : null, load1: b.capacity ? b.need / b.capacity : null }]; }));
    // the customer's own cards, before and after (all customers' when the change is for every one)
    const own = (plan) => plan.detail.filter((D) => !ch.customer || D.trigram === ch.customer).reduce((a, D) => { const x = D.months[i + 1]; return a + (x ? x.fc * x.split : 0); }, 0);
    return { key: p.key, label: p.label, workdays: p.workdays, techs, cust0: own(base), cust1: own(withIt) }; }).filter((m) => Math.abs(m.cust1 - m.cust0) > 0.5 || Object.values(m.techs).some((x) => Math.abs(x.cards1 - x.cards0) > 0.5 || Math.abs(x.need1 - x.need0) > 0.5));
  res.json({ year, flex: useFlex, techs: base.techs, months, customer: ch.customer || null, warnings: withIt.warnings.filter((w) => !base.warnings.includes(w)) });
}));
// 🏭 Theoretical site capacity per machine: run speed × available hours, no OEE (src/cpm.js)
router.get('/cpm/site', h((req, res) => res.json(cpmCached(req, 'site', () => cpm.siteCapacity(Number(req.query.year) || new Date().getFullYear(), cpmCards())))));
// 📐 CPM Weekly (src/cpmweek.js): this week and next, from the daily work of the last weeks, the renewals open now and
// its own campaigns, beside a figure from an external source
router.get('/cpm/weekly', h((req, res) => res.json(require('./cpmweek').weekly({ cards: (() => { try { return cpmCards(); } catch { return null; } })() }))));
router.put('/cpm/settings', h((req, res) => {
  for (const k of CPM_SETTINGS) if (req.body[k] !== undefined) db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, String(req.body[k]).trim()]);
  res.json(Object.fromEntries(CPM_SETTINGS.map((k) => [k, getSettings()[k]])));
}));
router.get('/cpm/customers', h((req, res) => {
  cpmRefresh(); const cards = cpmCards();
  const learned = cpm.learnedSplit(cards); const prodOee = new Map(db.all('SELECT customer, oee FROM plan_oee').map((r) => [String(r.customer).toUpperCase(), r.oee]));
  const year = new Date().getFullYear(); const fc = cpm.forecastOf(year);
  const fcTot = new Map(); for (const [k, x] of fc.by) { const tri = k.split('|')[0]; fcTot.set(tri, (fcTot.get(tri) || 0) + (x.total || Object.values(x.tech).reduce((a, b) => a + b, 0))); }
  const list = cpm.customers().map((c) => ({ ...c, learned: learned.get(c.trigram) || null, prod_oee: prodOee.get(c.trigram) ?? null, forecast_year: fcTot.get(c.trigram) || 0 }));
  // customers persoed or forecast but not set up yet
  const known = new Set(list.map((c) => c.trigram));
  const seen = [...new Set([...learned.keys(), ...fcTot.keys()])].filter((t) => !known.has(t) && !/^[~*]/.test(t)).map((t) => ({ trigram: t, learned: learned.get(t) || null, forecast_year: fcTot.get(t) || 0 }));
  res.json({ customers: list, not_set_up: seen, unmapped: fc.unmapped, ignored: fc.ignored, forecast_as_of: fc.as_of, techs: cpm.TECHS, oee_default: cpm.oeeFallback(), oee_default_from: Number(getSettings().plan_oee_default) > 0 ? 'production' : 'cpm' });
}));
router.put('/cpm/customers/:trigram', h((req, res) => {
  const tri = String(req.params.trigram || '').trim().toUpperCase(); if (!/^[A-Z0-9]{2,6}$/.test(tri)) throw new HttpError(400, 'Not a customer code');
  const b = req.body || {}; const num = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [cpm.normTech(k), Number(v)]).filter(([k, v]) => k && v > 0)) : null);
  const f = { name: b.name !== undefined ? String(b.name || '').trim() || null : undefined, fc_names: b.fc_names !== undefined ? (Array.isArray(b.fc_names) ? b.fc_names : String(b.fc_names || '').split('|')).map((x) => String(x).trim()).filter(Boolean).join('|') || null : undefined,
    split: b.split !== undefined ? (Object.keys(num(b.split) || {}).length ? JSON.stringify(num(b.split)) : null) : undefined, oee: b.oee !== undefined ? (Object.keys(num(b.oee) || {}).length ? JSON.stringify(num(b.oee)) : null) : undefined,
    active: b.active !== undefined ? (b.active ? 1 : 0) : undefined };
  const fields = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
  const old = db.get('SELECT id FROM cpm_customers WHERE trigram = ?', [tri]);
  if (old) updateRow('cpm_customers', old.id, fields); else insertRow('cpm_customers', { trigram: tri, ...fields });
  if (fields.fc_names !== undefined || fields.name !== undefined) cpm.remapForecasts();
  res.json(cpm.customers().find((c) => c.trigram === tri));
}));
router.delete('/cpm/customers/:trigram', h((req, res) => { db.run('DELETE FROM cpm_customers WHERE trigram = ?', [String(req.params.trigram).toUpperCase()]); cpm.remapForecasts(); res.status(204).end(); }));
// the CPM workbook's Config sheet: customers, splits, OEE (forecast names: the customer's name in it)
// 👷 Headcount: the forecast as working hours and people, month by month, against the people there are (cpmhc.js);
// on the base plan or a scenario, with or without flex
const cpmHc = require('./cpmhc');
const hcErr = (fn) => { try { return fn(); } catch (err) { throw err.status ? new HttpError(err.status, err.message) : err; } };
router.get('/cpm/headcount', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  res.json(cpmCached(req, 'headcount', () => {
    cpmRefresh();
    const year = Number(req.query.year) || new Date().getFullYear(); const useFlex = req.query.flex !== '0'; const cards = cpmCards();
    const plan = cpmHc.headcount({ year, useFlex, cards, changes: sc?.changes || [] });
    // with a scenario: the base plan's people needed beside it
    // (and its make-up: each technology's and matching method's hours, the other work, and each customer's hours — for the drill-down)
    const B = sc ? cpmHc.headcount({ year, useFlex, cards }) : null;
    const base = B ? B.months.map((m) => ({ month: m.month, total: m.total, fte_needed: m.fte_needed, perso: m.perso, match: m.match, other_total: m.other_total, extra: m.extra, campaign_total: m.campaign_total })) : null;
    const baseCustomers = B ? Object.fromEntries(B.customers.map((c) => [c.key, { hours: c.hours, by: c.by, cards: c.cards }])) : null;
    return { ...plan, scenario: sc ? { id: sc.id, name: sc.name } : null, base, base_customers: baseCustomers };
  }));
}));
router.put('/cpm/headcount/config', h((req, res) => res.json(hcErr(() => cpmHc.save(req.body || {})))));
// 📥 the old HC Forecast workbook: its rates, matching split per customer, other work, one-off hours and people
router.post('/cpm/headcount/import', express.raw({ type: '*/*', limit: '60mb' }), h((req, res) => {
  const got = hcErr(() => cpmHc.parseWorkbook(req.body, { names: cpm.nameMap() }));
  const body = { rates: got.rates, other: got.other.length ? got.other : undefined, extra: got.extra, staff: got.staff, match: got.match };
  if (got.day_hours) body.day_hours = got.day_hours; if (got.efficiency) body.efficiency = got.efficiency;
  hcErr(() => cpmHc.save(body));
  res.json({ year: got.year, rates: Object.keys(got.rates).length, other: got.other.length, extra: Object.keys(got.extra).length, months: Object.keys(got.staff).length, customers: Object.keys(got.match).length, unknown: got.unknown, day_hours: got.day_hours, efficiency: got.efficiency });
}));
router.post('/cpm/customers/import', express.raw({ type: '*/*', limit: '60mb' }), h((req, res) => {
  let cfg; try { cfg = cpm.parseConfig(req.body); } catch (err) { throw new HttpError(400, err.message); }
  const byTri = new Map(); for (const c of cfg.customers) { const x = byTri.get(c.trigram); if (!x) byTri.set(c.trigram, { ...c, names: [c.name] }); else x.names.push(c.name); }
  db.tx(() => { for (const c of byTri.values()) {
    const old = db.get('SELECT * FROM cpm_customers WHERE trigram = ?', [c.trigram]);
    const names = [...new Set([...String(old?.fc_names || '').split('|').filter(Boolean), ...c.names])].join('|');
    const f = { name: old?.name || c.names[0], fc_names: names, split: Object.keys(c.split).length ? JSON.stringify(c.split) : old?.split ?? null, oee: Object.keys(c.oee).length ? JSON.stringify(c.oee) : old?.oee ?? null };
    if (old) updateRow('cpm_customers', old.id, f); else insertRow('cpm_customers', { trigram: c.trigram, ...f });
  } });
  cpm.remapForecasts();
  res.json({ sheet: cfg.sheet, customers: byTri.size });
}));
// 📐 the Overview as an Excel workbook laid out like the CPM workbook: the base plan and each scenario
// compared, as formulas over their inputs, with charts, the forecast check and the scenarios' changes
router.get('/cpm/export', h((req, res) => {
  cpmRefresh();
  const year = Number(req.query.year) || new Date().getFullYear();
  const period = req.query.period === 'week' ? 'week' : 'month';
  const useFlex = req.query.flex !== '0'; const cards = cpmCards();
  const base = cpm.compute({ year, period, useFlex, cards });
  const scenarios = String(req.query.scenarios || '').split(',').filter(Boolean).slice(0, 2).map((id) => cpmScenario(req, Number(id)))
    .map((sc) => ({ ...cpm.compute({ year, period, useFlex, cards, changes: sc.changes }), id: sc.id, name: sc.name, notes: sc.notes, owner_name: sc.owner_name, shared: sc.shared, changes: sc.changes }));
  const buf = require('./cpmexport').buildCpmWorkbook({ base, scenarios, period, flex: useFlex, sources: base.forecast_sources, CARD_FIELDS: cpm.CARD_FIELDS });
  const name = `CPM ${year}${period === 'week' ? ' by week' : ''}${scenarios.length ? ` - ${scenarios.map((s) => s.name).join(' vs ')}` : ''}`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '')}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`);
  res.send(buf);
}));
// 🕐 a working day of a month, hour by hour (the CPM daily sheet), for the base plan or one scenario
const cpmDayOf = (req) => { if (req.query.scenario) cpmScenario(req, Number(req.query.scenario)); return cpmCached(req, 'day', () => cpmDayWork(req)); };
const cpmDayWork = (req) => {
  cpmRefresh();
  const year = Number(req.query.year) || new Date().getFullYear(); const month = Math.min(12, Math.max(1, Number(req.query.month) || new Date().getMonth() + 1));
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  const full = true; // capacity at full speed: the losses are in the OEE (counted once)
  return { ...require('./cpmday').day({ year, month, changes: sc?.changes || [], useFlex: req.query.flex !== '0', cards: cpmCards(), full }), scenario: sc ? { id: sc.id, name: sc.name, changes: sc.changes } : null };
};
router.get('/cpm/day', h((req, res) => res.json(cpmDayOf(req))));
router.get('/cpm/day/compare', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null;
  res.json(cpmCached(req, 'day-compare', () => {
    cpmRefresh();
    const year = Number(req.query.year) || new Date().getFullYear(); const month = Math.min(12, Math.max(1, Number(req.query.month) || new Date().getMonth() + 1));
    const full = true;
    return require('./cpmday').compareShapes({ year, month, changes: sc?.changes || [], useFlex: req.query.flex !== '0', cards: cpmCards(), full });
  }));
}));
const sendXlsx = (res, name, buf) => {
  name = name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '')}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`);
  res.send(buf);
};
// 👷 Headcount and 🏭 Site capacity as workbooks: formulas over their inputs, with live charts (the kept view)
router.get('/cpm/headcount/export', h((req, res) => {
  const sc = req.query.scenario ? cpmScenario(req, Number(req.query.scenario)) : null; cpmRefresh();
  const year = Number(req.query.year) || new Date().getFullYear(); const useFlex = req.query.flex !== '0';
  const d = cpmHc.headcount({ year, useFlex, cards: cpmCards(), changes: sc?.changes || [] });
  sendXlsx(res, `Headcount ${d.year}${sc ? ` - ${sc.name}` : ''}`, require('./cpmexport').buildHeadcountWorkbook(d, { scenario: sc?.name || null, flex: useFlex }));
}));
router.get('/cpm/site/export', h((req, res) => {
  const d = cpmCached(req, 'site', () => cpm.siteCapacity(Number(req.query.year) || new Date().getFullYear(), cpmCards()));
  sendXlsx(res, `Site Capacity ${d.year}`, require('./cpmexport').buildSiteWorkbook(d));
}));
router.get('/cpm/day/export', h((req, res) => {
  const d = req.query.line === 'match' ? cpmMatchDayOf(req) : cpmDayOf(req); // (?line=match: Matching's day)
  const buf = require('./cpmexport').buildDayWorkbook(d, { scenario: d.scenario?.name || null });
  const name = `CPM daily ${d.unit === 'items' ? 'Matching ' : ''}${d.label}${d.scenario ? ` - ${d.scenario.name}` : ''}`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '')}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`);
  res.send(buf);
}));
// 🕐 Day by hour's customer table (👥 Customers hour by hour) as a plain workbook: a row per customer and technology,
// its hours as shown (?view=cards: cards; else capacity needed, ÷ OEE), then a total per technology and for all of them
router.get('/cpm/day/customers.xlsx', h((req, res) => {
  const d = req.query.line === 'match' ? cpmMatchDayOf(req) : cpmDayOf(req); const cards = req.query.view === 'cards'; const H = d.hours; const MXU = d.unit === 'items';
  const hhmm = (v) => (v === null || v === undefined ? '' : `${String(Math.floor(v)).padStart(2, '0')}:${String(Math.floor((v % 1) * 60)).padStart(2, '0')}`);
  const r0 = (v) => Math.round((Number(v) || 0) * 10) / 10; const pc = (v) => (v === null || v === undefined ? '' : Math.round(v * 1000) / 10);
  const hrs = (r) => (cards ? r.cards_hours : r.hours) || [];
  const rows = d.rows.map((r) => [r.trigram || '', r.name || '', r.tech, r0(r.month_volume), pc(r.rnw_pct), pc(r.oee), r0(r.daily), r0(r.need_daily), r0(r.need_rnw),
    r0(d.blocks?.sizes?.[`${r.trigram || r.name}|${r.tech}`]) || '', hhmm(r.arrive_avg), hhmm(r.cutoff), r.late_cards > 0.5 ? r0(r.late_cards) : '', ...H.map((_, i) => r0(hrs(r)[i]))]);
  const techs = d.techs.filter((t) => d.rows.some((r) => r.tech === t));
  for (const [t, rs] of [...techs.map((t) => [t, d.rows.filter((r) => r.tech === t)]), ...(techs.length > 1 ? [['', d.rows]] : [])]) {
    const sum = (f) => rs.reduce((a, r) => a + (Number(f(r)) || 0), 0); const month = sum((r) => r.month_volume);
    rows.push([t ? `${t} total` : 'All technologies', `${rs.length} lines`, t, r0(month), month ? pc(sum((r) => r.month_volume * r.rnw_pct) / month) : '', '', r0(sum((r) => r.daily)), r0(sum((r) => r.need_daily)), r0(sum((r) => r.need_rnw)), '', '', '', r0(sum((r) => r.late_cards)) || '', ...H.map((_, i) => r0(sum((r) => hrs(r)[i])))]);
  }
  const n = (header, width = 10) => ({ header, width, type: 'number' });
  const columns = [{ header: 'Customer', width: 10 }, { header: 'Name', width: 26 }, { header: 'Technology', width: 11 }, n('Month (cards)', 13), n('Renewals %'), n('OEE %', 8), n('Cards a day', 12), n('Daily needed /day (÷ OEE)', 14), n('Renewals needed /day', 14), n('Usual order', 11),
    { header: 'Arrives', width: 9 }, { header: 'Cut-off', width: 9 }, n('Late cards', 10), ...H.map((h) => n(`${String(h).padStart(2, '0')}:00`, 8))];
  if (MXU) { columns[3].header = 'Month (items)'; columns[6].header = 'Items a day'; columns[12].header = 'Late items'; }
  const name = `Customers hour by hour ${MXU ? 'Matching ' : ''}${d.label}${d.scenario ? ` - ${d.scenario.name}` : ''}${cards ? (MXU ? ' (items)' : ' (cards)') : ' (capacity needed)'}`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '')}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`);
  res.send(require('./xlsx').buildXlsx([{ name: cards ? 'Cards by hour' : 'Needed by hour', columns, rows }, howList('Customers hour by hour', [`CPM Daily's "Customers hour by hour" for a working day: a row per customer and technology, its ${cards ? 'cards' : 'capacity needed (÷ OEE)'} of daily work in each hour of the day, and the totals.`, 'Renewals aren\'t in it: they run in their own windows (see the CPM Daily workbook).'])]));
}));
// a customer's renewal share typed in (blank: learned again)
router.put('/cpm/day/renewals', h((req, res) => {
  const tri = String(req.body?.trigram || '').trim().toUpperCase(); const tech = cpm.normTech(req.body?.tech); if (!tri || !tech) throw new HttpError(400, 'Which customer and technology?');
  const o = (() => { try { return JSON.parse(getSettings().cpm_rnw_share || '{}'); } catch { return {}; } })(); const v = req.body.share;
  if (v === null || v === undefined || v === '') delete o[`${tri}|${tech}`]; else o[`${tri}|${tech}`] = Math.max(0, Math.min(1, Number(v) || 0));
  db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', ['cpm_rnw_share', JSON.stringify(o)]);
  res.json({ ok: true });
}));
// a card database column's values, for restricting a machine to some cards
router.get('/cpm/card-values', h((req, res) => { const cards = cpmCards(); res.json({ fields: cpm.CARD_FIELDS, linked: !!cards, values: cpm.cardValues(cards, String(req.query.field || '')).slice(0, 500) }); }));
router.get('/cpm/flex', h((req, res) => res.json(cpmCached(req, 'flex', () => { cpmRefresh(); const f = cpm.flex({ cards: cpmCards() }); return { customers: f.customers, overall: f.overall, pairs: f.pairs, history: cpm.historyCoverage() }; }))));
router.post('/cpm/history', express.raw({ type: '*/*', limit: '60mb' }), h((req, res) => {
  const name = String(req.get('X-File-Name') || 'upload.xlsx');
  let rows; try { rows = cpm.parseHistory(req.body, { kind: ['forecast', 'actual'].includes(req.query.kind) ? req.query.kind : null, year: Number(req.query.year) || null }); } catch (err) { throw new HttpError(400, `${name}: ${err.message}`); }
  if (!rows.length) throw new HttpError(400, `${name}: no months found — a row of months (JAN … DEC) with customers down the side, and the year and FORECAST / ACTUAL above them (or chosen when uploading)`);
  res.status(201).json({ file: name, ...cpm.storeHistory(rows, name) });
}));
router.delete('/cpm/history', h((req, res) => { const y = Number(req.query.year); const k = String(req.query.kind || ''); db.run('DELETE FROM cpm_history WHERE year = ? AND kind = ?', [y, k]); res.status(204).end(); }));
router.get('/cpm/scenarios', h((req, res) => {
  res.json(db.all('SELECT * FROM cpm_scenarios WHERE owner = ? OR shared = 1 ORDER BY owner = ? DESC, updated_at DESC', [cpmOwner(req), cpmOwner(req)])
    .map((sc) => ({ ...sc, changes: JSON.parse(sc.changes || '[]'), shared: !!sc.shared, mine: sc.owner === cpmOwner(req) })));
}));
const cpmChanges = (c) => (Array.isArray(c) ? c : []).filter((x) => x && typeof x === 'object' && /^(speed|add_machine|remove_machine|capabilities|restrict|rnw_window|shifts|oee|volume|total_volume|new_customer|m_add|m_remove|m_speed|m_oee|m_share|m_rnw_window)$/.test(x.type)).slice(0, 60);
router.post('/cpm/scenarios', h((req, res) => {
  const b = req.body || {}; const name = String(b.name || '').trim(); if (!name) throw new HttpError(400, 'Give the scenario a name');
  const row = insertRow('cpm_scenarios', { owner: cpmOwner(req), owner_name: req.account?.person || null, name, notes: b.notes || null, changes: JSON.stringify(cpmChanges(b.changes)), shared: b.shared ? 1 : 0 });
  res.status(201).json(cpmScenario(req, row.id));
}));
router.put('/cpm/scenarios/:id', h((req, res) => {
  const sc = cpmScenario(req, Number(req.params.id)); if (!sc.mine) throw new HttpError(403, 'Only its owner can change a scenario — copy it to make your own');
  const b = req.body || {}; const f = {};
  if (b.name !== undefined) { f.name = String(b.name).trim(); if (!f.name) throw new HttpError(400, 'Give the scenario a name'); }
  if (b.notes !== undefined) f.notes = b.notes || null; if (b.changes !== undefined) f.changes = JSON.stringify(cpmChanges(b.changes)); if (b.shared !== undefined) f.shared = b.shared ? 1 : 0;
  updateRow('cpm_scenarios', sc.id, f); res.json(cpmScenario(req, sc.id));
}));
router.delete('/cpm/scenarios/:id', h((req, res) => { const sc = cpmScenario(req, Number(req.params.id)); if (!sc.mine) throw new HttpError(403, 'Only its owner can delete a scenario'); db.run('DELETE FROM cpm_scenarios WHERE id = ?', [sc.id]); res.status(204).end(); }));

// 📆 D+ (due out): how much notice work orders come with, from the plan histories (dplus.js).
// 🔎 Insights › Optimisation: a customer's separate work orders that could be one (src/optimise.js), in the open
// work orders now or in the history of the past days
router.get('/plan/optimise', h((req, res) => {
  const set = getSettings();
  const db_ = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cards = db_.status === 'ok' ? db_.cards : null;
  const history = req.query.source === 'history';
  const days = Math.max(1, Math.min(366, Number(req.query.days) || 28));
  let jobs = []; let info = {};
  if (history) {
    const to = new Date(); const from = new Date(to.getTime() - (days - 1) * 86400000);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    jobs = optimise.historyLines(iso(from), iso(to)); info = { from: iso(from), to: iso(to), days };
  } else {
    const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
    if (src.status === 'ok') { const maxAge = planMaxAge(set); jobs = planning.jobsOf(src.lines.filter((l) => !planning.tooOld(l.due, maxAge))); }
    info = { status: src.status, file: src.file || null, modified: src.modified || null, error: src.error || null };
  }
  res.json({ source: history ? 'history' : 'open', ...info, cards_db: db_.status, ...optimise.seek(optimise.linesOfJobs(jobs, cards), req.query, { names: customerNames() }) });
}));

router.get('/plan/dplus', h((req, res) => {
  const set = getSettings();
  const dbc = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const custNames = new Map();
  if (dbc.status === 'ok') for (const c of dbc.cards.values()) if (c.trigram && c.customer && !custNames.has(c.trigram.toUpperCase())) custNames.set(c.trigram.toUpperCase(), c.customer);
  const workDays = new Set(String(set.plan_days || '1,2,3,4,5').split(',').map(Number).filter((d) => d >= 0 && d <= 6));
  res.json(require('./dplus').profile({ from: req.query.from, to: req.query.to, bucket: req.query.bucket || null, source: req.query.source, workDays, custNames }));
}));
router.get('/prod', h(async (req, res) => {
  const source = prodSource(req.query.source);
  await bg.within(bg.run('prodOne', { source, file: prodFile(source) }), 15000); // a big report: read beside the app
  // no day asked for: the latest day with runs (else today)
  const latest = db.get(`SELECT max(start_at) AS d FROM prod_runs WHERE source = ? AND ${prod.KEEP}`, [source])?.d;
  const m = String(req.query.from || '').match(/^(\d{4})-(\d{2})-(\d{2})$/) || String(latest || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const now = new Date();
  const from = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.min(31, Math.max(1, Number(req.query.days) || 1));
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  const set = getSettings();
  const v = prod.view(source, from, to, { sensitivity: String(req.query.sensitivity || 'normal'), withAnomalies: req.query.anomalies === '1' });
  // customer names from Planning's card database, where the report has none
  const cards = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  if (cards.status === 'ok') {
    const names = new Map();
    for (const c of cards.cards.values()) if (c.trigram && c.customer && !names.has(c.trigram.toUpperCase())) names.set(c.trigram.toUpperCase(), c.customer);
    for (const r of v.runs) if (!r.customer && r.trigram) r.customer = names.get(r.trigram) || null;
  }
  res.json({ ...v,
    days, linked: { perso: !!prodFile('perso'), otto: !!prodFile('otto') }, file: prodFile(source),
    work: { start: set.plan_day_start, end: set.plan_day_end, days: String(set.plan_days || '1,2,3,4,5').split(',').map(Number) } });
}));
// 🕰 The open work orders hidden from Production for being due long ago (Setup: "Hide anything due more
// than … days ago"), to investigate: each with what's known about it — when it first appeared in the
// export, whether it ran (the ⏱ timing runs) and how much, its Matching jobs — and a hint: ran in full
// (likely done but not closed), partly run, or never run. Perso by work order and card line; Matching jobs.
// ⏱ Dispatch delays: a new expected date (and reason) for a customer's work orders due out on one day,
// or for one dispatch job (it wins over its group's). An empty date and reason clears it.
const okDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const delayFields = (b) => {
  const nd = String(b.new_date ?? '').trim(); if (nd && !okDay(nd)) throw new HttpError(400, 'The new date should be a date');
  return { new_date: nd || null, reason: String(b.reason ?? '').trim().slice(0, 300) || null };
};
router.put('/plan/disp/delay', h((req, res) => {
  const customer = String(req.body.customer || '').trim().toUpperCase(); const due = String(req.body.due || '');
  if (!customer || !okDay(due)) throw new HttpError(400, 'Choose a customer and original due date');
  const f = delayFields(req.body);
  const old = db.get('SELECT id FROM plan_disp_delays WHERE customer = ? AND due = ?', [customer, due]);
  if (!f.new_date && !f.reason) { if (old) db.run('DELETE FROM plan_disp_delays WHERE id = ?', [old.id]); return res.json(null); }
  res.json(old ? fresh('plan_disp_delays', updateRow('plan_disp_delays', old.id, f)) : fresh('plan_disp_delays', insertRow('plan_disp_delays', { customer, due, ...f })));
}));
// several groups at once: { groups: [{ customer, due }], new_date, reason }
router.put('/plan/disp/delays', h((req, res) => {
  const f = delayFields(req.body); const list = Array.isArray(req.body.groups) ? req.body.groups : [];
  if (!list.length) throw new HttpError(400, 'Choose the groups to change');
  db.tx(() => { for (const g of list) {
    const customer = String(g.customer || '').trim().toUpperCase(); const due = String(g.due || ''); if (!customer || !okDay(due)) continue;
    const old = db.get('SELECT id FROM plan_disp_delays WHERE customer = ? AND due = ?', [customer, due]);
    if (!f.new_date && !f.reason) { if (old) db.run('DELETE FROM plan_disp_delays WHERE id = ?', [old.id]); continue; }
    if (old) updateRow('plan_disp_delays', old.id, f); else insertRow('plan_disp_delays', { customer, due, ...f });
  } });
  res.json({ changed: list.length });
}));
router.put('/plan/disp/delay/job', h((req, res) => {
  const key = String(req.body.key || '').trim(); if (!key) throw new HttpError(400, 'Choose a dispatch job');
  const f = delayFields(req.body);
  const old = db.get('SELECT id FROM plan_disp_delay_jobs WHERE key = ?', [key]);
  if (!f.new_date && !f.reason) { if (old) db.run('DELETE FROM plan_disp_delay_jobs WHERE id = ?', [old.id]); return res.json(null); }
  const due = okDay(req.body.due) ? req.body.due : null; const customer = String(req.body.customer || '').trim().toUpperCase() || null;
  res.json(old ? fresh('plan_disp_delay_jobs', updateRow('plan_disp_delay_jobs', old.id, f)) : fresh('plan_disp_delay_jobs', insertRow('plan_disp_delay_jobs', { key, customer, due, ...f })));
}));
// The delay plan as a workbook to send on: by customer and original due date, and work order by work order.
router.get('/plan/disp/delays.xlsx', h((req, res) => {
  const set = getSettings();
  const now = new Date(); const ymdL = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = ymdL(now);
  const jobs = attachDelays((lastDisp?.jobs || dispOf(set, [], []).jobs).map((j) => ({ ...j })));
  // ?customers=ADX,KBC: only theirs (none: all customers)
  const only = new Set(String(req.query.customers || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));
  const delayed = jobs.filter((j) => isDelayed(j, today) && (!only.size || only.has(String(j.customer || '').toUpperCase())));
  const STAGE = { perso: 'Waiting on perso', matching: 'Waiting on Matching', ready: 'Ready to dispatch' };
  const groups = new Map();
  for (const j of delayed) { const k = `${j.customer}|${j.due}`; (groups.get(k) || groups.set(k, []).get(k)).push(j); }
  const c = (header, width = 12, type) => ({ header, width, ...(type ? { type } : {}) });
  // sent on to customer service as it is: what they need, the dates as dates
  const gRows = [...groups.values()].sort((a, b) => String(a[0].customer).localeCompare(String(b[0].customer)) || String(a[0].due).localeCompare(String(b[0].due))).map((l) => {
    // its work orders' dates differ (some have their own): the group is out by the latest of them
    const dates = l.map((j) => j.delay?.new_date || null); const g = l[0].delay;
    return [l[0].customer || '', l[0].due || null, l.length, l.reduce((t, j) => t + (j.qty || 0), 0), dates.every(Boolean) ? dates.sort().pop() : null,
      g?.group_reason || '', Object.entries(STAGE).map(([k, v]) => [v, l.filter((j) => j.stage === k).length]).filter(([, n]) => n).map(([v, n]) => `${n} ${v.toLowerCase()}`).join(', ')]; });
  const jRows = delayed.sort((a, b) => String(a.customer).localeCompare(String(b.customer)) || String(a.due).localeCompare(String(b.due)) || a.name.localeCompare(b.name)).map((j) => [
    j.name, j.customer || '', j.qty, j.due || null, j.delay?.new_date || null, j.delay?.reason || '']);
  const sheets = [
    { name: 'Delays', columns: [c('Customer', 10), c('Original due out', 13, 'date'), c('Work orders', 11, 'number'), c('Cards', 9, 'number'), c('New expected date', 14, 'date'), c('Reason', 40), c('Where they are', 40)], rows: gRows },
    { name: 'Work orders', columns: [c('Name', 24), c('Customer', 10), c('Cards', 8, 'number'), c('Original due out', 13, 'date'), c('New expected date', 14, 'date'), c('Reason', 40)], rows: jRows },
  ];
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="dispatch-delays-${only.size && only.size <= 3 ? `${[...only].sort().join('-').replace(/[^A-Z0-9-]/g, '')}-` : ''}${today}.xlsx"`);
  res.send(buildXlsx(sheets));
}));
// ⬆ The delays list kept so far in Excel (Name, Trigram, Due Date, Expected due date — other columns, its Comments
// too, are ignored): only the new expected dates are filled in; reasons already set are kept. A customer and due date
// whose rows all agree get the date as a group; otherwise each work order gets its own. A row whose expected date is
// its due date (or has none) has nothing to bring in.
// ?apply=1 saves it; without, it only says what it would do.
const DELAY_IMPORT = { name: ['name', 'wo', 'work order'], customer: ['trigram', 'customer'], due: ['due date', 'due out', 'due', 'original due date'],
  new_date: ['expected due date', 'expected date', 'new date', 'new expected date', 'expected'] };
router.post('/plan/disp/delays/import', express.raw({ type: '*/*', limit: '30mb' }), h((req, res) => {
  if (!req.body?.length) throw new HttpError(400, 'Choose the delays workbook');
  let book; try { book = require('./xlsxread').readBook(req.body); } catch { throw new HttpError(400, 'That isn\'t an Excel workbook (.xlsx)'); }
  const L = (n) => { let t = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) t = String.fromCharCode(65 + ((n - 1) % 26)) + t; return t; };
  const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  let sh = null; let headRow = 0; let col = null;
  for (const info of book.sheets) {
    const x = book.sheet(info.name);
    for (let r = 1; r <= Math.min(x.maxRow, 20) && !headRow; r++) {
      const found = {};
      for (const c of [...x.cells.values()].filter((y) => y.row === r)) for (const [k, names] of Object.entries(DELAY_IMPORT)) if (!found[k] && names.includes(norm(c.v))) found[k] = c.col;
      if (found.name && found.new_date) { sh = x; headRow = r; col = found; }
    }
    if (sh) break;
  }
  if (!sh) throw new HttpError(400, 'Can\'t find the Name and Expected due date columns');
  const day = (v) => { const d = planning.parseDay(v); return d ? `${d.y}-${String(d.m + 1).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null; };
  const openJobs = new Map((lastDisp?.jobs || []).map((j) => [String(j.key).toUpperCase(), j]));
  const rows = []; let skipped = 0; let read = 0;
  for (let r = headRow + 1; r <= sh.maxRow; r++) {
    const g = (k) => (col[k] ? sh.cells.get(`${L(col[k])}${r}`)?.v ?? null : null);
    const name = String(g('name') ?? '').trim().toUpperCase();
    if (!name) continue;
    read++;
    const open = openJobs.get(name);
    const customer = (String(g('customer') ?? '').trim() || open?.customer || name.slice(1, 4)).toUpperCase();
    const due = day(g('due')) || open?.due || null;
    const expected = day(g('new_date'));
    const newDate = expected && expected !== due ? expected : null;
    if (!newDate) { skipped++; continue; }
    rows.push({ key: name, customer, due, new_date: newDate, open: !!open });
  }
  // a customer and due date whose rows all agree: one group date
  const byGroup = new Map();
  for (const x of rows) if (x.due) { const k = `${x.customer}|${x.due}`; (byGroup.get(k) || byGroup.set(k, []).get(k)).push(x); }
  const groups = []; const jobs = [];
  for (const [k, l] of byGroup) {
    if (l.every((x) => x.new_date === l[0].new_date)) { const [customer, due] = k.split('|'); groups.push({ customer, due, new_date: l[0].new_date, keys: l.map((x) => x.key) }); } else jobs.push(...l);
  }
  jobs.push(...rows.filter((x) => !x.due));
  const summary = { read, rows: rows.length, skipped, groups: groups.length, group_rows: groups.reduce((t, g) => t + g.keys.length, 0), jobs: jobs.length, open: rows.filter((x) => x.open).length, sheet: sh.name };
  if (String(req.query.apply) !== '1') return res.json({ ...summary, applied: false });
  db.tx(() => {
    for (const g of groups) {
      const old = db.get('SELECT id FROM plan_disp_delays WHERE customer = ? AND due = ?', [g.customer, g.due]);
      if (old) updateRow('plan_disp_delays', old.id, { new_date: g.new_date }); else insertRow('plan_disp_delays', { customer: g.customer, due: g.due, new_date: g.new_date });
      // they follow their group's date (a reason of their own stays)
      for (const k of g.keys) { db.run('UPDATE plan_disp_delay_jobs SET new_date = NULL WHERE key = ?', [k]); db.run('DELETE FROM plan_disp_delay_jobs WHERE key = ? AND reason IS NULL', [k]); }
    }
    for (const x of jobs) {
      const old = db.get('SELECT id FROM plan_disp_delay_jobs WHERE key = ?', [x.key]);
      if (old) updateRow('plan_disp_delay_jobs', old.id, { new_date: x.new_date, customer: x.customer, due: x.due });
      else insertRow('plan_disp_delay_jobs', { key: x.key, customer: x.customer, due: x.due, new_date: x.new_date });
    }
  });
  res.json({ ...summary, applied: true });
}));

// Delayed: actively overdue — its due-out day has passed and it's still open (one due today can still go today).
function isDelayed(j, today) {
  return !!j.due && j.due < today;
}

router.get('/plan/hidden.xlsx', h((req, res) => {
  const set = getSettings();
  const maxAge = Number(req.query.days) > 0 ? Number(req.query.days) : planMaxAge(set);
  const now = new Date();
  const ymdL = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const daysAgo = (due) => (due ? Math.floor((now - new Date(`${due}T12:00:00`)) / 86400000) : null);
  const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
  const o = planning.readSource({ file: cleanPath(set.plan_otto_src) || null, uploaded: OTTO_UPLOAD, parser: planning.parseOtto });
  const dbc = planning.readCards({ file: cleanPath(set.plan_db) || null, table: set.plan_db_table || 'Cards', columns: cardKeyCols(set) });
  const cards = dbc.status === 'ok' ? dbc.cards : null;
  const custName = new Map(); if (cards) for (const c of cards.values()) if (c.trigram && c.customer && !custName.has(c.trigram.toUpperCase())) custName.set(c.trigram.toUpperCase(), c.customer);
  const lines = src.status === 'ok' ? src.lines.filter((l) => planning.tooOld(l.due, maxAge)) : [];
  const jobs = planning.jobsOf(lines).sort((a, b) => String(a.due).localeCompare(String(b.due)) || String(a.key).localeCompare(String(b.key)));
  const ottoAll = o.status === 'ok' ? o.jobs.filter((j) => !j.test) : [];
  const like = (wo) => `${String(wo).toUpperCase().replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  const runsOf = (wo) => db.get(`SELECT count(*) AS n, coalesce(sum(CASE WHEN remake = 0 THEN qty END), 0) AS cards, max(coalesce(end_at, start_at)) AS last, group_concat(DISTINCT machine) AS machines
    FROM prod_runs WHERE source = 'perso' AND upper(job) LIKE ? ESCAPE '\\'`, [like(wo)]);
  const woRuns = new Map(); const hist = new Map();
  for (const wo of new Set(jobs.map((j) => j.wo))) {
    woRuns.set(wo, runsOf(wo));
    hist.set(wo, db.get('SELECT min(first_seen) AS first, max(started_at) AS started FROM plan_history_jobs WHERE upper(wo) = ?', [String(wo).toUpperCase()]));
  }
  const woQty = new Map(); for (const j of jobs) woQty.set(j.wo, (woQty.get(j.wo) || 0) + j.qty);
  const hint = (wo, status) => { const r = woRuns.get(wo); const q = woQty.get(wo) || 0;
    if (!r?.n && /progress/i.test(status || '')) return 'In Progress in the export, but no runs recorded — check where it is';
    if (!r?.n) return 'Never ran — check it is still wanted, or the work order is wrong';
    if (r.cards >= q) return 'Ran in full — likely done but not closed in the system';
    return `Partly run (${r.cards} of ${q} cards) — check what is left`; };
  const ottoOf = (wo) => ottoAll.filter((x) => String(x.wo).toUpperCase() === String(wo).toUpperCase());
  const c = (header, width = 12, type) => ({ header, width, ...(type ? { type } : {}) });
  const inv = [c('Cause', 30), c('Action', 30), c('Owner', 16), c('Closed', 11, 'date')];
  const persoRows = jobs.map((j) => { const r = woRuns.get(j.wo); const h = hist.get(j.wo) || {}; const ox = ottoOf(j.wo);
    return [j.wo, j.per, j.customer || '', custName.get(String(j.customer || '').toUpperCase()) || '', j.qty, j.articles.length, j.due, daysAgo(j.due), j.status || '', j.prio || '', j.group || '', j.shipper || '', j.cutoff_raw || '',
      h.first || null, r.n, r.cards, r.last || null, r.machines || '', ox.length ? ox.map((x) => `${x.name}: ${x.done ? 'done' : x.status || 'open'}`).join('; ') : '', hint(j.wo, j.status), '', '', '', '']; });
  const lineRows = lines.slice().sort((a, b) => String(a.due).localeCompare(String(b.due)) || String(a.wo).localeCompare(String(b.wo))).map((l) => {
    const card = cards ? cards.get(planning.axKey(l.article)) : null;
    const ran = db.get(`SELECT count(*) AS n, coalesce(sum(CASE WHEN remake = 0 THEN qty END), 0) AS cards FROM prod_runs WHERE source = 'perso' AND upper(job) LIKE ? ESCAPE '\\' AND item IS NOT NULL AND (item = ? OR ltrim(item, '0') = ?)`, [like(l.wo), String(l.article).trim(), planning.axKey(l.article)]);
    return [l.wo, l.per, l.article, card?.name || '', [card?.type, card?.material, card?.sides].filter(Boolean).join(' · ') || (card ? '' : 'not in the card database'), l.qty, l.due, daysAgo(l.due), l.status || '', ran.n, ran.cards]; });
  const ottoHidden = ottoAll.filter((j) => !j.done && planning.tooOld(j.due, maxAge)).sort((a, b) => String(a.due).localeCompare(String(b.due)));
  const ottoRows = ottoHidden.map((j) => { const r = db.get(`SELECT count(*) AS n, coalesce(sum(qty), 0) AS items, max(coalesce(end_at, start_at)) AS last FROM prod_runs WHERE source = 'otto' AND upper(job) LIKE ? ESCAPE '\\'`, [like(j.name)]);
    const persoOpen = src.status === 'ok' && src.lines.some((l) => String(l.wo).toUpperCase() === String(j.wo).toUpperCase());
    return [j.name, j.wo, j.customer || '', j.customer_name || '', j.qty, j.due, daysAgo(j.due), j.status || '', j.machine || '', persoOpen ? 'yes' : 'no', r.n, r.items, r.last || null,
      r.n && r.items >= j.qty ? 'Ran in full — likely done but not closed' : r.n ? `Partly run (${r.items} of ${j.qty} items)` : persoOpen ? 'Never ran — perso still open' : 'Never ran — perso done', '', '', '', '']; });
  const dsp = planning.readSource({ file: cleanPath(set.plan_disp_src) || null, uploaded: DISP_UPLOAD, parser: planning.parseDisp });
  const dispHidden = dsp.status === 'ok' ? dsp.jobs.filter((j) => !j.done && planning.tooOld(j.due, maxAge)).sort((a, b) => String(a.due).localeCompare(String(b.due))) : [];
  const dispRows = dispHidden.map((j) => { const persoOpen = src.status === 'ok' && src.lines.some((l) => String(l.wo).toUpperCase() === j.wo); const ox = ottoOf(j.wo);
    const matchingOpen = ox.some((x) => !x.done);
    return [j.name, j.wo, j.customer || '', j.customer_name || '', j.qty, j.due, daysAgo(j.due), j.status || '', j.prio || '', j.group || '', persoOpen ? 'yes' : 'no',
      ox.length ? ox.map((x) => `${x.name}: ${x.done ? 'done' : x.status || 'open'}`).join('; ') : '',
      persoOpen ? 'Perso still open — check the perso work order first' : matchingOpen ? 'Waiting on Matching — check the Matching job' : 'Perso and Matching done — likely dispatched but not closed', '', '', '', '']; });
  const sheets = [
    { name: 'Read me', columns: [c('', 24), c('', 110)], rows: [
      ['What', `Open work orders hidden from Production because they were due more than ${maxAge} days ago (Production › Config › Hide anything due more than … days ago). They aren't shown or counted in the plan, the backlog or the tiles.`],
      ['Perso', `${new Set(jobs.map((j) => j.wo)).size} work orders, ${jobs.length} jobs, ${lines.length} card lines, ${jobs.reduce((t, j) => t + j.qty, 0)} cards — see "Hidden perso" (one row per job) and "Hidden perso lines" (one per card).`],
      ['Matching', `${ottoHidden.length} Matching jobs — see "Hidden Matching".`],
      ['Dispatch', `${dispHidden.length} dispatch jobs — see "Hidden Dispatch".`],
      ['Ran?', 'From the timing runs kept by SITHUB: "Ran in full" usually means the work is done but the work order was never closed; "Never ran" that it is still waiting, no longer wanted, or wrong.'],
      ['Investigation', 'Fill in Cause, Action, Owner and Closed as each is resolved.'],
      ['Made', `${ymdL(now)} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`]] },
    { name: 'Hidden perso', columns: [c('Work order', 16), c('Job', 7), c('Customer', 9), c('Customer name', 20), c('Cards', 8, 'number'), c('Card lines', 9, 'number'), c('Due', 11, 'date'), c('Days ago', 8, 'number'),
      c('Status', 18), c('Priority', 8), c('Group', 14), c('Shipper', 22), c('Cut-off', 8), c('First seen in export', 17, 'datetime'), c('Runs', 6, 'number'), c('Cards run', 9, 'number'), c('Last run', 17, 'datetime'),
      c('Machines', 14), c('Matching', 30), c('Hint', 48), ...inv], rows: persoRows },
    { name: 'Hidden perso lines', columns: [c('Work order', 16), c('Job', 7), c('Card (AX)', 12), c('Card name', 24), c('Kind', 26), c('Cards', 8, 'number'), c('Due', 11, 'date'), c('Days ago', 8, 'number'), c('Status', 18), c('Runs', 6, 'number'), c('Cards run', 9, 'number')], rows: lineRows },
    { name: 'Hidden Matching', columns: [c('Name', 24), c('Work order', 16), c('Customer', 9), c('Customer name', 20), c('Items', 8, 'number'), c('Plan date', 11, 'date'), c('Days ago', 8, 'number'), c('Status', 18), c('Machine', 14),
      c('Perso still open', 10), c('Runs', 6, 'number'), c('Items run', 9, 'number'), c('Last run', 17, 'datetime'), c('Hint', 40), ...inv], rows: ottoRows },,
    { name: 'Hidden Dispatch', columns: [c('Name', 24), c('Work order', 16), c('Customer', 9), c('Customer name', 20), c('Qty', 8, 'number'), c('Due out', 11, 'date'), c('Days ago', 8, 'number'), c('Status', 22), c('Priority', 8), c('Group', 22),
      c('Perso still open', 10), c('Matching', 30), c('Hint', 44), ...inv], rows: dispRows }
  ];
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="hidden-work-orders-${ymdL(now)}.xlsx"`);
  res.send(buildXlsx(sheets));
}));

// ⚠ The timing runs judged anomalies (far too quick or slow for their machine and size, no end,
// impossible) over a period, in one workbook to investigate: by work order and run by run, with columns
// for the investigation. (The work orders hidden for their age: /plan/hidden.xlsx.)
router.get('/prod/anomalies.xlsx', h((req, res) => {
  const set = getSettings();
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
  const now = new Date();
  const to = ok(req.query.to) ? new Date(`${req.query.to}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
  to.setDate(to.getDate() + 1);
  const from = ok(req.query.from) ? new Date(`${req.query.from}T00:00:00`) : new Date(to.getTime() - 90 * 86400000);
  const sens = ['strict', 'normal', 'loose'].includes(req.query.sensitivity) ? req.query.sensitivity : 'normal';
  const ymdL = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const SIDE = { perso: 'Perso', otto: 'Matching' };
  const KIND = { slow: 'Far too slow', quick: 'Far too quick', open: 'No end time', invalid: 'Impossible' };
  // the runs set aside, both sides
  const runs = [];
  for (const source of ['perso', 'otto']) {
    const v = prod.view(source, from, to, { sensitivity: sens });
    for (const r of v.runs) if (r.anomaly) runs.push({ ...r, side: source, wo: planning.woOfName(r.job) });
  }
  runs.sort((a, b) => (a.wo < b.wo ? -1 : a.wo > b.wo ? 1 : a.start_at < b.start_at ? -1 : 1));
  // where each work order stands now
  const src = planning.readSource({ file: cleanPath(set.plan_src) || null, uploaded: PLAN_UPLOAD });
  const openWos = new Set(src.status === 'ok' ? src.lines.map((l) => String(l.wo).toUpperCase()) : []);
  const statusOf = (wo) => { if (openWos.has(wo)) return 'Open'; const h = db.get('SELECT max(done_at) AS d, count(*) AS n FROM plan_history_jobs WHERE upper(wo) = ?', [wo]); return h.n ? (h.d ? `Done ${String(h.d).slice(0, 10)}` : 'Open') : 'Not seen in the export'; };
  const off = (r) => (r.usual?.minutes > 0 && r.minutes > 0 ? Math.round((Math.max(r.minutes, r.usual.minutes) / Math.min(r.minutes, r.usual.minutes)) * 10) / 10 : null);
  const byWo = new Map();
  for (const r of runs) { const k = `${r.side}|${r.wo}`; (byWo.get(k) || byWo.set(k, []).get(k)).push(r); }
  const woRows = [...byWo.values()].map((l) => {
    const worst = l.reduce((a, b) => ((off(b) || 0) > (off(a) || 0) ? b : a));
    return [l[0].wo, SIDE[l[0].side], l[0].trigram || l[0].customer || '', l.length, [...new Set(l.map((r) => KIND[r.anomaly.kind] || r.anomaly.kind))].join(', '),
      l.reduce((t, r) => t + (r.qty || 0), 0), Math.round(l.reduce((t, r) => t + (r.minutes > 0 ? r.minutes : 0), 0)), Math.round(l.reduce((t, r) => t + (r.usual?.minutes || 0), 0)),
      worst.anomaly.text, [...new Set(l.map((r) => r.machine))].join(', '), l[0].start_at, l[l.length - 1].end_at || l[l.length - 1].start_at, statusOf(String(l[0].wo).toUpperCase()), '', '', '', ''];
  }).sort((a, b) => b[3] - a[3] || String(a[0]).localeCompare(String(b[0])));
  const runRows = runs.map((r) => [r.wo, SIDE[r.side], r.job, r.machine, r.station || '', r.start_at, r.end_at || '', r.minutes > 0 ? Math.round(r.minutes) : null, r.qty,
    r.usual ? Math.round(r.usual.minutes) : null, off(r), KIND[r.anomaly.kind] || r.anomaly.kind, r.anomaly.text, r.item || '', r.item_name || '', r.trigram || r.customer || '', r.remake ? 'yes' : '']);
  const c = (header, width = 12, type) => ({ header, width, ...(type ? { type } : {}) });
  const inv = [c('Cause', 30), c('Action', 30), c('Owner', 16), c('Closed', 11, 'date')];
  const sheets = [
    { name: 'Read me', columns: [c('', 26), c('', 100)], rows: [
      ['What', 'Everything SITHUB sets aside, to investigate'],
      ['Timing anomalies', `Runs from the daily timing reports between ${ymdL(from)} and ${ymdL(new Date(to.getTime() - 86400000))} that can't be right for their machine and size (strictness: ${sens}). They are left out of Timing, Learned and the planning figures.`],
      ['', `${runRows.length} run${runRows.length === 1 ? '' : 's'} in ${woRows.length} work order${woRows.length === 1 ? '' : 's'}: see "Anomalies by WO" (one row each, with columns for the investigation) and "Anomalous runs" (every run).`],
      ['Old open work orders', 'The open work orders hidden from Production for their age have their own export: the Export them to Excel button on the hidden line in the Perso or Matching backlog.'],
      ['Made', new Date().toISOString().replace('T', ' ').slice(0, 16)]] },
    { name: 'Anomalies by WO', columns: [c('Work order', 16), c('Side', 9), c('Customer', 10), c('Runs', 6, 'number'), c('Kinds', 22), c('Cards', 9, 'number'), c('Minutes took', 11, 'number'), c('Usual minutes', 11, 'number'),
      c('Worst', 60), c('Machines', 16), c('First run', 17, 'datetime'), c('Last run', 17, 'datetime'), c('In the export now', 18), ...inv], rows: woRows },
    { name: 'Anomalous runs', columns: [c('Work order', 16), c('Side', 9), c('Job', 22), c('Machine', 10), c('Station', 10), c('Started', 17, 'datetime'), c('Ended', 17, 'datetime'), c('Minutes', 9, 'number'),
      c('Cards', 9, 'number'), c('Usual minutes', 11, 'number'), c('× off', 7, 'number'), c('Kind', 14), c('Why', 60), c('Card (AX)', 12), c('Card name', 22), c('Customer', 10), c('Remake', 8)], rows: runRows },
  ];
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="anomalies-${ymdL(from)}-to-${ymdL(new Date(to.getTime() - 86400000))}.xlsx"`);
  res.send(buildXlsx(sheets));
}));
// Read the linked report now (even if it looks unchanged).
router.post('/prod/read', h(async (req, res) => {
  if (req.body?.source === 'pdata') {
    const r = await bg.run('pdata', { file: pdataFile(), force: true });
    if (r.status === 'none') throw new HttpError(400, 'Set where the DailyPersoData report is saved first');
    return res.json(r);
  }
  const source = prodSource(req.body?.source);
  const r = await bg.run('prodOne', { source, file: prodFile(source), force: true });
  if (r.status === 'none') throw new HttpError(400, `Set where the ${prod.SOURCES[source]} timing report is saved first`);
  res.json(r);
}));
// Older reports, loaded by hand to fill in the history.
router.post('/prod/upload', express.raw({ type: '*/*', limit: '100mb' }), h((req, res) => {
  const source = prodSource(req.query.source);
  if (!req.body?.length) throw new HttpError(400, 'Choose a timing report');
  const name = fileNameHeader(req, 'report.xlsx');
  if (!/\.xls[xm]$/i.test(name)) throw new HttpError(400, 'Choose an Excel file (.xlsx)');
  let parsed;
  try { parsed = prod.parse(req.body); } catch (err) { throw new HttpError(400, `${name}: ${err.message}`); }
  res.status(201).json({ source, file: name, rows: parsed.rows.length, skipped: parsed.skipped, ...prod.coverage(parsed.rows), ...prod.store(source, parsed.rows, name) });
}));

// ---- shared defaults: the file paths that are the same for everyone on the network
// (the CI workbook, the KPI sources and forecasts, the A3 folder, the planning exports), handed
// out in one file — exported on KPIs › Sources, put next to CIManager-Setup.bat on the share and
// read by every install when it starts (DEFAULTS_FILE). A value is filled in only where it's blank,
// still the built-in default, or still what the last shared file said: anything someone set
// for themselves is left alone.
const SHARED_KEYS = Object.keys(SETTING_DEFAULTS).filter((k) => k.startsWith('kpi_')
  || ['plan_src', 'plan_otto_src', 'plan_disp_src', 'plan_db', 'plan_db_table', 'planner_url',
    // …and the planning settings every figure depends on, so every PC works them out alike
    'plan_days', 'plan_day_start', 'plan_day_end', 'plan_max_age', 'plan_buffer', 'plan_changeover'].includes(k));
const metaGet = (key) => db.get('SELECT value FROM settings WHERE key = ?', [key])?.value;
const metaSet = (key, value) => db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value]);

function sharedValues(doc) {
  const values = doc && typeof doc === 'object' && doc.settings && typeof doc.settings === 'object' ? doc.settings : null;
  if (!values) throw new HttpError(400, 'Not a SITHUB shared defaults file');
  return Object.fromEntries(SHARED_KEYS.filter((k) => typeof values[k] === 'string').map((k) => [k, values[k].trim()]));
}

function applyShared(values, from) {
  const cur = getSettings();
  let prev = {};
  try { prev = JSON.parse(metaGet('shared_defaults_values') || '{}'); } catch { /* none yet */ }
  const changed = []; const kept = [];
  db.tx(() => {
    for (const [k, v] of Object.entries(values)) {
      if (cur[k] === v) continue;
      if (cur[k] === '' || cur[k] === SETTING_DEFAULTS[k] || (k in prev && cur[k] === prev[k])) {
        metaSet(k, v); changed.push(k);
      } else kept.push(k);
    }
    metaSet('shared_defaults_values', JSON.stringify(values));
    metaSet('shared_defaults_from', from);
    metaSet('shared_defaults_at', new Date().toISOString());
  });
  return { changed, kept };
}

function readSharedFile(file) {
  return sharedValues(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')));
}

router.get('/settings/shared', h((req, res) => {
  let values = {};
  try { values = JSON.parse(metaGet('shared_defaults_values') || '{}'); } catch { /* none */ }
  const cur = getSettings();
  res.json({ file: config.defaultsFile, file_found: !!config.defaultsFile && fs.existsSync(config.defaultsFile),
    from: metaGet('shared_defaults_from') || null, at: metaGet('shared_defaults_at') || null, keys: SHARED_KEYS,
    own: Object.keys(values).filter((k) => cur[k] !== values[k]) });
}));

// The paths set here, as a file for everyone else.
router.get('/settings/shared/export', h((req, res) => {
  const cur = getSettings();
  const settings = Object.fromEntries(SHARED_KEYS.filter((k) => cur[k] !== '' && cur[k] !== SETTING_DEFAULTS[k]).map((k) => [k, cur[k]]));
  res.set('Content-Disposition', 'attachment; filename="cimanager-defaults.json"');
  res.type('application/json').send(JSON.stringify({ app: 'SITHUB', kind: 'shared-defaults', exported_at: new Date().toISOString(), settings }, null, 2));
}));

// Apply a file picked in the browser ({ doc, name }), or the shared file again ({}).
router.post('/settings/shared/apply', express.json({ limit: '1mb' }), h((req, res) => {
  let values; let from;
  if (req.body?.doc) { values = sharedValues(req.body.doc); from = String(req.body.name || 'a file'); } else {
    if (!config.defaultsFile) throw new HttpError(400, 'No shared defaults file is set up (DEFAULTS_FILE)');
    if (!fs.existsSync(config.defaultsFile)) throw new HttpError(400, `Can't reach ${config.defaultsFile}`);
    try { values = readSharedFile(config.defaultsFile); } catch (err) { throw err instanceof HttpError ? err : new HttpError(400, `Couldn't read ${config.defaultsFile}: ${err.message}`); }
    from = config.defaultsFile;
  }
  res.json({ ...applyShared(values, from), settings: getSettings() });
}));

router.get('/areas', h((req, res) => {
  res.json(db.all(`SELECT a.*, (SELECT count(*) FROM ideas i WHERE i.area_id = a.id) AS idea_count
    FROM areas a ORDER BY a.sort_order, a.name COLLATE NOCASE`).map((a) => ({ ...a, active: !!a.active })));
}));

router.post('/areas', h((req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) throw new HttpError(400, 'Area name is required');
  if (db.get('SELECT 1 FROM areas WHERE name = ?', [name])) throw new HttpError(400, `"${name}" already exists`);
  res.status(201).json(insertRow('areas', { name }));
}));

router.patch('/areas/:id', h((req, res) => {
  const f = pick(req.body, ['name', 'active', 'sort_order']);
  if (f.name !== undefined) {
    f.name = String(f.name || '').trim();
    if (!f.name) throw new HttpError(400, 'Area name is required');
    if (db.get('SELECT 1 FROM areas WHERE name = ? AND id <> ?', [f.name, req.params.id])) throw new HttpError(400, `"${f.name}" already exists`);
  }
  const row = updateRow('areas', req.params.id, f);
  if (!row) throw notFound('Area');
  res.json(fresh('areas', row));
}));

router.delete('/areas/:id', h((req, res) => {
  const used = db.get('SELECT count(*) AS n FROM ideas WHERE area_id = ?', [req.params.id]).n;
  if (used) throw new HttpError(400, `This area is used by ${used} idea(s). Untick "Active" to hide it from the list instead.`);
  const { changes } = db.run('DELETE FROM areas WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Area');
  res.status(204).end();
}));

// ------------------------------------------------------------------ charter: team, KPIs, lists

const TEAM_FIELDS = ['name', 'role', 'capacity', 'contact', 'sort_order'];
const KPI_FIELDS = ['name', 'unit', 'baseline', 'target', 'current', 'sort_order'];
for (const [path_, table, fieldsList, what] of [['team', 'project_team', TEAM_FIELDS, 'Team member'], ['kpis', 'project_kpis', KPI_FIELDS, 'KPI']]) {
  router.post(`/projects/:id/${path_}`, h((req, res) => {
    if (!db.get('SELECT 1 FROM projects WHERE id = ?', [req.params.id])) throw notFound('Project');
    const f = pick(req.body, fieldsList);
    if (!String(f.name || '').trim()) throw new HttpError(400, `${what} name is required`);
    if (f.sort_order === undefined) {
      f.sort_order = db.get(`SELECT coalesce(max(sort_order), -1) + 1 AS n FROM ${table} WHERE project_id = ?`, [req.params.id]).n;
    }
    res.status(201).json(insertRow(table, { ...f, project_id: Number(req.params.id) }));
  }));
  router.patch(`/${path_}/:id`, h((req, res) => {
    const f = pick(req.body, fieldsList);
    if ('name' in f && !String(f.name || '').trim()) throw new HttpError(400, `${what} name is required`);
    const row = fresh(table, updateRow(table, req.params.id, f));
    if (!row) throw notFound(what);
    res.json(row);
  }));
  router.delete(`/${path_}/:id`, h((req, res) => {
    if (!db.run(`DELETE FROM ${table} WHERE id = ?`, [req.params.id]).changes) throw notFound(what);
    res.status(204).end();
  }));
}

const LOOKUP_LISTS = ['category', 'policy_deployment'];
router.get('/lookups', h((req, res) => {
  const rows = db.all(`SELECT l.*, (SELECT count(*) FROM projects p WHERE
      (l.list = 'category' AND p.category = l.name) OR (l.list = 'policy_deployment' AND p.policy_deployment = l.name)) AS used
    FROM lookups l ORDER BY l.sort_order, l.name COLLATE NOCASE`).map((r) => ({ ...r, active: !!r.active }));
  res.json(Object.fromEntries(LOOKUP_LISTS.map((l) => [l, rows.filter((r) => r.list === l)])));
}));
router.post('/lookups', h((req, res) => {
  const name = String(req.body.name || '').trim();
  if (!LOOKUP_LISTS.includes(req.body.list)) throw new HttpError(400, 'Unknown list');
  if (!name) throw new HttpError(400, 'Name is required');
  if (db.get('SELECT 1 FROM lookups WHERE list = ? AND name = ?', [req.body.list, name])) throw new HttpError(400, `"${name}" already exists`);
  res.status(201).json(insertRow('lookups', { list: req.body.list, name }));
}));
router.patch('/lookups/:id', h((req, res) => {
  const cur = db.get('SELECT * FROM lookups WHERE id = ?', [req.params.id]);
  if (!cur) throw notFound('List item');
  const f = pick(req.body, ['name', 'active', 'sort_order']);
  if ('name' in f) {
    f.name = String(f.name || '').trim();
    if (!f.name) throw new HttpError(400, 'Name is required');
  }
  const row = db.tx(() => {
    const r = updateRow('lookups', cur.id, f);
    // Renaming an item updates the projects that use it.
    if (f.name && f.name !== cur.name) db.run(`UPDATE projects SET ${cur.list} = ? WHERE ${cur.list} = ?`, [f.name, cur.name]);
    return r;
  });
  res.json(fresh('lookups', row));
}));
router.delete('/lookups/:id', h((req, res) => {
  if (!db.run('DELETE FROM lookups WHERE id = ?', [req.params.id]).changes) throw notFound('List item');
  res.status(204).end();
}));

// ---- charter Excel template: upload once, map fields to cells, fill per project

// Uploads send their file name URI-encoded (headers can't carry e.g. "é" as is).
const fileNameHeader = (req, fallback) => {
  const raw = String(req.get('X-File-Name') || '');
  try { return decodeURIComponent(raw) || fallback; } catch { return raw || fallback; }
};
const TEMPLATE_FILE = path.join(config.dataDir, 'charter-template.xlsx');
const setSetting = (key, value) => db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value]);
const getSetting = (key) => db.get('SELECT value FROM settings WHERE key = ?', [key])?.value ?? null;

function templateInfo() {
  const exists = fs.existsSync(TEMPLATE_FILE);
  const info = { uploaded: exists, file_name: getSetting('charter_template_name'), fields: charter.FIELD_LIST,
    mapping: parseJson(getSetting('charter_map')) || {} };
  if (exists) {
    try {
      const t = charter.readTemplate(fs.readFileSync(TEMPLATE_FILE));
      info.sheets = t.sheets.filter((sh) => !sh.hidden).map((sh) => sh.name);
      info.output_sheets = charter.outputSheets(t, info.mapping);
      info.dropped_sheets = t.sheets.map((sh) => sh.name).filter((n) => !info.output_sheets.includes(n));
      info.timelines = t.sheets.filter((sh) => !sh.hidden).flatMap((sh) => charter.detectTimelines(sh)).map((g) => ({
        title: g.title, kind: g.kind, sheet: g.sheet, first_row: g.rows[0], last_row: g.rows.at(-1), rows: g.rows.length,
        months: g.months.length, has_owner: !!g.owner_col, has_planned: !!g.planned_col, has_status: !!g.status_col,
      }));
      info.uploaded_at = fs.statSync(TEMPLATE_FILE).mtime.toISOString();
    } catch (err) { info.error = err.message; }
  }
  return info;
}

router.get('/charter-template', h((req, res) => res.json(templateInfo())));

router.post('/charter-template', express.raw({ type: '*/*', limit: '15mb' }), h((req, res) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'No file received');
  let detected;
  let template;
  try {
    template = charter.readTemplate(buf);
    detected = charter.detectMapping(template);
  } catch (err) {
    throw new HttpError(400, `That doesn't look like an Excel .xlsx file (${err.message})`);
  }
  // Offer the template's own dropdown choices (e.g. Category) as the app's pick-list.
  for (const list of ['category', 'policy_deployment']) {
    charter.validationList(template, detected[list]).forEach((name) => {
      db.run('INSERT OR IGNORE INTO lookups (list, name) VALUES (?, ?)', [list, name]);
    });
  }
  fs.mkdirSync(path.dirname(TEMPLATE_FILE), { recursive: true });
  fs.writeFileSync(TEMPLATE_FILE, buf);
  setSetting('charter_template_name', fileNameHeader(req, 'template.xlsx').slice(0, 200));
  setSetting('charter_map', JSON.stringify(detected));
  log.info('Charter template uploaded', { fields_found: Object.keys(detected).length });
  res.status(201).json(templateInfo());
}));

router.patch('/charter-template', h((req, res) => {
  if (!fs.existsSync(TEMPLATE_FILE)) throw notFound('Template');
  const t = charter.readTemplate(fs.readFileSync(TEMPLATE_FILE));
  const mapping = {};
  for (const [key, m] of Object.entries(req.body.mapping || {})) {
    if (!charter.FIELDS[key] || !m || !m.cell) continue;
    const cell = String(m.cell).trim().toUpperCase();
    if (!/^[A-Z]{1,3}[1-9]\d*$/.test(cell)) throw new HttpError(400, `"${m.cell}" isn't a cell reference (e.g. B4)`);
    if (!t.sheets.some((sh) => sh.name === m.sheet)) throw new HttpError(400, `No sheet called "${m.sheet}"`);
    mapping[key] = { sheet: m.sheet, cell, mode: m.mode === 'append' ? 'append' : 'replace' };
  }
  setSetting('charter_map', JSON.stringify(mapping));
  res.json(templateInfo());
}));

router.post('/charter-template/detect', h((req, res) => {
  if (!fs.existsSync(TEMPLATE_FILE)) throw notFound('Template');
  setSetting('charter_map', JSON.stringify(charter.detectMapping(charter.readTemplate(fs.readFileSync(TEMPLATE_FILE)))));
  res.json(templateInfo());
}));

router.delete('/charter-template', h((req, res) => {
  fs.rmSync(TEMPLATE_FILE, { force: true });
  db.run("DELETE FROM settings WHERE key IN ('charter_template_name', 'charter_map')");
  res.status(204).end();
}));

router.get('/projects/:id/charter.xlsx', h((req, res) => {
  const p = db.get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  const values = charter.values(p, charterExtras(p.id), getSettings().currency);
  const mapping = parseJson(getSetting('charter_map')) || {};
  const buf = fs.existsSync(TEMPLATE_FILE) // the charter's sheet named after the project
    ? charter.fillTemplate(fs.readFileSync(TEMPLATE_FILE), mapping, values, { sheetName: p.name })
    : charter.plainWorkbook(values, { sheetName: p.name });
  const file = `Charter - ${(p.project_code ? `${p.project_code} ` : '') + p.name}`.replace(/[^\w -]+/g, '').trim().slice(0, 80);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}.xlsx"; filename*=UTF-8''${encodeURIComponent(`${file}.xlsx`)}`);
  res.send(buf);
}));

// 📄 the charter on one page (PDF)
router.get('/projects/:id/charter.pdf', h(async (req, res) => {
  const p = db.get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  const spent = db.get('SELECT SUM(CASE WHEN currency IS NULL THEN amount ELSE coalesce(amount_project, 0) END) AS s FROM project_costs WHERE project_id = ?', [p.id]).s || 0;
  const buf = await require('./charterpdf').onePager(p, charterExtras(p.id), { currency: getSettings().currency, spent, stamp: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) });
  const file = `Charter - ${(p.project_code ? `${p.project_code} ` : '') + p.name}`.replace(/[^\w -]+/g, '').trim().slice(0, 80);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${file}.pdf"; filename*=UTF-8''${encodeURIComponent(`${file}.pdf`)}`);
  res.send(buf);
}));

// ------------------------------------------------------------------ project costs

// exchange rates set in Settings: { '€': 0.86, '$': 0.74 } — what one of each is in the app's currency
const fxRates = () => { const o = Object.fromEntries(Object.entries(parseJson(getSetting('fx_rates')) || {}).map(([k, v]) => [k.trim(), Number(v)])); o[getSettings().currency.trim()] = 1; return o; };
// a cost's currency and its amount in the project's currency: the project's own currency is stored as none;
// another one converted at the rates set (amount_project given: as given; no rate: not converted)
function costCurrency(f, project, before = null) {
  const pc = (project.currency || getSettings().currency).trim();
  const cur = f.currency !== undefined ? (f.currency === null ? null : String(f.currency).trim().slice(0, 5) || null) : before ? before.currency : null;
  const out = { currency: cur && cur !== pc ? cur : null };
  if (!out.currency) out.amount_project = null;
  else if (f.amount_project !== undefined && f.amount_project !== null) out.amount_project = f.amount_project;
  else if (f.amount_project === null && before && f.amount === undefined && f.currency === undefined) out.amount_project = null;
  else { const r = fxRates(); const amt = f.amount !== undefined ? Number(f.amount) : before.amount;
    out.amount_project = r[out.currency] > 0 && r[pc] > 0 ? Math.round(((amt * r[out.currency]) / r[pc]) * 100) / 100 : null; }
  return out;
}
router.post('/projects/:id/costs', h((req, res) => {
  const project = db.get('SELECT * FROM projects WHERE id = ?', [req.params.id]);
  if (!project) throw notFound('Project');
  const f = pick(req.body, ['description', 'amount', 'spent_on', 'currency', 'amount_project']);
  if (!f.description || !String(f.description).trim()) throw new HttpError(400, 'Description is required');
  if (f.amount === null || f.amount === undefined) throw new HttpError(400, 'Amount is required');
  res.status(201).json(insertRow('project_costs', { ...f, ...costCurrency(f, project), spent_on: f.spent_on || dateKey(new Date()), project_id: Number(req.params.id) }));
}));

router.patch('/costs/:id', h((req, res) => {
  const before = db.get('SELECT * FROM project_costs WHERE id = ?', [req.params.id]);
  if (!before) throw notFound('Cost');
  const f = pick(req.body, ['description', 'amount', 'spent_on', 'currency', 'amount_project']);
  const cc = f.currency !== undefined || f.amount !== undefined || f.amount_project !== undefined ? costCurrency(f, db.get('SELECT * FROM projects WHERE id = ?', [before.project_id]), before) : {};
  const row = fresh('project_costs', updateRow('project_costs', req.params.id, { ...f, ...cc }));
  res.json(row);
}));

router.delete('/costs/:id', h((req, res) => {
  const { changes } = db.run('DELETE FROM project_costs WHERE id = ?', [req.params.id]);
  if (!changes) throw notFound('Cost');
  res.status(204).end();
}));

// ------------------------------------------------------------------ 📅 Reschedules

// A task's, project's, phase's, idea's or meeting's earlier dates: { kind, field, current, moves: [...] }.
router.get('/reschedules/:kind/:id', h((req, res) => {
  const k = reschedule.KINDS[req.params.kind];
  if (!k) throw notFound('Kind');
  const row = db.get(`SELECT ${k.field} AS v FROM ${k.table} WHERE id = ?`, [Number(req.params.id)]);
  if (!row) throw notFound('Record');
  res.json({ kind: req.params.kind, field: k.field, current: row.v, moves: reschedule.historyOf(req.params.kind, req.params.id) });
}));

// ------------------------------------------------------------------ 📥 My work

// What the signed-in person is named on: open tasks they own (one of the names in Owner), active
// projects they lead, sponsor or are on the team of, and what's newly theirs since they last looked
// (from the activity log: a task given to them, a project they were made leader, sponsor or a team
// member of — by someone else).
const named = (owners, person) => splitOwners(owners).some((n) => n.toLowerCase() === String(person).toLowerCase());
router.get('/me/work', h((req, res) => {
  const a = req.account;
  if (!a) return res.json({ account: null });
  const person = a.person;
  const tasks = db.all(`SELECT t.id, t.title, t.status, t.priority, t.due_at, t.owner, t.project_id, p.name AS project_name FROM tasks t
      LEFT JOIN projects p ON p.id = t.project_id WHERE t.owner IS NOT NULL AND t.status <> 'done' AND (p.id IS NULL OR p.status IN ('active', 'on_hold'))`)
    .filter((t) => named(t.owner, person))
    .sort((x, y) => (x.due_at || '9999').localeCompare(y.due_at || '9999') || y.priority - x.priority);
  const team = new Map(db.all('SELECT project_id, role FROM project_team WHERE name = ? COLLATE NOCASE', [person]).map((r) => [r.project_id, r.role]));
  const projects = db.all("SELECT id, name, status, priority, due_at, leader, sponsor FROM projects WHERE status IN ('active', 'on_hold') ORDER BY due_at IS NULL, due_at")
    .map((p) => ({ ...p, roles: [named(p.leader, person) && 'Leader', named(p.sponsor, person) && 'Sponsor', team.has(p.id) && (team.get(p.id) || 'Team member')].filter(Boolean) }))
    .filter((p) => p.roles.length);
  // newly theirs
  const since = a.inbox_seen_at || a.created_at;
  const parse = (x) => { try { return x ? JSON.parse(x) : {}; } catch { return {}; } };
  const fresh = new Map();
  for (const r of db.all("SELECT * FROM audit_log WHERE table_name IN ('tasks', 'projects', 'project_team') AND changed_at > ? ORDER BY id", [since])) {
    if (r.changed_by && r.changed_by.toLowerCase() === person.toLowerCase()) continue;
    const o = parse(r.old_data); const n = parse(r.new_data);
    if (r.action === 'DELETE') continue;
    if (r.table_name === 'tasks' && named(n.owner, person) && !named(o.owner, person)) fresh.set(`task:${n.id}`, { kind: 'task', id: n.id, title: n.title, by: r.changed_by, at: r.changed_at });
    if (r.table_name === 'projects') {
      for (const [f, role] of [['leader', 'leader'], ['sponsor', 'sponsor']]) if (named(n[f], person) && !named(o[f], person)) fresh.set(`project:${n.id}`, { kind: 'project', id: n.id, title: n.name, role, by: r.changed_by, at: r.changed_at });
    }
    if (r.table_name === 'project_team' && String(n.name || '').toLowerCase() === person.toLowerCase() && String(o.name || '').toLowerCase() !== person.toLowerCase()) {
      const p = db.get('SELECT name FROM projects WHERE id = ?', [n.project_id]);
      if (p) fresh.set(`project:${n.project_id}`, { kind: 'project', id: n.project_id, title: p.name, role: n.role || 'team member', by: r.changed_by, at: r.changed_at });
    }
  }
  // only what's still open
  const openTasks = new Set(tasks.map((t) => t.id)); const openProjects = new Set(projects.map((p) => p.id));
  const news = [...fresh.values()].filter((x) => (x.kind === 'task' ? openTasks.has(x.id) : openProjects.has(x.id))).sort((x, y) => y.at.localeCompare(x.at));
  res.json({ account: { person, username: a.username }, tasks, projects, new: news, seen_at: since });
}));
router.post('/me/work/seen', h((req, res) => {
  if (!req.account) throw new HttpError(401, 'Sign in first');
  db.run('UPDATE accounts SET inbox_seen_at = ? WHERE id = ?', [nowIso(), req.account.id]);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ 🕘 a record's history

// Every change to one record, newest first: when, who, and each field's value before and after
// (from the audit log), so anything overwritten can be seen and put back.
const HISTORY_TABLES = { projects: 'projects', tasks: 'tasks', ideas: 'ideas', meetings: 'meetings', phases: 'project_phases', notes: 'notes', costs: 'project_costs' };
const HISTORY_SKIP = new Set(['id', 'created_at', 'updated_at', 'completed_at', 'dismissed_at', 'sort_order', 'project_code', 'ref']);
router.get('/history/:kind/:id', h((req, res) => {
  const table = HISTORY_TABLES[req.params.kind];
  if (!table) throw notFound('History');
  const rows = db.all('SELECT * FROM audit_log WHERE table_name = ? AND record_id = ? ORDER BY id DESC LIMIT 300', [table, Number(req.params.id)]);
  const parse = (x) => { try { return x ? JSON.parse(x) : {}; } catch { return {}; } };
  res.json(rows.map((r) => {
    const o = parse(r.old_data); const n = parse(r.new_data);
    const fields = [...new Set([...Object.keys(o), ...Object.keys(n)])].filter((f) => !HISTORY_SKIP.has(f) && JSON.stringify(o[f] ?? null) !== JSON.stringify(n[f] ?? null))
      .map((f) => ({ field: f, old: o[f] ?? null, new: n[f] ?? null }));
    return { id: r.id, at: r.changed_at, by: r.changed_by, action: r.action, fields };
  }).filter((r) => r.action !== 'UPDATE' || r.fields.length));
}));

// ------------------------------------------------------------------ open a file path

// Shows a file or folder from a note in Windows File Explorer. Files are only ever
// selected in their folder (/select), never opened or run.
router.post('/open-path', h((req, res) => {
  const p = String(req.body.path || '').trim();
  if (!p || p.includes('"') || !path.win32.isAbsolute(p)) throw new HttpError(400, 'Not a full file or folder path');
  if (process.platform !== 'win32') return res.json({ opened: false, reason: 'File Explorer is only available on Windows' });
  let stat;
  try { stat = fs.statSync(p); } catch { throw new HttpError(404, `Can't find ${p} (is the drive or network share available?)`); }
  if (stat.isDirectory()) execFile('explorer.exe', [p], () => {});
  else spawn('explorer.exe', [`/select,"${p}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
  res.json({ opened: true });
}));

// ------------------------------------------------------------------ Excel export

const XL = {
  projects: [
    { header: 'Project', width: 32 }, { header: 'Status', width: 11 }, { header: 'Priority', width: 9 },
    { header: 'Start', type: 'date', width: 11 }, { header: 'Due', type: 'date', width: 11 },
    { header: 'Baseline due', type: 'date', width: 12 }, { header: 'Tasks', type: 'number', width: 7 },
    { header: 'Done', type: 'number', width: 7 }, { header: 'Overdue', type: 'number', width: 8 },
    { header: 'Budget', type: 'money', width: 11 }, { header: 'Spent', type: 'money', width: 11 },
    { header: 'Created', type: 'datetime', width: 16 }, { header: 'Completed', type: 'datetime', width: 16 },
    { header: 'Description', type: 'wrap', width: 50 },
    { header: 'Project ID', width: 12 }, { header: 'Sponsor', width: 18 }, { header: 'Leader', width: 18 },
    { header: 'Policy deployment', width: 18 }, { header: 'Category', width: 16 }, { header: 'Gross margin effect', width: 18 },
    { header: 'Problem definition', type: 'wrap', width: 50 }, { header: 'Goals', type: 'wrap', width: 50 },
    { header: 'In scope', type: 'wrap', width: 40 }, { header: 'Out of scope', type: 'wrap', width: 40 },
    { header: 'Quantified benefits', type: 'wrap', width: 40 }, { header: 'Other benefits', type: 'wrap', width: 40 },
    { header: 'Charter complete', width: 10 }, { header: 'Currency', width: 9 },
  ],
  tasks: [
    { header: 'Project', width: 26 }, { header: 'Phase', width: 20 }, { header: 'Task', width: 40 }, { header: 'Subtask of', width: 26 },
    { header: 'Owner', width: 16 }, { header: 'Status', width: 11 }, { header: 'Priority', width: 9 }, { header: 'Start', type: 'date', width: 11 },
    { header: 'Due', type: 'date', width: 11 }, { header: 'Waiting on', width: 16 },
    { header: 'Waiting since', type: 'date', width: 12 }, { header: 'Repeats', width: 11 },
    { header: 'In baseline', width: 10 }, { header: 'Created', type: 'datetime', width: 16 },
    { header: 'Completed', type: 'datetime', width: 16 }, { header: 'Description', type: 'wrap', width: 50 },
  ],
  team: [
    { header: 'Project', width: 26 }, { header: 'Name', width: 22 }, { header: 'Role', width: 22 },
    { header: 'Department', width: 18 }, { header: 'Capacity', width: 16 }, { header: 'Contact', width: 28 },
    { header: 'Open tasks', type: 'number', width: 10 }, { header: 'Overdue', type: 'number', width: 8 },
  ],
  meetings: [
    { header: 'When', type: 'datetime', width: 16 }, { header: 'Project', width: 26 }, { header: 'Task', width: 26 },
    { header: 'Meeting', width: 30 }, { header: 'Location', width: 16 }, { header: 'Attendees', type: 'wrap', width: 30 },
    { header: 'Notes', type: 'wrap', width: 70 }, { header: 'Actions agreed', type: 'wrap', width: 60 },
  ],
  phases: [
    { header: 'Project', width: 26 }, { header: '#', type: 'number', width: 5 }, { header: 'Phase', width: 30 },
    { header: 'Status', width: 10 }, { header: 'Start', type: 'date', width: 11 }, { header: 'End', type: 'date', width: 11 },
    { header: 'Baseline end', type: 'date', width: 12 }, { header: 'Tasks', type: 'number', width: 7 },
    { header: 'Done', type: 'number', width: 7 }, { header: 'Overdue', type: 'number', width: 8 },
    { header: 'Completed', type: 'datetime', width: 16 }, { header: 'Description', type: 'wrap', width: 50 },
  ],
  ideas: [
    { header: 'Ref', width: 11 }, { header: 'Idea', width: 36 }, { header: 'Area', width: 14 },
    { header: 'Submitted by', width: 16 }, { header: 'Priority', width: 9 }, { header: 'Impact', type: 'number', width: 8 },
    { header: 'Effort', type: 'number', width: 8 }, { header: 'Value score', type: 'number', width: 11 },
    { header: 'Due', type: 'date', width: 11 }, { header: 'Cost', type: 'money', width: 11 },
    { header: 'Status', width: 14 }, { header: 'Project', width: 26 }, { header: 'Raised', type: 'datetime', width: 16 },
    { header: 'Updated', type: 'datetime', width: 16 }, { header: 'Description', type: 'wrap', width: 50 },
    { header: 'Proposed solution', type: 'wrap', width: 40 }, { header: 'Resolution', type: 'wrap', width: 40 }, { header: 'Benefit', type: 'wrap', width: 40 },
  ],
  notes: [
    { header: 'Date', type: 'datetime', width: 16 }, { header: 'Project / idea', width: 30 },
    { header: 'Task', width: 30 }, { header: 'Note', type: 'wrap', width: 80 },
  ],
  costs: [
    { header: 'Project', width: 30 }, { header: 'Date', type: 'date', width: 11 },
    { header: 'Description', width: 40 }, { header: 'Amount', type: 'money', width: 12 }, { header: 'Currency', width: 9 },
    { header: 'In the project\'s currency', type: 'money', width: 14 }, { header: 'Project currency', width: 9 },
  ],
};
const label = (map, v) => map[v] || v || '';

function exportSheets(scope, id) {
  const sheets = [];
  const projWhere = scope === 'project' ? 'WHERE p.id = ?' : '';
  const projParams = scope === 'project' ? [id] : [];
  if (scope !== 'ideas') {
    const projects = db.all(`SELECT p.*,
        (SELECT count(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
        (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'done') AS done_count,
        (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'done' AND t.due_at < ?) AS overdue_count,
        (SELECT coalesce(sum(${COST_IN_PROJECT}), 0) FROM project_costs c WHERE c.project_id = p.id) AS spent
      FROM projects p ${projWhere} ORDER BY p.status = 'archived', p.name COLLATE NOCASE`, [nowIso(), ...projParams]);
    if (scope === 'project' && !projects.length) throw notFound('Project');
    sheets.push({ name: 'Projects', columns: XL.projects, rows: projects.map((p) => [
      p.name, label(STATUS_LABEL, p.status), PRIORITY_LABEL[p.priority], p.start_date, p.due_at, p.baseline_due_at,
      p.task_count, p.done_count, p.overdue_count, p.budget, p.spent, p.created_at, p.completed_at, p.description,
      p.project_code, p.sponsor, p.leader, p.policy_deployment, p.category, p.gm_effect, p.problem, p.goals,
      p.in_scope, p.out_scope, p.benefits_quantified, p.benefits_other,
      `${charter.completeness(p, charterExtras(p.id)).pct}%`, p.currency || getSettings().currency]) });
    const tRows = db.all(`SELECT t.*, p.name AS project_name, par.title AS parent_title, ph.name AS phase_name FROM tasks t
      LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN tasks par ON par.id = t.parent_id
      LEFT JOIN project_phases ph ON ph.id = t.phase_id
      ${projWhere} ORDER BY p.name IS NULL, p.name COLLATE NOCASE, t.sort_order, t.id`, projParams);
    sheets.push({ name: 'Tasks', columns: XL.tasks, rows: tRows.map((t) => [
      t.project_name || '(standalone task)', t.phase_name, t.title, t.parent_title, t.owner, label(STATUS_LABEL, t.status), PRIORITY_LABEL[t.priority], t.start_date,
      t.due_at, t.waiting_on, t.waiting_since, label(REPEAT_LABEL, t.recurrence), t.is_baseline ? 'Yes' : 'No',
      t.created_at, t.completed_at, t.description]) });
    const phases = projects.flatMap((p) => projectPhases(p.id).map((ph, i) => [p.name, i + 1, ph.name, label(STATUS_LABEL, ph.status),
      ph.start_date, ph.due_at, ph.baseline_due_at, ph.task_count, ph.done_count, ph.overdue_count, ph.completed_at, ph.description]));
    if (phases.length) sheets.push({ name: 'Phases', columns: XL.phases, rows: phases });
    const now = nowIso();
    const deptOf = departmentOf();
    const team = projects.flatMap((p) => {
      const open = db.all("SELECT owner, due_at FROM tasks WHERE project_id = ? AND status <> 'done' AND owner IS NOT NULL", [p.id]);
      return db.all('SELECT * FROM project_team WHERE project_id = ? ORDER BY sort_order, id', [p.id]).map((m) => {
        const mine = open.filter((t) => ownsTask(t.owner, m.name));
        return [p.name, m.name, m.role, deptOf(m.name), m.capacity, m.contact, mine.length, mine.filter((t) => t.due_at && t.due_at < now).length];
      });
    });
    if (team.length) sheets.push({ name: 'Team', columns: XL.team, rows: team });
    const meetings = scope === 'project' ? meetingList('m.project_id = ?', [id], 'm.held_at')
      : meetingList('1', [], 'm.held_at');
    if (meetings.length) {
      sheets.push({ name: 'Meetings', columns: XL.meetings, rows: meetings.map((m) => [
        m.held_at, m.project_name || '(standalone task)', m.task_title, m.title, m.location, m.attendees, htmlToText(m.notes),
        tasks('WHERE t.meeting_id = ? ORDER BY t.created_at, t.id', [m.id]).map((a) => `${a.status === 'done' ? '✓' : '☐'} ${a.title}`
          + `${a.owner ? ` [${a.owner}]` : ''}${a.due_at ? ` — due ${new Date(a.due_at).toLocaleDateString('en-GB')}` : ''}`).join('\n'),
      ]) });
    }
  }
  if (scope !== 'project') {
    const ideas = db.all(`${IDEA_SELECT} ORDER BY i.id`);
    sheets.push({ name: 'Ideas', columns: XL.ideas, rows: ideas.map((i) => [
      i.ref, i.title, i.area_name, i.submitted_by, PRIORITY_LABEL[i.priority], i.impact, i.effort,
      i.impact && i.effort ? i.impact * (6 - i.effort) : null, i.due_at, i.cost, label(STATUS_LABEL, i.status),
      i.project_name, i.created_at, i.updated_at, i.description, i.proposed_solution, i.resolution, i.benefit]) });
  }
  const notes = [];
  if (scope !== 'ideas') {
    notes.push(...db.all(`SELECT n.created_at, coalesce(p.name, CASE WHEN n.task_id IS NULL THEN '(quick note, not assigned yet)' ELSE '(standalone task)' END) AS owner, t.title AS task, CASE WHEN n.title IS NOT NULL AND n.task_id IS NULL AND n.project_id IS NULL THEN n.title || char(10) || n.body ELSE n.body END AS body FROM notes n
      LEFT JOIN projects p ON p.id = n.project_id LEFT JOIN tasks t ON t.id = n.task_id ${projWhere}`, projParams));
  }
  if (scope !== 'project') {
    notes.push(...db.all(`SELECT n.created_at, i.ref || ' ' || i.title AS owner, NULL AS task, n.body
      FROM idea_notes n JOIN ideas i ON i.id = n.idea_id`));
  }
  notes.sort((a, b) => b.created_at.localeCompare(a.created_at));
  sheets.push({ name: 'Notes', columns: XL.notes, rows: notes.map((n) => [n.created_at, n.owner, n.task, n.body]) });
  if (scope !== 'ideas') {
    const costs = db.all(`SELECT c.*, p.name AS project_name, p.currency AS project_currency FROM project_costs c JOIN projects p ON p.id = c.project_id
      ${projWhere} ORDER BY p.name COLLATE NOCASE, c.spent_on`, projParams);
    sheets.push({ name: 'Costs', columns: XL.costs, rows: costs.map((c) => [c.project_name, c.spent_on, c.description, c.amount, c.currency || c.project_currency || getSettings().currency,
      c.currency ? c.amount_project : c.amount, c.project_currency || getSettings().currency]) });
  }
  return sheets;
}

router.get('/export.xlsx', h((req, res) => {
  const scope = ['project', 'ideas'].includes(req.query.scope) ? req.query.scope : 'all';
  const sheets = exportSheets(scope, req.query.id);
  let name = scope === 'ideas' ? 'Ideas' : 'All';
  if (scope === 'project') {
    const p = db.get('SELECT name FROM projects WHERE id = ?', [req.query.id]);
    name = p.name.replace(/[^\w -]+/g, '').trim().slice(0, 40) || 'Project';
  }
  const file = `SITHUB - ${name} - ${dateKey(new Date())}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"; filename*=UTF-8''${encodeURIComponent(file)}`);
  sheets.push(howList(scope === 'ideas' ? 'Ideas' : scope === 'project' ? 'Project' : 'Everything', ['A sheet per kind of record, as in SITHUB when exported: tasks, phases, team, meetings, ideas, notes and costs (those there are).', 'Each row is one record; dates are real dates, so they sort and filter.']));
  res.send(buildXlsx(sheets));
}));

// ------------------------------------------------------------------ status report

// Everything that happened between two dates (inclusive, local), per project.
router.get('/report', h((req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const today = dateKey(new Date());
  const to = day.test(req.query.to || '') ? req.query.to : today;
  const fromDefault = new Date(); fromDefault.setDate(fromDefault.getDate() - 6);
  const from = day.test(req.query.from || '') ? req.query.from : dateKey(fromDefault);
  if (from > to) throw new HttpError(400, 'The start of the period is after the end');
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const start = new Date(fy, fm - 1, fd).toISOString();
  const end = new Date(ty, tm - 1, td, 23, 59, 59, 999).toISOString();
  const now = nowIso();
  const soon = new Date(ty, tm - 1, td + 14, 23, 59, 59, 999).toISOString();

  const projectFilter = req.query.project_id ? 'AND p.id = ?' : '';
  const pp = req.query.project_id ? [req.query.project_id] : [];
  const projects = db.all(`SELECT p.*,
      (SELECT count(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
      (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'done') AS done_count,
      (SELECT coalesce(sum(${COST_IN_PROJECT}), 0) FROM project_costs c WHERE c.project_id = p.id) AS spent
    FROM projects p
    WHERE (p.status IN ('active', 'on_hold')
       OR EXISTS (SELECT 1 FROM audit_log a WHERE a.project_id = p.id AND a.changed_at BETWEEN ? AND ?)) ${projectFilter}
    ORDER BY p.status = 'completed', p.priority DESC, p.due_at IS NULL, p.due_at`, [start, end, ...pp]);

  const out = projects.map((p) => {
    const open = "t.project_id = ? AND t.status <> 'done'";
    const events = db.all(`SELECT * FROM audit_log WHERE project_id = ? AND changed_at BETWEEN ? AND ?
      AND table_name IN ('tasks', 'projects', 'project_phases') AND action = 'UPDATE' ORDER BY changed_at, id`, [p.id, start, end]).map(normAudit);
    // Net due-date change per task/project over the period.
    const moves = new Map();
    for (const e of events) {
      if (e.old_data?.due_at === e.new_data?.due_at) continue;
      const key = `${e.table_name}:${e.record_id}`;
      const what = { projects: 'Project due date', project_phases: `Phase "${e.new_data.name}" end date` }[e.table_name] || e.new_data.title;
      const m = moves.get(key) || { what, from: e.old_data.due_at };
      m.to = e.new_data.due_at;
      m.at = e.changed_at;
      moves.set(key, m);
    }
    const started = new Map();
    for (const e of events) {
      if (e.table_name === 'tasks' && e.new_data?.status === 'in_progress' && e.old_data?.status !== 'in_progress') {
        started.set(e.record_id, { title: e.new_data.title, at: e.changed_at });
      }
    }
    return {
      id: p.id, name: p.name, status: p.status, priority: p.priority, due_at: p.due_at,
      baseline_due_at: p.baseline_due_at, baseline_set_at: p.baseline_set_at,
      task_count: p.task_count, done_count: p.done_count, budget: p.budget, spent: p.spent, currency: p.currency || null,
      phases: projectPhases(p.id).map((ph) => ({ id: ph.id, name: ph.name, status: ph.status, due_at: ph.due_at,
        baseline_due_at: ph.baseline_due_at, completed_at: ph.completed_at, task_count: ph.task_count, done_count: ph.done_count })),
      completed: tasks('WHERE t.project_id = ? AND t.completed_at BETWEEN ? AND ? ORDER BY t.completed_at', [p.id, start, end]),
      added: tasks('WHERE t.project_id = ? AND t.created_at BETWEEN ? AND ? ORDER BY t.created_at', [p.id, start, end]),
      started: [...started.values()],
      due_changes: [...moves.values()].filter((m) => m.from !== m.to),
      notes: db.all(`SELECT n.*, t.title AS task_title FROM notes n LEFT JOIN tasks t ON t.id = n.task_id
        WHERE n.project_id = ? AND n.created_at BETWEEN ? AND ? ORDER BY n.created_at`, [p.id, start, end]),
      meetings: meetingList('m.project_id = ? AND m.held_at BETWEEN ? AND ?', [p.id, start, end], 'm.held_at')
        .map((m) => ({ id: m.id, title: m.title, held_at: m.held_at, task_title: m.task_title, action_count: m.action_count, actions_done: m.actions_done })),
      spent_in_period: db.get(`SELECT coalesce(sum(${COST_IN_PROJECT}), 0) AS n FROM project_costs c
        WHERE project_id = ? AND spent_on BETWEEN ? AND ?`, [p.id, from, to]).n,
      blocked: tasks(`WHERE ${open} AND t.status = 'blocked' ORDER BY t.due_at IS NULL, t.due_at`, [p.id]),
      overdue: tasks(`WHERE ${open} AND t.due_at < ? ORDER BY t.due_at`, [p.id, now]),
      waiting: tasks(`WHERE ${open} AND t.waiting_on IS NOT NULL ORDER BY t.waiting_since`, [p.id]),
      upcoming: tasks(`WHERE ${open} AND t.due_at >= ? AND t.due_at <= ? ORDER BY t.due_at`, [p.id, now, soon]),
    };
  });

  // Standalone tasks, reported alongside the projects.
  let standalone = null;
  if (!req.query.project_id) {
    const sw = "t.project_id IS NULL AND t.status <> 'done'";
    standalone = {
      completed: tasks('WHERE t.project_id IS NULL AND t.completed_at BETWEEN ? AND ? ORDER BY t.completed_at', [start, end]),
      added: tasks('WHERE t.project_id IS NULL AND t.created_at BETWEEN ? AND ? ORDER BY t.created_at', [start, end]),
      notes: db.all(`SELECT n.*, t.title AS task_title FROM notes n JOIN tasks t ON t.id = n.task_id
        WHERE n.project_id IS NULL AND n.created_at BETWEEN ? AND ? ORDER BY n.created_at`, [start, end]),
      blocked: tasks(`WHERE ${sw} AND t.status = 'blocked' ORDER BY t.due_at IS NULL, t.due_at`),
      overdue: tasks(`WHERE ${sw} AND t.due_at < ? ORDER BY t.due_at`, [now]),
      waiting: tasks(`WHERE ${sw} AND t.waiting_on IS NOT NULL ORDER BY t.waiting_since`),
      upcoming: tasks(`WHERE ${sw} AND t.due_at >= ? AND t.due_at <= ? ORDER BY t.due_at`, [now, soon]),
    };
  }
  const ideaEvents = req.query.project_id ? [] : db.all(`SELECT * FROM audit_log WHERE table_name = 'ideas'
    AND action = 'UPDATE' AND changed_at BETWEEN ? AND ? ORDER BY changed_at, id`, [start, end]).map(normAudit)
    .filter((e) => e.old_data?.status !== e.new_data?.status)
    .map((e) => ({ ref: e.new_data.ref, title: e.new_data.title, from: e.old_data.status, to: e.new_data.status, at: e.changed_at }));
  res.json({
    from, to, generated_at: now, currency: getSettings().currency,
    projects: out,
    standalone,
    ideas: req.query.project_id ? null : {
      raised: db.all(`${IDEA_SELECT} WHERE i.created_at BETWEEN ? AND ? ORDER BY i.id`, [start, end]),
      status_changes: ideaEvents,
    },
  });
}));

// ------------------------------------------------------------------ audit log

router.get('/audit', h((req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 5000);
  const rows = req.query.project_id
    ? db.all('SELECT * FROM audit_log WHERE project_id = ? ORDER BY changed_at DESC, id DESC LIMIT ?', [req.query.project_id, limit])
    : db.all('SELECT * FROM audit_log ORDER BY changed_at DESC, id DESC LIMIT ?', [limit]);
  res.json(rows.map(normAudit).map((r) => ({ ...r, summary: describeAudit(r) || `${r.action} ${r.table_name} #${r.record_id}` })));
}));

// ------------------------------------------------------------------ backups

router.get('/info', h((req, res) => res.json({
  data_dir: config.dataDir, db_file: config.dbFile, backup_dir: config.backup.dir, log_dir: config.logDir,
  backup: { interval_hours: config.backup.intervalHours, keep: config.backup.keep, keep_days: config.backup.keepDays,
    keep_all_hours: config.backup.keepDays > 0 ? (config.backup.keepAllHours || config.backup.keepDays * 24) : null, compress: config.backup.compress, disk: backup.freeSpace() },
})));
router.get('/backups', h((req, res) => res.json(backup.listBackups())));
router.post('/backups', h((req, res) => {
  try { res.status(201).json(backup.runBackup('manual (UI)')); } catch (err) { throw new HttpError(err.status || 500, err.message); }
}));
// a listed backup by its name, with or without .gz (one is compressed a moment after it's made, so a name
// handed out as .db is still found once it's .db.gz)
const backupNamed = (kind, file) => { const bare = String(file).replace(/\.gz$/, ''); return backup.listBackups().find((x) => x.kind === kind && x.file.replace(/\.gz$/, '') === bare); };
// a backup as a plain file (a compressed one unzipped on the way), e.g. to open the .db in DBeaver
router.get('/backups/:kind/:file/download', h((req, res) => {
  if (!accounts.hasRight(req, 'backups')) throw new HttpError(403, 'Downloading a backup needs the Backups right');
  const b = backupNamed(req.params.kind, req.params.file);
  if (!b) throw notFound('Backup');
  const name = b.file.replace(/\.gz$/, '');
  res.set('Content-Type', b.kind === 'db' ? 'application/vnd.sqlite3' : 'application/json');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  const src = fs.createReadStream(b.path);
  (b.compressed ? src.pipe(require('zlib').createGunzip()) : src).on('error', (err) => { log.warn(`Backup download ${b.file}: ${err.message}`); res.destroy(err); }).pipe(res);
}));

// Restore from an uploaded backup file (?check=1 only reads it and reports what's in it).
const loadBackup = (fn) => {
  try { return fn(); } catch (err) { if (err instanceof BadBackup) throw new HttpError(400, err.message); throw err; }
};
const restoreReply = (req, res, data, label) => {
  if (req.query.check === '1') return res.json({ created: data.created, counts: data.counts });
  res.json(restoreData(data, `restore from ${label}`));
};
// 📦 my work, from my own copy to the server: export (what this account sees — one person's own copy: everything) and
// import (under the signed-in account; ?check=1: what it would bring across). transfer.js
router.get('/transfer/export', h((req, res) => {
  const data = require('./transfer').exportWork(db, { account: req.account, attachDir: config.attachDir, filesDir: backup.FILES_DIR, listOwner: listOwner(req), person: whoIs(req) || '' });
  const who = (data.person || 'my work').replace(/[\\/:*?"<>|]/g, ' ').trim();
  log.info(`📦 Work exported${req.account ? ` by ${req.account.person}` : ''}: ${data.tables.projects.length} projects, ${data.tables.tasks.length} tasks, ${Object.keys(data.files).length} files`);
  sendFile(res, Buffer.from(JSON.stringify(data)), 'application/json', `SITHUB work - ${who} - ${new Date().toISOString().slice(0, 10)}.json`);
}));
router.post('/transfer/import', express.raw({ type: () => true, limit: '600mb' }), h((req, res) => {
  if (accounts.enabled() && !req.account) throw new HttpError(401, 'Sign in first: the work is brought in as yours');
  let data; try { data = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '{}'); } catch { throw new HttpError(400, 'Not a SITHUB "my work" export (it isn\'t readable)'); }
  const check = req.query.check === '1';
  let out; try { out = db.asSystem(() => require('./transfer').importWork(db, data, { account: req.account, attachDir: config.attachDir, check, listOwner: listOwner(req), person: whoIs(req) || '' })); }
  catch (err) { throw err.status ? new HttpError(err.status, err.message) : err; }
  if (!check) log.info(`📦 Work imported${req.account ? ` for ${req.account.person}` : ''} from ${out.person || 'a copy'} (${out.source}): ${Object.values(out.counts).map((c) => `${c.new} ${c.label}`).filter((x) => !x.startsWith('0 ')).join(', ') || 'nothing new'}`);
  res.json(out);
}));
router.post('/backups/restore', express.raw({ type: '*/*', limit: '500mb' }), h((req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No file received');
  const name = path.basename(fileNameHeader(req, 'upload'));
  restoreReply(req, res, loadBackup(() => readBackup(req.body, name)), name);
}));
// Restore one of the backups listed on the Backups page.
router.post('/backups/:kind/:file/restore', h((req, res) => {
  const b = backupNamed(req.params.kind, req.params.file);
  if (!b) throw notFound('Backup');
  restoreReply(req, res, loadBackup(() => readBackup(b.path)), b.file);
}));

// ------------------------------------------------------------------ library (Obsidian vault)

const md = require('./markdown');
const LIB_DIR = path.join(config.dataDir, 'library');

let libFilesCache = null; // relative paths of the attachments in LIB_DIR
function libraryFiles() {
  if (libFilesCache) return libFilesCache;
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else out.push(r);
    }
  };
  walk(LIB_DIR, '');
  libFilesCache = out;
  return out;
}

const folderOf = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const joinRel = (from, t) => path.posix.normalize(path.posix.join(folderOf(from), t));

// Finds notes and attachments the way Obsidian does: by name anywhere in the vault
// (nearest folder first), by path from the vault root, or relative to the note.
// 🧩 Who a Library note is for. In its properties: modules: [Prod Management] (module names or keys) and/or
// rights: [setup]; none: everyone. Inside a note, lines between "%% for: Prod Management, right:setup %%" and
// "%% end %%" show only to those (Obsidian hides %% lines, so the note reads as one there). With accounts
// off everyone sees everything.
const LIB_MOD = (() => { const m = new Map(); for (const x of accounts.MODULES) { m.set(x.key, x.key); m.set(x.label.toLowerCase(), x.key); for (const a of x.areas) m.set(a, x.key); }
  Object.entries({ projects: 'management', kpi: 'production', reporting: 'production', production: 'production', planning: 'production', capacity: 'production', ideas: 'ci', otd: 'despatch', ehs: 'quality' }).forEach(([k, v]) => m.set(k, v)); return m; })();
const LIB_RIGHT = new Set(accounts.RIGHTS.map((r) => r.key));
const libList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
function libAudience(body) {
  if (!String(body).startsWith('---')) return { modules: [], rights: [] };
  const { props } = md.parseFrontmatter(String(body).replace(/\r\n?/g, '\n'));
  const get = (k) => props[Object.keys(props).find((x) => x.toLowerCase() === k)];
  return { modules: libList(get('modules') ?? get('module')).map((x) => LIB_MOD.get(x) || x), rights: libList(get('rights') ?? get('right')).filter((r) => LIB_RIGHT.has(r)) };
}
// what this person may see: null = everything (accounts off)
const libViewer = (req) => (accounts.enabled() && req ? { mods: new Set(accounts.modulesOf(req.account)), rights: new Set(accounts.rightsOf(req.account)) } : null);
const libCanSee = (aud, v) => !v || ((!aud.modules.length || aud.modules.some((m) => v.mods.has(m))) && (!aud.rights.length || aud.rights.some((r) => v.rights.has(r))));
// a note's text with the "%% for: … %%" parts this person may not see taken out
function libForViewer(body, v) {
  const out = []; let hide = false; let fence = null;
  for (const line of String(body).split('\n')) {
    const f = line.match(/^\s*(```|~~~)/); // inside a code block the lines are shown as they are
    if (f) fence = fence ? (fence === f[1] ? null : fence) : f[1];
    if (fence || f) { if (!hide) out.push(line); continue; }
    const open = line.match(/^\s*%%\s*for:\s*(.+?)\s*%%\s*$/i);
    if (open) { const toks = libList(open[1]); hide = !!v && !toks.some((t) => (t.startsWith('right:') ? v.rights.has(t.slice(6).trim()) : v.mods.has(LIB_MOD.get(t) || t))); continue; }
    if (/^\s*%%\s*end\s*%%\s*$/i.test(line)) { hide = false; continue; }
    if (!hide) out.push(line);
  }
  return out.join('\n');
}
// the ids of the notes this person may see (null: all)
const libVisibleIds = (v) => (v ? new Set(db.all('SELECT id, body FROM library_docs').filter((d) => libCanSee(libAudience(d.body), v)).map((d) => d.id)) : null);

function libraryResolver(visible = null) {
  const docs = db.all('SELECT id, path, title, aliases FROM library_docs ORDER BY length(path), path').filter((d) => !visible || visible.has(d.id));
  const names = libNames();
  const byKey = new Map();
  const add = (k, d) => { const key = k.toLowerCase(); if (!byKey.has(key)) byKey.set(key, []); byKey.get(key).push(d); };
  for (const d of docs) {
    add(d.path.replace(/\.md$/i, ''), d);
    add(d.title, d);
    if (names.docs[d.path]) add(names.docs[d.path], d); // [[New title]] works too
    for (const a of String(d.aliases || '').split('\n').filter(Boolean)) add(a, d);
  }
  const resolveDoc = (target, from = '') => {
    const t = String(target || '').replace(/\\/g, '/').replace(/\.md$/i, '').replace(/^\.?\//, '').trim();
    if (!t) return null;
    const key = t.toLowerCase();
    let list = !t.startsWith('../') && byKey.get(key);
    if (!list && from) list = byKey.get(joinRel(from, t).toLowerCase());
    if (!list && key.includes('/')) list = docs.filter((d) => d.path.toLowerCase().replace(/\.md$/, '').endsWith(`/${key}`));
    if (!list || !list.length) return null;
    return list.find((d) => folderOf(d.path) === folderOf(from)) || list[0];
  };
  const files = libraryFiles();
  const byPath = new Map(files.map((f) => [f.toLowerCase(), f]));
  const byName = new Map();
  for (const f of files) { const n = f.split('/').pop().toLowerCase(); if (!byName.has(n)) byName.set(n, f); }
  const resolveFile = (target, from = '') => {
    const t = String(target || '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    if (!t) return null;
    const rel = byPath.get(t.toLowerCase()) || byPath.get(joinRel(from, t).toLowerCase()) || byName.get(t.split('/').pop().toLowerCase());
    return rel ? { url: `api/library/file?p=${encodeURIComponent(rel)}`, name: rel.split('/').pop(), path: rel } : null;
  };
  const bodies = new Map();
  const loadDoc = (id) => {
    if (!bodies.has(id)) bodies.set(id, db.get('SELECT body FROM library_docs WHERE id = ?', [id])?.body || '');
    return bodies.get(id);
  };
  return { docs, resolveDoc, resolveFile, loadDoc };
}

// Ids of the notes a piece of text links to ([[wikilinks]], ![[embeds]], [x](Note.md)).
const LINKS_IN_TEXT = /!?\[\[([^\]\n]+?)\]\]|\]\(\s*<?([^)>\n]+?\.md(?:#[^)>\n]*)?)>?\s*\)/g;
function linkedDocIds(text, r, from = '') {
  const ids = new Set();
  for (const m of String(text || '').matchAll(LINKS_IN_TEXT)) {
    let t = m[1] ? m[1].replace(/\\\|/g, '|').split('|')[0] : m[2];
    try { if (!m[1]) t = decodeURIComponent(t); } catch { /* keep */ }
    const d = r.resolveDoc(t.split('#')[0], from);
    if (d) ids.add(d.id);
  }
  return ids;
}

function librarySearch(term, limit = 50, viewer = null) {
  const q = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const low = term.toLowerCase();
  const names = libNames();
  // notes renamed in the app (or in a renamed folder) are found by their new names too
  const renamedIds = new Set(db.all('SELECT id, path, folder FROM library_docs').filter((d) => String(names.docs[d.path] || '').toLowerCase().includes(low)
    || libFolderLabel(d.folder, names).toLowerCase().includes(low)).map((d) => d.id));
  return db.all(`SELECT id, path, title, folder, tags, body FROM library_docs
      WHERE title LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
      ${renamedIds.size ? `OR id IN (${[...renamedIds].join(',')})` : ''}
      ORDER BY (title LIKE ? ESCAPE '\\') DESC, title COLLATE NOCASE`, [q, q, q, q, q])
    .filter((d) => libCanSee(libAudience(d.body), viewer)).map((d) => ({ ...d, body: libForViewer(d.body, viewer) }))
    .map((d) => ({ ...d, title: libTitle(d, names), folder_label: libFolderLabel(d.folder, names), renamed_hit: renamedIds.has(d.id) }))
    .map((d) => {
      const text = md.toPlainText(d.body);
      const at = text.toLowerCase().indexOf(low);
      const inName = d.renamed_hit || [d.title, d.path, d.tags].some((v) => String(v || '').toLowerCase().includes(low));
      if (at < 0 && !inName) return null;
      const snippet = at < 0 ? text.slice(0, 160) : `${at > 60 ? '…' : ''}${text.slice(Math.max(0, at - 60), at + 120)}${at + 120 < text.length ? '…' : ''}`;
      return { id: d.id, path: d.path, title: d.title, folder: d.folder, folder_label: d.folder_label, tags: d.tags, snippet };
    }).filter(Boolean).slice(0, limit);
}

// Notes and folders removed from the library stay out of later imports (until included again).
// Column widths set by dragging in a note's tables: { path: { tableNo: { cols, widths } } }.
// Kept by path, so they survive re-importing the vault; ignored if the table's columns change.
const libWidths = () => parseJson(getSetting('library_widths')) || {};
const setLibWidths = (all) => setSetting('library_widths', JSON.stringify(all));

// ✎ Names given in the app to notes and folders: { docs: { "Folder/Note.md": "New title" }, folders: { "Folder/Sub": "New name" } }.
// Kept by path, so they survive re-importing the vault; the vault itself is never changed.
const libNames = () => { const n = parseJson(getSetting('library_names')) || {}; return { docs: n.docs || {}, folders: n.folders || {} }; };
const setLibNames = (n) => setSetting('library_names', JSON.stringify(n));
const libTitle = (d, names = libNames()) => names.docs[d.path] || d.title;
// a folder path shown with its renamed parts: "Ops/QA" -> "Operations › QA"
const libFolderLabel = (folder, names = libNames()) => (folder ? folder.split('/').map((part, i, all) => names.folders[all.slice(0, i + 1).join('/')] || part).join(' › ') : '');

const libExcluded = () => parseJson(getSetting('library_excluded')) || [];
const setLibExcluded = (list) => setSetting('library_excluded', JSON.stringify([...new Set(list)].sort()));
// Entries are a note path ("Folder/Note.md") or a folder ("Folder/").
const isLibExcluded = (p, list = libExcluded()) => list.some((x) => (x.endsWith('/') ? `${p}`.toLowerCase().startsWith(x.toLowerCase()) : p.toLowerCase() === x.toLowerCase()));

router.get('/library', h((req, res) => {
  res.json({
    docs: (() => { const n = libNames(); const v = libViewer(req); return db.all('SELECT id, path, title, folder, tags, updated_at, body FROM library_docs ORDER BY path COLLATE NOCASE')
      .map((d) => ({ ...d, audience: libAudience(d.body) })).filter((d) => libCanSee(d.audience, v))
      .map(({ body, ...d }) => ({ ...d, title: libTitle(d, n), vault_title: d.title, renamed: !!n.docs[d.path] })); })(),
    folder_names: libNames().folders,
    files: libraryFiles().length,
    imported_at: getSetting('library_imported_at'),
    source: getSetting('library_source'),
    excluded: libExcluded(),
  });
}));

// Remove one note (it stays in the vault; later imports leave it out).
router.delete('/library/docs/:id', h((req, res) => {
  const doc = db.get('SELECT id, path FROM library_docs WHERE id = ?', [req.params.id]);
  if (!doc) throw notFound('Note');
  db.tx(() => {
    db.run('DELETE FROM library_docs WHERE id = ?', [doc.id]);
    setLibExcluded([...libExcluded(), doc.path]);
    const widths = libWidths();
    if (widths[doc.path]) { delete widths[doc.path]; setLibWidths(widths); }
  });
  log.info('Library note removed', doc.path);
  res.status(204).end();
}));

// Remove a folder: its notes, sub-folders and the attachments stored in it.
router.delete('/library/folder', h((req, res) => {
  const folder = cleanLibraryPath(req.query.path);
  if (!folder) throw new HttpError(400, 'Which folder?');
  const removed = db.tx(() => {
    const n = db.run("DELETE FROM library_docs WHERE folder = ? COLLATE NOCASE OR folder LIKE ? ESCAPE '\\'",
      [folder, `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`]).changes;
    setLibExcluded([...libExcluded().filter((x) => !x.toLowerCase().startsWith(`${folder.toLowerCase()}/`)), `${folder}/`]);
    return n;
  });
  fs.rmSync(path.join(LIB_DIR, ...folder.split('/')), { recursive: true, force: true });
  libFilesCache = null;
  log.info('Library folder removed', { folder, notes: removed });
  res.json({ removed });
}));

// ✎ Rename a note or a folder in the app ({ kind: 'doc' | 'folder', path, name }); a blank name goes back to the vault's.
router.put('/library/name', h((req, res) => {
  const kind = req.body.kind === 'folder' ? 'folder' : 'doc';
  const p = kind === 'folder' ? cleanLibraryPath(req.body.path) : String(req.body.path || '');
  const name = String(req.body.name ?? '').replace(/[\r\n/\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!p) throw new HttpError(400, 'Which note or folder?');
  const exists = kind === 'doc' ? db.get('SELECT title FROM library_docs WHERE path = ?', [p])
    : db.get("SELECT 1 AS x FROM library_docs WHERE folder = ? COLLATE NOCASE OR folder LIKE ? ESCAPE '\\'", [p, `${p.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`]);
  if (!exists) throw notFound(kind === 'doc' ? 'Note' : 'Folder');
  const n = libNames(); const map = kind === 'doc' ? n.docs : n.folders;
  const original = kind === 'doc' ? exists.title : p.split('/').pop();
  if (!name || name === original) delete map[p]; else map[p] = name;
  setLibNames(n);
  log.info(`Library ${kind === 'doc' ? 'note' : 'folder'} renamed`, { path: p, name: map[p] || `(back to ${original})` });
  res.json({ kind, path: p, name: map[p] || original, renamed: !!map[p] });
}));

// Let a removed note or folder come back with the next import.
router.post('/library/excluded/remove', h((req, res) => {
  setLibExcluded(libExcluded().filter((x) => x !== req.body.path));
  res.json({ excluded: libExcluded() });
}));

router.get('/library/search', h((req, res) => res.json(librarySearch(String(req.query.q || '').trim(), 50, libViewer(req)))));

// [[Name#Heading]] from a task or project description -> the note it means.
router.get('/library/resolve', h((req, res) => {
  const [target, heading = ''] = String(req.query.t || '').split('#');
  const doc = libraryResolver(libVisibleIds(libViewer(req))).resolveDoc(target.split('|')[0]);
  if (!doc) throw notFound(`“${target}” in the library`);
  res.json({ id: doc.id, title: libTitle(doc), slug: heading ? md.slugify(heading) : null });
}));

router.get('/library/docs/:id', h((req, res) => {
  const doc = db.get('SELECT * FROM library_docs WHERE id = ?', [req.params.id]);
  if (!doc) throw notFound('Note');
  const viewer = libViewer(req); const visible = libVisibleIds(viewer);
  if (visible && !visible.has(doc.id)) throw notFound('Note'); // not for this person's modules or rights
  const r = libraryResolver(visible);
  const out = md.renderMarkdown(libForViewer(doc.body, viewer), { ...r, path: doc.path, seen: new Set([doc.id]) });
  const backlinks = db.all('SELECT id, path, title, folder, body FROM library_docs WHERE id <> ? ORDER BY title COLLATE NOCASE', [doc.id])
    .filter((d) => (!visible || visible.has(d.id)) && linkedDocIds(d.body, r, d.path).has(doc.id)).map(({ id, title, folder }) => ({ id, title, folder }));
  const linkedTasks = db.all(`SELECT t.id, t.title, t.status, t.project_id, t.description, p.name AS project_name FROM tasks t
      LEFT JOIN projects p ON p.id = t.project_id WHERE t.description LIKE '%[[%' ORDER BY t.status = 'done', t.id DESC`)
    .filter((t) => linkedDocIds(t.description, r).has(doc.id)).map(({ description, ...t }) => t);
  const linkedProjects = db.all("SELECT id, name, description FROM projects WHERE description LIKE '%[[%'")
    .filter((p) => linkedDocIds(p.description, r).has(doc.id)).map(({ id, name }) => ({ id, name }));
  const names = libNames();
  res.json({ ...doc, title: libTitle(doc, names), vault_title: doc.title, renamed: !!names.docs[doc.path], folder_label: libFolderLabel(doc.folder, names),
    html: out.html, headings: out.headings, props: out.props, backlinks: backlinks.map((b) => ({ ...b, title: names.docs[db.get('SELECT path FROM library_docs WHERE id = ?', [b.id])?.path] || b.title })), col_widths: libWidths()[doc.path] || {},
    linked_tasks: linkedTasks, linked_projects: linkedProjects,
    audience: (() => { const a = libAudience(doc.body); return [...a.modules.map((k) => accounts.MODULES.find((m) => m.key === k)?.label || k), ...a.rights.map((k) => accounts.RIGHTS.find((x) => x.key === k)?.label || k)]; })() });
}));

// Save (widths: [px, …]) or reset (widths: null) the column widths of one table in a note.
router.patch('/library/docs/:id/widths', h((req, res) => {
  const doc = db.get('SELECT path FROM library_docs WHERE id = ?', [req.params.id]);
  if (!doc) throw notFound('Note');
  const table = Number(req.body.table);
  if (!Number.isInteger(table) || table < 0 || table > 500) throw new HttpError(400, 'Which table?');
  const all = libWidths();
  const mine = all[doc.path] || {};
  if (req.body.widths == null) delete mine[table];
  else {
    const widths = Array.isArray(req.body.widths) ? req.body.widths.map((w) => Math.round(Number(w))) : [];
    if (!widths.length || widths.length > 100 || widths.some((w) => !Number.isFinite(w) || w < 20 || w > 4000)) throw new HttpError(400, 'Column widths must be 20–4000 px');
    mine[table] = { cols: widths.length, widths };
  }
  if (Object.keys(mine).length) all[doc.path] = mine; else delete all[doc.path];
  setLibWidths(all);
  res.json(mine);
}));

// Attachments (images, PDFs…) of the imported vault.
router.get('/library/file', h((req, res) => {
  const rel = cleanLibraryPath(req.query.p);
  const full = rel && path.join(LIB_DIR, ...rel.split('/'));
  if (!full || !full.startsWith(LIB_DIR + path.sep) || !fs.existsSync(full) || !md.ATTACHMENT_EXT.includes(md.extOf(rel))) throw notFound('File');
  if (md.extOf(rel) === 'svg') res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.set('Cache-Control', 'no-cache');
  res.sendFile(full);
}));

// A vault-relative path, or null if it's unsafe or hidden (.obsidian, .trash, ../…).
function cleanLibraryPath(p) {
  const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.some((x) => x === '..' || x.startsWith('.') || /[<>:"|?*\u0000-\u001f]/.test(x))) return null;
  return parts.join('/');
}

// Import: begin -> send files in batches -> finish (the library is only replaced at the
// end, so a cancelled or failed import leaves the current one as it was).
const libImports = new Map();
router.post('/library/import', h((req, res) => {
  for (const [id, imp] of libImports) { // forget abandoned imports
    if (Date.now() - imp.touched > 2 * 3600 * 1000) { fs.rmSync(imp.dir, { recursive: true, force: true }); libImports.delete(id); }
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const dir = path.join(config.dataDir, `library-import-${id}`);
  fs.mkdirSync(dir, { recursive: true });
  libImports.set(id, { dir, docs: new Map(), files: 0, skipped: 0, left_out: 0, excluded: libExcluded(), touched: Date.now(),
    source: String(req.body.source || '').slice(0, 200) || null });
  res.status(201).json({ id });
}));

router.post('/library/import/:id/files', h((req, res) => {
  const imp = libImports.get(req.params.id);
  if (!imp) throw notFound('Import');
  imp.touched = Date.now();
  for (const f of Array.isArray(req.body.files) ? req.body.files : []) {
    const rel = cleanLibraryPath(f.path);
    const ext = rel && md.extOf(rel);
    if (rel && imp.excluded.length && isLibExcluded(rel, imp.excluded)) { imp.left_out++; continue; }
    if (rel && ext === 'md' && typeof f.text === 'string') { imp.docs.set(rel, f.text.replace(/\r\n?/g, '\n')); continue; }
    if (!rel || !md.ATTACHMENT_EXT.includes(ext) || typeof f.base64 !== 'string') { imp.skipped++; continue; }
    const full = path.join(imp.dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(f.base64, 'base64'));
    imp.files++;
  }
  res.json({ notes: imp.docs.size, files: imp.files, skipped: imp.skipped });
}));

router.post('/library/import/:id/finish', h((req, res) => {
  const imp = libImports.get(req.params.id);
  if (!imp) throw notFound('Import');
  if (!imp.docs.size && !imp.left_out) throw new HttpError(400, 'No notes (.md files) were found in that folder');
  const now = nowIso();
  const result = db.tx(() => {
    const existing = new Map(db.all('SELECT id, path, body FROM library_docs').map((d) => [d.path, d]));
    const counts = { notes: imp.docs.size, added: 0, updated: 0, unchanged: 0, removed: 0, files: imp.files, skipped: imp.skipped, left_out: imp.left_out };
    for (const [p, body] of imp.docs) {
      const meta = md.docMeta(body);
      const row = { title: p.split('/').pop().replace(/\.md$/i, ''), folder: folderOf(p), tags: meta.tags.join(', ') || null,
        aliases: meta.aliases.join('\n') || null };
      const ex = existing.get(p);
      if (!ex) {
        db.run(`INSERT INTO library_docs (path, title, folder, body, tags, aliases, imported_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [p, row.title, row.folder, body, row.tags, row.aliases, now, now, now]);
        counts.added++;
      } else {
        const changed = ex.body !== body;
        db.run(`UPDATE library_docs SET title = ?, folder = ?, body = ?, tags = ?, aliases = ?, imported_at = ?
          ${changed ? ', updated_at = ?' : ''} WHERE id = ?`,
        [row.title, row.folder, body, row.tags, row.aliases, now, ...(changed ? [now] : []), ex.id]);
        counts[changed ? 'updated' : 'unchanged']++;
        existing.delete(p);
      }
    }
    for (const ex of existing.values()) db.run('DELETE FROM library_docs WHERE id = ?', [ex.id]);
    counts.removed = existing.size;
    setSetting('library_imported_at', now);
    if (imp.source) setSetting('library_source', imp.source);
    return counts;
  });
  // Swap in the new attachments folder.
  const old = `${LIB_DIR}.old-${req.params.id}`;
  if (fs.existsSync(LIB_DIR)) fs.renameSync(LIB_DIR, old);
  fs.renameSync(imp.dir, LIB_DIR);
  fs.rmSync(old, { recursive: true, force: true });
  libFilesCache = null;
  libImports.delete(req.params.id);
  log.info('Library imported from the Obsidian vault', { source: imp.source, ...result });
  res.json(result);
}));

router.delete('/library', h((req, res) => {
  db.run('DELETE FROM library_docs');
  fs.rmSync(LIB_DIR, { recursive: true, force: true });
  libFilesCache = null;
  db.run("DELETE FROM settings WHERE key IN ('library_imported_at', 'library_source', 'library_excluded', 'library_widths')");
  log.info('Library removed');
  res.status(204).end();
}));

// ------------------------------------------------------------------ search

router.get('/search', h((req, res) => {
  const term = String(req.query.q || '').trim();
  if (!term) return res.json({ projects: [], tasks: [], notes: [], notebook: [], ideas: [], meetings: [], library: [], production: [], contacts: [], reporting: [], maint_tickets: [], maint_parts: [] });
  const q = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const like = (col) => `${col} LIKE ? ESCAPE '\\'`;
  res.json({
    projects: !accounts.canUse(req, 'projects') ? [] : db.all(`SELECT id, name, status FROM projects WHERE ${like('name')} OR ${like('description')} LIMIT 20`, [q, q]),
    tasks: tasks(`WHERE ${like('t.title')} OR ${like('t.description')} LIMIT 30`, [q, q]),
    // 📓 your Notebook (only your own notes: db.js's views): the title, category and the words around the match
    notebook: db.all(`SELECT id, title, category, priority, pinned, updated_at, body FROM notebook WHERE ${like('title')} OR ${like('body')} OR ${like('category')} ORDER BY pinned DESC, updated_at DESC LIMIT 30`, [q, q, q])
      .map(({ body, ...n }) => { const t = String(body || '').replace(/\s+/g, ' '); const i = t.toLowerCase().indexOf(term.toLowerCase());
        return { ...n, pinned: !!n.pinned, snippet: i < 0 ? t.slice(0, 160) : `${i > 60 ? '…' : ''}${t.slice(Math.max(0, i - 60), i + term.length + 100)}${i + term.length + 100 < t.length ? '…' : ''}` }; }),
    notes: db.all(`SELECT n.*, p.name AS project_name, t.title AS task_title FROM notes n
      LEFT JOIN projects p ON p.id = n.project_id LEFT JOIN tasks t ON t.id = n.task_id
      WHERE ${like('n.body')} OR ${like('n.title')} ORDER BY n.created_at DESC LIMIT 30`, [q, q]),
    ideas: !accounts.canUse(req, 'ideas') ? [] : db.all(`${IDEA_SELECT} WHERE ${like('i.title')} OR ${like('i.description')} OR ${like('i.ref')}
      OR i.id IN (SELECT idea_id FROM idea_notes WHERE ${like('body')}) ORDER BY i.id DESC LIMIT 30`, [q, q, q, q]),
    library: librarySearch(term, 20, libViewer(req)),
    // 🏭 Production: work orders and cards (the open exports, the plan history, the runs, the card database)
    production: !accounts.canUse(req, 'planning') || term.length < 2 ? [] : (() => { try { return planFind.suggest(term.slice(0, 60), findCtx()); } catch { return []; } })(),
    // Maintenance: machine tickets (by reference, machine, area, people and what was found or done) and spare parts
    // (by name, number, where they're kept, category, machine group, supplier and their part number), open first
    maint_tickets: !accounts.canUse(req, 'maint') ? [] : db.all(`SELECT id, ref, description, machine, area, owner, status, reported_date FROM maint_issues
      WHERE ${['ref', 'description', 'machine', 'area', 'owner', 'reported_by', 'impact', 'immediate_action', 'root_cause', 'corrective', 'prevention', 'next_action', 'progress_notes'].map(like).join(' OR ')}
      ORDER BY status = 'closed', id DESC LIMIT 20`, Array(13).fill(q)),
    maint_parts: !accounts.canUse(req, 'maint') ? [] : db.all(`SELECT id, urn, name, category, machine_group, source, location, quantity, min_qty FROM maint_parts
      WHERE ${['name', 'urn', 'location', 'category', 'machine_group', 'source', 'supplier_ref', 'notes', 'part_code'].map(like).join(' OR ')}
      ORDER BY name COLLATE NOCASE LIMIT 20`, Array(9).fill(q)),
    // 📇 Contacts: the people and departments in the lists
    contacts: !accounts.canUse(req, 'contacts') ? [] : db.all(`SELECT i.name, i.detail, i.department, l.name AS list FROM name_list_items i JOIN name_lists l ON l.id = i.list_id
      WHERE ${like('i.name')} OR ${like('i.department')} OR ${like('i.detail')} ORDER BY i.name LIMIT 20`, [q, q, q]),
    // 📊 Reporting: what was typed on the Weekly SC Report (its boxes and the week's notes)
    reporting: !accounts.canUse(req, 'kpi') ? [] : [
      ...db.all(`SELECT week, ref, text, (SELECT max(s.id) FROM kpi_snapshots s WHERE s.week = e.week) AS snap FROM kpi_edits e WHERE ${like('text')} ORDER BY week DESC LIMIT 20`, [q]),
      ...db.all(`SELECT week, NULL AS ref, text, (SELECT max(s.id) FROM kpi_snapshots s WHERE s.week = n.week) AS snap FROM kpi_notes n WHERE ${like('text')} ORDER BY week DESC LIMIT 10`, [q])],
    // Notes are HTML, so match on their text (a search for "b" shouldn't hit every <b>).
    meetings: meetingList(`${like('m.title')} OR ${like('m.attendees')} OR ${like('m.location')} OR m.notes IS NOT NULL`, [q, q, q], 'm.held_at DESC')
      .filter((m) => [m.title, m.attendees, m.location, htmlToText(m.notes)].some((v) => String(v || '').toLowerCase().includes(term.toLowerCase())))
      .slice(0, 30).map((m) => ({ ...m, notes_text: htmlToText(m.notes) })),
  });
}));

// ------------------------------------------------------------------ helpers

const STATUS_LABEL = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done',
  active: 'Active', on_hold: 'On hold', completed: 'Completed', archived: 'Archived',
  open: 'Open', new: 'New', reviewing: 'Under review', approved: 'Approved', rejected: 'Rejected',
  implemented: 'Implemented', escalated: 'Escalated to project' };
const PRIORITY_LABEL = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Critical' };
const FIELD_LABEL = { title: 'title', name: 'name', description: 'description', status: 'status', currency: 'currency', next_action: 'next action', colour: 'colour', category: 'category', planned_date: 'planned date', justification: 'justification', approved_on: 'approved on', approved_by: 'approved by', po_number: 'PO number', supplier: 'supplier',
  priority: 'priority', due_at: 'due date', start_date: 'start date', parent_id: 'parent task',
  remind_at: 'reminder time', message: 'message', body: 'text',
  submitted_by: 'submitted by', area_id: 'area', cost: 'cost', value: 'value', active: 'active',
  waiting_on: 'waiting on', proposed_solution: 'proposed solution', resolution: 'resolution', benefit: 'benefit', created_at: 'submission date', recurrence: 'repeats', budget: 'budget', impact: 'impact', effort: 'effort',
  amount: 'amount', amount_project: 'amount in the project\'s currency', spent_on: 'date', project_code: 'project ID', sponsor: 'sponsor', leader: 'project leader',
  policy_deployment: 'policy deployment', category: 'category', gm_effect: 'gross margin effect',
  problem: 'problem definition', goals: 'goals', in_scope: 'in scope', out_scope: 'out of scope',
  benefits_quantified: 'quantified benefits', benefits_other: 'other benefits', role: 'role', capacity: 'capacity',
  contact: 'contact', held_at: 'date/time', location: 'location', attendees: 'attendees', notes: 'notes',
  unit: 'unit', baseline: 'baseline', target: 'target', current: 'current value', owner: 'owner', phase_id: 'phase' };
const LONG_TEXT = ['notes', 'description', 'body', 'problem', 'goals', 'in_scope', 'out_scope', 'benefits_quantified', 'benefits_other'];
const REPEAT_LABEL = { daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', fortnightly: 'Every 2 weeks',
  monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };

function fmtValue(field, v, currency = null) {
  if (field === 'currency' && (v === null || v === undefined || v === '')) return `the app's (${getSettings().currency})`;
  if (v === null || v === undefined || v === '') return '(none)';
  if (field === 'status') return STATUS_LABEL[v] || v;
  if (field === 'priority') return PRIORITY_LABEL[v] || v;
  if (field === 'area_id') return db.get('SELECT name FROM areas WHERE id = ?', [v])?.name || `#${v}`;
  if (field === 'active') return v ? 'yes' : 'no';
  if (field === 'recurrence') return REPEAT_LABEL[v] || v;
  if (field === 'phase_id') return db.get('SELECT name FROM project_phases WHERE id = ?', [v])?.name || `phase #${v}`;
  if (field in MONEY_FIELDS) { const c = String(currency || getSettings().currency).trim(); return `${/[A-Za-z.]$/.test(c) ? `${c} ` : c}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }
  if (field === 'created_at') return new Date(v).toLocaleDateString(undefined, { dateStyle: 'medium' });
  if (field === 'due_at') return new Date(v).toLocaleDateString(undefined, { dateStyle: 'medium' });
  if (field === 'start_date' || field === 'spent_on') return new Date(`${v}T12:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
  if (field === 'held_at') return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (field === 'remind_at') return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const s = String(v);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

// Turns an audit_log row into a human sentence (or null for noise).
function describeAudit(e) {
  const d = e.new_data || e.old_data || {};
  if (e.table_name === 'breakaway') return d.what || 'Maintenance changes brought in from a breakaway copy';
  const label = { projects: 'Project', tasks: d.parent_id ? 'Subtask' : 'Task', notes: 'Note', reminders: 'Reminder',
    ideas: `Idea${d.ref ? ` ${d.ref}` : ''}`, idea_notes: 'Idea note', areas: 'Area', settings: 'Setting',
    project_costs: 'Cost', task_links: 'Dependency', project_team: 'Team member', project_kpis: 'KPI',
    lookups: 'List item', project_phases: 'Phase', meetings: 'Meeting', attachments: 'Attachment', people_focus: 'Person', tickets: 'Ticket',
    capex: `Investment${d.ref ? ` ${d.ref}` : ''}`, maint_issues: `Maintenance issue${d.ref ? ` ${d.ref}` : ''}`, cpm_customers: 'Capacity customer', cpm_scenarios: 'Scenario', name_lists: 'Contacts list', name_list_items: 'Contact' }[e.table_name] || e.table_name;
  if (e.table_name === 'project_phases' && e.action === 'UPDATE' && e.old_data?.status !== e.new_data?.status) {
    return `Phase "${d.name}" ${e.new_data.status === 'done' ? 'completed ✓' : 'reopened'}`;
  }
  if (e.table_name === 'kpi_overrides') {
    const n = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: 4 }));
    if (e.action === 'DELETE') return `KPI ${d.week} ${d.col}: adjustment removed (was ${n(d.value)}) — the worked-out figure is back`;
    return `KPI ${d.week} ${d.col} adjusted by hand: ${e.action === 'UPDATE' ? `${n(e.old_data?.value)} → ` : ''}${n(d.value)} — ${d.reason}`;
  }
  if (e.table_name === 'task_links') {
    const title = (id) => db.get('SELECT title FROM tasks WHERE id = ?', [id])?.title || `task #${id}`;
    const verb = e.action === 'DELETE' ? 'removed' : 'added';
    return `Dependency ${verb}: "${title(d.task_id)}" waits for "${title(d.depends_on_id)}"`;
  }
  if (e.table_name === 'project_costs' && e.action !== 'UPDATE') {
    return `Cost ${e.action === 'INSERT' ? 'added' : 'deleted'}: ${fmtValue('amount', d.amount, d.currency || db.get('SELECT currency FROM projects WHERE id = ?', [d.project_id])?.currency)} ${d.description ? `"${d.description}"` : ''}`.trim();
  }
  const name = d.title || d.name || d.key || d.description || (d.body && fmtValue('body', d.body)) || '';
  const named = name ? ` "${name}"` : '';
  if (e.action === 'INSERT') {
    if (e.table_name === 'reminders') return `Reminder set for ${fmtValue('remind_at', d.remind_at)}`;
    return `${label} created${named}`;
  }
  if (e.action === 'DELETE') return `${label} deleted${named}`;
  if (e.table_name === 'reminders') {
    if (e.old_data?.snooze_count !== e.new_data?.snooze_count) return `Reminder snoozed until ${fmtValue('remind_at', e.new_data.remind_at)}`;
    if (e.new_data?.status === 'dismissed' && e.old_data?.status !== 'dismissed') return 'Reminder dismissed';
  }
  const changes = [];
  for (const [field, text] of Object.entries(FIELD_LABEL)) {
    const a = e.old_data?.[field];
    const b = e.new_data?.[field];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      if (field === 'project_code' && !a) continue; // assigned automatically on creation
      if (LONG_TEXT.includes(field)) changes.push(`${text} edited`);
      else if (e.table_name === 'projects' && field in MONEY_FIELDS) changes.push(`${text}: ${fmtValue(field, a, e.old_data?.currency)} → ${fmtValue(field, b, e.new_data?.currency)}`); // in the project's own currency
      else if (e.table_name === 'project_costs' && field === 'currency') changes.push(`${text}: ${a || 'the project\'s'} → ${b || 'the project\'s'}`);
      else if (e.table_name === 'project_costs' && field in MONEY_FIELDS) { const pc = db.get('SELECT currency FROM projects WHERE id = ?', [d.project_id])?.currency; const cur = (x) => (field === 'amount' && x?.currency) || pc;
        changes.push(`${text}: ${fmtValue(field, a, cur(e.old_data))} → ${fmtValue(field, b, cur(e.new_data))}`); } // a cost's amount in its own currency
      else changes.push(`${text}: ${fmtValue(field, a)} → ${fmtValue(field, b)}`);
    }
  }
  if (e.table_name === 'projects' && e.old_data?.baseline_set_at !== e.new_data?.baseline_set_at) {
    changes.push('baseline set');
  }
  if (e.table_name === 'ideas' && e.new_data?.status === 'escalated' && e.old_data?.status !== 'escalated') {
    const p = db.get('SELECT name FROM projects WHERE id = ?', [e.new_data.project_id]);
    return `${label}${named} escalated to project${p ? ` "${p.name}"` : ''}`;
  }
  if (e.table_name === 'tasks' && !e.old_data?.is_baseline && e.new_data?.is_baseline) {
    changes.push('added to baseline');
  }
  if (!changes.length) return null;
  return `${label}${named}: ${changes.join('; ')}`;
}

// ------------------------------------------------------------------ errors

router.use((err, req, res, _next) => {
  const status = err.status || (/constraint failed|datatype mismatch/i.test(err.message) ? 400 : 500);
  if (status >= 500) log.error(`${req.method} ${req.originalUrl} failed`, err.stack || err.message);
  res.status(status).json({ error: err.message });
});

module.exports = router;
// On start-up: a planning setup handed out on the network (see applySharedSetup).
module.exports.applySharedSetup = applySharedSetupSafe;
module.exports.applySharedTeam = applySharedTeamSafe;
// On start-up: read the shared defaults file, if there is one and it can be reached.
module.exports.applySharedDefaults = () => {
  const file = config.defaultsFile;
  if (!file) return null;
  if (!fs.existsSync(file)) return { file, error: 'not found (not on the network?)' };
  try { return { file, ...applyShared(readSharedFile(file), file) }; } catch (err) { return { file, error: err.message }; }
};
