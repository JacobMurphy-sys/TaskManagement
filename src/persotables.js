'use strict';
// 🏷 Readable names for perso's machines and operators: the card database (the file the Cards table is in) also has the
// tables "Machines (Perso)" and "Operators", a translation of DailyPersoData's Machine WS Name (column L, kept as the
// station) and Operator (column S) into names people know. Read like the card database: a big file in the reading
// thread (bgread), again only when the file changes.
//
// Which columns: the one whose values match DailyPersoData's (its WS names / operators) is the key; the readable one is a
// column called like a name (Name, Description, Naam, …), else the first other column with text in it. What was used is
// passed on, so a page can say so.
//
//   lookup() → { machine(station), operator(code), info: { machines: { table, key, label, rows, matched }, operators: … }, status }

const fs = require('fs');
const db = require('./db');

const TABLES = { machines: ['machines (perso)', 'machines perso', 'machinesperso'], operators: ['operators', 'operator'] };
const LABEL_RE = /name|naam|description|omschrijving|display|label|full|title/i;
const BIG = 5 * 1024 * 1024;
const norm = (v) => String(v ?? '').trim().toUpperCase();
const loose = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');
const setting = (k) => { try { return db.get('SELECT value FROM settings WHERE key = ?', [k])?.value ?? null; } catch { return null; } };
const fileOf = () => String(setting('plan_db') || '').trim().replace(/^"(.*)"$/, '$1') || null;

// the two tables as they are in the file: { machines: { table, columns, rows } | null, operators: … }
function readTablesNow({ file }) {
  const out = { machines: null, operators: null };
  if (/\.xls[xm]$/i.test(file)) {
    const { readBook } = require('./xlsxread');
    const L = (n) => { let x = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) x = String.fromCharCode(65 + ((n - 1) % 26)) + x; return x; };
    const rowCells = (sh, r) => { const cells = []; for (let c = 1; c <= sh.maxCol; c++) { const cell = sh.cells.get(`${L(c)}${r}`); if (cell) cells.push({ col: c, v: cell.v }); } return cells; };
    const book = readBook(fs.readFileSync(file));
    for (const [k, names] of Object.entries(TABLES)) {
      const info = book.sheets.find((s) => names.map(loose).includes(loose(s.name))); if (!info) continue;
      const sh = book.sheet(info.name); const head = new Map(); for (const c of rowCells(sh, 1)) if (c.v !== null && c.v !== '') head.set(c.col, String(c.v).trim());
      const rows = []; for (let r = 2; r <= sh.maxRow; r++) { const o = {}; for (const c of rowCells(sh, r)) if (head.has(c.col)) o[head.get(c.col)] = c.v; if (Object.keys(o).length) rows.push(o); }
      out[k] = { table: info.name, columns: [...head.values()], rows };
    }
    return out;
  }
  const MDBReader = require('mdb-reader').default || require('mdb-reader');
  const reader = new MDBReader(fs.readFileSync(file));
  const names = reader.getTableNames();
  for (const [k, want] of Object.entries(TABLES)) {
    const name = names.find((n) => want.map(loose).includes(loose(n))); if (!name) continue;
    const t = reader.getTable(name);
    out[k] = { table: name, columns: t.getColumnNames(), rows: t.getData() };
  }
  return out;
}

let cache = null; // { sig, tables, job }
// the tables (cached; a big file read in the background: null until it's done) → { status, tables }
function tables() {
  const file = fileOf(); if (!file) return { status: 'none', tables: null };
  let st; try { st = fs.statSync(file); } catch { return { status: 'missing', tables: null }; }
  const sig = `${file}|${st.mtimeMs}|${st.size}`;
  if (cache && cache.sig === sig && cache.tables) return { status: 'ok', tables: cache.tables };
  if (st.size < BIG || process.env.BGREAD === '0') {
    try { cache = { sig, tables: readTablesNow({ file }) }; return { status: 'ok', tables: cache.tables }; } catch (err) { return { status: 'error', error: err.message, tables: null }; }
  }
  if (!cache || cache.sig !== sig) {
    cache = { sig, tables: null, job: require('./bgread').run('persoTables', { file }).then((t) => { if (cache?.sig === sig) cache.tables = t; }, () => { /* tried again next time */ if (cache?.sig === sig) cache = null; }) };
  }
  return { status: 'loading', tables: null };
}

// a table's key column (most values found among the ones used) and its readable one
function mapOf(t, used) {
  if (!t || !t.rows.length) return null;
  const want = new Set([...used].map(norm));
  let key = null; let best = 0;
  for (const c of t.columns) { let n = 0; const seen = new Set(); for (const r of t.rows) { const v = norm(r[c]); if (v && want.has(v) && !seen.has(v)) { seen.add(v); n++; } } if (n > best) { best = n; key = c; } }
  if (!key) return { table: t.table, key: null, label: null, rows: t.rows.length, matched: 0, map: new Map() };
  const texty = (c) => t.rows.filter((r) => r[c] !== null && r[c] !== undefined && /[a-z]/i.test(String(r[c]))).length;
  const label = t.columns.find((c) => c !== key && LABEL_RE.test(c) && texty(c)) || t.columns.find((c) => c !== key && texty(c) > t.rows.length / 2) || null;
  const map = new Map(); if (label) for (const r of t.rows) { const k = norm(r[key]); const v = String(r[label] ?? '').trim(); if (k && v && !map.has(k)) map.set(k, v); }
  return { table: t.table, key, label, rows: t.rows.length, matched: best, map };
}

// the readable names, for the stations (WS names) and operators DailyPersoData uses
let memo = null; // { tables, at, out }: the names worked out, kept a minute (the same tables)
function lookup() {
  const { status, tables: T, error } = tables();
  if (T && memo && memo.tables === T && Date.now() - memo.at < 60 * 1000) return memo.out;
  const none = { machine: (v) => v, operator: (v) => v, info: { machines: null, operators: null }, status, error: error || null };
  if (!T) return none;
  let stations = []; let ops = [];
  try { stations = db.all('SELECT DISTINCT station AS v FROM perso_output WHERE station IS NOT NULL LIMIT 5000').map((r) => r.v); ops = db.all('SELECT DISTINCT operator AS v FROM perso_output WHERE operator IS NOT NULL LIMIT 5000').map((r) => r.v); } catch { /* none read */ }
  const m = mapOf(T.machines, stations); const o = mapOf(T.operators, ops);
  const info = (x) => (x ? { table: x.table, key: x.key, label: x.label, rows: x.rows, matched: x.matched } : null);
  const out = { machine: (v) => (v && m?.map.get(norm(v))) || v, operator: (v) => (v && o?.map.get(norm(v))) || v, info: { machines: info(m), operators: info(o) }, status };
  memo = { tables: T, at: Date.now(), out }; return out;
}

module.exports = { readTablesNow, tables, lookup, mapOf };
