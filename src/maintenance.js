'use strict';
// 🔧 Production › Maintenance: the machine issues register. Each issue has a permanent ref (MNT-0001, written on the
// paper form) and goes through four stages: restore production, find the root cause, correct & prevent, verify
// effectiveness. The stage follows what's been filled in (an override can set it by hand); the status (open, in
// progress, on hold, closed) is set by hand. Exports: the register as Excel, and as a PDF list.
const { sheet, buildBook, howSheet } = require('./xlsxbook');
const { pdf } = require('./capex');

const STATUS = { open: 'Open', in_progress: 'In progress', on_hold: 'On hold', closed: 'Closed' };
const PRIORITY = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Critical' };
const STAGES = { restore: 'Restore production', root_cause: 'Find root cause', correct: 'Correct & prevent', verify: 'Verify effectiveness', done: 'Verified' };
const REQUIRED = { description: 'Issue description', reported_date: 'Reported date' };
const FIELDS = ['description', 'machine', 'area', 'fault_type', 'reported_date', 'reported_by', 'priority', 'owner', 'target_date', 'status', 'stage_override', 'progress', 'downtime',
  'impact', 'immediate_action', 'restored_date', 'root_cause', 'corrective', 'prevention', 'verification', 'next_action', 'next_action_date', 'completion_date', 'project_id', 'progress_notes'];
const DATES = ['reported_date', 'target_date', 'restored_date', 'next_action_date', 'completion_date'];
// the kinds of fault offered (others can be typed)
const FAULT_TYPES = ['Mechanical', 'Electrical', 'Pneumatic / hydraulic', 'Software / controls', 'Wear / consumable', 'Operator / setup', 'Material', 'Other'];

const has = (v) => v !== null && v !== undefined && String(v).trim() !== '';
// where it stands: what's been filled in, unless set by hand
function stage(x) {
  if (x.stage_override && STAGES[x.stage_override]) return x.stage_override;
  if (!has(x.restored_date)) return 'restore';
  if (!has(x.root_cause)) return 'root_cause';
  if (!has(x.corrective) && !has(x.prevention)) return 'correct';
  if (!has(x.verification)) return 'verify';
  return 'done';
}
const today = () => new Date().toISOString().slice(0, 10);
// calendar days since it was reported (to when it was completed, once closed)
function age(x, now = today()) {
  if (!x.reported_date) return null;
  const end = x.status === 'closed' && x.completion_date ? x.completion_date : now;
  return Math.max(0, Math.round((Date.UTC(...end.split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0))) - Date.UTC(...x.reported_date.split('-').map((v, i) => Number(v) - (i === 1 ? 1 : 0)))) / 86400000));
}
const shape = (x) => (x ? { ...x, stage: stage(x), age_days: age(x) } : x);

// the fields as sent, checked; current: the issue as it is (when changing one)
class FieldError extends Error {}
function fieldsOf(body, current = null) {
  const f = {};
  for (const k of FIELDS) if (body[k] !== undefined) f[k] = body[k] === '' ? null : body[k];
  for (const k of ['description', 'machine', 'area', 'fault_type', 'reported_by', 'owner', 'downtime', 'impact', 'immediate_action', 'root_cause', 'corrective', 'prevention', 'verification', 'next_action', 'progress_notes']) {
    if (f[k] !== undefined && f[k] !== null) f[k] = String(f[k]).trim().slice(0, 10000) || null;
  }
  for (const k of DATES) if (f[k] !== undefined && f[k] !== null) { const v = String(f[k]).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new FieldError(`${k.replace(/_/g, ' ')}: a date (YYYY-MM-DD)`); f[k] = v; }
  if (f.priority !== undefined && f.priority !== null) { f.priority = Number(f.priority); if (!(f.priority >= 1 && f.priority <= 4)) throw new FieldError('Priority is 1–4'); }
  if (f.progress !== undefined && f.progress !== null) { const n = Math.round(Number(f.progress)); if (!Number.isFinite(n) || n < 0 || n > 100) throw new FieldError('Progress is 0–100%'); f.progress = n; }
  if (f.status !== undefined && f.status !== null && !STATUS[f.status]) throw new FieldError('Unknown status');
  if (f.status === null) delete f.status;
  if (f.stage_override !== undefined && f.stage_override !== null && !STAGES[f.stage_override]) throw new FieldError('Unknown stage');
  if (f.project_id !== undefined) f.project_id = f.project_id ? Number(f.project_id) : null;
  if (!current && !f.reported_date) f.reported_date = today();
  const missing = Object.entries(REQUIRED).filter(([k]) => (current ? k in f && !has(f[k]) : !has(f[k]))).map(([, l]) => l);
  // a machine ticket is on a machine (or whatever it's on: a building, a utility, typed): needed on a new one, and kept
  if (!current ? !has(f.machine) : 'machine' in f && !has(f.machine) && has(current.machine)) missing.push('Machine');
  if (missing.length) throw new FieldError(`Needed: ${missing.join(', ')}`);
  // dates that go together: reported not in the future; restored and completed not before it was reported
  const rep = f.reported_date ?? current?.reported_date;
  if ('reported_date' in f && f.reported_date && f.reported_date > today()) throw new FieldError(`Reported date: ${f.reported_date} is in the future`);
  for (const [k, l] of [['restored_date', 'Production restored'], ['completion_date', 'Completion date']]) {
    const v = k in f ? f[k] : null; if (rep && v && v < rep) throw new FieldError(`${l}: ${v} is before it was reported (${rep})`);
  }
  // closed: completed that day unless a date's given; reopened: no longer completed
  const status = f.status ?? current?.status ?? 'open';
  if (status === 'closed' && !has(f.completion_date ?? current?.completion_date)) f.completion_date = today();
  if (f.status && f.status !== 'closed' && current?.status === 'closed' && f.completion_date === undefined) f.completion_date = null;
  // closing makes it 100% done, also when the form sends its progress box along; once closed, a changed % is kept
  const closing = f.status === 'closed' && current?.status !== 'closed';
  if (status === 'closed' && (closing || f.progress === undefined) && (f.progress ?? current?.progress ?? 0) < 100) f.progress = 100;
  return f;
}

// ---- Excel: the register, every field
function workbook(items, { stamp = '' } = {}) {
  const reg = sheet('Issues');
  const cols = [['Issue ID', 'ref', 11, 'text'], ['Machine', 'machine', 16, 'inputText'], ['Area / module', 'area', 16, 'inputText'], ['Fault type', 'fault_type', 16, 'inputText'], ['Issue description', 'description', 44, 'inputWrap'],
    ['Reported', 'reported_date', 12, 'inputDate'], ['Reported by', 'reported_by', 16, 'inputText'], ['Priority', 'priority', 10, 'inputText'], ['Owner', 'owner', 16, 'inputText'],
    ['Target date', 'target_date', 12, 'inputDate'], ['Status', 'status', 12, 'inputText'], ['Stage', 'stage', 18, 'text'], ['Progress %', 'progress', 10, 'int'], ['Age (days)', 'age_days', 10, 'int'],
    ['Downtime impact', 'downtime', 16, 'inputText'], ['Production / quality / customer impact', 'impact', 36, 'inputWrap'], ['Immediate / short-term action', 'immediate_action', 36, 'inputWrap'],
    ['Production restored', 'restored_date', 12, 'inputDate'], ['Root cause', 'root_cause', 36, 'inputWrap'], ['Corrective measures / permanent solution', 'corrective', 36, 'inputWrap'],
    ['Prevention of recurrence', 'prevention', 36, 'inputWrap'], ['Effectiveness verification / evidence', 'verification', 36, 'inputWrap'], ['Next action', 'next_action', 30, 'inputWrap'],
    ['Next action date', 'next_action_date', 12, 'inputDate'], ['Completion date', 'completion_date', 12, 'inputDate'], ['Linked improvement project', 'project_name', 22, 'text'], ['Progress notes', 'progress_notes', 36, 'inputWrap']];
  reg.set(1, 1, 'Maintenance issues', 'title');
  reg.set(2, 1, `${items.length} issue${items.length === 1 ? '' : 's'}${stamp ? ` · exported ${stamp}` : ''}`, 'note');
  const H = 4; cols.forEach(([h, , w], i) => { reg.set(H, i + 1, h, 'header'); reg.width(i + 1, w); });
  const toDate = (d) => (d ? Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000) : null);
  items.forEach((x0, k) => {
    const x = shape(x0); const r = H + 1 + k;
    cols.forEach(([, key, , st], i) => {
      let v = x[key];
      if (key === 'priority') v = PRIORITY[v] || v; if (key === 'status') v = STATUS[v] || v; if (key === 'stage') v = STAGES[v] || v;
      if (DATES.includes(key)) v = toDate(v);
      reg.set(r, i + 1, v ?? null, st);
    });
  });
  reg.freeze = { row: H + 1, col: 2 };
  const how = howSheet('Maintenance issues', 'The machine issues register as it was when exported: every field of each issue.', [
    ['Issues', 'One row per issue: what happened, recovery, root cause, the permanent fix and its verification, and the follow-up.'],
    ['Stage', 'Where it stands: restore production → find root cause → correct & prevent → verify effectiveness, from what\'s filled in (or as set by hand).'],
  ], { inputs: false });
  return buildBook([reg, how], { active: 0 });
}

// ---- PDF: the register as a list (landscape, as many pages as it takes)
async function listPdf(items, { stamp = '', title = 'Maintenance issues', sub = '' } = {}) {
  const { pdfDoc, band, clean, fmtDate, BRAND, INK, MUTED } = pdf;
  const { doc, done } = pdfDoc(title, true);
  const W = doc.page.width; const L = 36; const R = W - 36;
  const STAGE_COL = { restore: '#c93636', root_cause: '#b86e00', correct: '#7382e6', verify: '#0e7490', done: '#238446' };
  const head = (first) => {
    if (first) band(doc, title, sub || `${items.length} issue${items.length === 1 ? '' : 's'}`);
    return first ? 94 : 36;
  };
  const cols = [['Issue ID', 60], ['Machine / module', 100], ['Issue', 230], ['Priority', 50], ['Owner', 80], ['Target', 62], ['Next action', R - L - 60 - 100 - 230 - 50 - 80 - 62 - 92 - 40], ['Stage', 92], ['%', 40]];
  let y = head(true);
  const header = () => { let x0 = L; doc.rect(L, y, R - L, 15).fill('#edebfa'); cols.forEach(([h, w]) => { doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(7.5).text(h.toUpperCase(), x0 + 4, y + 4, { width: w - 6, lineBreak: false }); x0 += w; }); y += 17; };
  header();
  items.map(shape).forEach((x, i) => {
    const vals = [x.ref, [x.machine, x.area].filter(Boolean).join(' · '), `${x.description}${x.impact ? `\n${x.impact}` : ''}`, PRIORITY[x.priority], x.owner || 'Unassigned', fmtDate(x.target_date),
      [x.next_action, x.next_action_date ? `(${fmtDate(x.next_action_date)})` : ''].filter(Boolean).join(' '), `${STAGES[x.stage]}${x.status !== 'open' ? ` · ${STATUS[x.status]}` : ''}`, `${x.progress ?? 0}%`];
    doc.font('Helvetica').fontSize(8);
    const h = Math.min(60, Math.max(14, ...vals.map((v, j) => doc.heightOfString(clean(v), { width: cols[j][1] - 6 }) + 4)));
    if (y + h > doc.page.height - 40) { doc.addPage(); doc.page.margins.bottom = 0; y = head(false); header(); }
    if (i % 2) doc.rect(L, y - 2, R - L, h).fill('#faf9fe');
    let x0 = L;
    vals.forEach((v, j) => { const [hd, w] = cols[j]; doc.fillColor(hd === 'Stage' ? STAGE_COL[x.stage] : INK).font(hd === 'Issue ID' || hd === 'Issue' ? 'Helvetica-Bold' : 'Helvetica').fontSize(8)
      .text(clean(v), x0 + 4, y + 1, { width: w - 6, height: h - 2, ellipsis: true }); x0 += w; });
    y += h;
  });
  if (!items.length) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No issues.', L + 4, y + 2);
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(`SITHUB · Maintenance issues · printed ${clean(stamp)}`, L, doc.page.height - 26, { width: R - L, align: 'right', lineBreak: false });
  doc.end(); return done;
}

module.exports = { STATUS, PRIORITY, STAGES, REQUIRED, FIELDS, FAULT_TYPES, stage, age, shape, fieldsOf, FieldError, workbook, listPdf };
