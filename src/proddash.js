'use strict';
// 📊 Production › Perso, Matching and Dispatch › Dashboard: what the page's open jobs (the plan) don't say on their own —
// what's been done today (and yesterday, for D+1 seen from the morning), today's output hour by hour, and the scrap from
// the KPIs. The open jobs, WIP and what's coming are the plan's (/plan), put together on the page (public/proddash.js).
//
// Done: perso from the timing report's runs when it has times (each run's cards at its end), else from the export's
// history (a job done when it left the export); Matching from its runs, else its export history; Dispatch from its
// export history. Scrap: the KPI wastage (the source the A3 uses: consumption, or remakes), as Operations shows it.
const db = require('./db');
const planHistory = require('./planhistory');

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const TABLE = { perso: 'plan_history_jobs', otto: 'plan_otto_jobs', disp: 'plan_disp_jobs' };
const RUNS = { perso: 'perso', otto: 'otto' };

// the jobs done since a time, from the export history (perso: given its last run's end, when the report has it)
function doneJobs(half, sinceIso) {
  const t = TABLE[half] || TABLE.perso;
  let rows = []; try { rows = db.all(`SELECT * FROM ${t} WHERE done_at IS NOT NULL AND done_at >= ? ORDER BY done_at`, [new Date(new Date(sinceIso).getTime() - (half === 'perso' ? 7 * 86400000 : 0)).toISOString()]); } catch { return []; }
  // perso: done at its last run when the report has it; one that left the export during a gap in the record is still
  // done (for its cut-off), only its time isn't known (not on the hourly chart)
  if (half === 'perso') rows = planHistory.withFinish(rows);
  return rows.filter((j) => j.done_at >= sinceIso).map((j) => ({ key: j.key, wo: j.wo, customer: j.customer, qty: j.qty || 0, due: j.due, deadline: j.deadline, done_at: j.done_at, late_minutes: j.late_minutes, time_unknown: j.done_by === 'gap' }));
}
// the runs (cards made, remakes left out) ending since a time, with a time of day (a report with dates only has none)
function runsSince(half, sinceIso) {
  const src = RUNS[half]; if (!src) return [];
  try {
    return db.all(`SELECT job, machine, end_at, qty, due, customer FROM prod_runs WHERE source = ? AND remake = 0 AND end_at IS NOT NULL AND end_at >= ? ${src === 'perso' ? "AND job NOT LIKE 'M%'" : ''} ORDER BY end_at`, [src, sinceIso.slice(0, 10)])
      .filter((r) => /[T ]\d{2}:\d{2}/.test(r.end_at) && !/[T ]00:00(:00)?$/.test(r.end_at));
  } catch { return []; }
}
// a stored time as a Date: the runs' times are the factory's clock (no zone), the history's are UTC
const at = (s) => new Date(/Z$|[+-]\d{2}:?\d{2}$/.test(s) ? s : s.replace(' ', 'T'));

function dashboard(half, { operations } = {}) {
  half = ['otto', 'disp'].includes(half) ? half : 'perso';
  const now = new Date(); const today = new Date(now); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  const todayIso = ymd(today);
  // output today, hour by hour: the runs when there are some today, else the jobs leaving the export
  const runsToday = runsSince(half, `${todayIso}T00:00:00`);
  const doneSince = doneJobs(half, yesterday.toISOString());
  const doneToday = doneSince.filter((j) => at(j.done_at) >= today);
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, done: 0 }));
  const byRuns = runsToday.length > 0;
  for (const r of byRuns ? runsToday.map((x) => ({ at: at(x.end_at), qty: x.qty || 0 })) : doneToday.filter((j) => !j.time_unknown).map((j) => ({ at: at(j.done_at), qty: j.qty })))
    if (r.at >= today && r.at <= now) hours[r.at.getHours()].done += r.qty;
  // the cards done today and yesterday that were due today and tomorrow: the D+0 and D+1 cut-offs already met
  const tomorrowIso = ymd(new Date(today.getTime() + 36 * 3600000));
  const doneFor = (day) => doneSince.filter((j) => j.due === day).map((j) => ({ ...j, on_time: j.time_unknown || !j.deadline ? null : at(j.done_at) <= new Date(j.deadline) }));
  // scrap: the KPI wastage, this month and last, its days and its biggest customers and causes
  let scrap = null;
  if (half !== 'disp' && operations) {
    try {
      const o = operations(`${todayIso.slice(0, 7)}`);
      const days = (o.by_day || []).filter((d) => d.day <= todayIso);
      const withData = days.filter((d) => d.scrap || d.persoed);
      const last14 = []; for (let i = 13; i >= 0; i--) { const d = ymd(new Date(today.getTime() - i * 86400000 + 3600000)); const x = (o.by_day || []).find((b) => b.day === d); last14.push({ day: d, scrap: x?.scrap ?? null, persoed: x?.persoed ?? null }); }
      // the days before this month, when it's early in the month
      if (last14.some((d) => d.scrap === null)) {
        try { const p = operations(ymd(new Date(today.getFullYear(), today.getMonth() - 1, 15)).slice(0, 7)); for (const d of last14) if (d.scrap === null) { const x = (p.by_day || []).find((b) => b.day === d.day); if (x) { d.scrap = x.scrap; d.persoed = x.persoed; } } } catch { /* none */ }
      }
      scrap = { from: o.scrap_from, label: o.label, month: o.tiles.scrap, rate: o.tiles.scrap_rate, prev: o.tiles.scrap_prev, rate_prev: o.tiles.scrap_rate_prev, persoed: o.tiles.persoed,
        latest: withData.length ? withData[withData.length - 1].day : null, days: last14.map((d) => ({ ...d, scrap: d.scrap || 0, persoed: d.persoed || 0 })),
        customers: (o.customers?.scrap || []).filter((c) => c.month).sort((a, b) => b.month - a.month).slice(0, 5).map((c) => ({ name: c.name, qty: c.month })),
        causes: (o.scrap_detail || []).slice(0, 5).map((c) => ({ name: c.cause, qty: c.qty, share: c.share })),
        source: o.sources?.scrap ? { file: o.sources.scrap.file, modified: o.sources.scrap.modified } : null };
    } catch { scrap = null; }
  }
  return {
    half, now: now.toISOString(), today: todayIso, tomorrow: tomorrowIso,
    output: { from: byRuns ? 'runs' : 'export', hours, today: hours.reduce((t, h) => t + h.done, 0), jobs_today: byRuns ? new Set(runsToday.map((r) => r.job)).size : doneToday.filter((j) => !j.time_unknown).length },
    done: { today: doneFor(todayIso), tomorrow: doneFor(tomorrowIso) },
    scrap,
  };
}

module.exports = { dashboard };
