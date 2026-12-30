'use strict';
// 🔁 Maintenance's tickets and inventory, moved between SITHUBs by file.
//   1. On timers (copy → server): a breakaway Maintenance copy saves its changes file (src/wayback.js) into a folder every
//      so often; the server it came from looks in a folder every so often and brings in each new or changed file by
//      itself, telling the admins what it did (or what went wrong) by message.
//   2. By hand, between any two SITHUBs (the server and a test install, either way): a sync file of every ticket, part and
//      stock change. Brought in with a preview first: each record found by its uid (the same in both when one was copied
//      from the other); changed on both sides, the more recently changed one wins; one new here takes the next number.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const D = () => require('./db');
const wayback = () => require('./wayback');
const log = () => require('./logger');
const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const setting = (k) => D().get('SELECT value FROM main.settings WHERE key = ?', [k])?.value ?? null;
const setSetting = (k, v) => D().run('INSERT INTO main.settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v]);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const EVERY = [15, 30, 60, 120, 240, 480, 720, 1440]; // minutes
const everyLabel = (m) => (m < 60 ? `${m} minutes` : m === 60 ? 'hour' : m === 1440 ? 'day' : `${m / 60} hours`);
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

// ---- 1. the timers -------------------------------------------------------------------------------------------------
// a folder as typed: the whole path, and there from this computer
function folderOk(dir) {
  const d = String(dir || '').trim();
  if (!d || !path.isAbsolute(d)) throw bad('Type the whole path of the folder, e.g. S:\\Maintenance or \\\\server\\share\\Maintenance');
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw bad('That folder can\'t be found from this computer');
  return d;
}
const cfgOf = (key) => { const c = parse(setting(key)) || {}; return { on: !!c.on, folder: c.folder || '', every: EVERY.includes(Number(c.every)) ? Number(c.every) : 60, last_at: c.last_at || null, last: c.last || null, seen: c.seen || {}, hash: c.hash || null }; };
function setCfg(key, body) {
  const cur = cfgOf(key); const on = !!body.on;
  const folder = on || String(body.folder || '').trim() ? folderOk(body.folder) : '';
  const every = EVERY.includes(Number(body.every)) ? Number(body.every) : cur.every;
  const next = { ...cur, on, folder, every }; delete next.next;
  setSetting(key, JSON.stringify(next)); return status(key);
}
const status = (key) => { const c = cfgOf(key); delete c.seen; delete c.hash; return { ...c, every_label: everyLabel(c.every), choices: EVERY.map((m) => ({ minutes: m, label: everyLabel(m) })), next_at: c.on && c.last_at ? new Date(Date.parse(c.last_at) + c.every * 60000).toISOString() : null }; };
const due = (c) => c.on && c.folder && (!c.last_at || Date.now() - Date.parse(c.last_at) >= c.every * 60000 - 5000);

// On a copy: its changes into the folder, under the same name each time (the server brings in only what's new in it),
// written only when something changed since the last time; written whole, then put in place (never read half-written)
function autoExport({ force = false } = {}) {
  const c = cfgOf('maint_auto_export'); if (!force && !due(c)) return null;
  const at = new Date().toISOString(); let last;
  try {
    const dir = folderOk(c.folder);
    const { file, summary } = wayback().exportChanges({ by: 'SITHUB (on a timer)' });
    const body = JSON.stringify({ tables: file.tables, stock: file.stock, gone: file.gone, lists: file.lists }); const h = sha(body);
    const name = `SITHUB Maintenance changes - ${String(file.copy_name || 'copy').replace(/[\\/:*?"<>|]/g, ' ')}.json`;
    const to = path.join(dir, name);
    if (h === c.hash && fs.existsSync(to)) last = { at, ok: true, file: to, nothing: true, what: 'Nothing changed since the last time' };
    else {
      const tmp = path.join(dir, `.${name}.${process.pid}.tmp`); fs.writeFileSync(tmp, JSON.stringify(file)); fs.renameSync(tmp, to);
      last = { at, ok: true, file: to, ...summary, what: `${summary.tickets} ticket${summary.tickets === 1 ? '' : 's'}, ${summary.parts} part${summary.parts === 1 ? '' : 's'}, ${summary.stock} stock change${summary.stock === 1 ? '' : 's'} and ${summary.deleted} deletion${summary.deleted === 1 ? '' : 's'} saved` };
      c.hash = h; log().info(`Maintenance changes saved on the timer to ${to}`);
    }
  } catch (err) { last = { at, ok: false, error: err.message }; log().warn('Maintenance changes not saved on the timer', { error: err.message }); }
  setSetting('maint_auto_export', JSON.stringify({ ...c, last_at: at, last })); return last;
}

// On the server: each copy's changes file in the folder that's new or changed since it was last brought in, brought in;
// the admins told what it did, or what went wrong (once per file and error, not every time it looks)
function autoImport({ force = false } = {}) {
  const c = cfgOf('maint_auto_import'); if (!force && !due(c)) return null;
  const at = new Date().toISOString(); const done = []; const seen = { ...c.seen };
  try {
    const dir = folderOk(c.folder);
    for (const name of fs.readdirSync(dir).filter((n) => /\.json$/i.test(n) && !n.startsWith('.')).sort()) {
      const full = path.join(dir, name); let raw;
      try { raw = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''); } catch (err) { done.push({ file: name, ok: false, error: `Can't be read (${err.code || err.message})` }); continue; }
      const h = sha(raw); if (seen[name]?.hash === h) continue; // brought in already, as it is
      let file; try { file = JSON.parse(raw); } catch { continue; } // (not ours: left alone)
      if (file?.kind !== wayback().KIND) continue;
      try {
        const out = wayback().importChanges(file, { apply: true, by: 'SITHUB (on a timer)' });
        seen[name] = { hash: h, at, ok: true };
        done.push({ file: name, ok: true, copy: out.copy?.name, nothing: !!out.nothing, what: out.what || null, counts: out.counts || null });
        if (!out.nothing) { log().info(`Maintenance changes brought in on the timer from ${name}: ${out.what}`); tellAdmins(`Maintenance changes brought in: ${out.copy?.name || name}`, `${out.what || 'Brought in'} (from ${name}, on the timer). Settings › Server: Breakaway has the details of each import.`); }
      } catch (err) {
        const was = seen[name]; seen[name] = { hash: h, at, ok: false, error: err.message };
        done.push({ file: name, ok: false, error: err.message });
        if (!was || was.error !== err.message) { log().warn(`Maintenance changes not brought in from ${name}`, { error: err.message }); tellAdmins(`Maintenance changes not brought in: ${name}`, `${err.message}. The file stays in ${dir}; it's tried again when it changes.`); }
      }
    }
  } catch (err) { done.push({ ok: false, error: err.message }); }
  const last = { at, files: done, what: done.length ? done.map((d) => (d.ok ? `${d.copy || d.file}: ${d.nothing ? 'nothing new' : d.what}` : `${d.file || 'the folder'}: ${d.error}`)).join(' · ') : 'Nothing new in the folder' };
  setSetting('maint_auto_import', JSON.stringify({ ...c, seen, last_at: at, last })); return last;
}
// a message to every admin (accounts on); without accounts, the log says it
function tellAdmins(title, body) {
  try {
    const db = D(); const admins = db.all("SELECT DISTINCT person FROM main.accounts WHERE active = 1 AND role = 'admin' AND person IS NOT NULL AND trim(person) <> ''").map((r) => r.person);
    for (const p of admins) db.run('INSERT INTO main.messages (to_person, kind, title, body, from_person, topic, link) VALUES (?, ?, ?, ?, ?, ?, ?)', [p, 'message', title.slice(0, 200), body.slice(0, 2000), 'SITHUB', 'maint-sync', '#/settings']);
  } catch { /* no messages here: the log has it */ }
}
// every minute: whichever of the two is switched on here, when it's due
let timer = null;
function start() {
  if (timer) return;
  const tick = () => { try { if (wayback().copyOf()) autoExport(); else autoImport(); } catch (err) { log().warn('Maintenance timer', { error: err.message }); } };
  timer = setInterval(tick, 60 * 1000); timer.unref();
}

// ---- 2. the sync file, between any two SITHUBs ---------------------------------------------------------------------
const SYNC = 'sithub-maintenance-sync';
const COLS = {
  maint_parts: ['name', 'category', 'machine_group', 'source', 'supplier_ref', 'min_qty', 'location', 'notes', 'label_printed_at', 'unit_cost', 'criticality', 'price_at', 'part_code', 'condition', 'currency',
    'print_verified', 'print_material', 'print_file', 'print_verified_at', 'print_verified_by'],
  maint_issues: ['description', 'machine', 'area', 'fault_type', 'reported_date', 'reported_by', 'priority', 'owner', 'target_date', 'status', 'stage_override', 'progress', 'downtime',
    'impact', 'immediate_action', 'restored_date', 'root_cause', 'corrective', 'prevention', 'verification', 'next_action', 'next_action_date', 'completion_date', 'progress_notes', 'paper_no'],
};
const NUM = { maint_issues: ['ref', 'MNT-'], maint_parts: ['urn', 'INV-'] };
const numOf = (t, id) => `${NUM[t][1]}${String(id).padStart(4, '0')}`;
const pick = (r, cols) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
const same = (a, b) => String(a ?? '') === String(b ?? '');
const okUid = (u) => typeof u === 'string' && /^[0-9A-Za-z-]{8,64}$/.test(u);
const installId = () => require('./transfer').installId(D());

function exportSync(by = null) {
  const db = D(); const at = new Date().toISOString();
  const tables = {};
  for (const [t, cols] of Object.entries(COLS)) {
    tables[t] = db.all(`SELECT * FROM main.${t} WHERE uid IS NOT NULL ORDER BY id`).map((r) => ({ uid: r.uid, num: r[NUM[t][0]] || numOf(t, r.id), data: pick(r, cols), created_at: r.created_at, updated_at: r.updated_at, ...(t === 'maint_parts' ? { quantity: r.quantity } : {}) }));
  }
  const stock = db.all('SELECT s.*, p.uid AS part_uid FROM main.maint_stock s JOIN main.maint_parts p ON p.id = s.part_id WHERE s.uid IS NOT NULL ORDER BY s.id')
    .map((s) => ({ uid: s.uid, part_uid: s.part_uid, change: s.change, qty_after: s.qty_after, reason: s.reason, machine: s.machine, note: s.note, by_person: s.by_person, used_on: s.used_on, week_of: s.week_of, created_at: s.created_at }));
  let sheets = []; try { sheets = db.all('SELECT code, printed_at, printed_by FROM main.maint_sheets ORDER BY id'); } catch { /* none */ }
  const file = { kind: SYNC, version: 1, from: { install_id: installId(), name: os.hostname(), at, by }, tables, stock, sheets, lists: parse(setting('maint_inv_lists')) };
  const name = `SITHUB Maintenance sync - ${os.hostname()} - ${at.slice(0, 16).replace('T', ' ').replace(':', '')}.json`.replace(/[\\/:*?"<>|]/g, ' ');
  return { file, name, summary: { tickets: tables.maint_issues.length, parts: tables.maint_parts.length, stock: stock.length } };
}

class DryRun extends Error {}
// what a sync file would do here (apply: done): new, updated (theirs more recent), kept (ours more recent), unchanged,
// stock changes added, sheet numbers added, pick lists added to
function importSync(file, { apply = false, by = null } = {}) {
  const db = D();
  if (!file || file.kind !== SYNC || !file.tables) throw bad('That isn\'t a Maintenance sync file from SITHUB (Settings › Server: Breakaway › Sync with another SITHUB)');
  if (file.version !== 1) throw bad('This file comes from a newer SITHUB: update this one first');
  if (file.from?.install_id && file.from.install_id === installId()) throw bad('This file was exported from this SITHUB: bring it into the other one');
  if (wayback().copyOf()) throw bad('This is a breakaway copy: its changes go to the server with Export changes');
  const out = { from: file.from || null, new: [], updated: [], kept: [], unchanged: 0, renumbered: [], stock: 0, sheets: 0, lists: [] };
  const title = (t, d) => String((t === 'maint_issues' ? d.description : d.name) || '').split('\n')[0].slice(0, 120);
  const run = () => {
    const newParts = new Set();
    for (const t of ['maint_parts', 'maint_issues']) {
      const cols = COLS[t]; const have = new Set(db.all(`PRAGMA main.table_info(${t})`).map((c) => c.name)); const use = cols.filter((c) => have.has(c));
      for (const rec of Array.isArray(file.tables[t]) ? file.tables[t] : []) {
        if (!okUid(rec?.uid) || !rec.data || typeof rec.data !== 'object') continue;
        const data = pick(rec.data, use); const cur = db.get(`SELECT * FROM main.${t} WHERE uid = ?`, [rec.uid]);
        const item = { kind: t === 'maint_issues' ? 'Ticket' : 'Part', num: cur ? cur[NUM[t][0]] : rec.num, title: title(t, data) };
        if (!cur) {
          const row = { uid: rec.uid, ...data, ...(t === 'maint_parts' ? { quantity: Math.max(0, Number(rec.quantity) || 0) } : {}), ...(typeof rec.created_at === 'string' ? { created_at: rec.created_at } : {}) };
          if (t === 'maint_issues' && !row.reported_date) row.reported_date = (rec.created_at || new Date().toISOString()).slice(0, 10);
          if (t === 'maint_issues' && !row.description) row.description = '(no description)';
          if (t === 'maint_parts' && !row.name) row.name = '(no name)';
          // (a sheet number that's another ticket's here: left off this one)
          if (t === 'maint_issues' && row.paper_no && db.get('SELECT 1 AS x FROM main.maint_issues WHERE paper_no = ?', [row.paper_no])) row.paper_no = null;
          const keys = Object.keys(row).filter((k) => row[k] !== undefined);
          const ins = db.get(`INSERT INTO main.${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`, keys.map((k) => row[k]));
          const num = numOf(t, ins.id); db.run(`UPDATE main.${t} SET ${NUM[t][0]} = ? WHERE id = ?`, [num, ins.id]);
          if (t === 'maint_parts') newParts.add(rec.uid);
          item.num = num; if (rec.num && rec.num !== num) out.renumbered.push({ ...item, was: rec.num });
          out.new.push(item); continue;
        }
        const set = use.filter((c) => !same(cur[c], data[c]));
        if (!set.length) { out.unchanged += 1; continue; }
        const theirs = Date.parse(rec.updated_at || 0) || 0; const ours = Date.parse(cur.updated_at || 0) || 0;
        if (ours > theirs) { out.kept.push({ ...item, fields: set, why: 'changed more recently here' }); continue; }
        if (t === 'maint_issues' && set.includes('paper_no') && data.paper_no && db.get('SELECT 1 AS x FROM main.maint_issues WHERE paper_no = ? AND id <> ?', [data.paper_no, cur.id])) set.splice(set.indexOf('paper_no'), 1);
        db.run(`UPDATE main.${t} SET ${set.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...set.map((c) => data[c]), cur.id]);
        out.updated.push({ ...item, fields: set });
      }
    }
    // stock changes: each added once; an existing part's stock moves by them (a new part came with its stock)
    for (const s of Array.isArray(file.stock) ? file.stock : []) {
      if (!okUid(s?.uid) || !Number.isInteger(s.change) || db.get('SELECT 1 AS x FROM main.maint_stock WHERE uid = ?', [s.uid])) continue;
      const part = db.get('SELECT id, quantity FROM main.maint_parts WHERE uid = ?', [String(s.part_uid || '')]); if (!part) continue;
      const reason = ['added', 'used', 'received', 'count', 'other'].includes(s.reason) ? s.reason : 'other';
      db.run('INSERT INTO main.maint_stock (part_id, change, qty_after, reason, machine, note, by_person, used_on, week_of, created_at, uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [part.id, s.change, Number(s.qty_after) || 0, reason, s.machine ?? null, s.note ?? null, s.by_person ?? null, s.used_on ?? null, s.week_of ?? null, s.created_at || new Date().toISOString(), s.uid]);
      if (!newParts.has(String(s.part_uid))) db.run('UPDATE main.maint_parts SET quantity = max(0, quantity + ?) WHERE id = ?', [s.change, part.id]);
      out.stock += 1;
    }
    // the paper sheets' numbers (so a ticket's sheet is found here too), and the pick lists
    for (const sh of Array.isArray(file.sheets) ? file.sheets : []) {
      if (!/^PT-\d{5,7}$/.test(String(sh?.code || ''))) continue;
      try { const r = db.run('INSERT OR IGNORE INTO main.maint_sheets (code, printed_at, printed_by) VALUES (?, ?, ?)', [sh.code, sh.printed_at || new Date().toISOString(), sh.printed_by || null]); if (r?.changes) out.sheets += 1; } catch { /* no sheets table */ }
    }
    if (file.lists && typeof file.lists === 'object') {
      const cur = parse(setting('maint_inv_lists')) || {}; let changed = false;
      for (const k of ['groups', 'sources', 'categories']) {
        const theirs = Array.isArray(file.lists[k]) ? file.lists[k] : []; const mine = Array.isArray(cur[k]) ? cur[k] : null; if (!mine) continue;
        for (const v of theirs) if (typeof v === 'string' && v.trim() && !mine.some((x) => x.toLowerCase() === v.toLowerCase())) { mine.push(v.trim()); out.lists.push(`${k === 'groups' ? 'Machine group' : k === 'sources' ? 'From' : 'Category'}: ${v.trim()}`); changed = true; }
      }
      if (changed) setSetting('maint_inv_lists', JSON.stringify(cur));
    }
    if (!apply) throw new DryRun();
  };
  try { db.tx(run); } catch (err) { if (!(err instanceof DryRun)) throw err; }
  out.counts = { new: out.new.length, updated: out.updated.length, kept: out.kept.length, unchanged: out.unchanged, stock: out.stock, sheets: out.sheets, renumbered: out.renumbered.length };
  out.nothing = !out.new.length && !out.updated.length && !out.stock && !out.sheets && !out.lists.length;
  out.applied = !!apply && !out.nothing;
  out.what = `${out.counts.new} new, ${out.counts.updated} updated, ${out.counts.kept} kept as they are here (changed more recently here), ${out.counts.stock} stock change${out.counts.stock === 1 ? '' : 's'} added`;
  if (out.applied) log().info(`Maintenance sync file brought in${by ? ` by ${by}` : ''}: ${out.what}`);
  return out;
}

module.exports = { start, autoExport, autoImport, setCfg, status, exportSync, importSync, SYNC, EVERY };
