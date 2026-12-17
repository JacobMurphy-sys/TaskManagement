'use strict';
// 📐 CPM — capacity planning for Prod Management, on a macro level: the customer forecasts against what
// was persoed, a flex value learned from earlier years (actual ÷ forecast, month by month), and the demand
// per technology (DOD / Emboss / Laser) against the machines' capacity by month or week — with scenarios
// laid over it (machines added, removed or changed, speeds, shifts, OEE, volumes), each person's own.
//
//   demand needed  = forecast × flex × the customer's share for the technology ÷ its OEE
//   capacity       = Σ machines able to run it: speed × working days × shifts × productive hours
// Machines and speeds are Production's (⚙ Setup); a machine running several technologies gives its hours
// to whichever falls short. Forecasts follow the SITHUB workbook's rules (BeNeLux: Line_Qty where
// Man_SubArea_Nm is Benelux and Item_Nm contains "basic"; Amex: TOTAL BAU, with its technology rows).
// Actuals come from DailyPersoData, each card's technology from its type in the card database.
const db = require('./db');
const { readBook, colLetters } = require('./xlsxread');
const { sheetRows } = require('./kpidata');
const planning = require('./planning');

const TECHS = ['DOD', 'Emboss', 'Laser'];
// DOD, EMB, Emboss, CRAT, Laser, LAS… → DOD / Emboss / Laser (anything else kept as it is)
// the hours of a shift capacity counts: all 8 by default (the losses are in the OEE); set lower on ⚙ Capacity only for
// time the machines aren't run at all and the OEE doesn't already count (cpm_shift_hours; not the old cpm_hours, which
// took the losses off a second time)
const shiftHours = () => { const h = Number(setting('cpm_shift_hours', '8')); return h > 0 ? Math.min(12, h) : 8; };
function normTech(v) {
  const s = String(v ?? '').trim(); if (!s) return null;
  if (/dod/i.test(s)) return 'DOD';
  if (/emb|crat/i.test(s)) return 'Emboss';
  if (/las/i.test(s)) return 'Laser';
  return s;
}
const ym = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// a month: 1–12, a month's name, 2026-01 / 01/2026, or a date
const monthOf = (v) => {
  if (typeof v === 'number' && v > 30000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).getUTCMonth() + 1;
  const t = String(v ?? '').trim().toLowerCase(); if (/^\d{1,2}(\.0+)?$/.test(t) && +t >= 1 && +t <= 12) return +t;
  let m = t.match(/^\d{4}[-/.](\d{1,2})\b/) || t.match(/^(\d{1,2})[-/.]\d{4}$/); if (m && +m[1] >= 1 && +m[1] <= 12) return +m[1];
  m = t.match(/^\d{1,2}[/.-](\d{1,2})[/.-]\d{4}$/); if (m && +m[1] >= 1 && +m[1] <= 12) return +m[1];
  const i = MONTHS.findIndex((x) => t.startsWith(x)); return i >= 0 ? i + 1 : null;
};
const setting = (k, d) => db.get('SELECT value FROM settings WHERE key = ?', [k])?.value ?? d;
const json = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

// ---- customers ------------------------------------------------------------------------------------
function customers() {
  return db.all('SELECT * FROM cpm_customers ORDER BY trigram').map((c) => ({ ...c, split: json(c.split, null), oee: json(c.oee, null),
    fc_names: String(c.fc_names || '').split('|').map((x) => x.trim()).filter(Boolean), active: !!c.active }));
}
// a forecast's customer name → trigram (its forecast names, or its own name)
function nameMap() {
  const m = new Map();
  for (const c of customers()) { for (const n of [...c.fc_names, c.name]) if (n) m.set(n.trim().toLowerCase(), c.trigram); }
  return m;
}

// ---- forecasts (SITHUB rules) ----------------------------------------------------------------------
// As Reporting reads it into SITHUB: the LIVE_EU_PAY_CARDS sheet (else the first), its headings in its
// first filled row; a column found by its heading, else where SITHUB's formulas expect it (they use
// fixed columns: year A, month D, sub-area I, customer M, item W, quantity AM).
const BNL_COLS = { year: ['Line_Year', 0], month: ['Line_Month', 3], area: ['Man_SubArea_Nm', 8], cust: ['Cust_Nm', 12], item: ['Item_Nm', 22], qty: ['Line_Qty', 38] };
function parseBenelux(buf, info = {}) {
  const book = readBook(buf);
  const name = (book.sheets.find((x) => /^live_eu_pay_cards$/i.test(x.name)) || book.sheets[0])?.name;
  if (!name) throw new Error('The file has no sheets');
  const sh = book.sheet(name);
  let top = Infinity; let left = Infinity;
  for (const c of sh.cells.values()) if (c.v !== null && c.v !== undefined && c.v !== '') { if (c.row < top) top = c.row; if (c.col < left) left = c.col; }
  if (top === Infinity) throw new Error(`The "${name}" sheet is empty`);
  const norm = (x) => String(x ?? '').trim().toLowerCase().replace(/[\s_]+/g, '');
  const heads = new Map(); for (let c = left; c <= sh.maxCol; c++) { const h = norm(sh.cells.get(`${colLetters(c)}${top}`)?.v); if (h && !heads.has(h)) heads.set(h, c); }
  const col = {}; const byPos = [];
  for (const [k, [h, off]] of Object.entries(BNL_COLS)) { col[k] = heads.get(norm(h)); if (!col[k]) { col[k] = left + off; byPos.push(`${h} → column ${colLetters(left + off)} (“${sh.cells.get(`${colLetters(left + off)}${top}`)?.v ?? ''}”)`); } }
  const v = (k, r) => sh.cells.get(`${colLetters(col[k])}${r}`)?.v;
  const sum = new Map(); let lines = 0; let kept = 0;
  for (let r = top + 1; r <= sh.maxRow; r++) {
    const q = Number(v('qty', r)) || 0; if (!q) continue; lines++;
    if (String(v('area', r) ?? '').trim().toLowerCase() !== 'benelux' || !/basic/i.test(String(v('item', r) ?? ''))) continue;
    const y = Number(v('year', r)) || dateOf(v('month', r))?.y; const m = monthOf(v('month', r));
    if (!y || !m) continue; kept++;
    const k = `${y}|${m}|${String(v('cust', r) ?? '').trim()}`;
    sum.set(k, (sum.get(k) || 0) + q);
  }
  Object.assign(info, { sheet: name, lines, kept, by_position: byPos });
  return [...sum].map(([k, qty]) => { const [y, m, nm] = k.split('|'); return { year: +y, month: +m, name: nm, tech: null, qty }; });
}
// 📈 The BeNeLux forecast for the CI workbook (kpi.js forecastSheet), summed by SITHUB: the basic-card lines only (every
// formula reading it filters on *basic*), one line per year, month, area and customer with their quantity added up,
// each line keeping the file's other columns from the first of its lines (so the workbook's own lookups on it, its
// customer and month names, still work). The workbook's SUMIFS give the same figures from hundreds of lines instead of
// every order line, and they're the figures SITHUB's own reading gives (Capacity, the Forecast tab).
// → a sheet { name, cells, maxRow, maxCol, compact: { lines, kept } } in the file's columns
function beneluxCompact(buf) {
  const book = readBook(buf);
  const name = (book.sheets.find((x) => /^live_eu_pay_cards$/i.test(x.name)) || book.sheets[0])?.name;
  if (!name) throw new Error('The file has no sheets');
  const sh = book.sheet(name);
  let top = Infinity; let left = Infinity;
  for (const c of sh.cells.values()) if (c.v !== null && c.v !== undefined && c.v !== '') { if (c.row < top) top = c.row; if (c.col < left) left = c.col; }
  if (top === Infinity) throw new Error(`The "${name}" sheet is empty`);
  const norm = (x) => String(x ?? '').trim().toLowerCase().replace(/[\s_]+/g, '');
  const heads = new Map(); for (let c = left; c <= sh.maxCol; c++) { const h = norm(sh.cells.get(`${colLetters(c)}${top}`)?.v); if (h && !heads.has(h)) heads.set(h, c); }
  const col = {}; for (const [k, [h, off]] of Object.entries(BNL_COLS)) col[k] = heads.get(norm(h)) || left + off;
  const v = (k, r) => sh.cells.get(`${colLetters(col[k])}${r}`)?.v;
  const groups = new Map(); let lines = 0;
  for (let r = top + 1; r <= sh.maxRow; r++) {
    if (!/basic/i.test(String(v('item', r) ?? ''))) continue;
    const y = Number(v('year', r)) || dateOf(v('month', r))?.y; const m = monthOf(v('month', r));
    if (!y || !m) continue;
    lines++;
    const k = `${y}|${m}|${String(v('area', r) ?? '').trim().toLowerCase()}|${String(v('cust', r) ?? '').trim()}`;
    const g = groups.get(k) || groups.set(k, { row: r, qty: 0 }).get(k);
    g.qty += Number(v('qty', r)) || 0;
  }
  const cells = new Map();
  const copy = (fromRow, toRow, qty) => { for (let c = left; c <= sh.maxCol; c++) { const x = sh.cells.get(`${colLetters(c)}${fromRow}`); if (!x) continue; const r = `${colLetters(c)}${toRow}`; cells.set(r, { ...x, r, row: toRow }); }
    if (qty !== undefined) { const r = `${colLetters(col.qty)}${toRow}`; cells.set(r, { r, row: toRow, col: col.qty, s: 0, t: 'n', v: qty, f: null }); } };
  copy(top, 1);
  let at = 2; for (const g of groups.values()) copy(g.row, at++, g.qty);
  return { name, cells, maxRow: at - 1, maxCol: sh.maxCol, compact: { lines, kept: groups.size } };
}
// Amex (Sittard), by its fixed rows: the months (01/MM/YYYY) across row 3, the total volume in row 42 (TOTAL BAU),
// Laser in row 7, black and white DOD in rows 32 and 37 (DOD = the two); Emboss is the rest of the total. Read by
// labels before, which picked up more rows than the total and so far too much: kept only for a file without months
// in row 3 (an older layout).
const AMEX_ROWS = require('./kpidata').FORECASTS.amex.rows; // { months: 3, total: 42, laser: 7, dod: [32, 37] }
const AMEX_READ = 2; // the version of these rules: a forecast read by older ones is read again (refreshForecasts)
function parseAmex(buf) {
  const book = readBook(buf);
  const t = book.tables().find((x) => /sittard/i.test(x.name || x.displayName || ''));
  const sh = book.sheet(t?.sheet || book.sheets.find((s) => /sittard|amex/i.test(s.name))?.name || book.sheets[0].name);
  const v = (c, r) => sh.cells.get(`${colLetters(c)}${r}`)?.v;
  const R = AMEX_ROWS;
  const monthCols = []; for (let c = 1; c <= sh.maxCol; c++) { const d = dateOf(v(c, R.months)); if (d) monthCols.push([c, d]); }
  if (monthCols.length >= 2) {
    const num = (c, r) => { const n = Number(v(c, r)); return Number.isFinite(n) ? n : 0; };
    const out = [];
    for (const [c, d] of monthCols) {
      const total = num(c, R.total); if (!total) continue;
      const laser = num(c, R.laser); const dod = R.dod.reduce((a, r) => a + num(c, r), 0);
      const emboss = Math.max(0, total - laser - dod);
      out.push({ year: d.y, month: d.m, name: 'AMEX', tech: null, qty: total });
      // the split (Capacity takes the total, and these as its shares)
      if (laser) out.push({ year: d.y, month: d.m, name: 'AMEX', tech: 'Laser', qty: laser });
      if (dod) out.push({ year: d.y, month: d.m, name: 'AMEX', tech: 'DOD', qty: dod });
      if (emboss) out.push({ year: d.y, month: d.m, name: 'AMEX', tech: 'Emboss', qty: emboss });
    }
    return out;
  }
  // an older layout: months across one of the first rows, sections by their labels
  let head = 0;
  for (let r = 1; r <= 5 && !head; r++) { let n = 0; for (let c = 3; c <= Math.min(sh.maxCol, 12); c++) if (dateOf(v(c, r))) n++; if (n >= 2) head = r; }
  if (!head) throw new Error('Can\'t find the months in the Amex forecast');
  const cols = []; for (let c = 3; c <= sh.maxCol; c++) { const d = dateOf(v(c, head)); if (d) cols.push([c, d]); }
  const SECTION = { 'total bau': null, laser: 'Laser', 'emboss + crat': 'Emboss', 'dod total': 'DOD' };
  const out = []; let section;
  for (let r = head + 1; r <= sh.maxRow; r++) {
    const a = String(v(1, r) ?? '').trim().toLowerCase(); if (a) section = a;
    if (!(section in SECTION) || String(v(2, r) ?? '').trim().toLowerCase() !== 'total') continue;
    for (const [c, d] of cols) { const q = Number(v(c, r)); if (q) out.push({ year: d.y, month: d.m, name: 'AMEX', tech: SECTION[section], qty: q }); }
  }
  return out;
}
// 📈 A forecast sent in: which of the two it is (BeNeLux or Amex) and its rows, by its sheets, else by which reads
function detectForecast(buf) {
  let book; try { book = readBook(buf); } catch { throw new Error('This isn\'t an Excel workbook SITHUB can open (save it as .xlsx or .xlsm)'); }
  const names = book.sheets.map((x) => x.name);
  let tables = []; try { tables = book.tables().map((t) => t.name || t.displayName || ''); } catch { /* none */ }
  const amexLike = names.some((n) => /sittard|amex/i.test(n)) || tables.some((t) => /sittard/i.test(t));
  const bnlLike = names.some((n) => /^live_eu_pay_cards$/i.test(n));
  const tries = [() => { const info = {}; return { kind: 'benelux', rows: parseBenelux(buf, info), info }; }, () => ({ kind: 'amex', rows: parseAmex(buf), info: {} })];
  if (amexLike && !bnlLike) tries.reverse();
  for (const t of tries) { try { const r = t(); if (r.rows.length) return { ...r, sheets: names }; } catch { /* the other */ } }
  throw new Error(bnlLike ? 'The LIVE_EU_PAY_CARDS sheet has no Benelux basic-card lines with a quantity'
    : amexLike ? 'Can\'t find the TOTAL BAU / LASER / EMBOSS + CRAT / DOD Total rows with months in the Amex forecast'
      : 'This doesn\'t look like the BeNeLux forecast (a LIVE_EU_PAY_CARDS sheet) or the Amex forecast (a Sittard sheet)');
}
function dateOf(x) {
  if (typeof x === 'number' && x > 30000 && x < 80000) { const d = new Date(Math.round((x - 25569) * 86400000)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; }
  const m = String(x ?? '').match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); return m ? { y: +m[3], m: +m[2] } : null;
}
// Reads the linked forecast files into this month's snapshot when they changed (a file that couldn't be
// read is tried again next time). files: [{ key, file, modified, buf, error }]. force: read them anyway.
// What each read gave (or why not) is kept for the Overview: status().
const fcSig = (f) => `${f.key}|${f.file}|${f.modified}${f.key === 'amex' ? `|r${AMEX_READ}` : ''}`; // (read again when the Amex rules change)
const fcDone = () => { const asOf = ymd(new Date()).slice(0, 7); const done = String(setting('cpm_fc_sig', '')); return done.startsWith(`${asOf}#`) ? done.slice(asOf.length + 1).split(';') : []; };
// a forecast file read already, as it stands (by its name and date): it needn't be read off the share again
const forecastUnchanged = (f) => !!f.modified && fcDone().includes(fcSig(f));
function refreshForecasts(files, force = false) {
  const asOf = ymd(new Date()).slice(0, 7);
  const okSig = fcSig;
  const doneOf = fcDone();
  const todo = files.filter((f) => f.buf && (force || !doneOf.includes(okSig(f))));
  const status = json(setting('cpm_fc_status', '{}'), {});
  for (const f of files) if (!f.buf && !f.unchanged) status[f.key] = f.file ? { file: f.file, error: f.error || 'can\'t be opened', at: new Date().toISOString() } : { error: 'not linked in Reporting › Config' };
  const names = nameMap(); const now = new Date().toISOString(); const got = {};
  db.tx(() => {
    for (const f of todo) {
      const info = {};
      let rows; try { rows = f.key === 'amex' ? parseAmex(f.buf) : parseBenelux(f.buf, info); } catch (err) { got[f.key] = status[f.key] = { file: f.file, modified: f.modified, error: err.message, at: now }; continue; }
      db.run('DELETE FROM cpm_forecast WHERE as_of = ? AND source = ?', [asOf, f.key]);
      for (const r of rows) {
        const tri = f.key === 'amex' ? (names.get('amex') || 'AES') : names.get(r.name.toLowerCase()) || null;
        db.run('INSERT INTO cpm_forecast (as_of, source, year, month, trigram, name, tech, qty, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [asOf, f.key, r.year, r.month, tri, r.name, r.tech, r.qty, now]);
      }
      got[f.key] = status[f.key] = { file: f.file, modified: f.modified, rows: rows.length, years: [...new Set(rows.map((r) => r.year))].sort(), ...info, at: now };
    }
    const ok = files.filter((f) => (f.buf && !status[f.key]?.error) || f.unchanged).map(okSig);
    const put = (k, val) => db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, val]);
    put('cpm_fc_sig', `${asOf}#${ok.join(';')}`); put('cpm_fc_status', JSON.stringify(status));
  });
  return got;
}
const forecastStatus = () => json(setting('cpm_fc_status', '{}'), {});
// Customers mapped again: forecast rows read before a name was mapped
function remapForecasts() {
  const names = nameMap();
  db.tx(() => { for (const r of db.all("SELECT DISTINCT name FROM cpm_forecast WHERE source <> 'amex'")) db.run("UPDATE cpm_forecast SET trigram = ? WHERE name = ? AND source <> 'amex'", [names.get(String(r.name || '').toLowerCase()) || null, r.name]); });
}
// The latest forecast for a year: { 'TRI|m' → { total, tech: { DOD: q… } } }, and the names not mapped to a customer
function forecastOf(year, asOf = null) {
  const at = asOf || db.get('SELECT MAX(as_of) AS a FROM cpm_forecast')?.a;
  // each source as it stood at that time (its latest read on or before it)
  const rows = at ? db.all('SELECT f.* FROM cpm_forecast f WHERE f.year = ? AND f.as_of = (SELECT MAX(g.as_of) FROM cpm_forecast g WHERE g.as_of <= ? AND g.source = f.source)', [year, at]) : [];
  // linked as the customers stand now (a name linked after the read counts straight away); a name not
  // linked to any customer still counts, under '~name'
  // a name not linked to a customer can be left out (Config › Customers): a stray or wrong line in a source
  const ign = new Set(json(setting('cpm_fc_ignore', '[]'), []).map((x) => String(x).trim().toLowerCase()));
  const names = nameMap(); const by = new Map(); const unmapped = new Map(); const ignored = new Map(); const srcOf = new Map();
  // each source's total per month, as SITHUB's Database adds them up (Amex: its TOTAL BAU row)
  const sources = {}; for (const r of rows) if (!r.tech) { const x = sources[r.source] || (sources[r.source] = Array(12).fill(0)); x[r.month - 1] += r.qty; }
  for (const r of rows) {
    const tri = r.trigram || names.get(String(r.name || '').trim().toLowerCase()) || null;
    if (!tri) {
      const s = srcOf.get(r.name) || srcOf.set(r.name, new Map()).get(r.name); s.set(r.source, r.as_of); // where it comes from: the source and its read
      if (ign.has(String(r.name || '').trim().toLowerCase())) { ignored.set(r.name, (ignored.get(r.name) || 0) + r.qty); continue; }
      unmapped.set(r.name, (unmapped.get(r.name) || 0) + r.qty);
    }
    const k = `${tri || `~${r.name}`}|${r.month}`; const x = by.get(k) || by.set(k, { total: 0, tech: {} }).get(k);
    if (r.tech) x.tech[r.tech] = (x.tech[r.tech] || 0) + r.qty; else x.total += r.qty;
  }
  const from = (name) => [...(srcOf.get(name) || [])].map(([source, asOf]) => ({ source, as_of: asOf }));
  return { as_of: at || null, by, sources, unmapped: [...unmapped].map(([name, qty]) => ({ name, qty, from: from(name) })).sort((a, b) => b.qty - a.qty),
    ignored: [...new Set([...ign])].map((n) => { const hit = [...ignored].find(([k]) => String(k).trim().toLowerCase() === n); return { name: hit ? hit[0] : n, qty: hit ? hit[1] : 0, from: hit ? from(hit[0]) : [] }; }) };
}

// the forecast lines feeding each customer in a month: 'TRI' (or '~name' when not linked) → [{ name, source, qty }]
function forecastNames(year, month) {
  const at = db.get('SELECT MAX(as_of) AS a FROM cpm_forecast')?.a; if (!at) return new Map();
  const rows = db.all('SELECT f.source, f.name, f.trigram, SUM(f.qty) AS qty FROM cpm_forecast f WHERE f.year = ? AND f.month = ? AND f.tech IS NULL AND f.as_of = (SELECT MAX(g.as_of) FROM cpm_forecast g WHERE g.as_of <= ? AND g.source = f.source) GROUP BY f.source, f.name, f.trigram', [year, month, at]);
  const names = nameMap(); const out = new Map();
  for (const r of rows) { const tri = r.trigram || names.get(String(r.name || '').trim().toLowerCase()) || `~${r.name}`; (out.get(tri) || out.set(tri, []).get(tri)).push({ name: r.name, source: r.source, qty: r.qty }); }
  for (const l of out.values()) l.sort((a, b) => b.qty - a.qty);
  return out;
}

// ---- actuals: DailyPersoData (else the timing runs), technology from the card's type ----------------
// byJob: each job on its own row too (CPM Weekly tells daily work from renewals by the job's priority)
function actuals(fromDay, toDay, cards, { byJob = false } = {}) {
  const pdata = require('./persodata');
  const machines = db.all('SELECT name, types FROM plan_machines');
  const machineTech = new Map(machines.map((m) => [String(m.name).toLowerCase(), String(m.types || '').split(/[,;/]/).map(normTech).filter(Boolean)]));
  const rows = pdata.has()
    ? db.all(`SELECT day, ${byJob ? 'job, ' : ''}trigram, item, machine, SUM(qty) AS qty FROM perso_output WHERE day >= ? AND day <= ?${pdata.filterSql()} GROUP BY day, ${byJob ? 'job, ' : ''}trigram, item, machine`, [fromDay, toDay])
    : (() => { try { return db.all(`SELECT substr(end_at, 1, 10) AS day, ${byJob ? 'job, ' : ''}trigram, item, machine, SUM(qty) AS qty FROM prod_runs WHERE source = 'perso' AND remake = 0 AND end_at IS NOT NULL AND job NOT LIKE 'M%' AND end_at >= ? AND end_at <= ? GROUP BY day, ${byJob ? 'job, ' : ''}trigram, item, machine`, [fromDay, `${toDay}T23:59:59`]); } catch { return []; } })();
  return rows.map((r) => {
    const card = cards ? cards.get(planning.axKey(r.item)) : null;
    const mt = machineTech.get(String(r.machine || '').toLowerCase()) || [];
    return { day: r.day, ...(byJob ? { job: r.job || '' } : {}), trigram: String(r.trigram || '').toUpperCase() || null, machine: r.machine || '', tech: normTech(card?.type) || (mt.length === 1 ? mt[0] : null), qty: r.qty || 0, card: card || null };
  });
}

// ---- cards: what a customer's volume is made of, by a card database column (for machine restrictions)
const CARD_FIELDS = { material: 'Material', name: 'Cardbody name', sides: 'Print sides', tag: 'Tag', provider: 'Provider', type: 'Type' };
const cardVal = (card, f) => String(card?.[f] ?? '').trim();
// the last year persoed: 'TRI|tech' (and '*|tech' for everyone) → Map(signature → share), a signature
// being the card's values for those fields ({ material: 'PVC' } as JSON)
function cardMix(cards, fields) {
  const to = ymd(new Date()); const fromD = new Date(); fromD.setFullYear(fromD.getFullYear() - 1);
  const by = new Map(); const put = (k, sig, q) => { const m = by.get(k) || by.set(k, new Map()).get(k); m.set(sig, (m.get(sig) || 0) + q); };
  for (const a of actuals(ymd(fromD), to, cards)) {
    if (!a.tech || !a.card) continue;
    const sig = JSON.stringify(Object.fromEntries(fields.map((f) => [f, cardVal(a.card, f)])));
    if (a.trigram) put(`${a.trigram}|${a.tech}`, sig, a.qty); put(`*|${a.tech}`, sig, a.qty);
  }
  for (const m of by.values()) { const tot = [...m.values()].reduce((x, y) => x + y, 0); for (const [k, q] of m) m.set(k, q / tot); }
  return by;
}
// a card column's values, the most persoed (last year) first: [{ value, qty }]
function cardValues(cards, field) {
  if (!CARD_FIELDS[field] || !cards) return [];
  const to = ymd(new Date()); const fromD = new Date(); fromD.setFullYear(fromD.getFullYear() - 1);
  const q = new Map(); for (const c of cards.values()) { const v = cardVal(c, field); if (v && !q.has(v)) q.set(v, 0); }
  for (const a of actuals(ymd(fromD), to, cards)) { const v = cardVal(a.card, field); if (v) q.set(v, (q.get(v) || 0) + a.qty); }
  return [...q].map(([value, qty]) => ({ value, qty })).sort((a, b) => b.qty - a.qty || a.value.localeCompare(b.value));
}

// ---- history (earlier years, uploaded) ------------------------------------------------------------
// A sheet with a row of months (JAN … DEC, or dates); a year above them (or given), FORECAST / ACTUAL above
// each month (or given); customers down the side by Trigram or Customer, perhaps a Technology. The CPM
// layout repeats a customer's total on each technology row (with a SPLIT column): taken once.
function parseHistory(buf, { kind = null, year = null } = {}) {
  const book = readBook(buf); const names = nameMap(); const out = [];
  for (const info of book.sheets) {
    if (/scenario/i.test(info.name)) continue; // a scenario copy isn't what happened
    const sh = book.sheet(info.name); const v = (c, r) => sh.cells.get(`${colLetters(c)}${r}`)?.v;
    let head = 0; let monthCols = [];
    // the header row: months, and Trigram or Customer down the side
    for (let r = 1; r <= Math.min(sh.maxRow, 12) && !head; r++) {
      const mc = []; let side = false;
      for (let c = 1; c <= sh.maxCol; c++) { const x = v(c, r); if (/^(trigram|customer)/i.test(String(x ?? '').trim())) side = true;
        const m = typeof x === 'number' && x > 30000 ? dateOf(x)?.m : (typeof x === 'string' && x.length <= 9 ? monthOf(x) : null); if (m) mc.push([c, m, typeof x === 'number' ? dateOf(x).y : null]); }
      // month names win: dates in the same row head worked-out tables beside (e.g. capacity needed)
      const named = mc.filter((x) => x[2] === null); const use = named.length >= 6 ? named : mc;
      if (use.length >= 6 && side) { head = r; monthCols = use; }
    }
    if (!head) continue;
    const label = (re) => { for (let c = 1; c <= sh.maxCol; c++) if (re.test(String(v(c, head) ?? '').trim())) return c; return null; };
    const cTri = label(/^trigram$/i); const cCust = label(/^customer/i); const cTech = label(/^tech/i); const cSplit = label(/^split$/i);
    if (!cTri && !cCust) continue;
    // each month column's year and kind: from the rows above (carried to the right), else as given
    let y = year ? Number(year) : null; let k = kind;
    const colInfo = monthCols.map(([c, m, dy]) => {
      for (let r = head - 1; r >= 1; r--) { const x = v(c, r); if (typeof x === 'number' && x >= 2000 && x <= 2100) { y = x; break; } }
      for (let r = head - 1; r >= 1; r--) { const x = String(v(c, r) ?? '').trim().toLowerCase(); if (/^act/.test(x)) { k = 'actual'; break; } if (/^(fc|forecast)/.test(x)) { k = 'forecast'; break; } }
      return { c, m, y: dy || y, k };
    });
    // a month column whose year rolls back past December belongs to the next year
    for (let i = 1; i < colInfo.length; i++) if (colInfo[i].m < colInfo[i - 1].m && colInfo[i].y === colInfo[i - 1].y) for (let j = i; j < colInfo.length; j++) if (colInfo[j].y === colInfo[i - 1].y) colInfo[j].y += 1;
    const seen = new Set();
    for (let r = head + 1; r <= sh.maxRow; r++) {
      const name = String(v(cCust, r) ?? '').trim(); let tri = String(v(cTri, r) ?? '').trim().toUpperCase();
      if (!tri && name) tri = names.get(name.toLowerCase()) || '';
      if (!tri && !name) continue;
      const tech = cTech && !cSplit ? normTech(v(cTech, r)) : null;
      const key = `${tri || name}|${tech || ''}`; if (cSplit && seen.has(key)) continue; seen.add(key);
      for (const ci of colInfo) { const q = Number(v(ci.c, r)); if (!ci.y || !ci.k || !Number.isFinite(q) || q === 0) continue; out.push({ year: ci.y, month: ci.m, trigram: tri || null, name: name || null, tech, kind: ci.k, qty: q }); }
    }
  }
  return out;
}
function storeHistory(rowsIn, file) {
  const now = new Date().toISOString();
  // the same customer, month and kind twice in one upload (two sheets): the first one counts
  const once = new Set(); const rows = rowsIn.filter((r) => { const k = `${r.year}|${r.month}|${r.trigram || r.name}|${r.tech || ''}|${r.kind}`; if (once.has(k)) return false; once.add(k); return true; }); const covered = new Set(rows.map((r) => `${r.year}|${r.month}|${r.kind}`));
  db.tx(() => {
    for (const k of covered) { const [y, m, kind] = k.split('|'); db.run('DELETE FROM cpm_history WHERE year = ? AND month = ? AND kind = ?', [+y, +m, kind]); }
    for (const r of rows) db.run('INSERT INTO cpm_history (year, month, trigram, name, tech, kind, qty, file, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [r.year, r.month, r.trigram, r.name, r.tech, r.kind, r.qty, file, now]);
  });
  const years = [...new Set(rows.map((r) => r.year))].sort();
  return { rows: rows.length, years, months: covered.size, customers: new Set(rows.map((r) => r.trigram || r.name)).size, unmapped: [...new Set(rows.filter((r) => !r.trigram).map((r) => r.name))] };
}
const historyCoverage = () => db.all('SELECT year, kind, COUNT(DISTINCT month) AS months, COUNT(DISTINCT trigram) AS customers, SUM(qty) AS qty, MAX(file) AS file, MAX(uploaded_at) AS at FROM cpm_history GROUP BY year, kind ORDER BY year, kind');

// ---- flex: actual ÷ forecast, month by month, from the history and the months gone by ----------------
function flex({ cards = null, upTo = null } = {}) {
  const pairs = new Map(); // 'TRI|y|m' → { fc, act }
  const put = (tri, y, m, k, q) => { const key = `${tri}|${y}|${m}`; const x = pairs.get(key) || pairs.set(key, { tri, y, m, fc: 0, act: 0 }).get(key); x[k] += q; };
  for (const r of db.all("SELECT trigram, year, month, kind, SUM(qty) AS q FROM cpm_history WHERE trigram IS NOT NULL GROUP BY trigram, year, month, kind")) put(r.trigram, r.year, r.month, r.kind === 'actual' ? 'act' : 'fc', r.q);
  // the months gone by since the forecast snapshots began: the forecast as it stood then, against what was done
  const uploaded = new Set(db.all('SELECT DISTINCT year, month, kind FROM cpm_history').map((r) => `${r.year}|${r.month}|${r.kind}`));
  const first = db.get('SELECT MIN(as_of) AS a FROM cpm_forecast')?.a;
  const now = upTo || ymd(new Date()).slice(0, 7);
  if (first) {
    for (let d = new Date(`${first}-01T12:00`); ymd(d).slice(0, 7) < now; d.setMonth(d.getMonth() + 1)) {
      const y = d.getFullYear(); const m = d.getMonth() + 1; const key = ym(y, m);
      const f = forecastOf(y, key);
      if (!uploaded.has(`${y}|${m}|forecast`)) for (const [k, x] of f.by) { const [tri, mm] = k.split('|'); if (+mm === m) put(tri, y, m, 'fc', x.total || Object.values(x.tech).reduce((a, b) => a + b, 0)); }
      if (!uploaded.has(`${y}|${m}|actual`)) {
        const last = new Date(y, m, 0).getDate();
        for (const a of actuals(`${key}-01`, `${key}-${pad(last)}`, cards)) if (a.trigram) put(a.trigram, y, m, 'act', a.qty);
      }
    }
  }
  const list = [...pairs.values()].filter((p) => p.fc > 0 && p.act > 0);
  const byCust = new Map();
  for (const p of list) { const c = byCust.get(p.tri) || byCust.set(p.tri, { trigram: p.tri, months: Array.from({ length: 12 }, () => []), years: new Map() }).get(p.tri);
    c.months[p.m - 1].push(p.act / p.fc); const yy = c.years.get(p.y) || c.years.set(p.y, { fc: 0, act: 0 }).get(p.y); yy.fc += p.fc; yy.act += p.act; }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const allMonths = Array.from({ length: 12 }, (_, i) => list.filter((p) => p.m === i + 1));
  const overall = { months: allMonths.map((l) => (l.length ? l.reduce((t, p) => t + p.act, 0) / l.reduce((t, p) => t + p.fc, 0) : null)),
    year: list.length ? list.reduce((t, p) => t + p.act, 0) / list.reduce((t, p) => t + p.fc, 0) : null };
  const customersOut = [...byCust.values()].map((c) => { const yrs = [...c.years].map(([y, x]) => ({ year: y, fc: x.fc, act: x.act, ratio: x.act / x.fc }));
    return { trigram: c.trigram, months: c.months.map(mean), years: yrs, year: mean(yrs.map((x) => x.ratio)), points: c.months.reduce((t, a) => t + a.length, 0) }; }).sort((a, b) => a.trigram.localeCompare(b.trigram));
  const clamp = (x) => Math.max(0.2, Math.min(3, x));
  // the factor used: the customer's for that month, else its year, else everyone's for the month, else 1
  const factor = (tri, m) => { const c = customersOut.find((x) => x.trigram === tri); const v = c?.months[m - 1] ?? c?.year ?? overall.months[m - 1] ?? overall.year; return v ? clamp(v) : 1; };
  return { customers: customersOut, overall, factor, pairs: list.length };
}

// ---- capacity: the calendar, the machines and speeds, the demand, and a scenario over them ----------
// Each technology's speed from Production's speeds (⚙ Setup): its own rule (type only), else the average
// of its rules for a material or print sides, else a rule for any type, else Production's flat rate.
// withFrom: { DOD: { speed, from } } — where it came from, to show.
function speeds(withFrom = false) {
  const rules = db.all('SELECT * FROM plan_speeds').filter((r) => Number(r.speed) > 0);
  const avg = (a) => Math.round(a.reduce((t, r) => t + Number(r.speed), 0) / a.length);
  const any = rules.filter((r) => !r.type && !r.material && !r.sides); const rate = Number(setting('plan_rate', '')) || null;
  const out = {};
  for (const t of TECHS) {
    const own = rules.filter((r) => normTech(r.type) === t);
    const plain = own.filter((r) => !r.material && !r.sides);
    out[t] = plain.length ? { speed: avg(plain), from: `Production's ${t} speed` }
      : own.length ? { speed: avg(own), from: `average of Production's ${own.length} ${t} speeds (by material / sides)` }
      : any.length ? { speed: avg(any), from: 'Production\'s speed for any type' }
      : rate ? { speed: rate, from: 'Production\'s flat rate' } : { speed: null, from: null };
  }
  return withFrom ? out : Object.fromEntries(Object.entries(out).map(([t, x]) => [t, x.speed]));
}
// OEE for a customer with none of its own here or in Production: Production's (⚙ Setup › OEE, when a
// customer has none), else capacity planning's default
function oeeFallback() {
  const p = Number(setting('plan_oee_default', '')); if (p > 0 && p <= 100) return p / 100;
  return Number(setting('cpm_oee_default', '0.35')) || 0.35;
}
// 🗓 a scenario change runs from a month ('YYYY-MM': its 1st) or a week ('YYYY-Www', ISO: its Monday) until a month (its
// last day) or a week (its Sunday); either may be blank (from the start / from then on). As days: { a, b } (null: open)
const MONTH_RE = /^(\d{4})-(\d{2})$/; const WEEK_RE = /^(\d{4})-W(\d{2})$/;
function isoMonday(y, w) { const jan4 = new Date(y, 0, 4, 12); const mon = new Date(jan4); mon.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (w - 1) * 7); return mon; }
function dayOfEdge(v, end) {
  const s = String(v || '').trim(); let m;
  if ((m = s.match(WEEK_RE))) { const d = isoMonday(Number(m[1]), Number(m[2])); if (end) d.setDate(d.getDate() + 6); return ymd(d); }
  if ((m = s.match(MONTH_RE))) return end ? ymd(new Date(Number(m[1]), Number(m[2]), 0, 12)) : `${m[1]}-${m[2]}-01`;
  return null;
}
const spanOf = (c) => ({ a: dayOfEdge(c.from, false), b: dayOfEdge(c.to, true) });
const activeOn = (day, c) => { const { a, b } = spanOf(c); return (!a || day >= a) && (!b || day <= b); };
// for what's worked out a month at a time (Matching's month, CPM Daily's day of a month): a change counts for a month
// when it runs on at least half its days (a change by months: exactly the months it names, as before)
function inMonth(month, c) {
  const first = `${month}-01`; const last = dayOfEdge(month, true); const { a, b } = spanOf(c);
  const s = !a || a < first ? first : a; const e = !b || b > last ? last : b; if (s > e) return false;
  return (new Date(`${e}T12:00`) - new Date(`${s}T12:00`)) / 86400000 + 1 >= (Number(last.slice(8)) / 2);
}
const inRange = inMonth;
function calendarOf(year) {
  const workDays = new Set(String(setting('plan_days', '1,2,3,4,5')).split(',').map(Number));
  const holidays = new Set(String(setting('cpm_holidays', '')).split(/[\s,;]+/).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)));
  const days = [];
  for (let d = new Date(year, 0, 1, 12); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
    const k = ymd(d); days.push({ day: k, month: k.slice(0, 7), work: workDays.has(d.getDay()) && !holidays.has(k), dow: d.getDay() });
  }
  return days;
}
// the week a day falls in: Monday-start ISO weeks (W01…), labelled with their Monday
function weekOf(day) {
  const d = new Date(`${day}T12:00`); const dow = (d.getDay() + 6) % 7; const mon = new Date(d); mon.setDate(d.getDate() - dow);
  const th = new Date(mon); th.setDate(mon.getDate() + 3); const jan4 = new Date(th.getFullYear(), 0, 4, 12);
  const wk = 1 + Math.round(((th - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  return { key: `${th.getFullYear()}-W${pad(wk)}`, monday: ymd(mon) };
}
/**
 * The plan for a year by month or week: per period and technology the forecast, flexed demand, the
 * capacity needed (÷ OEE), the capacity, the gap and the actual. changes: a scenario's changes.
 */
function compute({ year, period = 'month', changes = [], useFlex = true, cards = null }) {
  const cal = calendarOf(year);
  // capacity is the machines' full speed over the whole shift: the losses (breaks, change-overs, slow running,
  // rejects…) are all in the OEE, which the demand is divided by — counted there once, not taken off the hours too
  const shifts0 = Number(setting('cpm_shifts', '3')) || 3; const hours0 = shiftHours();
  const oeeDefault = oeeFallback();
  const sp = speeds();
  const prodOee = new Map(db.all('SELECT customer, oee FROM plan_oee').map((r) => [String(r.customer).toUpperCase(), r.oee]));
  const all = customers(); const custs = all.filter((c) => c.active);
  const fc = forecastOf(year);
  // the forecast counts whether or not its customers are set up here: a trigram not set up takes its
  // learned split and Production's OEE; a name not linked to a customer, the mix of everything persoed
  const known = new Set(all.map((c) => c.trigram));
  for (const k of new Set([...fc.by.keys()].map((x) => x.split('|')[0]))) {
    if (known.has(k)) continue; known.add(k);
    custs.push(k.startsWith('~') ? { trigram: k, name: k.slice(1), unlinked: true, split: null, oee: null } : { trigram: k, name: k, split: null, oee: null });
  }
  let unlinkedQty = 0;
  const fx = useFlex ? flex({ cards }) : null;
  const learned = learnedSplit(cards);
  const warnings = [];
  if (!db.get('SELECT 1 FROM plan_machines WHERE active = 1')) warnings.push('No machines in Production › Config — there\'s no capacity to plan against');
  for (const t of TECHS) if (!sp[t]) warnings.push(`No speed for ${t} in Production › Config › speeds — its capacity can't be worked out`);
  // machines: Production's, with the scenario's changes (dated by month)
  const base = db.all('SELECT * FROM plan_machines WHERE active = 1 ORDER BY sort_order, id').map((m) => ({ name: m.name, techs: String(m.types || '').split(/[,;/]/).map(normTech).filter(Boolean), base: true }));
  for (const m of base) if (!m.techs.length) m.techs = [...TECHS];
  const machines = [...base, ...changes.filter((c) => c.type === 'add_machine').map((c) => ({ name: c.name || 'New machine', techs: (c.techs || []).map(normTech).filter(Boolean), added: c }))];
  // a scenario's changes that would do nothing, or not what they seem to: said, not silent
  const names = new Set(machines.map((m) => m.name));
  const when = (c) => `${c.from ? ` from ${c.from}` : ''}${c.to ? ` until ${c.to}` : ''}`;
  for (const c of changes) {
    if (spanOf(c).a && spanOf(c).b && spanOf(c).b < spanOf(c).a) warnings.push(`A ${c.type.replace('_', ' ')} change runs from ${c.from} until ${c.to} — it never applies`);
    if (['remove_machine', 'capabilities', 'restrict'].includes(c.type) || (c.type === 'speed' && c.machine)) { if (!c.machine) warnings.push(`A ${c.type.replace('_', ' ')} change has no machine chosen — it does nothing`); else if (!names.has(c.machine)) warnings.push(`${c.machine} isn't a machine in Production › Config (or added by this scenario) — that change does nothing`); }
    if (c.type === 'add_machine' && !(c.techs || []).map(normTech).filter(Boolean).length) warnings.push(`${c.name || 'The machine added'} runs no technology — tick what it runs, or it adds nothing`);
    if (c.type === 'capabilities' && c.machine && !(c.techs || []).map(normTech).filter(Boolean).length) warnings.push(`${c.machine} is set to run nothing${when(c)} — the same as removing it`);
    if (c.type === 'new_customer') { const sp = Object.values(c.split || {}).reduce((a, b) => a + (Number(b) || 0), 0); if (c.split && Object.keys(c.split).length && Math.abs(sp - 1) > 0.005) warnings.push(`${c.name || 'The new customer'}'s split adds up to ${Math.round(sp * 100)}% — it's taken as shares of 100%`); if (!(Number(c.qty) > 0)) warnings.push(`${c.name || 'The new customer'} has no cards a month — it adds nothing`); }
    if ((c.type === 'oee' && !Number(c.points)) || (['volume', 'total_volume'].includes(c.type) && !Number(c.pct) && !Number(c.flat)) || (c.type === 'speed' && !Number(c.pct) && !Number(c.speed_flat))) warnings.push(`A ${c.type.replace('_', ' ')} change of 0 — it does nothing`);
    if (/^m_/.test(c.type || '')) { warnings.push(`${c.type === 'm_rnw_window' ? 'Matching\'s renewal window' : 'A Matching change'} shows on the Matching view (the Perso / Matching switch), not on perso's figures`); continue; }
    if (c.type === 'rnw_window') warnings.push(`The ${c.tech || ''} renewal window only changes CPM Daily — not the month or week figures`.replace('The  ', 'The '));
  }
  // CPM's own per-machine settings: availability (share of its hours for perso) and speed per technology
  const opts = json(setting('cpm_machines', '{}'), {});
  const machineAt = (m, day) => { // (a day: changes by week start and stop mid-month)
    if (m.added && !activeOn(day, m.added)) return null;
    if (changes.some((c) => c.type === 'remove_machine' && c.machine === m.name && activeOn(day, c))) return null;
    let techs = m.techs;
    for (const c of changes) if (c.type === 'capabilities' && c.machine === m.name && activeOn(day, c)) techs = (c.techs || []).map(normTech).filter(Boolean);
    const o = opts[m.name] || {};
    const speed = {}; for (const t of techs) { let s = Number(o.speed?.[t]) || sp[t] || 0; for (const c of changes) if (c.type === 'speed' && (!c.machine || c.machine === m.name) && (!c.tech || normTech(c.tech) === t) && activeOn(day, c)) s = s * (1 + (Number(c.pct) || 0) / 100) + (Number(c.speed_flat) || 0); speed[t] = Math.max(0, s); }
    const only = changes.filter((c) => c.type === 'restrict' && c.machine === m.name && activeOn(day, c))
      .map((c) => ({ customers: (c.customers || []).length ? new Set(c.customers) : null, field: CARD_FIELDS[c.field] && (c.values || []).length ? c.field : null, values: CARD_FIELDS[c.field] && (c.values || []).length ? new Set(c.values) : null }))
      .filter((r) => r.customers || r.values);
    return { techs, speed, only, avail: o.avail === undefined || o.avail === null || o.avail === '' ? 1 : Math.max(0, Math.min(1, Number(o.avail))) };
  };
  const shiftAt = (day) => { let s = shifts0; let h = hours0; for (const c of changes) if (c.type === 'shifts' && activeOn(day, c)) { if (Number(c.shifts) >= 0 && c.shifts !== '' && c.shifts !== null && c.shifts !== undefined) s = Number(c.shifts); } return { s, h }; };
  // demand per customer and month: forecast × flex (× the scenario's volume change), split, ÷ OEE
  const wdm = {}; for (const d of cal) if (d.work) wdm[d.month] = (wdm[d.month] || 0) + 1;
  const monthDemand = {}; // month → tech → { fc, demand, need }
  const detail = new Map(); // 'TRI|tech' → { trigram, name, tech, oee, months: { m: { fc, raw, split, oee } } }
  const custSplit = (c, m) => {
    const f = fc.by.get(`${c.trigram}|${m}`); const ft = f && Object.keys(f.tech).length ? f.tech : null;
    const s = c.split && Object.keys(c.split).length ? c.split : ft ? Object.fromEntries(Object.entries(ft).map(([t, q]) => [t, q / Object.values(ft).reduce((a, b) => a + b, 0)])) : learned.get(c.trigram) || learned.get('*') || parkMix;
    if (s === parkMix && parkMix) warnings.push('Nothing persoed with a card type to learn the split from (card database linked?) — customers without a split are spread like the machines\' capacity');
    return s;
  };
  // the last resort for a split: as the machines' hours and speeds spread over the technologies
  const parkMix = (() => { const x = {}; for (const m of base) { const o = opts[m.name] || {}; const a = o.avail === undefined || o.avail === null || o.avail === '' ? 1 : Number(o.avail) || 0;
    for (const t of m.techs) x[t] = (x[t] || 0) + ((Number(o.speed?.[t]) || sp[t] || 0) * a) / m.techs.length; }
    const tot = Object.values(x).reduce((p, q) => p + q, 0); return tot ? Object.fromEntries(Object.entries(x).map(([t, q]) => [t, q / tot])) : null; })();
  const extra = changes.filter((c) => c.type === 'new_customer');
  // a customer volume change with a flat number of cards: spread over the working days of its months (from … until;
  // no until: its from month only; no from: the year)
  const flats = changes.filter((c) => c.type === 'volume' && Number(c.flat)); const totals = changes.filter((c) => c.type === 'total_volume' && Number(c.flat));
  for (const c of flats) if (!c.customer) warnings.push('A flat volume needs a customer — it does nothing');
  // (its span as days: from … until; no until: its from month or week only; no from: the year)
  const flatSpan = (c) => { const a = dayOfEdge(c.from, false) || `${year}-01-01`; const b = dayOfEdge(c.to, true) || (c.from ? dayOfEdge(c.from, true) : `${year}-12-31`); return a <= b ? [a, b] : [b, a]; };
  const inFlat = (day, c) => { const [a, b] = flatSpan(c); return day >= a && day <= b; };
  const calCache = new Map(); const workdaysIn = (mon) => { const y = Number(mon.slice(0, 4)); if (!calCache.has(y)) { const w = {}; for (const d of calendarOf(y)) if (d.work) w[d.month] = (w[d.month] || 0) + 1; calCache.set(y, w); } return calCache.get(y)[mon] || 0; };
  const flatDays = (c) => { const [a, b] = flatSpan(c); let n = 0; for (let y = Number(a.slice(0, 4)); y <= Number(b.slice(0, 4)); y++) for (const d of calendarOf(y)) if (d.work && d.day >= a && d.day <= b) n++; return n; };
  void workdaysIn;
  // machines that may only run some customers / cards: their fields' mix per customer, learned from what ran
  const restricts = changes.filter((c) => c.type === 'restrict' && c.machine);
  const fcTris = new Set([...fc.by.keys()].map((k) => k.split('|')[0]));
  for (const c of restricts) if ((c.customers || []).length && !c.customers.some((tri) => fcTris.has(tri)) && !changes.some((x) => x.type === 'new_customer' && c.customers.includes(x.name))) warnings.push(`${c.machine} is kept for ${c.customers.join(', ')}, who have no forecast in ${year} — it stands idle`);
  const rFields = [...new Set(restricts.filter((c) => c.field && CARD_FIELDS[c.field] && (c.values || []).length).map((c) => c.field))];
  const mixOf = rFields.length ? cardMix(cards, rFields) : new Map();
  if (rFields.length && !cards) warnings.push('A machine is restricted to some cards, but the card database isn\'t linked — its cards can\'t be told apart, so it gets none of that work');
  // 🗓 a month's demand is worked out for each stretch of its working days that the same changes apply to (changes by
  // week start and stop mid-month), each weighted by its days; a day then takes its stretch's figures
  const DEMAND = new Set(['volume', 'total_volume', 'oee', 'new_customer']); const isFlat = (c) => (c.type === 'volume' || c.type === 'total_volume') && Number(c.flat);
  const onDay = (day, c) => (isFlat(c) ? inFlat(day, c) : activeOn(day, c));
  const blankMd = () => Object.fromEntries(TECHS.map((t) => [t, { fc: 0, demand: 0, need: 0, added: 0, added_need: 0, buckets: new Map() }]));
  const daySeg = new Map(); // day → its stretch { md, days }
  for (let m = 1; m <= 12; m++) {
    const month = ym(year, m); const md = monthDemand[month] = blankMd();
    const mdays = cal.filter((d) => d.month === month && d.work).map((d) => d.day);
    const segs = new Map(); for (const day of mdays) { const on = changes.filter((c) => DEMAND.has(c.type) && onDay(day, c)); const k = on.map((c) => changes.indexOf(c)).join(','); (segs.get(k) || segs.set(k, { on: new Set(on), days: [] }).get(k)).days.push(day); }
    if (!segs.size) segs.set('', { on: new Set(changes.filter((c) => DEMAND.has(c.type) && inMonth(month, c))), days: [] }); // (no working days: as the month)
    for (const sg of segs.values()) {
    const w = mdays.length ? sg.days.length / mdays.length : 1; const smd = sg.md = blankMd(); for (const day of sg.days) daySeg.set(day, sg);
    const on = (c) => sg.on.has(c);
    const add = (tri, qty0, split, oeeOf, name = tri, raw0 = qty0, extra0 = 0) => {
      const qty = qty0 * w; const raw = raw0 * w; const extra = extra0 * w; const md = smd; // (this stretch's share of the month)
      for (const [t0, share] of Object.entries(split)) { const t = normTech(t0); if (!md[t] || !share) continue;
        const oee0 = Math.max(0.05, Math.min(1, oeeOf(t))); let oee = oeeOf(t); for (const c of changes) if (c.type === 'oee' && (!c.customer || c.customer === tri) && (!c.tech || normTech(c.tech) === t) && on(c)) oee += (Number(c.points) || 0) / 100;
        oee = Math.max(0.05, Math.min(1, oee));
        md[t].demand += qty * share; md[t].need += (qty * share) / oee; md[t].added += extra * share; md[t].added_need += (extra * share) / oee;
        // each customer and technology, for the export: the customer's forecast (× flex, scenario), its split and OEE
        const dk = `${tri}|${t}`; const D = detail.get(dk) || detail.set(dk, { trigram: tri.startsWith('~') ? '' : tri, name, tech: t, oee: oee0, months: {} }).get(dk);
        const prev = D.months[m];
        D.months[m] = prev ? { ...prev, fc: prev.fc + qty, raw: prev.raw + raw, extra: (prev.extra || 0) + extra } : { fc: qty, raw, split: share, oee, extra };
        if (restricts.length) { // by customer and card, for the machines that may only run some
          const mix = mixOf.get(`${tri}|${t}`) || mixOf.get(`*|${t}`) || new Map([['{}', 1]]);
          for (const [sig, f] of mix) { const k = `${tri}\u0001${sig}`; md[t].buckets.set(k, (md[t].buckets.get(k) || 0) + ((qty * share) / oee) * f); }
        } }
    };
    const seenM = []; // this month's customers as counted, for a total flat volume
    for (const c of custs) {
      const f = fc.by.get(`${c.trigram}|${m}`); if (!f) continue;
      if (c.unlinked) unlinkedQty += f.total || Object.values(f.tech).reduce((a, b) => a + b, 0);
      let qty = f.total || Object.values(f.tech).reduce((a, b) => a + b, 0); if (!qty) continue;
      const split = custSplit(c, m);
      if (!split) { warnings.push(`${c.unlinked ? `“${c.name}”` : c.trigram}: no technology split — set one on Customers`); continue; }
      for (const [t0, share] of Object.entries(split)) { const t = normTech(t0); if (smd[t]) smd[t].fc += qty * share * w; }
      if (fx) qty *= fx.factor(c.trigram, m);
      const before = qty;
      for (const ch of changes) if (ch.type === 'volume' && (!ch.customer || ch.customer === c.trigram) && on(ch)) qty *= 1 + (Number(ch.pct) || 0) / 100;
      for (const ch of changes) if (ch.type === 'total_volume' && on(ch)) qty *= 1 + (Number(ch.pct) || 0) / 100; // every customer
      const oeeOf = (t) => Number(c.oee?.[t]) || Number(prodOee.get(c.trigram)) || oeeDefault;
      add(c.trigram, qty, split, oeeOf, c.name || c.trigram, f.total || Object.values(f.tech).reduce((a, b) => a + b, 0), Math.max(0, qty - before));
      seenM.push({ c, qty, split, oeeOf });
    }
    // 🧪 total volume, flat: the cards (+ or −) over the working days between its months, this month's part shared
    // among the customers by their forecast (as changed) — a decrease never takes more than there is
    for (const ch of totals) {
      if (!on(ch)) continue; // (× this stretch's share, in add)
      const part = (Number(ch.flat) * mdays.length) / (flatDays(ch) || 1); const tot = seenM.reduce((x, y) => x + y.qty, 0); if (!part || !tot) continue;
      const k = Math.max(-1, part / tot);
      for (const y of seenM) { const v = y.qty * k; if (Math.abs(v) < 1e-9) continue; add(y.c.trigram, v, y.split, y.oeeOf, y.c.name || y.c.trigram, 0, Math.max(0, v)); }
    }
    for (const ch of flats) {
      if (!on(ch)) continue;
      const c = all.find((x) => x.trigram === ch.customer); const per = (Number(ch.flat) * mdays.length) / (flatDays(ch) || 1); if (!c || !per) continue;
      const split = custSplit(c, m); if (!split) { warnings.push(`${c.trigram}: no technology split for the flat volume — set one on Customers`); continue; }
      add(c.trigram, per, split, (t) => Number(c.oee?.[t]) || Number(prodOee.get(c.trigram)) || oeeDefault, c.name || c.trigram, 0, per);
    }
    for (const nc of extra) if (on(nc)) { // its split as shares of 100% (50 / 30 is 62.5% / 37.5%), none: all DOD
      const sp = Object.fromEntries(Object.entries(nc.split || {}).filter(([, v]) => Number(v) > 0)); const tot = Object.values(sp).reduce((a, b) => a + Number(b), 0);
      add(nc.name || 'New', Number(nc.qty) || 0, tot ? Object.fromEntries(Object.entries(sp).map(([t, v]) => [t, Number(v) / tot])) : { DOD: 1 }, () => Number(nc.oee) || oeeDefault, `${nc.name || 'New'} (new)`); }
    // the month: its stretches added up
    for (const t of TECHS) { for (const k of ['fc', 'demand', 'need', 'added', 'added_need']) md[t][k] += sg.md[t][k]; for (const [k, q] of sg.md[t].buckets) md[t].buckets.set(k, (md[t].buckets.get(k) || 0) + q); }
    }
  }
  // per day: demand spread over the month's working days; machine hours; then by period
  const keyOf = (d) => (period === 'week' ? weekOf(d.day).key : d.month);
  const periods = new Map();
  const acts = actuals(`${year}-01-01`, `${year}-12-31`, cards);
  const actBy = new Map(); for (const a of acts) { if (!a.tech) continue; const k = `${a.day}|${a.tech}`; actBy.set(k, (actBy.get(k) || 0) + a.qty); }
  for (const d of cal) {
    const k = keyOf(d);
    const P = periods.get(k) || periods.set(k, { key: k, label: period === 'week' ? `${k.slice(5)} · ${weekOf(d.day).monday.slice(5).split('-').reverse().join('/')}` : new Date(`${d.day}T12:00`).toLocaleDateString('en-GB', { month: 'short' }), start: d.day, end: d.day, workdays: 0,
      techs: Object.fromEntries(TECHS.map((t) => [t, { fc: 0, demand: 0, need: 0, capacity: 0, actual: 0, added: 0, added_need: 0 }])), machines: {} }).get(k);
    P.end = d.day;
    for (const t of TECHS) P.techs[t].actual += actBy.get(`${d.day}|${t}`) || 0;
    if (!d.work) continue;
    P.workdays++;
    const share = 1 / (wdm[d.month] || 1);
    P.share = P.share || {}; P.share[d.month] = (P.share[d.month] || 0) + share;
    const sg = daySeg.get(d.day); const per = sg && sg.days.length ? 1 / sg.days.length : 0; // (its stretch's figures, a day's part of them)
    for (const t of TECHS) { const md = sg ? sg.md[t] : monthDemand[d.month][t]; const f = sg ? per : share; P.techs[t].fc += md.fc * f; P.techs[t].demand += md.demand * f; P.techs[t].need += md.need * f; P.techs[t].added += md.added * f; P.techs[t].added_need += md.added_need * f;
      if (md.buckets.size) { const B = P.buckets || (P.buckets = new Map()); for (const [k, q] of md.buckets) { const kk = `${t}\u0001${k}`; B.set(kk, (B.get(kk) || 0) + q * f); } } }
    const { s, h } = shiftAt(d.day);
    P.hours = (P.hours || 0) + s * h; P.shifts = s; P.hph = h;
    for (const m of machines) { const at = machineAt(m, d.day); if (!at) continue; const x = P.machines[m.name] || (P.machines[m.name] = { hours: 0, techs: at.techs, speed: at.speed }); x.hours += s * h * at.avail; x.techs = at.techs; x.speed = at.speed; x.only = at.only; x.avail = at.avail; }
  }
  // capacity: one-technology machines first; a machine running several gives its hours where they're short
  const out = [...periods.values()].map((P) => {
    const T = P.techs; const alloc = {};
    if (Object.values(P.machines).some((x) => x.only?.length)) placeWork(P, alloc);
    else {
    for (const [name, x] of Object.entries(P.machines)) if (x.techs.length === 1) { const t = x.techs[0]; if (T[t]) { T[t].capacity += x.hours * (x.speed[t] || 0); alloc[name] = { [t]: x.hours }; } }
    for (const [name, x] of Object.entries(P.machines)) {
      if (x.techs.length < 2) continue;
      const ts = x.techs.filter((t) => T[t] && x.speed[t] > 0); if (!ts.length) continue;
      const short = Object.fromEntries(ts.map((t) => [t, Math.max(0, T[t].need - T[t].capacity) / x.speed[t]])); // hours needed
      const want = Object.values(short).reduce((a, b) => a + b, 0);
      let left = x.hours; alloc[name] = {};
      for (const t of ts) { const hrs = want ? Math.min(short[t], x.hours * (short[t] / want)) : 0; alloc[name][t] = hrs; left -= hrs; }
      for (const t of ts) alloc[name][t] += left / ts.length; // what nobody needs, shared
      for (const t of ts) T[t].capacity += alloc[name][t] * x.speed[t];
    }
    }
    for (const t of TECHS) { const x = T[t]; x.gap = x.capacity - x.need; x.util = x.capacity ? x.need / x.capacity : null;
      if (x.unplaced > 0.005 * x.need) { x.gap = Math.min(x.gap, -x.unplaced); x.util = Math.max(x.util || 0, x.need / Math.max(1, x.need - x.unplaced)); } }
    const tot = { fc: 0, demand: 0, need: 0, capacity: 0, actual: 0 }; for (const t of TECHS) for (const k of Object.keys(tot)) tot[k] += T[t][k];
    tot.gap = tot.capacity - tot.need; tot.util = tot.capacity ? tot.need / tot.capacity : null;
    return { key: P.key, label: P.label, start: P.start, end: P.end, workdays: P.workdays, hours: P.hours || 0, shifts: P.shifts ?? null, hph: P.hph ?? null, share: P.share || {}, techs: T, total: tot,
      machines: Object.entries(P.machines).map(([name, x]) => ({ name, hours: x.hours, avail: x.avail, techs: x.techs, speed: x.speed, alloc: alloc[name] || {},
        only: (x.only || []).map((r) => ({ customers: r.customers ? [...r.customers] : null, field: r.field, values: r.values ? [...r.values] : null })) })) };
  });
  return { year, period, techs: TECHS, speeds: sp, speed_from: Object.fromEntries(Object.entries(speeds(true)).map(([t, x]) => [t, x.from])), oee_fallback: oeeDefault, oee_fallback_from: Number(setting('plan_oee_default', '')) > 0 ? 'production' : 'cpm', shifts: shifts0, hours: hours0, forecast_as_of: fc.as_of, unmapped: fc.unmapped.slice(0, 30), unmapped_count: fc.unmapped.length, unmapped_ignored: fc.ignored, unmapped_qty: unlinkedQty,
    forecast_sources: fc.sources, forecast_counted: Object.fromEntries(Object.entries(monthDemand).map(([k, md]) => [k, TECHS.reduce((t, x) => t + md[x].fc, 0)])),
    forecast_total: [...fc.by.values()].reduce((t, f) => t + (f.total || Object.values(f.tech).reduce((a, b) => a + b, 0)), 0),
    machines: machines.map((m) => ({ name: m.name, techs: m.techs, added: !!m.added, ...(opts[m.name] || {}) })), detail: [...detail.values()], periods: out, warnings: [...new Set(warnings)], flex: fx ? { overall: fx.overall.year, pairs: fx.pairs } : null };
}
// With machines that may only run some customers / cards: each piece of work (technology, customer,
// card) goes to the machines allowed it — the most restricted first, then those running one technology,
// then those running several — in proportion to what's left. Work no machine may run is 'unplaced'.
// A free machine's hours left over are its technologies' capacity, shared evenly; a restricted one's
// are idle (reserved for what it may run), so its capacity is only what it's given.
function placeWork(P, alloc) {
  const T = P.techs; for (const t of TECHS) T[t].reserved = 0;
  const work = [...(P.buckets || new Map())].map(([k, need]) => { const [t, cust, sig] = k.split('\u0001'); return { t, cust, sig: json(sig, {}), rem: need }; });
  const may = (x, b) => x.techs.includes(b.t) && x.speed[b.t] > 0 && (x.only || []).every((r) => (!r.customers || r.customers.has(b.cust)) && (!r.values || r.values.has(String(b.sig[r.field] ?? ''))));
  const list = Object.entries(P.machines).map(([name, x]) => ({ name, x, eligible: work.filter((b) => may(x, b)) }));
  const rank = (m) => (m.x.only?.length ? 0 : m.x.techs.length === 1 ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b) || a.eligible.reduce((s, w) => s + w.rem, 0) - b.eligible.reduce((s, w) => s + w.rem, 0));
  for (const { name, x, eligible } of list) {
    const ts = x.techs.filter((t) => T[t] && x.speed[t] > 0); alloc[name] = {}; if (!ts.length) continue;
    const hrs = eligible.reduce((s, b) => s + b.rem / x.speed[b.t], 0); const use = Math.min(x.hours, hrs); const f = hrs ? use / hrs : 0;
    for (const t of ts) alloc[name][t] = 0;
    for (const b of eligible) { const done = b.rem * f; b.rem -= done; alloc[name][b.t] += done / x.speed[b.t]; }
    // hours left over: the technologies' capacity on a free machine; on a restricted one they're idle —
    // no one else may use them — so they're not capacity, only 'reserved'
    for (const t of ts) { const spare = (x.hours - use) / ts.length; if (x.only?.length) T[t].reserved = (T[t].reserved || 0) + spare * x.speed[t]; else alloc[name][t] += spare; T[t].capacity += alloc[name][t] * x.speed[t]; }
  }
  for (const t of TECHS) { T[t].unplaced = 0; T[t].reserved = T[t].reserved || 0; }
  for (const b of work) if (T[b.t]) T[b.t].unplaced += b.rem;
}

// a customer's split by technology from what was persoed over the last year: trigram → { DOD: 0.7, … }
function learnedSplit(cards) {
  const to = ymd(new Date()); const fromD = new Date(); fromD.setFullYear(fromD.getFullYear() - 1);
  const by = new Map();
  for (const a of actuals(ymd(fromD), to, cards)) { if (!a.trigram || !a.tech) continue; const x = by.get(a.trigram) || by.set(a.trigram, {}).get(a.trigram); x[a.tech] = (x[a.tech] || 0) + a.qty; }
  const all = {}; for (const x of by.values()) for (const [t, q] of Object.entries(x)) all[t] = (all[t] || 0) + q;
  if (Object.keys(all).length) by.set('*', all); // the mix of everything persoed: for a forecast name not linked to a customer
  const out = new Map();
  for (const [tri, x] of by) { const tot = Object.values(x).reduce((a, b) => a + b, 0); if (tot) out.set(tri, Object.fromEntries(Object.entries(x).map(([t, q]) => [t, Math.round((q / tot) * 1000) / 1000]))); }
  return out;
}

// The CPM workbook's Config sheet: Customer, the split (DOD / EMB / LAS), the OEE (DOD / EMB / LAS), Trigram.
function parseConfig(buf) {
  const book = readBook(buf); const out = [];
  for (const info of book.sheets) {
    if (!/config/i.test(info.name)) continue;
    const sh = book.sheet(info.name); const v = (c, r) => sh.cells.get(`${colLetters(c)}${r}`)?.v;
    let cTri = null; for (let c = 1; c <= sh.maxCol; c++) if (/^trigram$/i.test(String(v(c, 1) ?? '').trim())) cTri = c;
    if (!cTri) continue;
    const techCols = []; for (let c = 2; c < cTri; c++) { const t = normTech(v(c, 2)); if (t) techCols.push([c, t]); }
    const half = techCols.length / 2; const splitCols = techCols.slice(0, half); const oeeCols = techCols.slice(half);
    for (let r = 3; r <= sh.maxRow; r++) {
      const name = String(v(1, r) ?? '').trim(); const tri = String(v(cTri, r) ?? '').trim().toUpperCase(); if (!name || !tri) continue;
      const split = {}; for (const [c, t] of splitCols) { const x = Number(v(c, r)); if (x) split[t] = x; }
      const oee = {}; for (const [c, t] of oeeCols) { const x = Number(v(c, r)); if (x) oee[t] = x; }
      out.push({ trigram: tri, name, split, oee });
    }
    if (out.length) return { sheet: info.name, customers: out };
  }
  throw new Error('No Config sheet with a Trigram column');
}

/**
 * 🏭 Theoretical site capacity: what each machine could make running flat out at its run speed through
 * every available hour — no OEE, no forecast. Hours: working days (Production's) less holidays ×
 * shifts × 8 hours × the machine's availability for perso (⚙ Capacity). A machine
 * running several technologies is shown at each of its speeds; its "most" is at its fastest.
 */
// What each machine ran over the last 12 months, by technology (cards persoed; the technology from the card
// database, or the machine's only one): { 'machine name lowercased': { qty: { DOD: n }, unknown: n } }
function machineMix(cards) {
  const to = ymd(new Date()); const fromD = new Date(); fromD.setFullYear(fromD.getFullYear() - 1);
  const by = new Map();
  for (const a of actuals(ymd(fromD), to, cards)) {
    const k = String(a.machine || '').trim().toLowerCase(); if (!k || !(a.qty > 0)) continue;
    const x = by.get(k) || by.set(k, { qty: {}, unknown: 0 }).get(k);
    if (a.tech) x.qty[a.tech] = (x.qty[a.tech] || 0) + a.qty; else x.unknown += a.qty;
  }
  return { by, from: ymd(fromD), to };
}
function siteCapacity(year, cards = null) {
  const cal = calendarOf(year);
  const shifts = Number(setting('cpm_shifts', '3')) || 0;
  const dayHours = shifts * shiftHours(); // the hours a shift counted (no OEE here)
  const sp = speeds(true); const opts = json(setting('cpm_machines', '{}'), {});
  const months = Array.from({ length: 12 }, (_, i) => ({ key: ym(year, i + 1), label: new Date(year, i, 1, 12).toLocaleDateString('en-GB', { month: 'short' }), workdays: 0 }));
  for (const d of cal) if (d.work) months[Number(d.month.slice(5)) - 1].workdays++;
  const workdays = months.reduce((a, m) => a + m.workdays, 0);
  const weekDays = String(setting('plan_days', '1,2,3,4,5')).split(',').filter((x) => /^[0-6]$/.test(x.trim())).length;
  const warnings = [];
  const mixes = machineMix(cards);
  const machines = db.all('SELECT * FROM plan_machines WHERE active = 1 ORDER BY sort_order, id').map((m) => {
    let techs = String(m.types || '').split(/[,;/]/).map(normTech).filter(Boolean); if (!techs.length) techs = [...TECHS];
    const o = opts[m.name] || {};
    const avail = o.avail === undefined || o.avail === null || o.avail === '' ? 1 : Math.max(0, Math.min(1, Number(o.avail)));
    const h = dayHours * avail;
    const per = {};
    for (const t of techs) {
      const own = Number(o.speed?.[t]) || 0; const speed = own || sp[t]?.speed || 0;
      if (!speed) warnings.push(`${m.name}: no ${t} speed (Production › Config › speeds, or Capacity) — counted as 0`);
      per[t] = { speed, from: own ? 'machine' : sp[t]?.speed ? 'production' : null, hour: speed, day: speed * h, week: speed * h * weekDays, months: months.map((mo) => speed * h * mo.workdays), year: speed * h * workdays };
    }
    const bestT = techs.reduce((b, t) => (!b || per[t].speed > per[b].speed ? t : b), null);
    const best = bestT ? { tech: bestT, ...per[bestT] } : null;
    // several technologies: at the mix it ran over the last 12 months — each technology's share of the cards,
    // made at its own speed (so the cards an hour are 1 ÷ Σ share ÷ speed)
    let mix = null;
    if (techs.length > 1) {
      const hist = mixes.by.get(String(m.name).trim().toLowerCase());
      const q = Object.fromEntries(techs.map((t) => [t, hist?.qty[t] || 0])); const tot = Object.values(q).reduce((a, b) => a + b, 0);
      const ok = tot > 0 && techs.every((t) => !q[t] || per[t].speed > 0);
      if (ok) {
        const split = Object.fromEntries(techs.map((t) => [t, q[t] / tot]));
        const hour = 1 / techs.reduce((a, t) => a + (split[t] ? split[t] / per[t].speed : 0), 0);
        mix = { split, cards: tot, unknown: hist.unknown || 0, from: mixes.from, to: mixes.to, hour, day: hour * h, week: hour * h * weekDays, months: months.map((mo) => hour * h * mo.workdays), year: hour * h * workdays };
      }
    }
    const counted = mix ? { basis: 'mix', ...mix } : best ? { basis: techs.length > 1 ? 'fastest' : 'only', ...best } : null;
    return { name: m.name, techs, avail, hours_day: h, hours_year: h * workdays, per, best, mix, counted };
  });
  if (!machines.length) warnings.push('No machines in Production › Config — there\'s no capacity to show');
  if (!dayHours) warnings.push('No working hours: set the shifts a day and productive hours a shift on Capacity');
  const sum = (pick) => ({ day: 0, week: 0, year: 0, months: months.map(() => 0), ...machines.reduce((acc, m) => { const x = pick(m); if (!x) return acc;
    acc.day = (acc.day || 0) + x.day; acc.week = (acc.week || 0) + x.week; acc.year = (acc.year || 0) + x.year; acc.months = (acc.months || months.map(() => 0)).map((v, i) => v + x.months[i]); return acc; }, {}) });
  const byTech = Object.fromEntries(TECHS.map((t) => [t, { machines: machines.filter((m) => m.per[t]).length, ...sum((m) => m.per[t]) }]));
  // the site total by technology: each machine's cards at its mix (or its one / fastest technology)
  const countedBy = Object.fromEntries(TECHS.map((t) => [t, sum((m) => { const c = m.counted; if (!c) return null; const f = c.basis === 'mix' ? c.split[t] || 0 : c.tech === t ? 1 : 0;
    return f ? { day: c.day * f, week: c.week * f, year: c.year * f, months: c.months.map((v) => v * f) } : null; })]));
  for (const m of machines) if (m.techs.length > 1 && !m.mix && m.best) warnings.push(`${m.name}: no record of what it ran by technology in the last 12 months${cards ? '' : ' (the card database, which tells the technology, isn\'t linked in Production › Config)'}, so it's counted at its fastest`);
  // 🔗 Matching: its running machines (Production › Config) flat out the same hours — items, no OEE; the machines
  // ticked for metal also as they'd do metal cards only, at their metal speed
  let om = []; try { om = db.all('SELECT name, speed, metal, metal_speed, hand FROM plan_otto_machines WHERE active = 1 ORDER BY sort_order, id'); } catch { /* none */ }
  const flat = (speed) => ({ hour: speed, day: speed * dayHours, week: speed * dayHours * weekDays, months: months.map((mo) => speed * dayHours * mo.workdays), year: speed * dayHours * workdays });
  const mMachines = om.map((m) => { const speed = Number(m.speed) || 0; const ms = m.metal ? Number(m.metal_speed) || 0 : 0;
    if (!speed) warnings.push(`${m.name}: no Matching speed (Production › Config) — counted as 0`);
    return { name: m.name, speed, hours_day: dayHours, hand: !!m.hand, metal: !!m.metal, metal_speed: ms || null, ...flat(speed), metal_flat: ms ? flat(ms) : null }; });
  const mSum = (list, pick) => list.reduce((acc, m) => { const x = pick(m); if (!x) return acc; return { day: acc.day + x.day, week: acc.week + x.week, year: acc.year + x.year, months: acc.months.map((v, i) => v + x.months[i]) }; }, { day: 0, week: 0, year: 0, months: months.map(() => 0) });
  const match = { machines: mMachines, total: mSum(mMachines, (m) => m), metal: mMachines.some((m) => m.metal_flat) ? mSum(mMachines, (m) => m.metal_flat) : null,
    otto: mSum(mMachines, (m) => (m.hand ? null : m)), hand: mMachines.some((m) => m.hand) ? mSum(mMachines, (m) => (m.hand ? m : null)) : null };
  return { match, year, shifts, hours: shiftHours(), hours_day: dayHours, week_days: weekDays, workdays, holidays: cal.filter((d) => !d.work && String(setting('plan_days', '1,2,3,4,5')).split(',').map(Number).includes(d.dow)).length,
    months, techs: TECHS, speed_from: Object.fromEntries(Object.entries(sp).map(([t, x]) => [t, x])), machines, total: sum((m) => m.counted), by_tech: byTech, counted_by_tech: countedBy, cards: !!cards, warnings: [...new Set(warnings)] };
}

module.exports = { inMonth, spanOf, activeOn, shiftHours, forecastNames, calendarOf, forecastUnchanged, beneluxCompact, AMEX_ROWS, detectForecast, TECHS, CARD_FIELDS, cardValues, cardMix, oeeFallback, forecastStatus, normTech, customers, nameMap, parseBenelux, parseAmex, refreshForecasts, remapForecasts, forecastOf, actuals, parseHistory, storeHistory, historyCoverage, flex, speeds, compute, learnedSplit, parseConfig, weekOf, siteCapacity, machineMix };
