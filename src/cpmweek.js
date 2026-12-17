'use strict';
// 📐 CPM Weekly: the volume a week is expected to bring, this week and next (Week+1 the one that matters), built from
// what is known rather than the forecast:
//   daily work   = each customer's daily (non-renewal) cards persoed a working day over the last 8 full weeks
//                  (DailyPersoData, else the timing reports), × the week's working days — so a holiday counts;
//                  a produced job is a renewal when its work order's priority is Low (as the Production dashboard
//                  and CPM Daily say), daily otherwise (also when its work order isn't known);
//   renewals     = the renewal work orders open in the planning export now (priority Low), by their due date;
//                  this week also takes the ones already past their due date; a work order's technologies from its
//                  cards, else the customer's usual mix;
//   campaigns    = CPM Weekly's own campaigns (cpm_weekly_campaigns): a customer's flat number of cards spread
//                  over the working days between two dates, the week's part of it;
//   total        = the three, by customer and by technology (DOD / Emboss / Laser, from the card's type).
// Beside it, a figure from an external source typed in per week (cpm_weekly_external), to compare against.
// Day by day (the charts): daily work as each customer's usual day of the week (its Mondays, its Tuesdays… over the
// 8 weeks; what was persoed on a day off spread over the working days), renewals on their due date (a day off: the
// working day before; this week, any due before today: today), campaigns evenly over their working days; against what
// the machines can do that day (CPM Monthly's capacity for the week ÷ its working days, × the week's OEE: in cards).

const db = require('./db');
const cpm = require('./cpm');
const planning = require('./planning');

const HISTORY_WEEKS = 8;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const setting = (k, d) => db.get('SELECT value FROM settings WHERE key = ?', [k])?.value ?? d;
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const addDays = (day, n) => { const d = new Date(`${day}T12:00`); d.setDate(d.getDate() + n); return ymd(d); };
const isLow = (prio) => /^low/i.test(String(prio || '').trim());
const NO_TECH = 'Not known';

// a working day? (Production's days, less the holidays on Capacity), over the years asked
function workCalendar(years) {
  const work = new Set();
  for (const y of new Set(years)) for (const d of cpm.calendarOf(y)) if (d.work) work.add(d.day);
  return (day) => work.has(day);
}
const daysOf = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };

// the campaigns kept for CPM Weekly (its own list, apart from CPM Daily's)
const campaigns = () => { const c = json(setting('cpm_weekly_campaigns', '[]'), []); return Array.isArray(c) ? c : []; };
// the external figures typed in: { 'YYYY-Www': { qty, source } }
const externals = () => { const e = json(setting('cpm_weekly_external', '{}'), {}); return e && typeof e === 'object' && !Array.isArray(e) ? e : {}; };

function weekly({ today = new Date(), cards = null } = {}) {
  const todayKey = ymd(today);
  const thisWeek = cpm.weekOf(todayKey);
  const weeks = [0, 7].map((n) => { const monday = addDays(thisWeek.monday, n); return { key: cpm.weekOf(monday).key, monday, sunday: addDays(monday, 6), next: n > 0 }; });
  const histTo = addDays(thisWeek.monday, -1); const histFrom = addDays(thisWeek.monday, -7 * HISTORY_WEEKS);
  const years = [histFrom, histTo, ...weeks.map((w) => w.sunday)].map((d) => Number(d.slice(0, 4)));
  const isWork = workCalendar(years);
  const histDays = daysOf(histFrom, histTo).filter(isWork).length;

  // ---- the history: what was persoed, each job told daily or renewal by its work order's priority
  const prod = cpm.actuals(histFrom, histTo, cards, { byJob: true });
  const thisProd = cpm.actuals(thisWeek.monday, todayKey, cards, { byJob: true });
  const prioOf = new Map();
  try { for (const j of db.all('SELECT key, prio FROM plan_history_jobs WHERE last_seen >= ?', [addDays(histFrom, -60)])) prioOf.set(String(j.key).toUpperCase(), j.prio); } catch { /* no planning history */ }
  const jobPrio = (job) => { const k = String(job || '').trim().toUpperCase(); return prioOf.has(k) ? { known: true, low: isLow(prioOf.get(k)) } : { known: false, low: false }; };
  // a card whose technology isn't known (no card type, a machine running several): the customer's split on Config ›
  // Customers, as CPM Monthly uses it
  const splits = new Map();
  try { for (const c of cpm.customers()) { const sp = c.split && typeof c.split === 'object' ? Object.entries(c.split).map(([t, v]) => [cpm.normTech(t) || t, Number(v) || 0]).filter(([, v]) => v > 0) : [];
    const tot = sp.reduce((a, [, v]) => a + v, 0); if (tot) splits.set(String(c.trigram).toUpperCase(), sp.map(([t, v]) => [t, v / tot])); } } catch { /* no customers set up */ }
  const techsOf = (r) => (r.tech ? [[r.tech, 1]] : splits.get(r.trigram || '') || [[NO_TECH, 1]]);
  let histNoType = 0;
  const daily = new Map(); // TRI → tech → cards (daily work over the history)
  const byDow = new Map(); // TRI|tech → [cards on Sundays, Mondays, …] (working days) ; off: cards on days off
  const dowDays = [0, 0, 0, 0, 0, 0, 0]; for (const d of daysOf(histFrom, histTo)) if (isWork(d)) dowDays[new Date(`${d}T12:00`).getDay()]++;
  let histQty = 0; let histKnown = 0; let histRenewal = 0;
  for (const r of prod) {
    const q = Number(r.qty) || 0; if (!(q > 0)) continue;
    const p = jobPrio(r.job); histQty += q; if (p.known) histKnown += q;
    if (p.low) { histRenewal += q; continue; }
    const tri = r.trigram || '?'; if (!r.tech) histNoType += q;
    for (const [t, sh] of techsOf(r)) {
      const m = daily.get(tri) || daily.set(tri, new Map()).get(tri); m.set(t, (m.get(t) || 0) + q * sh);
      const k = `${tri}|${t}`; const x = byDow.get(k) || byDow.set(k, { dow: [0, 0, 0, 0, 0, 0, 0], off: 0 }).get(k);
      if (isWork(r.day)) x.dow[new Date(`${r.day}T12:00`).getDay()] += q * sh; else x.off += q * sh;
    }
  }
  // each customer's technology mix (its daily work), for a campaign's cards
  const mixOf = (tri) => { const m = daily.get(tri); const tot = m ? [...m.values()].reduce((a, b) => a + b, 0) : 0; return tot ? [...m].map(([t, q]) => [t, q / tot]) : [[NO_TECH, 1]]; };

  // ---- the renewals open in the planning export now (priority Low), with their cards' technologies
  let open = [];
  try { open = db.all("SELECT key, customer, qty, due, deadline, prio FROM plan_history_jobs WHERE done_at IS NULL AND qty > 0"); } catch { open = []; }
  open = open.filter((j) => isLow(j.prio));
  const lines = new Map();
  try { for (const l of db.all('SELECT key, article, qty FROM plan_history_lines WHERE key IN (SELECT key FROM plan_history_jobs WHERE done_at IS NULL)')) (lines.get(l.key) || lines.set(l.key, []).get(l.key)).push(l); } catch { /* no lines */ }
  const techSplit = (j) => {
    const ls = lines.get(j.key) || []; const out = new Map(); let tot = 0;
    for (const l of ls) { const t = cpm.normTech(cards?.get(planning.axKey(l.article))?.type) || NO_TECH; const q = Number(l.qty) || 0; out.set(t, (out.get(t) || 0) + q); tot += q; }
    if (!tot) return mixOf(String(j.customer || '?').toUpperCase()).map(([t, sh]) => [t, sh * (Number(j.qty) || 0)]); // its cards not known: the customer's usual mix
    return [...out].map(([t, q]) => [t, (q / tot) * (Number(j.qty) || 0)]);
  };
  const undated = open.filter((j) => !String(j.due || j.deadline || '').slice(0, 10));

  // a customer's daily cards on a working day: its usual for that day of the week (+ its days-off work spread over the
  // working days); a day of the week with no working day in the history: its average working day
  const dailyOn = (tri, t, day) => { const x = byDow.get(`${tri}|${t}`); if (!x || !histDays) return 0; const dw = new Date(`${day}T12:00`).getDay();
    const base = dowDays[dw] ? x.dow[dw] / dowDays[dw] : x.dow.reduce((a, b) => a + b, 0) / histDays; return base + x.off / histDays; };
  // what the machines can do: CPM Monthly's capacity for the week (cards at full speed), a working day's part, × the
  // week's OEE (the forecast's cards ÷ the capacity they need), so it compares with cards
  const capOf = new Map(); let capNote = null;
  for (const y of new Set(weeks.map((w) => Number(w.monday.slice(0, 4))).concat(weeks.map((w) => Number(w.sunday.slice(0, 4)))))) {
    let c = null; try { c = cpm.compute({ year: y, period: 'week', useFlex: true, cards }); } catch (err) { capNote = err.message; continue; }
    for (const P of c.periods || []) { const o = capOf.get(P.key) || capOf.set(P.key, { workdays: 0, techs: {} }).get(P.key); o.workdays += P.workdays || 0;
      for (const [t, x] of Object.entries(P.techs || {})) { const z = o.techs[t] || (o.techs[t] = { capacity: 0, need: 0, demand: 0 }); z.capacity += x.capacity || 0; z.need += x.need || 0; z.demand += x.demand || 0; } }
    capOf.oee = Number(c.oee_fallback) || capOf.oee || null;
  }
  const capDay = (wk, t) => { const o = capOf.get(wk); const z = o?.techs[t]; if (!z || !o.workdays || !(z.capacity > 0)) return null;
    const oee = z.need > 0 ? z.demand / z.need : capOf.oee || 1; return { cards: (z.capacity / o.workdays) * oee, oee }; };

  const camps = campaigns(); const ext = externals();
  const techs = new Set(cpm.TECHS || ['DOD', 'Emboss', 'Laser']);
  const out = weeks.map((w) => {
    const days = daysOf(w.monday, w.sunday); const workdays = days.filter(isWork).length;
    const cust = new Map(); // TRI → { daily, renewals, campaigns, byTech }
    const row = (tri) => cust.get(tri) || cust.set(tri, { trigram: tri, daily: 0, renewals: 0, overdue: 0, campaigns: 0, byTech: {} }).get(tri);
    const add = (tri, part, t, q) => { if (!(q > 0)) return; const r = row(tri); r[part] += q; techs.add(t); r.byTech[t] = r.byTech[t] || { daily: 0, renewals: 0, campaigns: 0 }; r.byTech[t][part === 'overdue' ? 'renewals' : part] += q; };
    // day by day: TRI-less, per technology — { day, work, techs: { t: { daily, renewals, campaigns } } }
    const perDay = days.map((day) => ({ day, work: isWork(day), techs: {} }));
    const atDay = (day, t, part, q) => { const P = perDay.find((x) => x.day === day); if (!P || !(q > 0)) return; const z = P.techs[t] || (P.techs[t] = { daily: 0, renewals: 0, campaigns: 0, actual: 0 }); z[part] += q; };
    // daily work: each customer's usual day of the week, on each working day
    for (const [tri, m] of daily) for (const t of m.keys()) for (const day of days) if (isWork(day)) { const q = dailyOn(tri, t, day); add(tri, 'daily', t, q); atDay(day, t, 'daily', q); }
    // a renewal's day: its due date, a day off: the working day before (else after) in the week; this week, any due
    // before today: today (or the next working day)
    const firstWork = (from) => days.find((x) => x >= from && isWork(x)) || days.find(isWork) || w.monday;
    const dayFor = (due) => { if (!w.next && due < todayKey) return firstWork(todayKey); const inW = due < w.monday ? w.monday : due;
      const before = [...days].reverse().find((x) => x <= inW && isWork(x)); return before || firstWork(inW); };
    // renewals due this week (this week: also the ones past their due date, still open)
    let jobs = 0;
    for (const j of open) {
      const due = String(j.due || j.deadline || '').slice(0, 10); if (!due) continue;
      const inWeek = due >= w.monday && due <= w.sunday; const late = !w.next && due < w.monday;
      if (!inWeek && !late) continue; jobs++;
      const tri = String(j.customer || '?').toUpperCase();
      const on = dayFor(due); for (const [t, q] of techSplit(j)) { add(tri, 'renewals', t, q); atDay(on, t, 'renewals', q); if (late) row(tri).overdue += q; }
    }
    // campaigns: the week's part of each, on the customer's technology mix
    const campList = [];
    for (const c of camps) {
      if (c.off) continue; const qty = Number(c.qty) || 0; const tri = String(c.customer || '').trim().toUpperCase();
      if (!(qty > 0) || !tri || !/^\d{4}-\d{2}-\d{2}$/.test(String(c.from || ''))) continue;
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(c.to || '')) ? c.to : c.from;
      const span = daysOf(c.from, to); const yrs = new Set(span.map((d) => Number(d.slice(0, 4))));
      const isW = [...yrs].every((y) => years.includes(y)) ? isWork : workCalendar([...yrs]);
      const all = span.filter(isW).length; const here = span.filter((d) => d >= w.monday && d <= w.sunday && isW(d)).length;
      if (!all || !here) continue;
      const part = (qty / all) * here;
      for (const [t, sh] of mixOf(tri)) { add(tri, 'campaigns', t, part * sh); for (const day of span) if (day >= w.monday && day <= w.sunday && isW(day)) atDay(day, t, 'campaigns', (part * sh) / here); }
      campList.push({ name: c.name || 'Campaign', customer: tri, kind: c.kind === 'renewal' ? 'renewal' : 'daily', qty: part, days: here });
    }
    const customers = [...cust.values()].map((r) => ({ ...r, total: r.daily + r.renewals + r.campaigns })).filter((r) => r.total > 0.5).sort((a, b) => b.total - a.total);
    const byTech = {};
    for (const r of customers) for (const [t, x] of Object.entries(r.byTech)) { const b = byTech[t] || (byTech[t] = { daily: 0, renewals: 0, campaigns: 0, total: 0 }); b.daily += x.daily; b.renewals += x.renewals; b.campaigns += x.campaigns; b.total += x.daily + x.renewals + x.campaigns; }
    const sum = (k) => customers.reduce((a, r) => a + r[k], 0);
    // this week so far: what was persoed from Monday to today
    let produced = null;
    if (!w.next) { produced = { daily: 0, renewals: 0, total: 0, workdays_done: days.filter((d) => d <= todayKey && isWork(d)).length }; for (const r of thisProd) { const q = Number(r.qty) || 0; if (!(q > 0)) continue; produced.total += q; if (jobPrio(r.job).low) produced.renewals += q; else produced.daily += q; } }
    if (!w.next) for (const r of thisProd) { const q = Number(r.qty) || 0; if (q > 0) for (const [t, sh] of techsOf(r)) atDay(r.day, t, 'actual', q * sh); }
    const capacity = {}; for (const t of techs) { const c = capDay(w.key, t); if (c) capacity[t] = c; }
    const e = ext[w.key];
    return {
      key: w.key, monday: w.monday, sunday: w.sunday, next: w.next, workdays,
      daily: sum('daily'), renewals: sum('renewals'), overdue: sum('overdue'), renewal_jobs: jobs, campaigns: sum('campaigns'), total: sum('total'),
      byTech, customers, campaign_parts: campList, produced, days: perDay, capacity,
      external: e && Number(e.qty) > 0 ? { qty: Number(e.qty), source: String(e.source || '') } : null,
    };
  });
  const order = ['DOD', 'Emboss', 'Laser'];
  return {
    weeks: out, today: todayKey,
    techs: [...techs].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b)).filter((t) => out.some((w) => w.byTech[t])),
    history: { from: histFrom, to: histTo, weeks: HISTORY_WEEKS, workdays: histDays, cards: histQty, renewal_cards: histRenewal, matched: histQty ? histKnown / histQty : 0, no_type: histQty ? histNoType / histQty : 0, split_customers: splits.size,
      source: require('./persodata').has() ? 'DailyPersoData' : 'the timing reports' },
    capacity_note: capNote,
    undated_renewals: { jobs: undated.length, cards: undated.reduce((a, j) => a + (Number(j.qty) || 0), 0) },
    campaigns: camps, cards: !!cards,
    work_days: String(setting('plan_days', '1,2,3,4,5')).split(',').map(Number), holidays: String(setting('cpm_holidays', '')).split(/[\s,;]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)),
  };
}

module.exports = { weekly, HISTORY_WEEKS };
