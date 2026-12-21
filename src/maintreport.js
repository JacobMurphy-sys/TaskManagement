'use strict';
// Maintenance › Ticket reports: what the machine tickets say over a period — the trend (raised, closed, the open
// backlog, days to close), Paretos (by machine, area or fault type, counted in tickets or downtime hours), each
// machine's record (and the spare parts used on it, from the Inventory) and one machine's history.
//
//   report(items, moves, { months, machine, today }) -> { period, kpis, trend, pareto, machines, unread }
//   history(items, moves, machine) -> { machine, tickets, parts, kpis }
//   downtimeHours("4 h") -> 4 · workbook(report) -> Buffer
// items: maint_issues rows; moves: maint_stock "used" rows with the part ({ machine, n, day, urn, name, unit_cost })

const DAY = 86400000;
const ms = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const days = (a, b) => (a && b ? Math.max(0, Math.round((ms(b) - ms(a)) / DAY)) : null);
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ');
const key = (s) => norm(s).toLowerCase();
const round1 = (v) => Math.round(v * 10) / 10;
const avg = (list) => (list.length ? round1(list.reduce((t, v) => t + v, 0) / list.length) : null);

// "4 h", "4h", "1.5 hours", "1h30", "45 min", "90 minutes", "a shift" (8 h), "half a shift", "2 days" (24 h each),
// "none" / "0": 0; anything else: null (counted as not read, never guessed)
function downtimeHours(text) {
  const s = String(text ?? '').trim().toLowerCase().replace(',', '.'); if (!s) return null;
  if (/^(none|no|nil|0|-|no downtime)$/.test(s)) return 0;
  let m = s.match(/^(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(\d+)\s*(?:m(?:in(?:ute)?s?)?)?$/); if (m) return round1(+m[1] + +m[2] / 60);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours)$/); if (m) return round1(+m[1]);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)$/); if (m) return round1(+m[1] / 60);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(d|day|days)$/); if (m) return round1(+m[1] * 24);
  m = s.match(/^(?:(\d+(?:\.\d+)?)|an?|one)\s*shifts?$/); if (m) return round1((m[1] ? +m[1] : 1) * 8);
  if (/^half an? shift$/.test(s)) return 4;
  if (/^half an? hour$/.test(s)) return 0.5;
  m = s.match(/^(\d+(?:\.\d+)?)$/); if (m) return round1(+m[1]); // a bare number: hours
  return null;
}

const monthKey = (d) => d.slice(0, 7);
const monthsBetween = (from, to) => { const out = []; let y = +from.slice(0, 4); let mo = +from.slice(5, 7); const ey = +to.slice(0, 4); const em = +to.slice(5, 7);
  while (y < ey || (y === ey && mo <= em)) { out.push(`${y}-${String(mo).padStart(2, '0')}`); mo++; if (mo > 12) { mo = 1; y++; } } return out; };
const monthEnd = (m) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)); return d.toISOString().slice(0, 10); };

// one ticket with what the report needs
function enrich(x, today) {
  const dt = downtimeHours(x.downtime);
  return { ...x, fault_type: norm(x.fault_type) || null, machine: norm(x.machine) || null, area: norm(x.area) || null, downtime_h: dt, downtime_unread: !!norm(x.downtime) && dt === null,
    to_restore: days(x.reported_date, x.restored_date), to_close: x.status === 'closed' ? days(x.reported_date, x.completion_date) : null,
    overdue: x.status !== 'closed' && !!x.target_date && x.target_date < today };
}

// a Pareto: groups biggest first, each with its share and the running total; none: "Not given"
function pareto(list, by, measure) {
  const g = new Map();
  for (const x of list) { const k = x[by] || 'Not given'; const v = measure === 'downtime' ? x.downtime_h || 0 : 1; const e = g.get(k) || { name: k, n: 0, value: 0 }; e.n++; e.value += v; g.set(k, e); }
  const rows = [...g.values()].filter((e) => e.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const total = rows.reduce((t, e) => t + e.value, 0); let cum = 0;
  return { total: round1(total), rows: rows.map((e) => { cum += e.value; return { name: e.name, n: e.n, value: round1(e.value), share: total ? e.value / total : 0, cum: total ? cum / total : 0 }; }) };
}

// repeats: a ticket on the same machine and area as one reported in the 30 days before it
function markRepeats(list) {
  const by = new Map(); for (const x of [...list].sort((a, b) => a.reported_date.localeCompare(b.reported_date) || a.id - b.id)) {
    if (!x.machine) continue; const k = `${key(x.machine)}|${key(x.area)}`; const prev = by.get(k);
    x.repeat = !!prev && days(prev.reported_date, x.reported_date) <= 30; if (x.repeat) x.repeat_of = prev.ref; by.set(k, x);
  }
  return list;
}

function report(items0, moves, { months = 12, machine = '', today = new Date().toISOString().slice(0, 10) } = {}) {
  const all = markRepeats(items0.map((x) => enrich(x, today)));
  const m = Number(months) > 0 ? Math.min(60, Math.round(Number(months))) : 0; // 0: all
  const first = all.reduce((a, x) => (x.reported_date < a ? x.reported_date : a), today);
  const from = m ? (() => { const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 - (m - 1), 1)); return d.toISOString().slice(0, 10); })() : `${first.slice(0, 7)}-01`;
  const mach = key(machine); const onMachine = (x) => !mach || key(x.machine) === mach;
  const items = all.filter(onMachine);
  const raised = items.filter((x) => x.reported_date >= from && x.reported_date <= today);
  const closed = items.filter((x) => x.status === 'closed' && x.completion_date && x.completion_date >= from && x.completion_date <= today);
  const restored = items.filter((x) => x.restored_date && x.restored_date >= from && x.restored_date <= today);
  const openNow = items.filter((x) => x.status !== 'closed');
  const kpis = { raised: raised.length, closed: closed.length, open: openNow.length, overdue: openNow.filter((x) => x.overdue).length,
    days_to_restore: avg(restored.map((x) => x.to_restore).filter((v) => v !== null)), days_to_close: avg(closed.map((x) => x.to_close).filter((v) => v !== null)),
    downtime_h: round1(raised.reduce((t, x) => t + (x.downtime_h || 0), 0)), repeats: raised.filter((x) => x.repeat).length,
    critical: raised.filter((x) => x.priority >= 4).length };
  // month by month: raised, closed, open at the month's end, days to close (of those closed in it)
  const trend = monthsBetween(from, today).map((mk) => {
    const end = monthEnd(mk) < today ? monthEnd(mk) : today;
    const cl = closed.filter((x) => monthKey(x.completion_date) === mk);
    return { month: mk, raised: raised.filter((x) => monthKey(x.reported_date) === mk).length, closed: cl.length,
      backlog: items.filter((x) => x.reported_date <= end && !(x.status === 'closed' && x.completion_date && x.completion_date <= end)).length,
      days_to_close: avg(cl.map((x) => x.to_close).filter((v) => v !== null)), downtime_h: round1(raised.filter((x) => monthKey(x.reported_date) === mk).reduce((t, x) => t + (x.downtime_h || 0), 0)) };
  });
  const par = {}; for (const by of ['machine', 'area', 'fault_type']) par[by] = { tickets: pareto(raised, by, 'tickets'), downtime: pareto(raised, by, 'downtime') };
  // each machine: its tickets in the period, open now, days to close, downtime, repeats, the area most often, parts used
  const used = moves.filter((u) => u.day >= from && u.day <= today);
  const mset = new Map(); for (const x of raised) if (x.machine) mset.set(key(x.machine), x.machine);
  for (const x of openNow) if (x.machine) mset.set(key(x.machine), x.machine);
  if (mach) for (const [k, v] of [...mset]) if (k !== mach) mset.delete(k);
  const machines = [...mset].map(([k, name]) => {
    const r = raised.filter((x) => key(x.machine) === k); const c = closed.filter((x) => key(x.machine) === k);
    const areas = new Map(); for (const x of r) if (x.area) areas.set(x.area, (areas.get(x.area) || 0) + 1);
    const top = [...areas].sort((a, b) => b[1] - a[1])[0];
    const pu = used.filter((u) => key(u.machine) === k);
    return { machine: name, raised: r.length, open: openNow.filter((x) => key(x.machine) === k).length, days_to_close: avg(c.map((x) => x.to_close).filter((v) => v !== null)),
      downtime_h: round1(r.reduce((t, x) => t + (x.downtime_h || 0), 0)), repeats: r.filter((x) => x.repeat).length, top_area: top ? `${top[0]} (${top[1]})` : null,
      last: r.reduce((a, x) => (!a || x.reported_date > a ? x.reported_date : a), null), parts_units: pu.reduce((t, u) => t + u.n, 0),
      parts_value: round1(pu.reduce((t, u) => t + (u.unit_cost ? u.n * u.unit_cost : 0), 0)) };
  }).sort((a, b) => b.raised - a.raised || b.downtime_h - a.downtime_h || a.machine.localeCompare(b.machine));
  const unread = raised.filter((x) => x.downtime_unread).map((x) => ({ id: x.id, ref: x.ref, downtime: x.downtime }));
  const tickets = raised.sort((a, b) => b.reported_date.localeCompare(a.reported_date) || b.id - a.id)
    .map((x) => ({ id: x.id, ref: x.ref, reported_date: x.reported_date, machine: x.machine, area: x.area, fault_type: x.fault_type, description: x.description, priority: x.priority, status: x.status,
      downtime: x.downtime, downtime_h: x.downtime_h, to_restore: x.to_restore, to_close: x.to_close, repeat: !!x.repeat, repeat_of: x.repeat_of || null, root_cause: x.root_cause || null }));
  return { period: { from, to: today, months: m, machine: machine || null }, kpis, trend, pareto: par, machines, unread, tickets };
}

// one machine, all its tickets (newest first) and the spare parts used on it
function history(items0, moves, machine, today = new Date().toISOString().slice(0, 10)) {
  const k = key(machine);
  const t = markRepeats(items0.map((x) => enrich(x, today))).filter((x) => key(x.machine) === k).sort((a, b) => b.reported_date.localeCompare(a.reported_date) || b.id - a.id);
  const pm = new Map(); for (const u of moves.filter((x) => key(x.machine) === k)) { const e = pm.get(u.urn) || { urn: u.urn, name: u.name, units: 0, value: 0, last: null }; e.units += u.n; e.value += u.unit_cost ? u.n * u.unit_cost : 0; if (!e.last || u.day > e.last) e.last = u.day; pm.set(u.urn, e); }
  const closedT = t.filter((x) => x.to_close !== null);
  return { machine: t[0]?.machine || norm(machine), kpis: { tickets: t.length, open: t.filter((x) => x.status !== 'closed').length, days_to_close: avg(closedT.map((x) => x.to_close)),
    downtime_h: round1(t.reduce((s, x) => s + (x.downtime_h || 0), 0)), repeats: t.filter((x) => x.repeat).length, first: t.length ? t[t.length - 1].reported_date : null },
  tickets: t.map((x) => ({ id: x.id, ref: x.ref, reported_date: x.reported_date, area: x.area, fault_type: x.fault_type, description: x.description, priority: x.priority, status: x.status,
    downtime: x.downtime, downtime_h: x.downtime_h, root_cause: x.root_cause, corrective: x.corrective, prevention: x.prevention, to_restore: x.to_restore, to_close: x.to_close, repeat: !!x.repeat, repeat_of: x.repeat_of || null })),
  parts: [...pm.values()].map((e) => ({ ...e, value: round1(e.value) })).sort((a, b) => b.units - a.units) };
}

// ---- Excel: the report as it is on screen
function workbook(r, { stamp = '' } = {}) {
  const { sheet, buildBook, howSheet } = require('./xlsxbook');
  const label = `${r.period.from} to ${r.period.to}${r.period.machine ? ` · ${r.period.machine}` : ''}`;
  const sum = sheet('Summary'); sum.width(1, 34).width(2, 14);
  sum.set(1, 1, 'Maintenance ticket report', 'title'); sum.set(2, 1, `${label}${stamp ? ` · exported ${stamp}` : ''}`, 'note');
  const K = r.kpis; [['Tickets raised', K.raised], ['Tickets closed', K.closed], ['Open now', K.open], ['Overdue now', K.overdue], ['Critical raised', K.critical],
    ['Average days to restore production', K.days_to_restore], ['Average days to close', K.days_to_close], ['Downtime (hours)', K.downtime_h], ['Repeat issues (same machine and area within 30 days)', K.repeats]]
    .forEach(([l, v], i) => { sum.set(4 + i, 1, l, 'bold'); sum.set(4 + i, 2, v ?? '', typeof v === 'number' && !Number.isInteger(v) ? 'dec' : 'int'); });
  const tr = sheet('Trend'); const TH = ['Month', 'Raised', 'Closed', 'Open at month end', 'Days to close (avg)', 'Downtime (h)'];
  [12, 10, 10, 16, 16, 13].forEach((w, i) => tr.width(i + 1, w)); TH.forEach((h, i) => tr.set(1, i + 1, h, 'header'));
  r.trend.forEach((x, i) => { const row = 2 + i; tr.set(row, 1, x.month, 'text'); tr.set(row, 2, x.raised, 'int'); tr.set(row, 3, x.closed, 'int'); tr.set(row, 4, x.backlog, 'int'); tr.set(row, 5, x.days_to_close ?? '', 'dec'); tr.set(row, 6, x.downtime_h, 'dec'); });
  if (r.trend.length) {
    const last = 1 + r.trend.length;
    tr.charts.push({ title: 'Tickets raised and closed, and the open backlog', cats: `'Trend'!$A$2:$A$${last}`, fmt: '0', from: [7, 1], to: [18, 20],
      series: [{ name: 'Raised', ref: `'Trend'!$B$2:$B$${last}`, kind: 'bar', color: 'C0392B' }, { name: 'Closed', ref: `'Trend'!$C$2:$C$${last}`, kind: 'bar', color: '16A085' },
        { name: 'Open at month end', ref: `'Trend'!$D$2:$D$${last}`, kind: 'line', color: '7382E6', markers: true }] });
  }
  const pa = sheet('Pareto'); let row = 1; [24, 10, 12, 10, 12].forEach((w, i) => pa.width(i + 1, w));
  for (const [by, title] of [['machine', 'By machine'], ['area', 'By area / module'], ['fault_type', 'By fault type']]) {
    pa.set(row, 1, title, 'section'); for (let c = 2; c <= 5; c++) pa.set(row, c, '', 'section'); row++;
    ['Name', 'Tickets', 'Share', 'Downtime (h)', 'Cumulative'].forEach((h, i) => pa.set(row, i + 1, h, 'header')); row++;
    const dt = new Map(r.pareto[by].downtime.rows.map((x) => [x.name, x.value]));
    for (const x of r.pareto[by].tickets.rows) { pa.set(row, 1, x.name, 'text'); pa.set(row, 2, x.n, 'int'); pa.set(row, 3, x.share, 'pct'); pa.set(row, 4, dt.get(x.name) ?? 0, 'dec'); pa.set(row, 5, x.cum, 'pct'); row++; }
    row++;
  }
  const ma = sheet('Machines'); const MH = ['Machine', 'Raised', 'Open now', 'Days to close (avg)', 'Downtime (h)', 'Repeats', 'Most often', 'Last ticket', 'Parts used (units)', 'Parts used (value)'];
  [20, 9, 10, 16, 13, 9, 22, 12, 15, 15].forEach((w, i) => ma.width(i + 1, w)); MH.forEach((h, i) => ma.set(1, i + 1, h, 'header'));
  r.machines.forEach((x, i) => { const rr = 2 + i; [x.machine, x.raised, x.open, x.days_to_close ?? '', x.downtime_h, x.repeats, x.top_area || '', x.last || '', x.parts_units, x.parts_value || '']
    .forEach((v, c) => ma.set(rr, c + 1, v, [3, 4].includes(c) ? 'dec' : c === 9 ? 'money' : typeof v === 'number' ? 'int' : 'text')); });
  const tk = sheet('Tickets'); const KH = ['Issue ID', 'Reported', 'Machine', 'Area / module', 'Fault type', 'Issue', 'Status', 'Downtime', 'Downtime (h)', 'Days to restore', 'Days to close', 'Repeat of', 'Root cause'];
  [11, 11, 16, 16, 16, 44, 11, 12, 12, 13, 12, 11, 40].forEach((w, i) => tk.width(i + 1, w)); KH.forEach((h, i) => tk.set(1, i + 1, h, 'header'));
  r.tickets.forEach((x, i) => { const rr = 2 + i; [x.ref, x.reported_date, x.machine || '', x.area || '', x.fault_type || '', x.description, x.status, x.downtime || '', x.downtime_h ?? '', x.to_restore ?? '', x.to_close ?? '', x.repeat_of || '', x.root_cause || '']
    .forEach((v, c) => tk.set(rr, c + 1, v, [8].includes(c) ? 'dec' : [9, 10].includes(c) ? 'int' : c === 5 || c === 12 ? 'wrap' : 'text')); });
  tk.freeze = { row: 2, col: 2 };
  const how = howSheet('Maintenance ticket report', `The machine tickets over ${label}, as SITHUB showed them when exported.`, [
    ['Summary', 'Tickets raised and closed in the period, open and overdue now, the average days from reported to production restored and to closed, the downtime and the repeats.'],
    ['Trend', 'Each month: tickets raised, closed, still open at the month\'s end, the average days to close those closed in it, and the downtime; with a chart.'],
    ['Pareto', 'The tickets raised in the period by machine, by area and by fault type, biggest first, with each one\'s share and the running total, and the downtime hours.'],
    ['Machines', 'Each machine: tickets, open now, days to close, downtime, repeats, the area most often, and the spare parts used on it (from the Inventory).'],
    ['Tickets', 'Every ticket raised in the period.'],
    ['Downtime', 'Read from each ticket\'s Downtime impact as hours: "4 h", "45 min", "1h30", "a shift" (8 h), "2 days" (24 h a day). One that can\'t be read is left out of the hours.'],
    ['Repeats', 'A ticket on the same machine and area as another reported in the 30 days before it.'],
  ], { inputs: false });
  return buildBook([sum, tr, pa, ma, tk, how]);
}

module.exports = { report, history, downtimeHours, workbook };
