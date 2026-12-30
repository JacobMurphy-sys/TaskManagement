'use strict';
// 🔧 Maintenance › Machine tickets: the paper tickets, brought into SITHUB.
//   1. Each printed sheet of the paper form has its own number (PT-00001…) and its QR code, given when it's printed
//      (maint_sheets), so a sheet is entered once and can always be found again.
//   2. In the office, a sheet is scanned and typed in (the ticket remembers its sheet: maint_issues.paper_no), with a
//      photo of it kept with the ticket (maint_photos).
//   3. Or many at once from an import file (Excel, CSV or JSON) that anyone, or an AI reading photos of the sheets, can
//      fill in by the rules SITHUB hands out (rules()); what it would do is shown first (preview), then done.
const db = require('./db');
const maint = require('./maintenance');
const { sheet, buildBook, howSheet } = require('./xlsxbook');

class PaperError extends Error {}
const CODE = /^PT-?0*(\d{1,7})$/i;
const codeOf = (n) => `PT-${String(n).padStart(5, '0')}`;
const normCode = (v) => { const m = String(v ?? '').trim().match(CODE); return m ? codeOf(Number(m[1])) : null; };
const nowIso = () => new Date().toISOString();

// ---- 1. the sheets' numbers -----------------------------------------------------------------------------------
// n numbers given for n sheets about to be printed, in turn, never twice
function reserve(n, who) {
  const k = Math.round(Number(n)); if (!(k >= 1 && k <= 200)) throw new PaperError('How many sheets: 1 to 200');
  return db.tx(() => {
    const last = db.get("SELECT MAX(CAST(substr(code, 4) AS INTEGER)) AS m FROM maint_sheets")?.m || 0;
    const kept = Number(db.get("SELECT value FROM settings WHERE key = 'maint_sheet_seq'")?.value) || 0;
    const from = Math.max(last, kept) + 1; const at = nowIso(); const out = [];
    for (let i = 0; i < k; i++) { const code = codeOf(from + i); db.run('INSERT INTO maint_sheets (code, printed_at, printed_by) VALUES (?, ?, ?)', [code, at, who || null]); out.push(code); }
    db.run("INSERT INTO settings (key, value) VALUES ('maint_sheet_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [String(from + k - 1)]);
    return out;
  });
}
// a sheet by its number: when it was printed, and the ticket it was entered as (if it has been)
function lookup(v) {
  const code = normCode(v); if (!code) throw new PaperError('A sheet number looks like PT-00042');
  const s = db.get('SELECT * FROM maint_sheets WHERE code = ?', [code]);
  if (!s) throw new PaperError(`${code} wasn't printed from SITHUB: check the number`);
  const issue = db.get('SELECT id, ref, description, status FROM maint_issues WHERE paper_no = ?', [code]) || null;
  return { ...s, issue };
}
// a ticket given its sheet: the sheet must be SITHUB's and not entered as another ticket already
function linkCheck(v, issueId = null) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const s = lookup(v);
  if (s.issue && s.issue.id !== issueId) throw new PaperError(`${s.code} is entered already, as ${s.issue.ref}`);
  return s.code;
}
const linked = (code, who) => db.run('UPDATE maint_sheets SET entered_at = coalesce(entered_at, ?), entered_by = coalesce(entered_by, ?) WHERE code = ?', [nowIso(), who || null, code]);

// ---- 3. the import file -----------------------------------------------------------------------------------------
// The columns, in the template's order: [key, heading, what it takes]. A file can use the key or the heading.
const COLS = [
  ['sheet', 'Sheet number', 'The number printed on the sheet, next to its QR code, exactly as printed: PT-00042. Blank for an old sheet with no number.'],
  ['ticket', 'Ticket ID', 'Only to add to a ticket already in SITHUB that has no sheet number: its ID, MNT-0012. Otherwise blank.'],
  ['description', 'Issue description', 'What went wrong, as written. Needed for a new ticket.'],
  ['machine', 'Machine', 'One of the machines in the Lists sheet, as written there.'],
  ['area', 'Area / module', 'The part of the machine, as written.'],
  ['fault_type', 'Fault type', 'One of the fault types in the Lists sheet.'],
  ['reported_date', 'Reported date', 'The day it was reported: YYYY-MM-DD (2026-12-28). Blank: the day it is imported.'],
  ['reported_by', 'Reported by', 'Who reported it, as written.'],
  ['priority', 'Priority', 'Low, Medium, High or Critical.'],
  ['owner', 'Issue owner', 'Who owns it, as written.'],
  ['status', 'Status', 'Open, In progress, On hold or Closed.'],
  ['downtime', 'Downtime impact', 'As written: 4 h, 45 min, a shift.'],
  ['impact', 'Production / quality / customer impact', 'As written.'],
  ['immediate_action', 'Immediate / short-term action', 'As written.'],
  ['restored_date', 'Production restored date', 'YYYY-MM-DD.'],
  ['root_cause', 'Root cause', 'As written.'],
  ['corrective', 'Corrective measures / permanent solution', 'As written.'],
  ['prevention', 'Prevention of recurrence', 'As written.'],
  ['verification', 'Effectiveness verification / evidence', 'As written.'],
  ['next_action', 'Next action', 'As written.'],
  ['next_action_date', 'Next action date', 'YYYY-MM-DD.'],
  ['completion_date', 'Completion date', 'YYYY-MM-DD.'],
  ['progress_notes', 'Progress notes', 'Anything else written on the sheet.'],
  ['confidence', 'Confidence', 'How sure the reading is: high, medium or low.'],
  ['unclear', 'Unclear fields', 'The headings of the fields that couldn\'t be read for sure, separated by commas.'],
];
const KEYS = COLS.map((c) => c[0]);
const FIELD_KEYS = KEYS.filter((k) => !['sheet', 'ticket', 'confidence', 'unclear'].includes(k));
const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const HEAD = new Map(); for (const [k, h] of COLS) { HEAD.set(norm(k), k); HEAD.set(norm(h), k); }
for (const [alias, k] of [['paper no', 'sheet'], ['sheet no', 'sheet'], ['sheet id', 'sheet'], ['issue id', 'ticket'], ['ref', 'ticket'], ['description', 'description'], ['issue', 'description'],
  ['area', 'area'], ['module', 'area'], ['fault', 'fault_type'], ['downtime', 'downtime'], ['impact', 'impact'], ['immediate action', 'immediate_action'], ['corrective', 'corrective'],
  ['prevention', 'prevention'], ['verification', 'verification'], ['restored', 'restored_date'], ['completed', 'completion_date'], ['notes', 'progress_notes']]) HEAD.set(alias, k);

// a CSV (comma or semicolon, quotes as Excel writes them) → rows of strings
function parseCsv(text) {
  const t = String(text).replace(/^\uFEFF/, ''); const first = t.split('\n')[0] || '';
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === sep) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}
// the file → [{ row, values: { key: text } }]; Excel (its first sheet with the headings), CSV or JSON (a list of objects)
function readFile(buf, name = '') {
  const isXlsx = buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b; // (a zip)
  let table = null;
  if (isXlsx) {
    let book; try { book = require('./xlsxread').readBook(buf); } catch { throw new PaperError('That Excel file can\'t be read'); }
    for (const info of book.sheets) {
      if (info.hidden) continue; const sh = book.sheet(info.name); if (!sh) continue;
      const grid = []; for (const c of sh.cells.values()) { (grid[c.row] = grid[c.row] || [])[c.col - 1] = c.v; }
      const head = grid.findIndex((r) => r && r.filter((v) => HEAD.has(norm(v))).length >= 2);
      if (head < 0) continue;
      table = [grid[head].map((v) => v ?? ''), ...grid.slice(head + 1).map((r, i) => Object.assign([...(r || [])], { line: head + 2 + i }))]; break;
    }
  } else {
    const text = buf.toString('utf8').trim();
    if (/^[[{]/.test(text) || /\.json$/i.test(name)) {
      let j; try { j = JSON.parse(text); } catch { throw new PaperError('That JSON can\'t be read'); }
      const list = Array.isArray(j) ? j : Array.isArray(j?.tickets) ? j.tickets : null; if (!list) throw new PaperError('The JSON should be a list of tickets: [{ "Sheet number": "PT-00042", … }]');
      return list.map((o, i) => { const values = {}; for (const [k, v] of Object.entries(o || {})) { const key = HEAD.get(norm(k)); if (key && v !== null && v !== undefined) values[key] = String(v).trim(); } return { row: i + 1, values }; });
    }
    const rows = parseCsv(text); table = rows.length ? [rows[0], ...rows.slice(1).map((r, i) => Object.assign(r, { line: i + 2 }))] : null;
  }
  if (!table || !table[0].some((v) => HEAD.has(norm(v)))) throw new PaperError('Can\'t find the columns: use the template (Paper tickets in › Import file › Template) or its headings');
  const keys = table[0].map((h) => HEAD.get(norm(h)) || null);
  const out = [];
  table.slice(1).forEach((r, i) => {
    if (!r) return; const values = {};
    keys.forEach((k, c) => { if (!k) return; const v = r[c]; if (v === null || v === undefined) return; const s = typeof v === 'number' ? v : String(v).trim(); if (s !== '') values[k] = s; });
    if (Object.keys(values).length) out.push({ row: r.line || i + 2, values });
  });
  return out;
}
// dates: YYYY-MM-DD, DD/MM/YYYY (or with - or .), or an Excel date number
function dateOf(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v))) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 86400000); return d.toISOString().slice(0, 10); }
  const s = String(v).trim(); let out = null; let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) out = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  else { m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); if (m) out = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  // a real day (not the 40th of the 13th month)
  const d = out ? new Date(`${out}T12:00:00Z`) : null;
  if (d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === out) return out;
  return undefined; // can't be read
}
const PRIO = { low: 1, medium: 2, high: 3, critical: 4, 1: 1, 2: 2, 3: 3, 4: 4 };
const STAT = { open: 'open', 'in progress': 'in_progress', in_progress: 'in_progress', 'on hold': 'on_hold', on_hold: 'on_hold', closed: 'closed', done: 'closed' };
const LABEL = Object.fromEntries(COLS.map(([k, h]) => [k, h]));
const { downtimeHours } = require('./maintreport');

// 🎯 a value matched to a list as SITHUB writes it: the same but for case, spaces, dashes and dots ("mx 1", "MX-1" are
// MX1) is that one; otherwise, the closest one (a letter or two different, or one starting the other) is suggested
const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function lev(a, b) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
function canon(list, v) {
  const s = String(v ?? '').trim(); if (!s) return { value: s, known: false };
  const exact = list.find((x) => x === s); if (exact) return { value: exact, known: true };
  const q = squash(s); const same = list.find((x) => squash(x) === q);
  if (same) return { value: same, known: true, corrected: same !== s };
  let best = null; let bd = 99;
  for (const x of list) { const k = squash(x); if (!k || !q) continue; const dd = k.startsWith(q) || q.startsWith(k) ? Math.abs(k.length - q.length) * 0.5 : lev(q, k); if (dd < bd) { bd = dd; best = x; } }
  return { value: s, known: false, suggest: best && bd <= Math.max(1, Math.min(2, Math.floor(q.length / 3))) ? best : null };
}

// what an import would do: each row a new ticket, an update to one (only what's written and differs; a blank never
// clears anything), or one it leaves out, with what to check. lists: { machines, fault_types }.
function preview(rows, lists) {
  const known = (list, v) => list.find((x) => x.toLowerCase() === String(v).toLowerCase());
  const seenSheets = new Map(); const today = new Date().toISOString().slice(0, 10);
  return rows.map(({ row, values: v }) => {
    const errors = []; const warnings = []; const f = {};
    for (const k of FIELD_KEYS) if (v[k] !== undefined) f[k] = typeof v[k] === 'number' ? v[k] : String(v[k]).replace(/\r\n/g, '\n').trim();
    for (const k of ['reported_date', 'restored_date', 'next_action_date', 'completion_date']) if (k in f) { const d = dateOf(f[k]); if (d === undefined) { errors.push(`${LABEL[k]}: “${f[k]}” isn't a date (YYYY-MM-DD)`); delete f[k]; } else f[k] = d; }
    if ('priority' in f) { const p = PRIO[norm(f.priority)]; if (!p) { errors.push(`Priority: “${f.priority}”: Low, Medium, High or Critical`); delete f.priority; } else f.priority = p; }
    if ('status' in f) { const s = STAT[norm(f.status)] || STAT[String(f.status).toLowerCase()]; if (!s) { errors.push(`Status: “${f.status}”: Open, In progress, On hold or Closed`); delete f.status; } else f.status = s; }
    for (const [k, list, what] of [['machine', lists.machines, 'Machine'], ['fault_type', lists.fault_types, 'Fault type']]) {
      if (!f[k]) continue; const c = canon(list, f[k]);
      if (c.known) { if (c.corrected) warnings.push(`${what} “${f[k]}” read as ${c.value}`); f[k] = c.value; }
      else warnings.push(`${what} “${f[k]}” isn't one SITHUB knows${c.suggest ? `: did the sheet mean ${c.suggest}?` : ''} (kept as written)`);
    }
    for (const k of ['reported_by', 'owner']) if (f[k] && lists.people) { const m = lists.people.find((n) => n.toLowerCase() === String(f[k]).toLowerCase()); if (m) f[k] = m; }
    if (f.downtime && downtimeHours(f.downtime) === null) warnings.push(`Downtime “${f.downtime}” can't be read as hours (4 h, 45 min, 1h30, a shift): Ticket reports leave it out`);
    const conf = norm(v.confidence); if (conf === 'low') warnings.push('Read with low confidence: check it against the sheet'); else if (conf === 'medium') warnings.push('Read with medium confidence');
    if (v.unclear) warnings.push(`Unclear on the sheet: ${String(v.unclear).slice(0, 200)}`);
    // which ticket: by its sheet, or its ID
    let sheet = null; let issue = null;
    if (v.sheet) {
      sheet = normCode(v.sheet);
      if (!sheet) errors.push(`Sheet number “${v.sheet}” isn't one (PT-00042)`);
      else {
        const s = db.get('SELECT * FROM maint_sheets WHERE code = ?', [sheet]);
        if (!s) errors.push(`${sheet} wasn't printed from SITHUB: check the number`);
        else issue = db.get('SELECT * FROM maint_issues WHERE paper_no = ?', [sheet]);
        if (seenSheets.has(sheet)) errors.push(`${sheet} is on row ${seenSheets.get(sheet)} too`); else seenSheets.set(sheet, row);
      }
    }
    if (v.ticket && !issue) {
      const m = String(v.ticket).trim().match(/^MNT-?0*(\d+)$/i); const t = m ? db.get('SELECT * FROM maint_issues WHERE id = ?', [Number(m[1])]) : null;
      if (!t) errors.push(`Ticket “${v.ticket}” isn't in SITHUB`);
      else if (sheet && t.paper_no && t.paper_no !== sheet) errors.push(`${t.ref} has another sheet already (${t.paper_no})`);
      else issue = t;
    }
    if (!issue && !String(f.description || '').trim()) errors.push('A new ticket needs its Issue description');
    if (!issue && !String(f.machine || '').trim()) errors.push('A new ticket needs its Machine');
    // the ticket's dates, as SITHUB checks them: reported not in the future; restored and completed not before it
    const rep = f.reported_date || issue?.reported_date || today;
    for (const [k, l] of [['restored_date', 'Production restored'], ['completion_date', 'Completion date']]) if (f[k] && f[k] < rep) errors.push(`${l}: ${f[k]} is before it was reported (${rep})`);
    if (f.reported_date && f.reported_date > today) { errors.push(`Reported date: ${f.reported_date} is in the future`); }
    // open tickets like it: on that machine, reported around then
    if (!issue && f.machine && lists.similar) for (const s of lists.similar(f.machine, f.reported_date || today)) warnings.push(`Maybe the same as ${s.ref}${s.paper_no ? ` (${s.paper_no})` : ''}, open on ${f.machine} since ${s.reported_date}: “${s.description.slice(0, 60)}”`);
    let changes = null;
    if (issue) {
      changes = {};
      for (const [k, val] of Object.entries(f)) { if (val === null || val === '') continue; if (String(issue[k] ?? '') !== String(val)) changes[k] = [issue[k] ?? null, val]; }
      if (sheet && !issue.paper_no) changes.paper_no = [null, sheet];
    }
    const action = errors.length ? 'error' : issue ? (Object.keys(changes).length ? 'update' : 'same') : 'new';
    return { row, action, sheet, issue: issue ? { id: issue.id, ref: issue.ref } : null, fields: f, changes, errors, warnings, label: String(f.description || issue?.description || '').split('\n')[0].slice(0, 120) };
  });
}

// ---- the template and the rules ----------------------------------------------------------------------------------
function template(lists) {
  const t = sheet('Tickets');
  COLS.forEach(([, h, , ], i) => { t.set(1, i + 1, h, 'header'); t.width(i + 1, ['description', 'impact', 'immediate_action', 'root_cause', 'corrective', 'prevention', 'verification', 'progress_notes', 'unclear'].includes(COLS[i][0]) ? 34 : 15); });
  const col = (k) => KEYS.indexOf(k) + 1; const L = (c) => String.fromCharCode(64 + c);
  for (let r = 2; r <= 201; r++) for (let c = 1; c <= COLS.length; c++) t.set(r, c, null, ['reported_date', 'restored_date', 'next_action_date', 'completion_date'].includes(COLS[c - 1][0]) ? 'inputDate' : 'inputText');
  t.dv = t.dv || [];
  t.dv.push({ ref: `${L(col('priority'))}2:${L(col('priority'))}201`, list: ['Low', 'Medium', 'High', 'Critical'] });
  t.dv.push({ ref: `${L(col('status'))}2:${L(col('status'))}201`, list: ['Open', 'In progress', 'On hold', 'Closed'] });
  t.dv.push({ ref: `${L(col('confidence'))}2:${L(col('confidence'))}201`, list: ['high', 'medium', 'low'] });
  // (Excel's drop-down lists take up to 255 characters, commas none: longer lists are in the Lists sheet only)
  for (const [k, list] of [['machine', lists.machines], ['fault_type', lists.fault_types]]) if (list.length && list.join(',').length < 250 && !list.some((x) => x.includes(','))) t.dv.push({ ref: `${L(col(k))}2:${L(col(k))}201`, list, error: 'Pick one from the list (the Lists sheet has them all): or write what the sheet says, after clicking Cancel' });
  t.freeze = { row: 2, col: 2 };
  const l = sheet('Lists');
  [['Machines', lists.machines], ['Fault types', lists.fault_types], ['Priority', ['Low', 'Medium', 'High', 'Critical']], ['Status', ['Open', 'In progress', 'On hold', 'Closed']]].forEach(([h, vals], i) => {
    l.set(1, i + 1, h, 'header'); l.width(i + 1, 24); vals.forEach((x, j) => l.set(j + 2, i + 1, x, 'text'));
  });
  const how = howSheet('Paper tickets: import file', 'One row per paper ticket sheet, read from the sheet. Bring it in with Maintenance › Machine tickets › Paper tickets in › Import file: SITHUB shows what it would do first, and saves nothing until you say.', [
    ['Tickets', 'The columns to fill in (yellow). Only the ones on the sheet: a blank cell is left as it is.'],
    ...COLS.map(([, h, what]) => [h, what]),
    ['Lists', 'The machines and fault types SITHUB knows, today: write them as written there.'],
  ], { inputs: true });
  return buildBook([t, l, how], { active: 0 });
}
// the rules for whoever (or whatever) reads the sheets: plain text, to hand to an AI agent with the photos
function rules(lists, site = 'SITHUB') {
  return `# Reading paper machine tickets into an import file for ${site}

You are reading photos (or scans) of paper machine tickets: the maintenance team's form, filled in by hand. Write one
row per sheet into an import file that ${site} can bring in. A person checks what ${site} shows before anything is saved.

## The rules
1. One row per sheet. A sheet can have a front and a back: they are one ticket, one row.
2. Copy only what is written. Never guess, never fill in from what seems likely, never correct what a person wrote
   (spelling may be fixed only where the word is certain).
3. Can't read it for sure? Leave that cell blank and put its column heading in "Unclear fields". A blank cell changes
   nothing in ${site}.
4. The sheet number is printed (not written) next to the QR code at the top, like PT-00042. Copy it exactly. If the QR
   code can be read, its text is the sheet number. A sheet with no printed number: leave "Sheet number" blank.
5. Dates as YYYY-MM-DD (28 December 2026 is 2026-12-28). Day before month when written with slashes (28/12/2026).
6. Machine and Fault type: one of the values in the lists below, as written there, when the sheet clearly means one of
   them. Otherwise copy what is written.
7. Priority: Low, Medium, High or Critical. Status: Open, In progress, On hold or Closed (a ticket signed off as finished
   is Closed).
8. "Confidence": high (every field read for sure), medium (most), low (much of it uncertain).
9. Several lines of writing in one box: keep them, in one cell, separated by line breaks.
10. Every new ticket needs its Issue description and its Machine. Downtime as written, ideally as hours or minutes
    (4 h, 45 min, 1h30, a shift). A date the sheet gives as finished or restored can't be before the reported date:
    if it reads that way, leave it blank and mark it unclear.

## The file
Either the Excel template (Maintenance › Machine tickets › Paper tickets in › Import file › Template), a CSV (UTF-8,
comma-separated, the first row the column headings below), or JSON: a list of objects with the headings as keys.
Only the columns that are on the sheet are needed; the others can be left out.

| Column heading | What goes in it |
|---|---|
${COLS.map(([, h, what]) => `| ${h} | ${what} |`).join('\n')}

## The lists, as they are today
Machines: ${lists.machines.length ? lists.machines.join('; ') : '(none yet)'}
Fault types: ${lists.fault_types.join('; ')}

## Example (CSV)
Sheet number,Issue description,Machine,Fault type,Reported date,Reported by,Priority,Status,Downtime impact,Immediate / short-term action,Confidence,Unclear fields
PT-00042,"Feeder jams every 200 cards; belt worn",${lists.machines[0] || 'MX 3'},${lists.fault_types[0]},2026-12-28,J. Smith,High,Open,45 min,Belt tension adjusted,medium,Reported by
`;
}

module.exports = { canon, PaperError, reserve, lookup, linkCheck, linked, normCode, readFile, preview, template, rules, COLS, LABEL };
