'use strict';
// 🔧 Maintenance › Inventory: the stock report for a stretch of days (a week to review, or any dates), for one category
// or all. What each part changed by (taken out, put in, stock counts), where it started and ended, and what's low now;
// as the figures (for the page), a one-page PDF and an Excel workbook. The figures are worked out by the API from the
// parts and their stock changes (src/api.js › /maint/inv/report); this file shapes them.
const { sheet, buildBook, howSheet } = require('./xlsxbook');
const { pdf } = require('./capex');

const REASONS = { added: 'Added', used: 'Used', received: 'Received', count: 'Stock count', other: 'Other' };
const dmy = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const span = (r) => (r.from === r.to ? dmy(r.from) : `${dmy(r.from)} to ${dmy(r.to)}`);

// the figures: parts and their stock changes (each with its day: the day used, for a shelf card's, else the day entered)
function build(parts, moves, { from, to, cat = '' }) {
  const byPart = new Map(); for (const m of moves) { if (!byPart.has(m.part_id)) byPart.set(m.part_id, []); byPart.get(m.part_id).push(m); }
  // the stock a part was added with was there before anything recorded as used from it (a shelf card's days can be
  // earlier than the day the part was typed in): for the figures it counts from the day before its first change. Only the
  // figures: every change keeps its real date (m.day) for the lists and the Excel
  const dayBefore = (d) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
  for (const ms of byPart.values()) { const first = ms.filter((m) => m.reason !== 'added').reduce((a, m) => (!a || m.day < a ? m.day : a), null);
    for (const m of ms) m.calc = m.reason === 'added' && first && m.day >= first ? dayBefore(first) : m.day; }
  const rows = [];
  for (const p of parts) {
    if (cat && (p.category || 'Not sorted') !== cat) continue;
    const ms = byPart.get(p.id) || []; const inRange = ms.filter((m) => m.calc >= from && m.calc <= to);
    if (!inRange.length) continue;
    const sum = (list) => list.reduce((t, m) => t + m.change, 0);
    const start = p.quantity - sum(ms.filter((m) => m.calc >= from)); const end = p.quantity - sum(ms.filter((m) => m.calc > to));
    const out = -sum(inRange.filter((m) => m.change < 0 && m.reason !== 'count'));
    const into = sum(inRange.filter((m) => m.change > 0 && m.reason !== 'count'));
    const counted = sum(inRange.filter((m) => m.reason === 'count'));
    const machines = {}; for (const m of inRange) if (m.change < 0 && m.machine) machines[m.machine] = (machines[m.machine] || 0) - m.change;
    const low = end > 0 && p.min_qty !== null && p.min_qty !== undefined && end <= p.min_qty; // (none left: empty, not low)
    rows.push({ id: p.id, urn: p.urn, name: p.name, category: p.category || 'Not sorted', machine_group: p.machine_group, source: p.source, location: p.location,
      min_qty: p.min_qty, start, out, in: into, counted, end, low, empty: end <= 0, changes: inRange.length,
      machines: Object.entries(machines).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') });
  }
  rows.sort((a, b) => b.out - a.out || a.name.localeCompare(b.name));
  const list = moves.filter((m) => m.calc >= from && m.calc <= to && rows.some((r) => r.id === m.part_id))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id));
  const totals = { parts: rows.length, out: rows.reduce((t, r) => t + r.out, 0), in: rows.reduce((t, r) => t + r.in, 0), counted: rows.reduce((t, r) => t + r.counted, 0),
    changes: list.length, low: rows.filter((r) => r.low && !r.empty).length, empty: rows.filter((r) => r.empty).length };
  return { from, to, cat, rows, moves: list, totals };
}

// ---- Excel: the parts that changed, and every change
function workbook(r, { stamp = '' } = {}) {
  // a stamp (UTC) as an Excel date and time, in local time
  const xlDateTime = (iso) => { const t = new Date(iso); if (Number.isNaN(t.getTime())) return null; return (t.getTime() - t.getTimezoneOffset() * 60000) / 86400000 + 25569; };
  const toDate = (d) => (d ? Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000) : null);
  const sum = sheet('Stock review');
  sum.set(1, 1, 'Maintenance stock review', 'title');
  sum.set(2, 1, `${span(r)} · ${r.cat || 'All categories'} · ${r.totals.parts} part${r.totals.parts === 1 ? '' : 's'} changed${stamp ? ` · exported ${stamp}` : ''}`, 'note');
  const cols = [['Number', 'urn', 11, 'text'], ['Part', 'name', 34, 'text'], ['Category', 'category', 18, 'text'], ['Machine group', 'machine_group', 13, 'text'], ['From', 'source', 16, 'text'],
    ['Kept where', 'location', 14, 'text'], ['At the start', 'start', 11, 'int'], ['Taken out', 'out', 10, 'int'], ['Put in', 'in', 10, 'int'], ['Stock counts', 'counted', 11, 'int'],
    ['At the end', 'end', 11, 'int'], ['Reorder at', 'min_qty', 10, 'int'], ['State', 'state', 10, 'text'], ['Used on', 'machines', 30, 'wrap']];
  const H = 4; cols.forEach(([h, , w, st], i) => { sum.set(H, i + 1, h, ['int'].includes(st) ? 'headerNum' : 'header'); sum.width(i + 1, w); });
  r.rows.forEach((x, k) => cols.forEach(([, key, , st], i) => sum.set(H + 1 + k, i + 1, key === 'state' ? (x.empty ? 'Empty' : x.low ? 'Low' : '') : x[key] ?? null, st)));
  const T = H + 1 + r.rows.length;
  if (r.rows.length) { sum.set(T, 2, 'Total', 'bold'); [['out', 8], ['in', 9], ['counted', 10]].forEach(([k, c]) => sum.set(T, c, r.totals[k], 'intBold')); }
  sum.freeze = { row: H + 1, col: 3 };
  const ch = sheet('Changes');
  ch.set(1, 1, 'Every stock change', 'title'); ch.set(2, 1, `${span(r)} · ${r.cat || 'All categories'}`, 'note');
  const cc = [['Date', 'day', 12, 'date'], ['Number', 'urn', 11, 'text'], ['Part', 'name', 32, 'text'], ['Change', 'change', 9, 'int'], ['Left', 'qty_after', 8, 'int'], ['Why', 'reason', 13, 'text'],
    ['Machine', 'machine', 14, 'text'], ['Note', 'note', 36, 'wrap'], ['By', 'by_person', 16, 'text'], ['Entered', 'entered', 16, 'datetime']];
  cc.forEach(([h, , w, st], i) => { ch.set(H, i + 1, h, st === 'int' ? 'headerNum' : 'header'); ch.width(i + 1, w); });
  r.moves.forEach((m, k) => cc.forEach(([, key, , st], i) => {
    const v = key === 'day' ? toDate(m.day) : key === 'entered' ? xlDateTime(m.created_at) : key === 'reason' ? REASONS[m.reason] || m.reason : m[key];
    ch.set(H + 1 + k, i + 1, v ?? null, st);
  }));
  ch.freeze = { row: H + 1, col: 1 };
  const how = howSheet('Maintenance stock review', 'The spare parts whose stock changed between the two days, from the inventory\'s stock changes.', [
    ['Stock review', 'One row per part that changed: where it started and ended, what was taken out, put in and corrected by a stock count, and the machines it went to. Most used first.'],
    ['Changes', 'Every stock change in those days, on the date it happened: a shelf card\'s on the day used, a delivery on the day it came in. Entered is when it was typed into SITHUB (date and time).'],
    ['At the start / end', 'The stock at the start of the first day and the end of the last, worked back from today\'s stock and the changes since.'],
  ], { inputs: false });
  return buildBook([sum, ch, how], { active: 0 });
}

// ---- PDF: one page (landscape) — the totals, the most used, and the parts that changed
async function onePager(r, { stamp = '' } = {}) {
  const { pdfDoc, band, clean, BRAND, INK, MUTED } = pdf;
  const { doc, done } = pdfDoc('Maintenance stock review', true);
  const W = doc.page.width; const Hh = doc.page.height; const L = 36; const R = W - 36;
  band(doc, 'Maintenance stock review', `${span(r)} · ${r.cat || 'All categories'}`);
  // the totals, as tiles
  let y = 92;
  const tiles = [['Parts changed', r.totals.parts], ['Taken out', r.totals.out], ['Put in', r.totals.in], ['Stock counts', `${r.totals.counted > 0 ? '+' : ''}${r.totals.counted}`], ['Low now', r.totals.low], ['Empty now', r.totals.empty]];
  const tw = (R - L - 5 * 8) / 6;
  tiles.forEach(([l, v], i) => { const x = L + i * (tw + 8); const warn = (l === 'Low now' || l === 'Empty now') && Number(v) > 0;
    doc.roundedRect(x, y, tw, 44, 6).fillAndStroke(warn ? '#fff4e5' : '#f6f5fd', warn ? '#e6a23c' : '#e2def7');
    doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5).text(l.toUpperCase(), x + 9, y + 8, { width: tw - 16, lineBreak: false });
    doc.fillColor(warn ? '#9a5b00' : INK).font('Helvetica-Bold').fontSize(17).text(String(v), x + 9, y + 20, { width: tw - 16, lineBreak: false }); });
  y += 58;
  // the parts that changed, most used first; as many as fit on the page (the Excel has them all)
  const cols = [['Number', 54], ['Part', 190], ['Category', 92], ['Kept where', 70], ['Start', 40, 1], ['Out', 36, 1], ['In', 36, 1], ['Count', 40, 1], ['End', 40, 1], ['State', 40], ['Used on', R - L - 54 - 190 - 92 - 70 - 40 * 3 - 36 * 2 - 40 - 40]];
  const head = () => { let x0 = L; doc.rect(L, y, R - L, 15).fill('#edebfa'); cols.forEach(([h, w, num]) => { doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5).text(h.toUpperCase(), x0 + 4, y + 4, { width: w - 8, align: num ? 'right' : 'left', lineBreak: false }); x0 += w; }); y += 17; };
  head();
  const rowH = 13; const room = Math.floor((Hh - 46 - y) / rowH);
  const shown = r.rows.length > room ? r.rows.slice(0, room - 1) : r.rows;
  shown.forEach((x, i) => {
    if (i % 2) doc.rect(L, y - 2, R - L, rowH).fill('#faf9fe');
    const vals = [x.urn, x.name, x.category, x.location || '', x.start, x.out || '', x.in || '', x.counted ? `${x.counted > 0 ? '+' : ''}${x.counted}` : '', x.end, x.empty ? 'Empty' : x.low ? 'Low' : '', x.machines];
    let x0 = L;
    vals.forEach((v, j) => { const [hd, w, num] = cols[j];
      doc.fillColor(hd === 'State' ? (x.empty ? '#c93636' : '#9a5b00') : hd === 'Out' && v ? '#c93636' : hd === 'In' && v ? '#238446' : INK)
        .font(hd === 'Part' || hd === 'End' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).text(clean(String(v)), x0 + 4, y + 1, { width: w - 8, align: num ? 'right' : 'left', lineBreak: false, ellipsis: true });
      x0 += w; });
    y += rowH;
  });
  if (!r.rows.length) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No stock changed in these days.', L + 4, y + 2);
  if (shown.length < r.rows.length) doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(8).text(`and ${r.rows.length - shown.length} more parts, less used: every one is in the Excel export`, L + 4, y + 2);
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(`SITHUB · Maintenance stock review · ${r.totals.changes} stock change${r.totals.changes === 1 ? '' : 's'} · printed ${clean(stamp)}`, L, Hh - 26, { width: R - L, align: 'right', lineBreak: false });
  doc.end(); return done;
}

module.exports = { build, workbook, onePager, span };
