'use strict';
// Weekly KPIs worked out by SITHUB itself, straight from the source files
// (the hourly SSRS exports), instead of waiting for Excel to refresh. First pass:
// volumes — cards and PIN mailers personalised and shipped, and scrap (remakes).
//
// Each source is read whole (they're cumulative for the year), its header row found by
// column name, and its rows kept in a table here. The tables aren't part of backups:
// they can always be read again from the source files.

const fs = require('fs');
const path = require('path');
const db = require('./db');
const { readBook, colLetters } = require('./xlsxread');

// ---- the sources --------------------------------------------------------------------------

// sheet: the sheet in the source file; workbook: the CI workbook sheet with the same
// rows (what Power Query loaded), used until the source files are set up.
const SOURCES = {
  perso: {
    label: 'Personalised (perso)', file: 'KPI_persoed_CI.xlsx', sheet: 'KPI_persoed_CI', workbook: 'PersoImport',
    columns: { customer: 'Customer', type: 'Type', due: 'duedate', day: 'Perso Date', scrap: 'Scrap', qty: 'Qty Persoed' },
  },
  shipped: {
    label: 'Shipped', file: 'KPI_shipped_CI.xlsx', sheet: 'KPI_shipped_CI', workbook: 'ShippedImport',
    columns: { customer: 'Customer', type: 'Type', due: 'duedate', day: 'shipping Date', qty: 'QtyShipped' },
  },
  remakes: {
    label: 'Remakes (machine rejections)', file: 'KPI_2_remakes.xlsx', sheet: 'KPI_2_remakes', workbook: 'Scrap2.0',
    columns: { customer: 'Customer', type: 'Type', mode: 'Mode', perso_day: 'Perso Date', wo: 'PersoWO', qty: '#remakes', machine: 'Machine', day: 'Date', time: 'Time', vault_wo: 'VaultWO' },
  },
  // Kept by Production (Table1 of their OTD report); the week is typed in, the date often isn't.
  otd: {
    label: 'OTD delays', file: 'OTD Report.xlsx', sheet: 'Table1', table: 'Table1', workbook: 'OTD2.0', typedWeek: true, optional: ['day', 'month', 'reason'],
    columns: { customer: 'Customer', qty: 'Quantity', type: 'Type', day: 'Date', week: 'Week', month: 'Month', reason: 'Reason' },
  },
  // The Salesforce complaints (an export, or the workbook's SalesforceImport2.0): one row per case,
  // counted in the week it was opened. Shown behind the complaint figures.
  salesforce: {
    // version: raised when more is kept from each row (2: the ages, days to communicate, costs), so a file
    // read before then is read again once even if it hasn't changed
    label: 'Salesforce complaints', file: 'Salesforce.xlsx', sheet: 'Salesforce', workbook: 'SalesforceImport2.0', version: 2,
    optional: ['kind', 'owner', 'target', 'contained', 'closed', 'status', 'category', 'summary', 'defect', 'failure', 'origin', 'cause', 'non_detection', 'parts', 'recurrence', 'failure_type', 'cost',
      'cost_analysis', 'cost_replacement', 'cost_scrap', 'cost_penalty', 'age_closure', 'age_containment', 'days_to_communicate'],
    columns: { ref: 'Reference number', kind: 'Type', owner: 'Case Owner', customer: 'Account Name', day: 'Opened Date', target: 'Containement target date', contained: 'Date contained',
      closed: 'Closed Date', status: 'Status', type: 'Severity', category: 'Product category', summary: 'Summary of the issue', defect: 'Defect Type', failure: 'Failure / No failure',
      origin: 'Failure Origin', cause: 'Root cause for occurrence', non_detection: 'Root cause for non detection', parts: 'How many parts are confirmed defective?',
      recurrence: 'Re-occurence', failure_type: 'FAILURE TYPE', cost: 'Total cost (Euros)', cost_analysis: 'Analysis cost (Euros)', cost_replacement: 'Replacement cost (Euros)',
      cost_scrap: 'Scrap cost (Euros)', cost_penalty: 'Penalty cost (Euros)', age_closure: 'Age in days to closure', age_containment: 'Age of Containment', days_to_communicate: 'Days to communicate' },
  },
  // ⛑ The safety concern forms (EHS's "Safety Concern Form Reporting" workbook, Table1 on "SCF list"): one row per
  // form — SC safety concern, NM near miss, AC accident — counted by its incident date. Template rows with no
  // type yet are left out. Read only once its path is set. A heading may be spelt more than one way.
  ehs: {
    label: 'Safety concern forms (EHS)', file: 'Safety Concern Form Reporting.xlsx', sheet: 'SCF list', table: 'Table1', workbook: null, keepTypeless: false,
    optional: ['num', 'time', 'status', 'location', 'detail', 'category', 'first_aid', 'occurrence', 'occ_score', 'effect', 'effect_score', 'risk', 'response', 'description',
      'immediate', 'corrective', 'name', 'otl', 'scf_response', 'responder', 'response_day', 'response_time', 'days_open'],
    columns: { num: '#', type: 'Type', day: ['Incident date', 'Incidient date'], time: 'Incident time', status: 'Status', location: 'Location', detail: 'Detail location',
      category: 'Category', first_aid: 'First aid help', occurrence: ['Occurrence', 'Occurance'], occ_score: ['# Occurrence', '# Occurance'], effect: 'Effect', effect_score: '# Effect',
      risk: 'Risk', response: 'Action in response to risk', description: ['Description Incident', 'Description incident'], immediate: 'Description immediate actions',
      corrective: 'Description Corrective actions', name: 'Name', otl: 'OTL', scf_response: 'SCF Response', responder: ['Responder', 'Resonder'], response_day: 'Response date',
      response_time: 'Response time', days_open: 'Days open' },
  },
  // ♻ Remakes from goods consumption (AX consumption transactions): every card taken from stock, with its
  // reason code — a code ending in "Err" is a remake. Linked to the work order by its CPS job. No workbook
  // sheet stands in for it: it's read only once its path is set.
  consumption: {
    label: 'Remakes (goods consumption)', file: 'Consumption transactions.xlsx', sheet: 'Sheet1', workbook: null,
    optional: ['customer_name', 'item_name', 'item_group', 'reason_name', 'transaction', 'order', 'forecast_customer', 'cust_ref', 'serial', 'version', 'warehouse', 'priority', 'ax_warehouse'],
    columns: { item: 'Item number', day: 'Physical date', reason: 'Reason code', wo: 'CPS job', qty: 'Quantity', customer_name: 'Customer name', item_name: 'Item name', item_group: 'Item group',
      reason_name: 'Reason name', transaction: 'Type of transaction', order: 'Order number', forecast_customer: 'Forecasted customer', cust_ref: 'Customer item reference',
      serial: 'Serial number', version: 'Version description', warehouse: 'Warehouse in OTIMS', priority: 'CPS Priority', ax_warehouse: 'Warehouse in AX' },
  },
};
// Customer forecasts: read when an A3 is built, into the workbook sheet its query fills
// (the file's sheet, first row as headers, into the Excel table of that name).
const FORECASTS = {
  benelux: { label: 'BeNeLux forecast', file: 'Benelux Forecast.xlsx', sheet: 'LIVE_EU_PAY_CARDS', table: 'ForecastImport', workbook: 'BeNeLux Forecast' },
  // Amex's rows (SITHUB's own reading, cpm.js parseAmex): the months across row 3, the total in row 42, Laser row 7, black
  // and white DOD rows 32 and 37. The A3 build feeds the workbook's Amex helper rows from it (kpi.js feedAmex).
  amex: { label: 'Amex forecast', file: 'Amex Forecast.xlsx', sheet: 'Sittard', table: 'Sittard', workbook: 'Amex Forecast',
    rows: { months: 3, total: 42, laser: 7, dod: [32, 37] } },
};
const WEEK_RE = /^W\d{4}(_[12])?$/i;

const TABLES = `
  CREATE TABLE IF NOT EXISTS kpi_rows (
    source   TEXT    NOT NULL,
    day      TEXT    NOT NULL,
    week     TEXT    NOT NULL,
    customer TEXT,
    type     TEXT,
    qty      REAL    NOT NULL DEFAULT 0,
    scrap    REAL    NOT NULL DEFAULT 0,
    extra    TEXT
  );
  CREATE INDEX IF NOT EXISTS kpi_rows_week ON kpi_rows(source, week);
  CREATE TABLE IF NOT EXISTS kpi_sources (
    source      TEXT PRIMARY KEY,
    file        TEXT,
    modified    TEXT,
    imported_at TEXT,
    rows        INTEGER,
    skipped     INTEGER,
    first_day   TEXT,
    last_day    TEXT
  );`;
let ready = false;
const ensure = () => { if (!ready) { db.conn.exec(TABLES); ready = true; } };

// ---- dates and weeks ----------------------------------------------------------------------

// A cell's date as YYYY-MM-DD: Excel serial numbers, ISO text, or d/m/y text.
function dayOf(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((Math.floor(v) - 25569) * 86400000)).toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

// The site's week codes: weeks run Sunday–Saturday, numbered as Excel's WEEKNUM (week 1
// holds 1 January) — W2639. When a week's weekdays fall in two months they're split:
// W2640_1 (first month) and W2640_2. Saturdays and Sundays keep the plain code, as in the
// workbook's calendar; with splitWeekends they go to the part for their month instead.
function weekCode(day, { splitWeekends = false } = {}) {
  const d = new Date(`${day}T00:00:00Z`);
  const y = d.getUTCFullYear();
  const jan1 = new Date(Date.UTC(y, 0, 1));
  const n = Math.floor(((d - jan1) / 86400000 + jan1.getUTCDay()) / 7) + 1;
  const code = `W${String(y).slice(2)}${String(n).padStart(2, '0')}`;
  const dow = d.getUTCDay();
  const sunday = new Date(d); sunday.setUTCDate(d.getUTCDate() - dow);
  const monday = new Date(sunday); monday.setUTCDate(sunday.getUTCDate() + 1);
  const friday = new Date(sunday); friday.setUTCDate(sunday.getUTCDate() + 5);
  const split = monday.getUTCMonth() !== friday.getUTCMonth();
  if (!split) return code;
  if (dow === 0 || dow === 6) {
    if (!splitWeekends) return code;
    return `${code}_${d.getUTCMonth() === monday.getUTCMonth() && d.getUTCFullYear() === monday.getUTCFullYear() ? 1 : 2}`;
  }
  return `${code}_${d.getUTCMonth() === monday.getUTCMonth() ? 1 : 2}`;
}

// A week typed by hand (the OTD report's Week column) → a week code, or null.
// Takes W2639, 2639, W2640_1, W39, Wk 39, Week 39 or just 39. With only a week number the
// year comes from the date (or the year given), and for a week split across two months
// the part (_1/_2) from the date, else from the Month column.
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function monthIndex(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v >= 1 && v <= 12) return v - 1;
  const t = String(v).trim().toLowerCase();
  if (/^\d{1,2}$/.test(t) && Number(t) >= 1 && Number(t) <= 12) return Number(t) - 1;
  const i = MONTH_NAMES.findIndex((m) => t.startsWith(m));
  return i >= 0 ? i : null;
}
function typedWeekCode(value, { day = null, month = null, year = null } = {}) {
  if (value === null || value === undefined) return null;
  const t = String(value).trim().toUpperCase().replace(/\s+/g, ' ');
  if (!t) return null;
  let m = t.match(/^W?(\d{2})(\d{2})(?:_([12]))?$/);
  let yy; let n; let part;
  if (m) { [, yy, n, part] = m; return Number(n) >= 1 && Number(n) <= 53 ? `W${yy}${n}${part ? `_${part}` : ''}` : null; } // a full code: as typed
  else {
    m = t.match(/^(?:W|WK|WEEK)?\.? ?(\d{1,2})(?:\.0+)?(?:_([12]))?$/);
    if (!m) return null;
    n = Number(m[1]); part = m[2];
    const y = day ? Number(day.slice(0, 4)) : year;
    if (!y) return null;
    yy = String(y).slice(2);
  }
  if (n < 1 || n > 53) return null;
  const code = `W${yy}${String(n).padStart(2, '0')}`;
  if (part) return `${code}_${part}`;
  // A split week needs its part: from the date when it falls in that week, else the month.
  const y = 2000 + Number(yy);
  const jan1 = new Date(Date.UTC(y, 0, 1));
  const sunday = new Date(jan1); sunday.setUTCDate(1 - jan1.getUTCDay() + (n - 1) * 7);
  const monday = new Date(sunday); monday.setUTCDate(sunday.getUTCDate() + 1);
  const friday = new Date(sunday); friday.setUTCDate(sunday.getUTCDate() + 5);
  if (monday.getUTCMonth() === friday.getUTCMonth()) return code;
  if (day && weekCode(day).startsWith(code)) return weekCode(day).includes('_') ? weekCode(day) : `${code}_${new Date(`${day}T00:00:00Z`).getUTCMonth() === monday.getUTCMonth() ? 1 : 2}`;
  const mi = monthIndex(month);
  if (mi === monday.getUTCMonth()) return `${code}_1`;
  if (mi === friday.getUTCMonth()) return `${code}_2`;
  return code; // can't tell which part: left as the plain week (shown as not counted)
}

// The reporting weeks of a year, in order, with their month (as the Database sheet lists them).
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
// 👷 Production › Personnel feeding the weekly headcount: { from: 'YYYY-MM-DD' } (settings 'personnel_feed_kpi'), or null
function personnelFeed() {
  try { const v = JSON.parse(db.get("SELECT value FROM settings WHERE key = 'personnel_feed_kpi'")?.value || 'null'); return v && /^\d{4}-\d{2}-\d{2}$/.test(v.from || '') ? v : null; } catch { return null; }
}
function weeksOf(year) {
  const out = [];
  const seen = new Set();
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86400000) {
    const d = new Date(t);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const day = d.toISOString().slice(0, 10); const code = weekCode(day);
    if (seen.has(code)) { out[out.length - 1].to_day = day; continue; } // (its weekdays: from_day to to_day)
    seen.add(code);
    out.push({ week: code, month: MONTHS[d.getUTCMonth()], from_day: day, to_day: day });
  }
  return out;
}

// ---- reading a source ---------------------------------------------------------------------

// Rows of a sheet as objects keyed by our names, from the row holding the column headings.
// range: only look inside it (an Excel table's cells, headings on its first row).
// When a heading appears twice, the left-most column is used.
function sheetRows(sheet, columns, optional = [], range = null) {
  const all = Object.entries(columns);
  const want = all.filter(([k]) => !optional.includes(k));
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  const spellings = (h) => (Array.isArray(h) ? h : [h]);
  const left = range?.left || 1; const right = range ? Math.min(range.right, sheet.maxCol) : sheet.maxCol;
  const top = range?.top || 1; const bottom = range ? Math.min(range.bottom, sheet.maxRow) : sheet.maxRow;
  let headerRow = 0; let at = null;
  for (let r = top; r <= (range ? top : Math.min(sheet.maxRow, 30)) && !at; r++) {
    const heads = new Map();
    for (let c = left; c <= right; c++) { const v = sheet.cells.get(`${colLetters(c)}${r}`)?.v; if (v !== null && v !== undefined && !heads.has(norm(v))) heads.set(norm(v), c); }
    const colOf = (h) => spellings(h).map((x) => heads.get(norm(x))).find((c) => c !== undefined);
    if (want.every(([, h]) => colOf(h) !== undefined)) { headerRow = r; at = Object.fromEntries(all.filter(([, h]) => colOf(h) !== undefined).map(([k, h]) => [k, colOf(h)])); }
  }
  if (!at) {
    const missing = want.map(([, h]) => spellings(h)[0]);
    throw new Error(`Can't find the columns ${missing.join(', ')} in "${sheet.name}"${range ? ' (in its table)' : ''}`);
  }
  const out = [];
  const letters = Object.fromEntries(Object.entries(at).map(([k, c]) => [k, colLetters(c)]));
  for (let r = headerRow + 1; r <= bottom; r++) {
    const row = {};
    let any = false;
    for (const [k, l] of Object.entries(letters)) { const v = sheet.cells.get(`${l}${r}`)?.v ?? null; row[k] = v; if (v !== null && v !== '') any = true; }
    if (any) out.push(row);
  }
  return out;
}

// Reads one source from a file buffer. fromWorkbook: the buffer is the CI workbook and the
// rows come from its import sheet.
function readSource(name, bufOrBook, { fromWorkbook = false } = {}) {
  const src = SOURCES[name];
  const book = Buffer.isBuffer(bufOrBook) ? readBook(bufOrBook) : bufOrBook;
  const want = fromWorkbook ? src.workbook : src.sheet;
  // An Excel table by that name: just its cells, so helper columns next to it are never read.
  if (!fromWorkbook && src.table) {
    const t = book.tables().find((x) => [x.name, x.displayName].some((n) => String(n || '').toLowerCase() === src.table.toLowerCase()));
    if (t?.range) return sheetRows(book.sheet(t.sheet), src.columns, src.optional, t.range);
  }
  const named = book.sheets.find((s) => s.name.toLowerCase() === want.toLowerCase());
  if (fromWorkbook && !named) throw new Error(`"${want}" isn't in the file`);
  if (fromWorkbook) { // the import sheet's table (what Power Query loaded), if it has one
    const t = book.tables().find((x) => x.sheet === named.name && x.range);
    if (t) return sheetRows(book.sheet(t.sheet), src.columns, src.optional, t.range);
  }
  // The named sheet, else the first sheet with the right column headings (a table can sit on any sheet).
  const order = named ? [named, ...book.sheets.filter((s) => s !== named)] : book.sheets;
  let firstErr = null;
  for (const info of order) {
    try { return sheetRows(book.sheet(info.name), src.columns, src.optional); } catch (err) { firstErr = firstErr || err; if (fromWorkbook) break; }
  }
  throw firstErr || new Error('The file has no sheets');
}

// Replaces a source's rows. Rows without a usable date are counted as skipped.
function storeSource(name, rows, meta = {}) {
  ensure();
  if (name === 'consumption') return storeConsumption(rows, meta);
  const splitWeekends = meta.splitWeekends ?? false;
  let skipped = 0; let first = null; let last = null; let blanks = 0; // blanks: a form's template rows, not filled in (not counted at all)
  // meta.collect: the rows as they'd be stored, handed back instead (🗄 an old report for the vault: vault.js upload)
  const collect = meta.collect ? [] : null;
  const ins = collect ? { run: (...a) => collect.push(a) } : db.conn.prepare('INSERT INTO kpi_rows (source, day, week, customer, type, qty, scrap, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const vault = require('./vault');
  db.tx(() => {
    const kept = collect ? null : vault.before(name); // 🗄 months the file may no longer cover, kept
    if (!collect) db.run('DELETE FROM kpi_rows WHERE source = ?', [name]);
    const typed = !!SOURCES[name].typedWeek;
    for (const r of rows) {
      const day = dayOf(r.day);
      const typedWeek = typed ? typedWeekCode(r.week, { day, month: r.month, year: meta.year || new Date().getFullYear() }) : null;
      // OTD rows are counted in the week typed against them, as Excel does: a row without a
      // usable week isn't counted (week ''), however its date reads — it's listed instead.
      if (typed && !typedWeek && !day && (r.week === null || r.week === undefined || r.week === '') && !Number(r.qty)) { skipped++; continue; }
      if (name === 'ehs' && !String(r.type ?? '').trim()) { blanks++; continue; } // a template row not filled in yet
      if (!typed && !day) { skipped++; continue; }
      if (day && (!first || day < first)) first = day;
      if (day && (!last || day > last)) last = day;
      const dateWeek = day ? weekCode(day, { splitWeekends }) : null;
      const sfExtra = () => JSON.stringify(Object.fromEntries(['ref', 'kind', 'owner', 'status', 'category', 'summary', 'defect', 'failure', 'origin', 'cause', 'non_detection', 'parts', 'recurrence', 'failure_type', 'cost',
        'cost_analysis', 'cost_replacement', 'cost_scrap', 'cost_penalty', 'age_closure', 'age_containment', 'days_to_communicate']
        .map((k) => [k, r[k] ?? null]).concat([['target', dayOf(r.target)], ['contained', dayOf(r.contained)], ['closed', dayOf(r.closed)]])));
      const clean = (v) => (v === null || v === undefined || /^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?)$/.test(String(v)) || String(v).trim() === '' ? null : typeof v === 'string' ? v.trim() : v);
      const numOf = (v) => { const c = clean(v); if (c === null) return null; const n = Number(c); return Number.isFinite(n) ? n : null; }; // scores typed or worked out as text too
      const ehsExtra = () => JSON.stringify({ ...Object.fromEntries(['status', 'detail', 'category', 'first_aid', 'occurrence', 'effect', 'response',
        'description', 'immediate', 'corrective', 'name', 'otl', 'scf_response', 'responder'].map((k) => [k, clean(r[k])])),
        ...Object.fromEntries(['num', 'occ_score', 'effect_score', 'risk', 'days_open'].map((k) => [k, numOf(r[k])])), time: timeOf(r.time), response_day: dayOf(r.response_day) });
      const extra = name === 'ehs' ? ehsExtra() : name === 'salesforce' ? sfExtra() : name === 'remakes' ? JSON.stringify({ wo: r.wo ?? null, machine: r.machine ?? null, mode: r.mode ?? null, time: r.time ?? null, perso_day: dayOf(r.perso_day) })
        : typed ? JSON.stringify({ reason: r.reason ?? null, typed_week: typedWeek, date_week: dateWeek, week_raw: r.week ?? null, month_raw: r.month ?? null })
          : (r.due !== undefined ? JSON.stringify({ due: dayOf(r.due) }) : null);
      const who = name === 'ehs' ? r.location : r.customer;
      ins.run(name, day || '', typed ? (typedWeek || '') : dateWeek, who === null || who === undefined ? null : String(who).trim(), r.type === null || r.type === undefined ? null : name === 'ehs' ? String(r.type).trim().toUpperCase() : String(r.type).trim(),
        name === 'salesforce' || name === 'ehs' ? 1 : Number(r.qty) || 0, Number(r.scrap) || 0, extra);
    }
    if (!collect) db.run(`INSERT INTO kpi_sources (source, file, modified, imported_at, rows, skipped, first_day, last_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET file = excluded.file, modified = excluded.modified, imported_at = excluded.imported_at,
      rows = excluded.rows, skipped = excluded.skipped, first_day = excluded.first_day, last_day = excluded.last_day`,
    [name, meta.file || null, meta.modified || null, new Date().toISOString(), rows.length - skipped - blanks, skipped, first, last]);
    if (!collect) vault.after(name, kept); // 🗄 sealed months back from the report vault
  });
  return { source: name, rows: rows.length - skipped - blanks, skipped, first_day: first, last_day: last, ...(collect ? { tuples: collect } : {}) };
}

// ♻ The consumption export: a reason code ending in "Err" is a remake (scrap = the cards taken for it);
// the rest is ordinary use, kept summed by day, customer and card so remakes can be set against all
// that was used. Quantities are taken as cards used (AX books them negative; a file of positives is
// read as it is, and a reversal nets off). The customer is the work order's trigram (CAESS… → AES).
const isRemakeCode = (code) => /err$/i.test(String(code ?? '').trim());
// The consumption export's CPS job: the work order (e.g. CAESS26010201), or since the export changed, its perso work
// orders listed (CAESS26010201PER0001,CAESS26010201PER0002,…). → { wo: the work order, pers: ['PER0001', …] }: the row
// still belongs to its work order, as before, and keeps which perso orders it was for. Several work orders listed:
// the first, the others in wos.
function cpsJob(v) {
  const parts = String(v ?? '').split(/[,;\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  if (!parts.length) return { wo: null, pers: [], wos: [] };
  const wos = []; const pers = [];
  for (const p of parts) { const m = p.match(/^(.+?)(PER\d+)$/); const wo = m ? m[1] : p; if (!wos.includes(wo)) wos.push(wo); if (m && !pers.includes(m[2])) pers.push(m[2]); }
  return { wo: wos[0], pers, wos };
}
// ♻ Who made a remake: its perso orders (the CPS job's PER list; none listed: its whole work order) looked up in
// DailyPersoData (its remake runs left out: they show where a card was made again, not where it went wrong),
// shared over the machines and operators that ran them by the cards each persoed — exact when one
// did, an estimate when several did. → [{ machine, operator, share }] (shares add up to 1); [] when DailyPersoData
// has none of them (not linked, or not read that far back). Remembered per work order and list within a call (cache).
// DailyPersoData read once (per request: the cache) into a lookup — by perso order (its job) and by work order (the job
// before PER) — instead of a search through it per remake: a year of remakes made that minutes (Production froze).
const WHO_INDEX = '\u0000who'; const WHO_NAMES = '\u0000names';
const whoNames = (cache) => cache.get(WHO_NAMES) || null; // which tables and columns gave the names (once looked up)
// wos: only these work orders (a work order or card window: a few), else all of it
function whoIndex(cache, wos = null) {
  if (cache.has(WHO_INDEX)) return cache.get(WHO_INDEX);
  const byJob = new Map(); const byWo = new Map();
  const only = wos ? [...new Set(wos.map((w) => String(w || '').trim().toUpperCase()).filter(Boolean))].slice(0, 200) : null;
  const like = (w) => `${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  let rows = [];
  try {
    // the machine by its WS name (DailyPersoData's Machine WS Name, kept as the station; else its Machine Name)
    rows = only ? (only.length ? db.all(`SELECT upper(job) AS job, coalesce(station, machine) AS machine, operator, SUM(qty) AS qty FROM perso_output WHERE remake = 0 AND qty > 0 AND (${only.map(() => "upper(job) LIKE ? ESCAPE '\\'").join(' OR ')}) GROUP BY upper(job), coalesce(station, machine), operator`, only.map(like)) : [])
      : db.all('SELECT upper(job) AS job, coalesce(station, machine) AS machine, operator, SUM(qty) AS qty FROM perso_output WHERE remake = 0 AND qty > 0 GROUP BY upper(job), coalesce(station, machine), operator');
  } catch { rows = []; } // no DailyPersoData read
  // as people know them: the card database's Machines (Perso) and Operators tables (persotables.js)
  const names = require('./persotables').lookup(); cache.set(WHO_NAMES, names.info);
  rows = rows.map((r) => ({ ...r, machine: names.machine(r.machine), operator: names.operator(r.operator) }));
  const put = (m, k, r) => { const l = m.get(k) || m.set(k, []).get(k); const x = l.find((y) => y.machine === r.machine && y.operator === r.operator); if (x) x.qty += r.qty; else l.push({ machine: r.machine || null, operator: r.operator || null, qty: r.qty }); };
  for (const r of rows) { if (!r.job) continue; put(byJob, r.job, r); put(byWo, r.job.replace(/PER\d+$/, ''), r); }
  const ix = { byJob, byWo }; cache.set(WHO_INDEX, ix); return ix;
}
function remakeShares(wo, pers, cache = new Map()) {
  const W = String(wo || '').trim().toUpperCase(); if (!W) return [];
  const P = (Array.isArray(pers) ? pers : []).map((x) => String(x).toUpperCase()); const key = `${W}|${P.join(',')}`;
  if (cache.has(key)) return cache.get(key);
  const ix = whoIndex(cache); const at = new Map();
  for (const r of P.length ? P.flatMap((p) => ix.byJob.get(`${W}${p}`) || []) : ix.byWo.get(W) || []) {
    const k = `${r.machine}\u0001${r.operator}`; const x = at.get(k); if (x) x.qty += r.qty; else at.set(k, { ...r });
  }
  const rows = [...at.values()]; const tot = rows.reduce((a, r) => a + r.qty, 0);
  const out = tot > 0 ? rows.map((r) => ({ machine: r.machine, operator: r.operator, share: r.qty / tot })).sort((a, b) => b.share - a.share) : [];
  cache.set(key, out); return out;
}
// remake rows ({ wo, pers, qty, … }) as one row per machine and operator, its cards shared out; a remake not found in
// DailyPersoData stays one row with machine and operator null (shown as not known)
function remakesByWho(rows, qtyOf = (r) => r.qty, cache = new Map()) {
  const out = [];
  for (const r of rows) { const sh = remakeShares(r.wo, r.pers, cache);
    if (!sh.length) { out.push({ ...r, machine: null, operator: null, qty: qtyOf(r), estimated: false }); continue; }
    for (const x of sh) out.push({ ...r, machine: x.machine, operator: x.operator, qty: qtyOf(r) * x.share, estimated: sh.length > 1 }); }
  return out;
}
const trigramOfWo = (wo) => String(wo ?? '').trim().toUpperCase().match(/^[A-Z]([A-Z]{3})[A-Z]{1,2}\d{6}/)?.[1] || null;
const timeOf = (v) => { if (typeof v !== 'number') { const m = String(v ?? '').match(/(\d{1,2}):(\d{2})/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null; }
  const min = Math.round((v - Math.floor(v)) * 1440); return min ? `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` : null; };
function storeConsumption(rows, meta = {}) {
  const splitWeekends = meta.splitWeekends ?? false;
  const raw = rows.reduce((t, r) => t + (Number(r.qty) || 0), 0);
  const sign = raw > 0 ? 1 : -1; // cards used = −quantity, as AX books them
  const str = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());
  let skipped = 0; let first = null; let last = null; let remakeRows = 0;
  const remakes = new Map(); const use = new Map();
  for (const r of rows) {
    const day = dayOf(r.day);
    if (!day) { skipped++; continue; }
    if (!first || day < first) first = day;
    if (!last || day > last) last = day;
    const q = (Number(r.qty) || 0) * sign;
    const job = cpsJob(r.wo); const wo = job.wo; const item = str(r.item); const customer = trigramOfWo(wo) || str(r.customer_name);
    if (isRemakeCode(r.reason)) {
      remakeRows++;
      const k = [day, wo, item, str(r.reason), str(r.order)].join('|');
      const x = remakes.get(k);
      if (x) { x.qty += q; for (const p of job.pers) if (!x.extra.pers.includes(p)) x.extra.pers.push(p); continue; }
      remakes.set(k, { day, customer, type: str(r.reason), qty: q, extra: { wo, pers: [...job.pers], ...(job.wos.length > 1 ? { wos: job.wos } : {}), item, item_name: str(r.item_name), item_group: str(r.item_group), reason_name: str(r.reason_name),
        customer_name: str(r.customer_name), forecast_customer: str(r.forecast_customer), order: str(r.order), transaction: str(r.transaction), warehouse: str(r.warehouse),
        priority: str(r.priority), cust_ref: str(r.cust_ref), time: timeOf(r.day) } });
    } else {
      const k = [day, customer, item].join('|');
      const x = use.get(k);
      if (x) { x.qty += q; continue; }
      use.set(k, { day, customer, qty: q, extra: { item, item_name: str(r.item_name), item_group: str(r.item_group), customer_name: str(r.customer_name) } });
    }
  }
  const collect = meta.collect ? [] : null; // (as storeSource)
  const ins = collect ? { run: (...a) => collect.push(a) } : db.conn.prepare('INSERT INTO kpi_rows (source, day, week, customer, type, qty, scrap, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const vault = require('./vault');
  db.tx(() => {
    const kept = collect ? null : vault.before('consumption'); // 🗄 as storeSource
    if (!collect) db.run("DELETE FROM kpi_rows WHERE source = 'consumption'");
    for (const x of remakes.values()) ins.run('consumption', x.day, weekCode(x.day, { splitWeekends }), x.customer, x.type, x.qty, x.qty, JSON.stringify({ remake: 1, ...x.extra }));
    for (const x of use.values()) ins.run('consumption', x.day, weekCode(x.day, { splitWeekends }), x.customer, null, x.qty, 0, JSON.stringify(x.extra));
    if (!collect) db.run(`INSERT INTO kpi_sources (source, file, modified, imported_at, rows, skipped, first_day, last_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET file = excluded.file, modified = excluded.modified, imported_at = excluded.imported_at,
      rows = excluded.rows, skipped = excluded.skipped, first_day = excluded.first_day, last_day = excluded.last_day`,
    ['consumption', meta.file || null, meta.modified || null, new Date().toISOString(), rows.length - skipped, skipped, first, last]);
    if (!collect) vault.after('consumption', kept);
  });
  return { source: 'consumption', rows: rows.length - skipped, remakes: remakeRows, skipped, first_day: first, last_day: last, ...(collect ? { tuples: collect } : {}) };
}

// Where the scrap (remakes) figure comes from: 'consumption' (goods used with an …Err reason) or 'remakes'
// (the machine rejections export). The setting can say; 'auto' takes consumption once it's been read.
let scrapPref = () => 'auto';
const useScrapPref = (fn) => { scrapPref = fn; };
function scrapSource() {
  ensure();
  const p = scrapPref();
  if (p === 'remakes' || p === 'consumption') return p;
  return db.get("SELECT 1 AS x FROM kpi_sources WHERE source = 'consumption' AND rows > 0") ? 'consumption' : 'remakes';
}

// Re-labels stored rows when the weekend setting changes (no need to read the files again).
function rewriteWeeks(splitWeekends) {
  ensure();
  const days = db.all("SELECT DISTINCT day FROM kpi_rows WHERE day <> ''");
  // rows with a typed week (OTD) keep it
  const upd = db.conn.prepare("UPDATE kpi_rows SET week = ? WHERE day = ? AND source <> 'otd'");
  db.tx(() => { for (const { day } of days) upd.run(weekCode(day, { splitWeekends }), day); });
}

// Imports the sources whose files changed since last time (or all, with force).
// paths: { perso: 'S:\\…\\KPI_persoed_CI.xlsx', … }; workbook: the CI workbook, used for
// any source without a path of its own.
function importSources({ paths = {}, workbook = null, force = false, splitWeekends = false, only = null } = {}) {
  ensure();
  const results = [];
  let wbBook = null; // the CI workbook is read once for all the sources it stands in for
  for (const name of Object.keys(SOURCES)) {
    if (only && !only.includes(name)) continue;
    const file = String(paths[name] || '').trim().replace(/^"|"$/g, '');
    const useWorkbook = !file;
    if (useWorkbook && !SOURCES[name].workbook) { results.push({ source: name, status: 'not set up' }); continue; }
    const target = file || workbook;
    if (!target) { results.push({ source: name, status: 'not set up' }); continue; }
    let stat;
    try { stat = fs.statSync(target); } catch { results.push({ source: name, status: 'missing', file: target }); continue; }
    // (the OTD report fills the OTD tab: when it was read last is kept with the tab, not as a source of its own)
    const prev = name === 'otd' ? require('./otdentry').reportRead() : db.get('SELECT * FROM kpi_sources WHERE source = ?', [name]);
    const modified = stat.mtime.toISOString();
    const verKey = `kpi_read_version_${name}`; const version = SOURCES[name].version || 1;
    const readVersion = Number(db.get('SELECT value FROM settings WHERE key = ?', [verKey])?.value || 1);
    if (!force && prev && prev.file === target && prev.modified === modified && readVersion >= version) { results.push({ source: name, status: 'unchanged', file: target, rows: prev.rows }); continue; }
    try {
      const from = useWorkbook ? (wbBook ||= readBook(fs.readFileSync(target))) : fs.readFileSync(target);
      const rows = readSource(name, from, { fromWorkbook: useWorkbook });
      // 🚚 the OTD report: its rows onto the OTD tab (as Excel counts them), and the tab is what the reports count
      const stored = name === 'otd' ? require('./otdentry').fromReport(storeSource(name, rows, { file: target, modified, splitWeekends, collect: true }), { file: target, modified })
        : storeSource(name, rows, { file: target, modified, splitWeekends });
      results.push({ ...stored, status: 'imported', file: target, from: useWorkbook ? 'workbook' : 'file' });
      if (version > 1) db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [verKey, String(version)]);
    } catch (err) {
      results.push({ source: name, status: 'error', file: target, error: err.code === 'EBUSY' || err.code === 'EPERM' ? 'The file is locked — try again in a moment' : err.message });
    }
  }
  return results;
}

// ---- the weekly figures -------------------------------------------------------------------

const ISI_CUSTOMER = 'Techniker Krankenkasse';

// Volumes per reporting week, in thousands (kU) like the Database sheet; scrap in units.
//   perso_ps / perso_isi / perso_pin / perso_total, scrap, shipped_ps / _isi / _pin / _total
// PS = cards for every customer but the German health card (ISI); PIN = PIN mailers.
function weeklyVolumes(year) {
  ensure();
  const sums = db.all(`SELECT source, week,
      SUM(CASE WHEN lower(type) LIKE '%card%' AND customer <> ? THEN qty ELSE 0 END) AS ps,
      SUM(CASE WHEN lower(type) LIKE '%card%' AND customer = ? THEN qty ELSE 0 END) AS isi,
      SUM(CASE WHEN lower(type) LIKE '%pin%' THEN qty ELSE 0 END) AS pin,
      SUM(qty) AS qty, SUM(scrap) AS scrap_sum
    FROM kpi_rows WHERE week LIKE ? GROUP BY source, week`, [ISI_CUSTOMER, ISI_CUSTOMER, `W${String(year).slice(2)}%`]);
  const at = new Map(sums.map((r) => [`${r.source}|${r.week}`, r]));
  const k = (v) => (v || 0) / 1000;
  const ss = scrapSource();
  const weeks = weeksOf(year).map((w) => {
    const p = at.get(`perso|${w.week}`); const s = at.get(`shipped|${w.week}`); const r = at.get(`${ss}|${w.week}`);
    return {
      ...w,
      perso_ps: k(p?.ps), perso_isi: k(p?.isi), perso_pin: k(p?.pin), perso_total: k((p?.ps || 0) + (p?.isi || 0)),
      scrap: (ss === 'consumption' ? r?.scrap_sum : r?.qty) || 0,
      shipped_ps: k(s?.ps), shipped_isi: k(s?.isi), shipped_pin: k(s?.pin), shipped_total: k((s?.ps || 0) + (s?.isi || 0)),
    };
  });
  // OTD: delayed quantities by week, internal and external
  const otd = new Map(db.all(`SELECT week, SUM(CASE WHEN lower(type) = 'internal' THEN qty ELSE 0 END) AS internal,
      SUM(CASE WHEN lower(type) = 'external' THEN qty ELSE 0 END) AS external FROM kpi_rows WHERE source = 'otd' GROUP BY week`).map((r) => [r.week, r]));
  const manual = new Map(db.all('SELECT * FROM kpi_manual').map((r) => [r.week.toUpperCase(), r]));
  // 📝 customer complaints: the cases opened in the week, by severity, from the Salesforce export once it's been read
  // (a week with none: 0). Counts typed in by hand are only for an install that doesn't read the export.
  const sf = db.get("SELECT 1 AS x FROM kpi_sources WHERE source = 'salesforce'") ? new Map() : null;
  if (sf) for (const r of db.all("SELECT week, lower(trim(type)) AS sev, count(*) AS n FROM kpi_rows WHERE source = 'salesforce' GROUP BY week, sev")) {
    if (!sf.has(r.week)) sf.set(r.week, {}); sf.get(r.week)[r.sev] = r.n;
  }
  const adjust = new Map();
  for (const r of db.all('SELECT * FROM kpi_overrides WHERE week LIKE ?', [`W${String(year).slice(2)}%`])) {
    const wk = r.week.toUpperCase(); if (!adjust.has(wk)) adjust.set(wk, new Map()); adjust.get(wk).set(r.col, r);
  }
  // 👷 headcount from Production › Personnel, once it feeds Reporting (from its start week): a week's contract and temps
  // not typed in are the people on the books on its last weekday (today, for this week), permanent and agency
  const prsFeed = personnelFeed(); const todayKey = new Date().toISOString().slice(0, 10);
  const prsPeople = prsFeed ? require('./personnel').people() : null;
  for (const w of weeks) {
    const o = otd.get(w.week);
    w.otd_internal = k(o?.internal); w.otd_external = k(o?.external);
    const m = manual.get(w.week) || {};
    // hours from the Protime counts when typed (worked out again, so a change of rule applies to every week)
    w.hours = m.protime ? hoursFromProtime(JSON.parse(m.protime)) ?? m.hours ?? null : m.hours ?? null; w.contract = m.contract ?? null; w.temps = m.temps ?? null;
    if (prsFeed && w.to_day >= prsFeed.from && w.from_day <= todayKey && (w.contract === null || w.temps === null)) {
      const hc = require('./personnel').headcountOn(w.to_day < todayKey ? w.to_day : todayKey, prsPeople);
      w.hc_from = { contract: w.contract === null, temps: w.temps === null, day: w.to_day < todayKey ? w.to_day : todayKey };
      if (w.contract === null) w.contract = hc.perm;
      if (w.temps === null) w.temps = hc.agency;
    }
    if (sf) { const c = sf.get(w.week) || {}; w.cc_critical = c.critical || 0; w.cc_major = c.major || 0; w.cc_minor = c.minor || 0; w.cc_from = 'salesforce'; } else { w.cc_critical = m.cc_critical ?? null; w.cc_major = m.cc_major ?? null; w.cc_minor = m.cc_minor ?? null; w.cc_from = 'typed'; }
    w.protime = m.protime ? JSON.parse(m.protime) : null;
    derive(w);
    // ✎ figures adjusted by hand: the inputs first, then everything worked out from them again,
    // then any worked-out figure adjusted itself. w.adjusted: col → { value, computed, reason, by, at };
    // w.affected: col → its value before the adjustments, for the figures they changed.
    const adj = adjust.get(w.week);
    if (adj) {
      const computed = { ...w };
      w.adjusted = {};
      const apply = (cols) => { for (const c of cols) if (adj.has(c)) { const a = adj.get(c); w[c] = a.value; w.adjusted[c] = { value: a.value, computed: computed[c] ?? null, reason: a.reason, by: a.by_name, at: a.updated_at }; } };
      apply(ADJUSTABLE_INPUTS);
      derive(w);
      apply(ADJUSTABLE_TOTALS);
      derive(w, { totals: false });
      apply(ADJUSTABLE_DERIVED.filter((c) => !ADJUSTABLE_TOTALS.includes(c)));
      w.affected = {};
      for (const c of ADJUSTABLE_DERIVED) if (!w.adjusted[c] && (w[c] ?? null) !== (computed[c] ?? null)) w.affected[c] = computed[c] ?? null;
    }
  }
  // activity filed under a week code the report doesn't list (weekends in split weeks)
  const listed = new Set(weeks.map((w) => w.week));
  const scrapLike = ['remakes', 'consumption'];
  const unlisted = sums.filter((r) => r.source !== 'otd' && r.source !== 'salesforce' && (!scrapLike.includes(r.source) || r.source === ss) && !listed.has(r.week))
    .map((r) => ({ source: scrapLike.includes(r.source) ? 'remakes' : r.source, week: r.week, ps: r.ps, isi: r.isi, pin: r.pin, qty: r.source === 'consumption' ? r.scrap_sum : r.qty })).filter((r) => r.qty);
  // OTD rows whose date and typed week disagree (dates read as month/day, usually)
  const otdRows = db.all("SELECT customer, qty, type, day, week, extra FROM kpi_rows WHERE source = 'otd'").map((r) => ({ ...r, ...JSON.parse(r.extra || '{}') }));
  // not counted: no usable week typed, or a split week without telling which part
  const otdUncounted = otdRows.filter((r) => !r.week || !listed.has(r.week)).map((r) => ({
    customer: r.customer, qty: r.qty, type: r.type, date: r.day || null, week_typed: r.week_raw === null || r.week_raw === undefined ? '' : String(r.week_raw),
    month: r.month_raw ?? null, reason: r.reason ?? null, date_week: r.date_week || null,
    why: !r.week ? (r.week_raw === null || r.week_raw === undefined || r.week_raw === '' ? 'no week typed' : 'week not recognised') : 'split week — which part?',
  }));
  const otdChecks = otdRows.filter((r) => r.day && r.week && r.typed_week && r.date_week && r.typed_week !== r.date_week)
    .map((r) => ({ customer: r.customer, qty: r.qty, type: r.type, date: r.day, typed_week: r.typed_week, date_week: r.date_week,
      swapped: (() => { const [y, mo, d] = r.day.split('-'); return Number(d) <= 12 && weekCode(`${y}-${d}-${mo}`) === r.typed_week; })() }));
  return { weeks, unlisted, otd_checks: otdChecks, otd_uncounted: otdUncounted, scrap_from: ss };
}

// The figures worked out from others (totals and KPIs), from a week's inputs.
// totals: false keeps the totals as they are (adjusted), working out only the KPIs from them.
function derive(w, { totals = true } = {}) {
  const ratio = (a, b) => (b ? a / b : null);
  if (totals) {
    w.perso_total = (w.perso_ps || 0) + (w.perso_isi || 0);
    w.shipped_total = (w.shipped_ps || 0) + (w.shipped_isi || 0);
    // complaints not typed in count as none (0)
    w.complaints = (w.cc_critical || 0) + (w.cc_major || 0) + (w.cc_minor || 0);
  }
  // OTD counts against everything shipped, cards and PIN mailers (as the OTD report always has); CPMS and productivity
  // stay on cards
  w.shipped_otd = (w.shipped_total || 0) + (w.shipped_pin || 0);
  w.otd_sc = w.shipped_otd ? 1 - w.otd_internal / w.shipped_otd : null;
  w.otd_global = w.shipped_otd ? 1 - (w.otd_internal + w.otd_external) / w.shipped_otd : null;
  w.cpms = w.shipped_total ? (w.complaints / (w.shipped_total * 1000)) * 1e6 : null;
  w.scrap_rate = ratio(w.scrap / 1000, w.perso_total);
  w.productivity = w.hours ? (w.shipped_total * 1000) / w.hours : null; // cards shipped an hour worked (CPMS is on shipped too; scrap rate on persoed)
  w.hc = w.contract !== null || w.temps !== null ? (w.contract || 0) + (w.temps || 0) : null;
  return w;
}
// What can be adjusted by hand: the figures read from the sources, and the ones worked out from
// them (the typed-in figures are simply typed in again).
const ADJUSTABLE_INPUTS = ['perso_ps', 'perso_isi', 'perso_pin', 'scrap', 'shipped_ps', 'shipped_isi', 'shipped_pin', 'otd_internal', 'otd_external'];
const ADJUSTABLE_TOTALS = ['perso_total', 'shipped_total', 'complaints'];
const ADJUSTABLE_DERIVED = [...ADJUSTABLE_TOTALS, 'otd_sc', 'otd_global', 'cpms', 'scrap_rate', 'productivity', 'hc'];
const ADJUSTABLE = [...ADJUSTABLE_INPUTS, ...ADJUSTABLE_DERIVED];

// The week's top five scrap by customer (the three letters after the first in the
// work order) and by work order — as the Database sheet's top-5 tables, which take the
// week from the perso date.
function topScrap(week, n = 5) {
  ensure();
  if (scrapSource() === 'consumption') { // by the day the cards were taken for the remake
    const rows = db.all("SELECT customer, scrap, extra FROM kpi_rows WHERE source = 'consumption' AND scrap <> 0 AND week = ?", [week]).map((r) => ({ customer: r.customer, qty: r.scrap, ...JSON.parse(r.extra || '{}') }));
    const top = (key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!k) continue; m.set(k, (m.get(k) || 0) + (r.qty || 0)); } return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n); };
    return { customers: top((r) => r.customer), orders: top((r) => r.wo) };
  }
  const rows = db.all("SELECT qty, extra FROM kpi_rows WHERE source = 'remakes'").map((r) => ({ qty: r.qty, ...JSON.parse(r.extra || '{}') }))
    .filter((r) => r.perso_day && weekCode(r.perso_day) === week);
  const top = (key) => {
    const m = new Map();
    for (const r of rows) { const k = key(r); if (!k) continue; m.set(k, (m.get(k) || 0) + (r.qty || 0)); }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  };
  return { customers: top((r) => (r.wo ? String(r.wo).slice(1, 4) : null)), orders: top((r) => r.wo || null) };
}

// Cards shipped to one customer (exact name, type Card): in a month (1–12) or the whole year.
// until: last day counted (YYYY-MM-DD), e.g. the end of the reporting week.
function shippedFor(customer, year, month = null, until = null) {
  ensure();
  const like = month ? `${year}-${String(month).padStart(2, '0')}-%` : `${year}-%`;
  return db.get(`SELECT COALESCE(SUM(qty), 0) AS q FROM kpi_rows WHERE source = 'shipped' AND customer = ? COLLATE NOCASE AND type = 'Card' AND day LIKE ?${until ? ' AND day <= ?' : ''}`,
    until ? [customer, like, until] : [customer, like]).q;
}

// The last day of a reporting week (its part, for a split week).
function weekEnd(week) {
  const y = 2000 + Number(String(week).slice(1, 3));
  let last = null;
  for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const c = weekCode(day);
    if (c === week || c === week.replace(/_[12]$/, '') && weekCode(day, { splitWeekends: true }) === week) last = day;
  }
  return last;
}

// The OTD report rows behind a week's delays.
function otdRows(week) {
  ensure();
  return db.all("SELECT customer, qty, type, day, extra FROM kpi_rows WHERE source = 'otd' AND week = ? ORDER BY day, customer", [week])
    .map((r) => { const e = JSON.parse(r.extra || '{}'); return { customer: r.customer, qty: r.qty, type: r.type, date: r.day || null, week_typed: e.week_raw ?? null, month: e.month_raw ?? null, reason: e.reason ?? null, date_week: e.date_week || null }; });
}

// 🔎 What's behind one figure of the Database table (a week and a column): for volumes, the
// customers, days and types the source rows add up to; for scrap, also the machines, modes and
// work orders; for the typed-in figures, what was typed and when.
const VOLUME_FILTER = {
  ps: (r) => /card/i.test(r.type || '') && r.customer !== ISI_CUSTOMER,
  isi: (r) => /card/i.test(r.type || '') && r.customer === ISI_CUSTOMER,
  pin: (r) => /pin/i.test(r.type || ''),
  total: (r) => /card/i.test(r.type || ''),
};
function figureDetail(week, col) {
  ensure();
  week = String(week || '').toUpperCase();
  const group = (rows, key, top = 0) => {
    const m = new Map();
    for (const r of rows) { const k = key(r) || '(blank)'; m.set(k, (m.get(k) || 0) + (r.qty || 0)); }
    const list = [...m.entries()].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty || String(a.name).localeCompare(String(b.name)));
    return top ? list.slice(0, top) : list;
  };
  const days = (rows) => group(rows, (r) => r.day).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const vm = /^(perso|shipped)_(ps|isi|pin|total)$/.exec(col);
  if (vm) {
    const rows = db.all('SELECT day, customer, type, qty FROM kpi_rows WHERE source = ? AND week = ?', [vm[1], week]).filter(VOLUME_FILTER[vm[2]]);
    return { kind: 'volume', week, col, source: vm[1], total: rows.reduce((t, r) => t + r.qty, 0), rows: rows.length,
      by_customer: group(rows, (r) => r.customer), by_day: days(rows), by_type: group(rows, (r) => r.type) };
  }
  if (col === 'scrap' && scrapSource() === 'consumption') return consumptionDetail(week, group, days);
  if (col === 'scrap') {
    const rows = db.all("SELECT day, customer, type, qty, extra FROM kpi_rows WHERE source = 'remakes' AND week = ?", [week]).map((r) => ({ ...r, ...JSON.parse(r.extra || '{}') }));
    return { kind: 'scrap', week, col, total: rows.reduce((t, r) => t + r.qty, 0), rows: rows.length,
      by_customer: group(rows, (r) => r.customer), by_day: days(rows), by_machine: group(rows, (r) => r.machine), by_mode: group(rows, (r) => r.mode),
      by_wo: group(rows, (r) => r.wo, 10), by_type: group(rows, (r) => r.type) };
  }
  const m = db.get('SELECT * FROM kpi_manual WHERE week = ?', [week]) || null;
  // complaints: the Salesforce cases opened in the week (of that severity)
  const sev = { cc_critical: 'critical', cc_major: 'major', cc_minor: 'minor' }[col];
  const cases = /^cc_|^complaints$/.test(col) ? db.all("SELECT day, customer, type, extra FROM kpi_rows WHERE source = 'salesforce' AND week = ? ORDER BY day", [week])
    .map((r) => ({ opened: r.day || null, customer: r.customer, severity: r.type, ...JSON.parse(r.extra || '{}') }))
    .filter((c) => !sev || String(c.severity || '').trim().toLowerCase() === sev) : null;
  const sfSource = db.get("SELECT imported_at, file FROM kpi_sources WHERE source = 'salesforce'") || null;
  return { kind: 'manual', week, col, cases, salesforce: sfSource, typed: m ? { hours: m.hours, protime: m.protime ? JSON.parse(m.protime) : null, hours_from_protime: m.protime ? hoursFromProtime(JSON.parse(m.protime)) : null,
    contract: m.contract, temps: m.temps, cc_critical: m.cc_critical, cc_major: m.cc_major, cc_minor: m.cc_minor, created_at: m.created_at, updated_at: m.updated_at } : null };
}

// ♻ A week's remakes from the consumption export: by customer (with the share of all their cards used),
// reason, card, card group, work order and day, and the transactions themselves.
function consumptionDetail(week, group, days) {
  const whoCache = new Map(); // (who made a remake, looked up once per work order and list)
  const all = db.all("SELECT day, customer, type, qty, scrap, extra FROM kpi_rows WHERE source = 'consumption' AND week = ?", [week]).map((r) => ({ ...r, ...JSON.parse(r.extra || '{}') }));
  const rows = all.filter((r) => r.remake).map((r) => ({ ...r, qty: r.scrap }));
  const usedBy = new Map(); for (const r of all) usedBy.set(r.customer || '(blank)', (usedBy.get(r.customer || '(blank)') || 0) + r.qty);
  const names = new Map(); for (const r of all) if (r.customer && r.customer_name && !names.has(r.customer)) names.set(r.customer, r.customer_name);
  const itemNames = new Map(); for (const r of all) if (r.item && r.item_name && !itemNames.has(r.item)) itemNames.set(r.item, r.item_name);
  const used = all.reduce((t, r) => t + r.qty, 0); const total = rows.reduce((t, r) => t + r.qty, 0);
  const pct = (a, b) => (b ? Math.round((a / b) * 10000) / 100 : null);
  const reasonOf = (r) => (r.reason_name && r.reason_name !== r.type ? `${r.type} — ${r.reason_name}` : r.type);
  return { kind: 'scrap', from: 'consumption', week, col: 'scrap', total, rows: rows.length, used, rate: pct(total, used),
    // each customer opened up: its reason codes, cards and work orders
    by_customer: group(rows, (r) => r.customer).map((x) => { const mine = rows.filter((r) => (r.customer || '(blank)') === x.name);
      return { ...x, label: names.get(x.name) || null, used: usedBy.get(x.name) || 0, pct: pct(x.qty, usedBy.get(x.name)),
        reasons: group(mine, reasonOf), items: group(mine, (r) => r.item, 8).map((y) => ({ ...y, label: itemNames.get(y.name) || null })), wos: group(mine, (r) => r.wo, 8) }; }),
    by_reason: group(rows, reasonOf),
    by_item: group(rows, (r) => r.item, 15).map((x) => ({ ...x, label: itemNames.get(x.name) || null })),
    by_group: group(rows, (r) => r.item_group), by_wo: group(rows, (r) => r.wo, 10), by_day: days(rows),
    // who made them (DailyPersoData): by machine and by operator, a remake shared over those that ran its perso orders
    ...(() => { const who = remakesByWho(rows, undefined, whoCache); const known = who.filter((r) => r.machine || r.operator);
      return { who_names: whoNames(whoCache), by_machine: group(known, (r) => r.machine, 12), by_operator: group(known, (r) => r.operator, 12), who_known: known.reduce((t, r) => t + r.qty, 0), who_estimated: who.some((r) => r.estimated) }; })(),
    list: rows.slice().sort((a, b) => (a.day + (a.time || '')).localeCompare(b.day + (b.time || '')) || b.qty - a.qty).slice(0, 500)
      .map((r) => ({ day: r.day, time: r.time || null, wo: r.wo, pers: r.pers || [], who: remakeShares(r.wo, r.pers, whoCache), customer: r.customer, item: r.item, item_name: r.item_name, reason: r.type, reason_name: r.reason_name, qty: r.qty, order: r.order, transaction: r.transaction })) };
}

// The Salesforce cases opened in a week, in the order opened: [{ customer, summary, severity, ref }],
// or null when the Salesforce export hasn't been read.
function complaintsOf(week) {
  ensure();
  if (!db.get("SELECT 1 FROM kpi_sources WHERE source = 'salesforce'")) return null;
  return db.all("SELECT day, customer, type, extra FROM kpi_rows WHERE source = 'salesforce' AND week = ? ORDER BY day, rowid", [String(week).toUpperCase()])
    .map((r) => { const e = JSON.parse(r.extra || '{}'); return { customer: r.customer, summary: e.summary ?? null, severity: r.type, ref: e.ref ?? null, opened: r.day }; });
}

function sourcesStatus() {
  ensure();
  const have = Object.fromEntries(db.all('SELECT * FROM kpi_sources').map((r) => [r.source, r]));
  const remakes = db.get("SELECT COUNT(*) AS n, COALESCE(SUM(scrap), 0) AS cards FROM kpi_rows WHERE source = 'consumption' AND scrap <> 0");
  return Object.entries(SOURCES).map(([name, s]) => ({ source: name, label: s.label, default_file: s.file, sheet: s.sheet, workbook_sheet: s.workbook, ...(have[name] || {}),
    ...(name === 'consumption' ? { remake_rows: remakes.n, remake_cards: remakes.cards } : {}) }));
}

// Columns of the Database sheet's weekly block (rows 63+, week code in B) these match.
const DATABASE_COLUMNS = {
  perso_ps: 'D', perso_isi: 'E', perso_pin: 'F', perso_total: 'G', scrap: 'H', shipped_ps: 'I', shipped_isi: 'J', shipped_pin: 'K', shipped_total: 'L',
  otd_internal: 'M', otd_external: 'N', hours: 'O', contract: 'P', temps: 'Q', cc_critical: 'R', cc_major: 'S', cc_minor: 'T', complaints: 'U',
  otd_sc: 'V', otd_global: 'W', cpms: 'X', scrap_rate: 'Y', productivity: 'Z', hc: 'AA',
};
// What's typed in each week (the rest is worked out).
const MANUAL_FIELDS = ['hours', 'contract', 'temps', 'cc_critical', 'cc_major', 'cc_minor'];
// Working hours from Protime: days = the "present" counts for [Sunday night, Monday, …, Friday].
// Each person present works a 7.5 h shift, plus 7.5 h for the full-time support staff on each
// weekday (Mon–Fri) with a count above 0 — not a flat 37.5 h, so a short week isn't overstated.
const hoursFromProtime = (days) => {
  const val = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const all = (days || []).slice(0, 6).map(val).filter((v) => Number.isFinite(v));
  if (!all.length) return null;
  const weekdays = (days || []).slice(1, 6).map(val).filter((v) => Number.isFinite(v) && v > 0).length;
  return Math.round((all.reduce((a, b) => a + b, 0) * 7.5 + weekdays * 7.5) * 100) / 100;
};

module.exports = { personnelFeed, cpsJob, whoIndex, whoNames, remakeShares, remakesByWho, scrapSource, useScrapPref, isRemakeCode, trigramOfWo, complaintsOf, ADJUSTABLE, derive, figureDetail, SOURCES, FORECASTS, DATABASE_COLUMNS, MANUAL_FIELDS, hoursFromProtime, WEEK_RE, typedWeekCode, monthIndex, otdRows, topScrap, shippedFor, weekEnd, dayOf, weekCode, weeksOf, sheetRows, readSource, storeSource, importSources, rewriteWeeks, weeklyVolumes, sourcesStatus, ensure };
