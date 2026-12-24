'use strict';
// 👷 Production › Personnel › Recruitment: the positions open (a role, its team, how many, why, wanted by when), the
// candidates for each, moved through the stages, and their interviews. A candidate hired goes onto the board as a
// person (in the contacts, in Production, in the position's team) and, once a position has as many hired as it has
// places, it's filled. Only for Personnel's accounts (Prod Management and Management), as the rest of Personnel.
const db = require('./db');
const personnel = require('./personnel');

class RecruitError extends Error {}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clean = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
const text = (v, max = 4000) => String(v ?? '').trim().slice(0, max) || null;
const day = (v, what) => { const s = clean(v, 10); if (s && !DAY.test(s)) throw new RecruitError(`${what}: a date (YYYY-MM-DD)`); return s; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const now = () => new Date().toISOString();

const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn'];
const STAGE_LABEL = { applied: 'Applied', screening: 'Screening', interview: 'Interview', offer: 'Offer', hired: 'Hired', rejected: 'Rejected', withdrawn: 'Withdrew' };
const STATUS = { open: 'Open', on_hold: 'On hold', filled: 'Filled', cancelled: 'Cancelled' };
const REASON = { replace: 'Replacing someone', new: 'A new position', cover: 'Temporary cover' };
const KINDS = ['Phone call', 'First interview', 'Second interview', 'Trial shift', 'Site visit'];
const OUTCOME = { pass: 'Went well', maybe: 'Not sure', fail: 'Not for us' };
const SOURCES = ['Agency', 'Referral', 'Job advert', 'Internal', 'Walk-in'];
const ENDED = ['hired', 'rejected', 'withdrawn'];

const teamOk = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const t = Number(v); if (!db.get('SELECT 1 FROM personnel_teams WHERE id = ?', [t])) throw new RecruitError('That team isn\'t there any more');
  return t;
};
const vacancyRow = (id) => { const v = db.get('SELECT * FROM personnel_vacancies WHERE id = ?', [Number(id)]); if (!v) throw new RecruitError('That position isn\'t there any more'); return v; };
const candidateRow = (id) => { const c = db.get('SELECT * FROM personnel_candidates WHERE id = ?', [Number(id)]); if (!c) throw new RecruitError('That candidate isn\'t there any more'); return c; };

// everything, for the hub: positions with their counts, candidates with their interviews
function overview() {
  const teams = new Map(db.all('SELECT id, name, shift FROM personnel_teams').map((t) => [t.id, t]));
  const ivs = db.all('SELECT * FROM personnel_interviews ORDER BY coalesce(held_at, created_at), id');
  const byCand = new Map(); for (const i of ivs) { if (!byCand.has(i.candidate_id)) byCand.set(i.candidate_id, []); byCand.get(i.candidate_id).push(i); }
  const now0 = `${today()}T00:00`;
  const candidates = db.all('SELECT * FROM personnel_candidates ORDER BY stage_at DESC, id DESC').map((c) => {
    const iv = byCand.get(c.id) || [];
    const next = iv.filter((i) => i.held_at && i.held_at >= now0 && !i.outcome).sort((a, b) => a.held_at.localeCompare(b.held_at))[0] || null;
    return { ...c, interviews: iv, next_interview: next };
  });
  const vacancies = db.all("SELECT * FROM personnel_vacancies ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'on_hold' THEN 1 ELSE 2 END, coalesce(wanted_by, '9999'), id").map((v) => {
    const cs = candidates.filter((c) => c.vacancy_id === v.id);
    const by = {}; for (const s of STAGES) by[s] = cs.filter((c) => c.stage === s).length;
    return { ...v, team: teams.get(v.team_id) || null, candidates: cs.length, in_play: cs.filter((c) => !ENDED.includes(c.stage)).length, by_stage: by, hired: by.hired };
  });
  return { vacancies, candidates, stages: STAGES, stage_label: STAGE_LABEL, status: STATUS, reasons: REASON, kinds: KINDS, outcomes: OUTCOME, sources: [...new Set([...SOURCES, ...db.all('SELECT DISTINCT source FROM personnel_candidates WHERE source IS NOT NULL').map((r) => r.source)])] };
}

// 📌 a position: opened (title needed), or changed
function vacancyFields(b, creating) {
  const f = {};
  if ('title' in b || creating) { f.title = clean(b.title, 80); if (!f.title) throw new RecruitError('Which position? e.g. Operator'); }
  if ('team_id' in b) f.team_id = teamOk(b.team_id);
  if ('openings' in b) { const n = Number(b.openings); if (!Number.isInteger(n) || n < 1 || n > 99) throw new RecruitError('How many: 1 to 99'); f.openings = n; }
  if ('employment' in b) { const e = clean(b.employment, 10); if (e && !['perm', 'agency'].includes(e)) throw new RecruitError('Permanent or agency'); f.employment = e; }
  if ('reason' in b) { const r = clean(b.reason, 10); if (r && !REASON[r]) throw new RecruitError('Why it\'s open: replacing someone, new, or cover'); f.reason = r; }
  for (const k of ['replacing', 'speciality']) if (k in b) f[k] = clean(b[k], 80);
  if ('dept_code' in b) f.dept_code = clean(b.dept_code, 30);
  if ('wanted_by' in b) f.wanted_by = day(b.wanted_by, 'Wanted by');
  if ('notes' in b) f.notes = text(b.notes);
  if ('status' in b) {
    const s = clean(b.status, 12); if (!STATUS[s]) throw new RecruitError('Open, on hold, filled or cancelled'); f.status = s;
    f.closed_on = ['filled', 'cancelled'].includes(s) ? today() : null;
  }
  return f;
}
function addVacancy(b = {}, who = null) {
  const f = { status: 'open', ...vacancyFields(b, true), created_by: clean(who, 80) };
  const keys = Object.keys(f).filter((k) => f[k] !== undefined);
  return db.get(`INSERT INTO personnel_vacancies (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`, keys.map((k) => f[k]));
}
function changeVacancy(id, b = {}) {
  const v = vacancyRow(id); const f = vacancyFields(b, false);
  if (f.status && f.status === v.status) { delete f.status; delete f.closed_on; }
  const keys = Object.keys(f); if (!keys.length) return v;
  return db.get(`UPDATE personnel_vacancies SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? RETURNING *`, [...keys.map((k) => f[k]), now(), v.id]);
}
// removed: its candidates stay, with no position (they can be given another)
function removeVacancy(id) { db.run('DELETE FROM personnel_vacancies WHERE id = ?', [Number(id)]); }

// 🙋 a candidate: added (name needed), or changed; a stage moved records when
function candidateFields(b, creating) {
  const f = {};
  if ('name' in b || creating) { f.name = clean(String(b.name ?? '').replace(/[,;]/g, ' '), 80); if (!f.name) throw new RecruitError('The candidate\'s name'); }
  if ('vacancy_id' in b) f.vacancy_id = b.vacancy_id === null || b.vacancy_id === '' ? null : vacancyRow(b.vacancy_id).id;
  for (const [k, n] of [['contact', 120], ['source', 40], ['closed_reason', 200]]) if (k in b) f[k] = clean(b[k], n);
  if ('available_from' in b) f.available_from = day(b.available_from, 'Available from');
  if ('rating' in b) { const r = b.rating === null || b.rating === '' ? null : Number(b.rating); if (r !== null && !(Number.isInteger(r) && r >= 1 && r <= 5)) throw new RecruitError('A rating of 1 to 5'); f.rating = r; }
  if ('notes' in b) f.notes = text(b.notes);
  if ('stage' in b) { const s = clean(b.stage, 12); if (!STAGES.includes(s)) throw new RecruitError('Not a stage'); if (s === 'hired') throw new RecruitError('Hire them with Hire: they go onto the board'); f.stage = s; }
  return f;
}
function addCandidate(b = {}, who = null) {
  const f = { ...candidateFields(b, true), created_by: clean(who, 80) };
  if (f.stage === undefined) f.stage = 'applied';
  const keys = Object.keys(f);
  return db.get(`INSERT INTO personnel_candidates (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`, keys.map((k) => f[k]));
}
function changeCandidate(id, b = {}) {
  const c = candidateRow(id); const f = candidateFields(b, false);
  if (c.stage === 'hired' && 'stage' in f && f.stage !== 'hired') throw new RecruitError(`${c.name} is hired and on the board: change them there`);
  if ('stage' in f) { if (f.stage === c.stage) delete f.stage; else { f.stage_at = now(); if (!['rejected', 'withdrawn'].includes(f.stage) && !('closed_reason' in b)) f.closed_reason = null; } }
  const keys = Object.keys(f); if (!keys.length) return c;
  return db.get(`UPDATE personnel_candidates SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? RETURNING *`, [...keys.map((k) => f[k]), now(), c.id]);
}
function removeCandidate(id) { db.run('DELETE FROM personnel_candidates WHERE id = ?', [Number(id)]); }

// ✅ hired: onto the board (the contacts, in Production), in the position's team (or the one given), with its role,
// how they're employed, its dept code and speciality, and the day they start; the position filled once all its places are
function hire(id, b = {}) {
  return db.tx(() => {
    const c = candidateRow(id); if (c.stage === 'hired') throw new RecruitError(`${c.name} is hired already`);
    const v = c.vacancy_id ? vacancyRow(c.vacancy_id) : null;
    let p;
    try {
      p = personnel.addPersonIn({ name: clean(b.name, 80) || c.name, team_id: 'team_id' in b ? b.team_id : v?.team_id ?? null, job: clean(b.job, 80) || v?.title || 'Operator',
        employment: 'employment' in b ? b.employment : v?.employment ?? 'perm', joined_on: day(b.joined_on, 'Starts on') || c.available_from || null,
        dept_code: 'dept_code' in b ? clean(b.dept_code, 30) : v?.dept_code ?? null, speciality: v?.speciality ?? null });
    } catch (err) { if (err instanceof personnel.PersonnelError) throw new RecruitError(err.message); throw err; }
    db.run("UPDATE personnel_candidates SET stage = 'hired', stage_at = ?, person = ?, updated_at = ? WHERE id = ?", [now(), p.person, now(), c.id]);
    let filled = false;
    if (v && v.status === 'open') {
      const hired = db.get("SELECT COUNT(*) AS n FROM personnel_candidates WHERE vacancy_id = ? AND stage = 'hired'", [v.id]).n;
      if (hired >= v.openings) { db.run("UPDATE personnel_vacancies SET status = 'filled', closed_on = ?, updated_at = ? WHERE id = ?", [today(), now(), v.id]); filled = true; }
    }
    return { person: p, candidate: candidateRow(c.id), filled };
  });
}

// 🗓 an interview: when, what kind, with whom, how it went, notes; a candidate still at Applied or Screening moves to Interview
function interviewFields(b) {
  const f = {};
  if ('held_at' in b) { const s = clean(b.held_at, 16); if (s && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(s)) throw new RecruitError('When: a date and time'); f.held_at = s; }
  for (const [k, n] of [['kind', 40], ['interviewers', 200]]) if (k in b) f[k] = clean(b[k], n);
  if ('outcome' in b) { const o = clean(b.outcome, 8); if (o && !OUTCOME[o]) throw new RecruitError('Went well, not sure or not for us'); f.outcome = o; }
  if ('notes' in b) f.notes = text(b.notes);
  return f;
}
function addInterview(candidateId, b = {}) {
  return db.tx(() => {
    const c = candidateRow(candidateId); const f = { candidate_id: c.id, ...interviewFields(b) };
    if (!f.held_at) throw new RecruitError('When is it?');
    const keys = Object.keys(f);
    const i = db.get(`INSERT INTO personnel_interviews (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING *`, keys.map((k) => f[k]));
    if (['applied', 'screening'].includes(c.stage)) db.run("UPDATE personnel_candidates SET stage = 'interview', stage_at = ?, updated_at = ? WHERE id = ?", [now(), now(), c.id]);
    return i;
  });
}
function changeInterview(id, b = {}) {
  const i = db.get('SELECT * FROM personnel_interviews WHERE id = ?', [Number(id)]); if (!i) throw new RecruitError('That interview isn\'t there any more');
  const f = interviewFields(b); const keys = Object.keys(f); if (!keys.length) return i;
  if ('held_at' in f && !f.held_at) throw new RecruitError('When was it?');
  return db.get(`UPDATE personnel_interviews SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ? RETURNING *`, [...keys.map((k) => f[k]), now(), i.id]);
}
function removeInterview(id) { db.run('DELETE FROM personnel_interviews WHERE id = ?', [Number(id)]); }

module.exports = { RecruitError, STAGES, overview, addVacancy, changeVacancy, removeVacancy, addCandidate, changeCandidate, removeCandidate, hire, addInterview, changeInterview, removeInterview };
