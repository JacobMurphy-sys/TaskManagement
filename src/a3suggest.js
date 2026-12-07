'use strict';
// 💡 Suggestions for the A3's commentary, from what SITHUB already knows about the week: always offered in the
// commentary editor, never written in by themselves.
//   Delays     the week's late deliveries (the OTD tab: the OTD report and those logged by hand)
//   Scraps     the week's remakes (goods consumption: cards taken with an …Err reason; else machine rejections)
//   Volumes    shipped and persoed against the week before and the last four, and the month so far at its pace
//   Investment Requests  the investments in CAPEX that are going (submitted, approved, ordered…), with where each is
//   Projects   the active projects (those the account sees), each with its next action
// Each: { id, section, label (the topic it's for; null: the section's text box), alt (where it goes on an A3 without
// that topic), title, source, lines, text (the lines together) } — each line added on its own — or, for a list,
// { …, items: [{ label, text }] }: each a topic to add, or to bring up to date where the A3 has it already.
// The text is short, to fit the A3's box, in the A3's own way of writing ("BEO - 251 Operator remake").

const kpiData = require('./kpidata');

const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('en-GB');
const kU = (v) => `${(Math.round((Number(v) || 0) * 10) / 10).toLocaleString('en-GB', { maximumFractionDigits: (Number(v) || 0) < 100 ? 1 : 0 })}k`;
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const signed = (p) => (p === null ? null : `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p)}%`);
const MONTHS = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December' };
const monthName = (m) => MONTHS[String(m || '').slice(0, 3).toLowerCase()] || String(m || '');
const shortWeek = (w) => String(w || '').replace(/^W\d\d/, 'W'); // W2648 → W48 (as the A3 says it)

// The weeks of the reporting year around this one (its list, its place in it, each one's working days: a week split at a
// month end has fewer, so weeks are compared a working day at a time), or null.
function weekContext(week) {
  const year = 2000 + Number(String(week).slice(1, 3));
  if (!kpiData.WEEK_RE.test(week)) return null;
  const vol = kpiData.weeklyVolumes(year);
  const i = vol.weeks.findIndex((w) => w.week === week);
  const days = new Map();
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86400000) {
    const d = new Date(t); if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
    const c = kpiData.weekCode(d.toISOString().slice(0, 10)); days.set(c, (days.get(c) || 0) + 1);
  }
  return i < 0 ? null : { weeks: vol.weeks, i, days: (w) => days.get(w.week) || 5 };
}

// 🚚 Delays: the week's late deliveries, the biggest first, as "customer - cards internal: reason"
function delays(week) {
  const rows = kpiData.otdRows(week);
  const total = rows.reduce((t, r) => t + (r.qty || 0), 0);
  const by = (t) => rows.filter((r) => String(r.type || '').toLowerCase() === t).reduce((s, r) => s + (r.qty || 0), 0);
  let lines;
  if (!rows.length) lines = ['No late deliveries.'];
  else {
    const groups = new Map();
    for (const r of rows) {
      const k = [r.customer || '?', String(r.type || '').toLowerCase(), String(r.reason || '').trim()].join('|');
      groups.set(k, (groups.get(k) || 0) + (r.qty || 0));
    }
    const list = [...groups.entries()].map(([k, qty]) => { const [customer, type, reason] = k.split('|'); return { customer, type, reason, qty }; }).sort((a, b) => b.qty - a.qty);
    // each late delivery (by customer, internal or external, and reason), the biggest first
    lines = [`${n0(total)} cards late (${n0(by('internal'))} internal, ${n0(by('external'))} external)`,
      ...list.slice(0, 8).map((g) => `${g.customer} - ${n0(g.qty)} ${g.type}${g.reason ? `: ${g.reason}` : ''}`)];
    if (list.length > 8) lines.push(`+ ${list.length - 8} more (${n0(list.slice(8).reduce((t, g) => t + g.qty, 0))} cards)`);
  }
  return { id: 'delays', section: 'Internal Incidents', label: 'Delays', title: 'Delays', source: 'from the OTD tab', lines, text: lines.join('\n'), count: rows.length };
}

// ♻ Scraps: the week's remakes, against the week before, then the customers with the most
function scraps(week, ctx) {
  const d = kpiData.figureDetail(week, 'scrap');
  const total = d.total || 0;
  const prevWeek = ctx && ctx.i > 0 ? ctx.weeks[ctx.i - 1] : null;
  const prev = prevWeek ? (prevWeek.scrap || 0) : null;
  let lines;
  if (!total) lines = ['No remakes booked.'];
  else {
    const reasonOf = (x) => { const r = x.reasons?.[0]?.name; return r ? String(r).split(' — ').pop() : ''; };
    const head = `${n0(total)} cards remade${d.rate !== null && d.rate !== undefined ? ` (${String(d.rate).replace(/\.?0+$/, '')}% of cards used)` : ''}${prev !== null ? `, ${n0(prev)} in ${shortWeek(prevWeek.week)}` : ''}`;
    lines = [head, ...(d.by_customer || []).slice(0, 8).map((x) => `${x.name} - ${n0(x.qty)}${reasonOf(x) ? ` ${reasonOf(x)}` : ''}`)];
  }
  return { id: 'scraps', section: 'Internal Incidents', label: 'Scraps', title: 'Scraps',
    source: d.from === 'consumption' ? 'from the goods consumption report' : 'from the machine rejections (goods consumption isn\'t read)', lines, text: lines.join('\n'), count: total };
}

// 📦 Volumes: the week against the week before and the last four; the month so far, and at that pace
function volumes(week, ctx) {
  const VOL = 'Comments / Story of the Volume Evolution'; const ALT = { section: 'Volumes / Quantities', label: null };
  const pair = (week, month) => [
    { id: 'volume-week', section: VOL, label: 'Week volume', alt: ALT, title: 'Week volume', source: 'from the shipped and perso exports', lines: week, text: week.join('\n') },
    { id: 'volume-month', section: VOL, label: 'MTD volume', alt: ALT, title: 'MTD volume', source: 'from the shipped exports', lines: month, text: month.join('\n') }];
  if (!ctx) return pair(['No volumes read for this week.'], []);
  const { weeks, i, days } = ctx; const w = weeks[i];
  const has = (x) => x && ((x.shipped_total || 0) > 0 || (x.perso_total || 0) > 0);
  if (!has(w)) return pair(['No volumes read for this week.'], []);
  const prev = i > 0 && has(weeks[i - 1]) ? weeks[i - 1] : null;
  const last4 = weeks.slice(Math.max(0, i - 4), i).filter(has);
  // compared a working day at a time (a split week has fewer days), said so when the weeks aren't alike
  const perDay = (x, k) => (x[k] || 0) / days(x);
  const avg = (k) => (last4.length ? last4.reduce((t, x) => t + perDay(x, k), 0) / last4.length : null);
  const uneven = [prev, ...last4].some((x) => x && days(x) !== days(w));
  const line = (label, k) => {
    const v = perDay(w, k);
    const parts = [prev ? `${signed(pct(v, perDay(prev, k))) ?? '—'} on ${shortWeek(prev.week)}` : null, last4.length > 1 ? `${signed(pct(v, avg(k))) ?? '—'} on the ${last4.length}-week average` : null].filter(Boolean);
    return `${label} ${kU(w[k] || 0)}${days(w) < 5 ? ` in ${days(w)} day${days(w) === 1 ? '' : 's'}` : ''}${parts.length ? ` (${parts.join(', ')}${uneven ? ', a day at a time' : ''})` : ''}`;
  };
  const lines = [`${line('Shipped', 'shipped_total')}.`, `${line('Persoed', 'perso_total')}.`];
  const month = [];
  // the month so far: its weeks up to this one, at that pace for all of them, against the month before
  const inMonth = weeks.filter((x) => x.month === w.month);
  const done = inMonth.filter((x) => weeks.indexOf(x) <= i);
  const mtd = done.reduce((t, x) => t + (x.shipped_total || 0), 0);
  const first = weeks.indexOf(inMonth[0]);
  const before = first > 0 ? weeks.filter((x) => x.month === weeks[first - 1].month) : [];
  const lastMonth = before.reduce((t, x) => t + (x.shipped_total || 0), 0);
  if (done.length < inMonth.length) {
    const dDone = done.reduce((t, x) => t + days(x), 0); const dAll = inMonth.reduce((t, x) => t + days(x), 0);
    const pace = (mtd / dDone) * dAll;
    month.push(`${monthName(w.month)} so far: ${kU(mtd)} shipped in ${dDone} of ${dAll} working days; at this pace ~${kU(pace)}${lastMonth ? ` (${monthName(before[0].month)}: ${kU(lastMonth)}, ${signed(pct(pace, lastMonth))})` : ''}.`);
  } else month.push(`${monthName(w.month)}: ${kU(mtd)} shipped${lastMonth ? ` (${monthName(before[0].month)}: ${kU(lastMonth)}, ${signed(pct(mtd, lastMonth))})` : ''}.`);
  return pair(lines, month);
}

// 💶 Investment Requests: the investments going through CAPEX (those the account sees), where each one is
const CX_ORDER = { submitted: 1, approved: 2, ordered: 3, installed: 4, on_hold: 5, rejected: 6 };
function investments(week) {
  const db = require('./db');
  const end = kpiData.weekEnd(week) || new Date().toISOString().slice(0, 10);
  const since = new Date(Date.parse(`${end}T00:00:00Z`) - 56 * 86400000).toISOString().slice(0, 10); // the last 8 weeks
  const rows = db.all(`SELECT c.id, c.title, c.status, c.approved_on, c.po_number, c.planned_date, c.updated_at,
      (SELECT s.approver FROM capex_steps s WHERE s.capex_id = c.id AND s.decision = 'pending' ORDER BY s.round DESC, s.step LIMIT 1) AS waiting
    FROM capex c WHERE c.status IN ('submitted', 'approved', 'ordered', 'installed', 'on_hold', 'rejected')`)
    // going, or settled lately (installed, rejected: shown for 8 weeks after)
    .filter((x) => !['installed', 'rejected'].includes(x.status) || String(x.updated_at).slice(0, 10) >= since)
    .sort((a, b) => CX_ORDER[a.status] - CX_ORDER[b.status] || String(b.updated_at).localeCompare(String(a.updated_at)));
  const dm = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}` : '');
  const statusText = (x) => ({
    submitted: `Waiting for approval${x.waiting ? ` (${x.waiting})` : ''}`, approved: `Approved${x.approved_on ? ` ${dm(x.approved_on)}` : ''}`,
    ordered: `Ordered${x.po_number ? ` (PO ${x.po_number})` : ''}`, installed: 'Installed', on_hold: 'On hold', rejected: 'Rejected',
  }[x.status]);
  return { id: 'investments', section: 'Investment Requests', title: 'Investment Requests', source: 'from CAPEX', items: rows.slice(0, 8).map((x) => ({ label: x.title, text: statusText(x) })), more: Math.max(0, rows.length - 8) };
}

// 🗂 Projects: the active ones (that the account sees), latest changed first, each with its next action (else its
// current phase and the next task due)
function projects() {
  const db = require('./db');
  const rows = db.all("SELECT id, name, next_action, updated_at FROM projects WHERE status = 'active' ORDER BY updated_at DESC");
  const items = rows.slice(0, 8).map((p) => {
    let text = String(p.next_action || '').trim();
    if (!text) {
      const phase = db.get("SELECT name FROM project_phases WHERE project_id = ? AND status = 'open' ORDER BY sort_order, id LIMIT 1", [p.id])?.name;
      const next = db.get("SELECT title, due_at FROM tasks WHERE project_id = ? AND status <> 'done' AND parent_id IS NULL ORDER BY due_at IS NULL, due_at LIMIT 1", [p.id]);
      text = [phase, next ? `next: ${next.title}${next.due_at ? ` (${String(next.due_at).slice(8, 10)}/${String(next.due_at).slice(5, 7)})` : ''}` : null].filter(Boolean).join(' · ');
    }
    return { label: p.name, text: text || 'Ongoing' };
  });
  return { id: 'projects', section: 'Projects', title: 'Projects', source: 'from SITHUB\'s projects', items, more: Math.max(0, rows.length - 8) };
}

function suggestions(week) {
  week = String(week || '').toUpperCase();
  const ctx = weekContext(week);
  const out = [];
  for (const f of [delays, (wk) => scraps(wk, ctx), (wk) => volumes(wk, ctx), investments, projects]) {
    try { out.push(...[].concat(f(week))); } catch (err) { out.push({ id: f.name || 'suggestion', error: err.message }); }
  }
  return out;
}

module.exports = { suggestions, delays, scraps, volumes, investments, projects };
