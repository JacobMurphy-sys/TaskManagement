'use strict';
// 👷 Production › Personnel: the production manager's view of the people on the floor. Who: everyone in the contacts
// whose department is one of the chosen ones (Production and Maintenance to start with: settings 'personnel_depts'),
// plus anyone added here only (an agency temp who isn't in the contacts). Each can be put in a team (a shift), and
// given a speciality, permanent or agency, when they joined and left, long-term sick (from when) and notes.
//
// headcountOn(day) counts them as Capacity's Headcount and Reporting's HR figures do (permanent, agency, long-term
// sick), so either can later take its numbers from here instead of having them typed.
const db = require('./db');

class PersonnelError extends Error {}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const day = (v, what) => { const s = clean(v, 10); if (s && !DAY.test(s)) throw new PersonnelError(`${what}: a date (YYYY-MM-DD)`); return s; };

const kv = (k) => db.get('SELECT value FROM settings WHERE key = ?', [k])?.value ?? null;
const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

// The departments there are (the "Departments" list, and any department given to someone), and the chosen ones
function departments() {
  const list = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
  const named = list ? db.all('SELECT name FROM name_list_items WHERE list_id = ? AND active = 1 ORDER BY sort_order, name', [list.id]).map((r) => r.name) : [];
  const used = db.all('SELECT DISTINCT department AS d FROM name_list_items WHERE department IS NOT NULL').map((r) => r.d);
  const all = [...named, ...used].filter((d, i, a) => d && a.findIndex((x) => x.toLowerCase() === d.toLowerCase()) === i);
  const saved = parse(kv('personnel_depts'));
  const chosen = Array.isArray(saved) ? saved : all.filter((d) => /production|maintenance/i.test(d));
  return { all, chosen };
}
function setDepartments(list) {
  if (!Array.isArray(list)) throw new PersonnelError('Pick the departments');
  const v = JSON.stringify(list.map((d) => clean(d, 60)).filter(Boolean).slice(0, 30));
  db.run(`INSERT INTO settings (key, value) VALUES ('personnel_depts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [v]);
  return departments();
}

const TEAM_COLS = 'id, name, shift, sort_order, counted';
const teams = () => db.all(`SELECT ${TEAM_COLS} FROM personnel_teams ORDER BY sort_order, id`).map((t) => ({ ...t, counted: !!t.counted }));
// Not in a team: counted in the figures, or not (settings 'personnel_none_counted'; counted to start with)
const noneCounted = () => kv('personnel_none_counted') !== '0';

// Everyone: the active contacts in the chosen departments, those added here, and leavers with a leaving date (for the
// headcount of the weeks they were there). A contact made inactive without a leaving date is left out.
function people() {
  const { chosen } = departments();
  const deptList = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
  const contacts = chosen.length ? db.all(`SELECT name, department, detail, active FROM name_list_items
    WHERE department IN (${chosen.map(() => '?').join(',')}) COLLATE NOCASE ${deptList ? 'AND list_id <> ?' : ''} ORDER BY active DESC, sort_order, name`,
  [...chosen, ...(deptList ? [deptList.id] : [])]) : [];
  const byName = new Map();
  for (const c of contacts) {
    const k = c.name.toLowerCase(); const had = byName.get(k);
    if (!had) byName.set(k, { person: c.name, department: c.department, detail: c.detail || null, in_contacts: true, active: !!c.active });
    else if (c.active) had.active = true; // (on several lists: active on any)
  }
  const recs = db.all('SELECT * FROM personnel');
  for (const r of recs) {
    const k = r.person.toLowerCase(); const base = byName.get(k) || { person: r.person, department: null, detail: null, in_contacts: false, active: true };
    byName.set(k, { ...base, ...shape(r) });
  }
  // counted: in the headcount (and what's fed from it), as their team's tick says (Not in a team: its own)
  const counted = new Map(db.all('SELECT id, counted FROM personnel_teams').map((t) => [t.id, !!t.counted])); const none = noneCounted();
  return [...byName.values()].filter((p) => p.active || p.added_here || (p.id && p.left_on)).map((p) => (p.id ? p : { ...p, ...shape(null) }))
    .map((p) => ({ ...p, counted: p.team_id ? counted.get(p.team_id) ?? true : none }))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.person.localeCompare(b.person));
}
const shape = (r) => ({ id: r?.id ?? null, team_id: r?.team_id ?? null, speciality: r?.speciality ?? null, employment: r?.employment ?? null,
  joined_on: r?.joined_on ?? null, left_on: r?.left_on ?? null, sick: !!r?.sick, sick_from: r?.sick_from ?? null, notes: r?.notes ?? null,
  added_here: !!r?.added_here, role: r?.role ?? null, sort_order: r?.sort_order ?? 0, dept_code: r?.dept_code ?? null });

// Whether someone counts on a day: joined by then (or no date), not yet left
const onBooks = (p, d) => (!p.joined_on || p.joined_on <= d) && (!p.left_on || p.left_on > d);
// 👥 the people on the books on a day: permanent, agency, long-term sick (of those), and by team and speciality
function headcountOn(d, list = people()) {
  const on = list.filter((p) => onBooks(p, d) && p.counted !== false); // (a team not counted: left out)
  const sick = (p) => p.sick && (!p.sick_from || p.sick_from <= d);
  const by = (key) => { const m = {}; for (const p of on) { const k = p[key] ?? ''; m[k] = (m[k] || 0) + 1; } return m; };
  return { day: d, total: on.length, perm: on.filter((p) => p.employment !== 'agency').length, agency: on.filter((p) => p.employment === 'agency').length,
    sick: on.filter(sick).length, at_work: on.filter((p) => !sick(p)).length, no_employment: on.filter((p) => !p.employment).length,
    by_team: by('team_id'), by_speciality: by('speciality'), not_counted: list.filter((p) => onBooks(p, d) && p.counted === false).length };
}

const deptCodes = () => db.all('SELECT DISTINCT dept_code AS c FROM personnel WHERE dept_code IS NOT NULL UNION SELECT DISTINCT dept_code FROM personnel_vacancies WHERE dept_code IS NOT NULL ORDER BY 1 COLLATE NOCASE').map((r) => r.c);
const specialities = () => db.all('SELECT DISTINCT speciality AS s FROM personnel WHERE speciality IS NOT NULL ORDER BY speciality COLLATE NOCASE').map((r) => r.s);

// One person's record changed (made when it's first given anything); fields left out stay as they are
function savePerson(name, body = {}) { return db.tx(() => savePersonNow(name, body)); }
function savePersonNow(name, body = {}) {
  const person = clean(name, 80); if (!person) throw new PersonnelError('Whose details?');
  const cur = db.get('SELECT * FROM personnel WHERE person = ? COLLATE NOCASE', [person]);
  const f = {};
  if ('team_id' in body) {
    const t = body.team_id === null || body.team_id === '' ? null : Number(body.team_id);
    if (t !== null && !db.get('SELECT 1 FROM personnel_teams WHERE id = ?', [t])) throw new PersonnelError('That team isn\'t there any more');
    f.team_id = t;
  }
  if ('speciality' in body) f.speciality = clean(body.speciality, 60);
  if ('dept_code' in body) f.dept_code = clean(body.dept_code, 30);
  if ('employment' in body) { const e = clean(body.employment, 10); if (e && !['perm', 'agency'].includes(e)) throw new PersonnelError('Permanent or agency'); f.employment = e; }
  if ('joined_on' in body) f.joined_on = day(body.joined_on, 'Joined');
  if ('left_on' in body) f.left_on = day(body.left_on, 'Left');
  if ('sick' in body) f.sick = body.sick ? 1 : 0;
  if ('sick_from' in body) f.sick_from = day(body.sick_from, 'Long-term sick from');
  if ('notes' in body) f.notes = String(body.notes ?? '').trim().slice(0, 4000) || null;
  if ('sort_order' in body) f.sort_order = Math.round(Number(body.sort_order) || 0);
  if (f.sick === 0) f.sick_from = null;
  // 👑 the team's OTL or A-Operator (one of each a team: whoever had it there before goes back to an operator);
  // moved to another team: an operator there
  const team = 'team_id' in f ? f.team_id : cur?.team_id ?? null;
  if ('role' in body) {
    const r = clean(body.role, 10); if (r && !['otl', 'aop'].includes(r)) throw new PersonnelError('An OTL, an A-Operator or neither');
    if (r && !team) throw new PersonnelError('Put them in a team first');
    f.role = r;
  } else if (cur?.role && 'team_id' in f && f.team_id !== cur.team_id) f.role = null;
  // 🚪 active (a contact's tick, as in Settings › People & departments): made inactive, they need the day they left;
  // made active again, they haven't left
  let active = null;
  if ('active' in body) {
    active = !!body.active;
    if (!active) { const left = 'left_on' in f ? f.left_on : cur?.left_on; if (!left) throw new PersonnelError('When did they leave? Give the leaving date'); }
    else if (!('left_on' in body)) f.left_on = null;
  }
  const joined = 'joined_on' in f ? f.joined_on : cur?.joined_on; const left = 'left_on' in f ? f.left_on : cur?.left_on;
  if (joined && left && left < joined) throw new PersonnelError('They left before they joined');
  if (f.role) db.run('UPDATE personnel SET role = NULL WHERE team_id IS ? AND role = ? AND person <> ? COLLATE NOCASE', [team, f.role, person]);
  // ✎ their role as typed (the contact's role, as in Settings › People & departments; someone added here only has none)
  if ('detail' in body) {
    const deptList = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
    db.run(`UPDATE name_list_items SET detail = ? WHERE name = ? COLLATE NOCASE ${deptList ? 'AND list_id <> ?' : ''}`, [clean(body.detail, 80), person, ...(deptList ? [deptList.id] : [])]);
  }
  if (active !== null) {
    const deptList = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
    db.run(`UPDATE name_list_items SET active = ? WHERE name = ? COLLATE NOCASE ${deptList ? 'AND list_id <> ?' : ''}`, [active ? 1 : 0, person, ...(deptList ? [deptList.id] : [])]);
  }
  if (cur) {
    const keys = Object.keys(f);
    if (keys.length) db.run(`UPDATE personnel SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => f[k]), cur.id]);
  } else {
    const added = body.added_here ? 1 : 0;
    const keys = ['person', 'added_here', ...Object.keys(f)];
    db.run(`INSERT INTO personnel (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, [person, added, ...Object.keys(f).map((k) => f[k])]);
  }
  return people().find((p) => p.person.toLowerCase() === person.toLowerCase());
}
// Someone added here (not from the contacts) taken off the list; for a contact, their details here are cleared
function removePerson(name) {
  const r = db.get('SELECT id FROM personnel WHERE person = ? COLLATE NOCASE', [clean(name, 80)]);
  if (r) db.run('DELETE FROM personnel WHERE id = ?', [r.id]);
}
// Several people put in a team (or out of any: null), in this order
function placePeople(teamId, names) {
  if (!Array.isArray(names)) throw new PersonnelError('Who goes where?');
  db.tx(() => names.forEach((n, i) => savePersonNow(n, { team_id: teamId, sort_order: i })));
  return people();
}

function addTeam(body = {}) {
  const name = clean(body.name, 60); if (!name) throw new PersonnelError('Give the team a name');
  if (db.get('SELECT COUNT(*) AS n FROM personnel_teams').n >= 40) throw new PersonnelError('That\'s 40 teams already');
  const next = (db.get('SELECT MAX(sort_order) AS m FROM personnel_teams').m ?? -1) + 1;
  const t = db.get(`INSERT INTO personnel_teams (name, shift, sort_order) VALUES (?, ?, ?) RETURNING ${TEAM_COLS}`, [name, clean(body.shift, 80), next]);
  return { ...t, counted: !!t.counted };
}
function changeTeam(id, body = {}) {
  if (String(id) === 'none') { // Not in a team: only whether it's counted
    if ('counted' in body) db.run(`INSERT INTO settings (key, value) VALUES ('personnel_none_counted', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [body.counted ? '1' : '0']);
    return { id: null, name: 'Not in a team', counted: noneCounted() };
  }
  const t = db.get('SELECT * FROM personnel_teams WHERE id = ?', [Number(id)]); if (!t) throw new PersonnelError('That team isn\'t there any more');
  const f = {};
  if ('name' in body) { f.name = clean(body.name, 60); if (!f.name) throw new PersonnelError('Give the team a name'); }
  if ('shift' in body) f.shift = clean(body.shift, 80);
  if ('counted' in body) f.counted = body.counted ? 1 : 0;
  const keys = Object.keys(f);
  if (keys.length) db.run(`UPDATE personnel_teams SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => f[k]), t.id]);
  if ('move' in body) { // one place left (-1) or right (+1)
    const all = teams().map((x) => x.id); const i = all.indexOf(t.id); const j = Math.max(0, Math.min(all.length - 1, i + (Number(body.move) < 0 ? -1 : 1)));
    [all[i], all[j]] = [all[j], all[i]];
    db.tx(() => all.forEach((x, k) => db.run('UPDATE personnel_teams SET sort_order = ? WHERE id = ?', [k, x])));
  }
  return teams().find((x) => x.id === t.id);
}
function removeTeam(id) { db.run('DELETE FROM personnel_teams WHERE id = ?', [Number(id)]); } // its people: out of any team

// 📊 feeding Reporting's weekly headcount (contract = permanent, temps = agency) from a day on; null: not fed
const feed = () => { const v = parse(kv('personnel_feed_kpi')); return v && DAY.test(v.from || '') ? { from: v.from } : null; };
function setFeed(from) {
  const f = from === null || from === undefined || from === '' || from === false ? null : day(from, 'From');
  if (f) db.run(`INSERT INTO settings (key, value) VALUES ('personnel_feed_kpi', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify({ from: f })]);
  else db.run("DELETE FROM settings WHERE key = 'personnel_feed_kpi'");
  return feed();
}

// 📐 feeding Capacity's people per month (permanent, agency, long-term sick) from a month on; null: not fed
const MONTH = /^\d{4}-\d{2}$/;
const feedCpm = () => { const v = parse(kv('personnel_feed_cpm')); return v && MONTH.test(v.from || '') ? { from: v.from } : null; };
function setFeedCpm(from) {
  const f = from === null || from === undefined || from === '' || from === false ? null : String(from).trim();
  if (f && !/^\d{4}-(0[1-9]|1[0-2])$/.test(f)) throw new PersonnelError('From: a month (YYYY-MM)');
  if (f) db.run(`INSERT INTO settings (key, value) VALUES ('personnel_feed_cpm', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [JSON.stringify({ from: f })]);
  else db.run("DELETE FROM settings WHERE key = 'personnel_feed_cpm'");
  return feedCpm();
}

// ➕ someone new, added from Personnel by the production manager: a contact on the People list in Production (the
// chosen department named like it, else "Production"), and their team, role and how they're employed here
// a role typed as OTL or A-Operator (any case, "shift leader", "A-Op"): leading the team that way
const leadOf = (t) => { const x = String(t || '').trim().toLowerCase(); return /^(otl|shift leader)\b/.test(x) ? 'otl' : /^a[- ]?op(erator)?\b/.test(x) ? 'aop' : null; };
const roles = () => [...new Set(['Operator', 'OTL', 'A-Operator', ...db.all('SELECT DISTINCT detail FROM name_list_items WHERE detail IS NOT NULL AND department IS NOT NULL ORDER BY detail COLLATE NOCASE').map((r) => r.detail)])];
function addPerson(body = {}) {
  const name = String(body.name ?? '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw new PersonnelError('Their name');
  const deptList = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
  const there = db.get(`SELECT name, department FROM name_list_items WHERE name = ? COLLATE NOCASE ${deptList ? 'AND list_id <> ?' : ''}`, [name, ...(deptList ? [deptList.id] : [])]);
  if (there) throw new PersonnelError(`${there.name} is in the contacts already${there.department ? ` (${there.department})` : ''}`);
  const dept = departments().chosen.find((x) => /production/i.test(x)) || departments().all.find((x) => /^production$/i.test(x)) || 'Production';
  const team = body.team_id === null || body.team_id === undefined || body.team_id === '' ? null : Number(body.team_id);
  if (team !== null && !db.get('SELECT 1 FROM personnel_teams WHERE id = ?', [team])) throw new PersonnelError('That team isn\'t there any more');
  return db.tx(() => addPersonNow(name, dept, team, body));
}
function addPersonNow(name, dept, team, body) {
  {
    let list = db.get("SELECT id FROM name_lists WHERE name = 'People' COLLATE NOCASE");
    if (!list) list = db.get("INSERT INTO name_lists (name) VALUES ('People') RETURNING id");
    const sort = db.get('SELECT coalesce(max(sort_order), -1) + 1 AS n FROM name_list_items WHERE list_id = ?', [list.id]).n;
    const job = clean(body.job, 80);
    db.run('INSERT INTO name_list_items (list_id, name, detail, department, sort_order) VALUES (?, ?, ?, ?, ?)', [list.id, name, job, dept, sort]);
    // (the department chosen if it wasn't: they'd not be on the board otherwise)
    const { chosen } = departments(); if (!chosen.some((x) => x.toLowerCase() === dept.toLowerCase())) setDepartments([...chosen, dept]);
    const lead = body.role || leadOf(job);
    return savePersonNow(name, { team_id: team, ...(team && lead ? { role: lead } : {}), ...('employment' in body ? { employment: body.employment } : {}), ...(body.joined_on ? { joined_on: body.joined_on } : {}),
      ...(body.dept_code ? { dept_code: body.dept_code } : {}), ...(body.speciality ? { speciality: body.speciality } : {}) });
  }
}

function overview(today) {
  const list = people();
  return { teams: teams(), none_counted: noneCounted(), roles: roles(), people: list, departments: departments(), specialities: specialities(), headcount: headcountOn(today, list), feed: feed(), feed_cpm: feedCpm(), dept_codes: deptCodes(),
    recruit: db.get("SELECT (SELECT COUNT(*) FROM personnel_vacancies WHERE status = 'open') AS open, (SELECT coalesce(SUM(openings), 0) FROM personnel_vacancies WHERE status = 'open') AS places, (SELECT COUNT(*) FROM personnel_candidates c JOIN personnel_vacancies v ON v.id = c.vacancy_id WHERE v.status = 'open' AND c.stage NOT IN ('hired', 'rejected', 'withdrawn')) AS candidates") };
}

// (for Recruitment: a candidate hired goes on the board, in the same transaction as the candidate's change)
function addPersonIn(body = {}) {
  const name = String(body.name ?? '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) throw new PersonnelError('Their name');
  const deptList = db.get("SELECT id FROM name_lists WHERE name = 'Departments' COLLATE NOCASE");
  const there = db.get(`SELECT name, department FROM name_list_items WHERE name = ? COLLATE NOCASE ${deptList ? 'AND list_id <> ?' : ''}`, [name, ...(deptList ? [deptList.id] : [])]);
  if (there) throw new PersonnelError(`${there.name} is in the contacts already${there.department ? ` (${there.department})` : ''}: give them another name, e.g. with their initial`);
  const dept = departments().chosen.find((x) => /production/i.test(x)) || departments().all.find((x) => /^production$/i.test(x)) || 'Production';
  const team = body.team_id === null || body.team_id === undefined || body.team_id === '' ? null : Number(body.team_id);
  if (team !== null && !db.get('SELECT 1 FROM personnel_teams WHERE id = ?', [team])) throw new PersonnelError('That team isn\'t there any more');
  return addPersonNow(name, dept, team, body);
}
module.exports = { addPersonIn, PersonnelError, departments, setDepartments, teams, people, headcountOn, savePerson, removePerson, placePeople, addTeam, changeTeam, removeTeam, overview, addPerson, feed, setFeed, feedCpm, setFeedCpm };
