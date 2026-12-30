'use strict';
// 🧳 Maintenance's way back (plans/breakaway.md): a Maintenance copy broken away onto a laptop exports what changed on
// it to a file; the server it came from imports that file and updates its own maintenance data.
// - Numbers: at breakaway the server sets aside a block of MNT- and INV- numbers for the copy (and carries on after
//   them); the copy numbers new tickets and parts only from its block, so a printed number keeps for good.
// - Each ticket, part and stock change has a uid, the same in both copies (schema.js), so the server finds its own.
// - Tickets and parts, field by field: what the copy changed (told from each record as it was at breakaway, or as the
//   last import brought it) goes onto the server's. Changed on both sides: the copy's change wins, and it's listed.
// - Stock changes are only ever added (each once), and the server works the stock out from them: takings on both sides count.
// - Deletions on the copy delete on the server too. The pick lists: what the copy added is added.
// - The import shows a preview first (worked out in a transaction that is rolled back); the same file again changes nothing.
const crypto = require('crypto');
const os = require('os');

const KIND = 'sithub-maintenance-changes';
// the fields of a ticket and a part that travel (a part's stock is worked out from its changes; a ticket's improvement
// project is the server's own)
const FIELDS = {
  maint_parts: ['name', 'category', 'machine_group', 'source', 'supplier_ref', 'min_qty', 'location', 'notes', 'label_printed_at', 'unit_cost', 'criticality', 'price_at', 'part_code', 'condition', 'currency',
    'print_verified', 'print_material', 'print_file', 'print_verified_at', 'print_verified_by'],
  maint_issues: ['description', 'machine', 'area', 'fault_type', 'reported_date', 'reported_by', 'priority', 'owner', 'target_date', 'status', 'stage_override', 'progress', 'downtime',
    'impact', 'immediate_action', 'restored_date', 'root_cause', 'corrective', 'prevention', 'verification', 'next_action', 'next_action_date', 'completion_date', 'progress_notes'],
};
const NUM = { maint_issues: ['ref', 'MNT-'], maint_parts: ['urn', 'INV-'] };
const KIND_OF = { maint_issues: 'Ticket', maint_parts: 'Part' };
// a part's price and criticality aren't on its label: changed alone, the label stays as printed
const QUIET = ['unit_cost', 'criticality', 'currency', 'price_at', 'label_printed_at', 'print_verified', 'print_material', 'print_file', 'print_verified_at', 'print_verified_by'];
const LABEL = { reported_by: 'Reported by', fault_type: 'Fault type', reported_date: 'Reported', target_date: 'Target date', stage_override: 'Stage', immediate_action: 'Immediate action',
  restored_date: 'Production restored', root_cause: 'Root cause', next_action: 'Next action', next_action_date: 'Next action date', completion_date: 'Completion date', progress_notes: 'Progress notes',
  machine_group: 'Machine group', supplier_ref: 'Their part number', min_qty: 'Reorder at', label_printed_at: 'Label printed', unit_cost: 'Price', price_at: 'Price set', part_code: 'Part code', source: 'From' };
const label = (f) => LABEL[f] || f.charAt(0).toUpperCase() + f.slice(1).replace(/_/g, ' ');
const numOf = (t, id) => `${NUM[t][1]}${String(id).padStart(4, '0')}`;
const same = (a, b) => (a ?? null) === (b ?? null);
const pick = (r, cols) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
const diff = (a, b, cols) => cols.filter((c) => !same(a[c], b[c]));
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const parse = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };
const D = () => require('./db');
const setting = (k) => D().get('SELECT value FROM main.settings WHERE key = ?', [k])?.value ?? null;
const setSetting = (k, v) => D().run('INSERT INTO main.settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v]);
const seqOf = (t) => D().get('SELECT seq FROM main.sqlite_sequence WHERE name = ?', [t])?.seq ?? 0;

// ---- on the server: at breakaway ----------------------------------------------------------------------------------
// sets aside the next `size` ticket and part numbers for a new Maintenance copy, and notes the copy
function reserve({ name, modules, folder, by, at, size }) {
  const db = D(); const copyId = crypto.randomUUID(); const serverId = require('./transfer').installId(db);
  const blocks = {};
  db.tx(() => {
    for (const t of Object.keys(NUM)) {
      const top = Math.max(seqOf(t), db.get(`SELECT coalesce(max(id), 0) AS n FROM main.${t}`).n);
      blocks[t] = [top + 1, top + size];
      if (db.get('SELECT 1 AS x FROM main.sqlite_sequence WHERE name = ?', [t])) db.run('UPDATE main.sqlite_sequence SET seq = ? WHERE name = ?', [top + size, t]);
      else db.run('INSERT INTO main.sqlite_sequence (name, seq) VALUES (?, ?)', [t, top + size]);
    }
    db.run(`INSERT INTO main.breakaway_copies (copy_id, name, modules, folder, made_by, made_at, mnt_from, mnt_to, inv_from, inv_to)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [copyId, name, modules.join(','), folder, by || null, at, ...blocks.maint_issues, ...blocks.maint_parts]);
  });
  return { copy: { copy_id: copyId, server_id: serverId, server_name: os.hostname(), name, at }, blocks };
}
const made = (copyId, status) => { try { D().run('UPDATE main.breakaway_copies SET status = ? WHERE copy_id = ?', [status, copyId]); } catch { /* gone */ } };
// the Maintenance copies made from here (their numbers, and when their changes last came back)
const copies = () => D().all("SELECT copy_id, name, folder, made_by, made_at, mnt_from, mnt_to, inv_from, inv_to, imports, last_import_at, last_import_by, last_file_at FROM main.breakaway_copies WHERE status = 'made' ORDER BY made_at DESC");

// ---- on the copy ----------------------------------------------------------------------------------------------------
// this copy's own record (null: not a Maintenance copy, or one made before the way back)
const copyOf = () => parse(setting('breakaway_copy'));
// a new ticket or part: refused once the copy's block is used up
function blockCheck(table) {
  const c = copyOf(); const b = c?.blocks?.[table]; if (!b) return;
  if (seqOf(table) >= b[1]) {
    throw bad(`This copy has used all its ${table === 'maint_issues' ? 'ticket' : 'part'} numbers (${numOf(table, b[0])} to ${numOf(table, b[1])}): export its changes, have them brought into the server, then take a fresh copy from the server`, 409);
  }
}
function blocksNow(c = copyOf()) {
  if (!c?.blocks) return null;
  return Object.fromEntries(Object.entries(c.blocks).map(([t, [from, to]]) => {
    const used = Math.min(to - from + 1, Math.max(0, seqOf(t) - from + 1)); const left = to - from + 1 - used;
    return [t, { from: numOf(t, from), to: numOf(t, to), used, left, low: left <= Math.max(5, Math.ceil((to - from + 1) / 10)) }];
  }));
}

// what changed on this copy since it was broken away: the file the server imports
function exportChanges({ by = null } = {}) {
  const db = D(); const c = copyOf();
  if (!c) throw bad('This isn\'t a Maintenance copy that can send its changes back (it was made before that was possible): take a fresh copy from the server');
  const base = new Map(db.all('SELECT tbl, uid, data FROM main.breakaway_base').map((r) => [`${r.tbl}:${r.uid}`, parse(r.data)]));
  const users = new Map(db.all('SELECT id, username FROM main.accounts').map((a) => [a.id, a.username]));
  const tables = {}; const counts = { new: 0, changed: 0 };
  for (const [t, cols] of Object.entries(FIELDS)) {
    tables[t] = [];
    for (const r of db.all(`SELECT * FROM main.${t} WHERE uid IS NOT NULL ORDER BY id`)) {
      const data = pick(r, cols); const b = base.get(`${t}:${r.uid}`) || null;
      if (b && !diff(data, b, cols).length) continue;
      const lastBy = t === 'maint_issues' ? db.get("SELECT changed_by FROM main.audit_log WHERE table_name = 'maint_issues' AND record_id = ? AND changed_by IS NOT NULL ORDER BY id DESC LIMIT 1", [r.id])?.changed_by || null : null;
      tables[t].push({ uid: r.uid, id: r.id, num: r[NUM[t][0]] || numOf(t, r.id), data, base: b, created_at: r.created_at, updated_at: r.updated_at, made_by: users.get(r.created_by) || null, changed_by: lastBy });
      counts[b ? 'changed' : 'new'] += 1;
    }
  }
  const stock = db.all(`SELECT s.*, p.uid AS part_uid FROM main.maint_stock s JOIN main.maint_parts p ON p.id = s.part_id WHERE s.id > ? AND s.uid IS NOT NULL ORDER BY s.id`, [c.stock_after || 0])
    .map((s) => ({ uid: s.uid, part_uid: s.part_uid, change: s.change, qty_after: s.qty_after, reason: s.reason, machine: s.machine, note: s.note, by_person: s.by_person, used_on: s.used_on, week_of: s.week_of, created_at: s.created_at }));
  const gone = db.all(`SELECT tbl, uid, max(gone_at) AS gone_at FROM main.breakaway_gone WHERE tbl IN (${Object.keys(FIELDS).map((t) => `'${t}'`).join(',')}) GROUP BY tbl, uid ORDER BY 3`)
    .map((g) => ({ ...g, base: base.get(`${g.tbl}:${g.uid}`) || null }));
  const machines = ['plan_machines', 'plan_otto_machines'].flatMap((t) => db.all(`SELECT name FROM main.${t} ORDER BY sort_order, name`).map((m) => m.name));
  const at = new Date().toISOString();
  const file = { kind: KIND, version: 1, copy_id: c.copy_id, server_id: c.server_id, server_name: c.server_name, copy_name: c.name, broken_away_at: c.at, exported_at: at, exported_by: by,
    blocks: c.blocks, tables, stock, gone, lists: parse(setting('maint_inv_lists')), machines };
  const summary = { at, by, tickets: tables.maint_issues.length, parts: tables.maint_parts.length, stock: stock.length, deleted: gone.length };
  setSetting('breakaway_last_export', JSON.stringify(summary));
  return { file, summary, name: `SITHUB Maintenance changes - ${c.name} - ${at.slice(0, 16).replace('T', ' ').replace(':', '')}.json`.replace(/[\\/:*?"<>|]/g, ' ') };
}
const copyStatus = () => {
  const c = copyOf();
  return { copy: c && { name: c.name, from: c.server_name, at: c.at }, blocks: blocksNow(c), last_export: parse(setting('breakaway_last_export')), folder: setting('breakaway_export_folder') };
};

// ---- on the server: the import --------------------------------------------------------------------------------------
class DryRun extends Error {}
// file: the parsed export; apply: write it (otherwise only what it would do); by: who imports it
function importChanges(file, { apply = false, by = null } = {}) {
  const db = D();
  if (!file || file.kind !== KIND || !file.tables || typeof file.tables !== 'object') throw bad('That isn\'t a Maintenance changes file from a SITHUB copy (Settings, This copy, Export changes)');
  if (file.version !== 1) throw bad('This file comes from a newer SITHUB: update the server first');
  if (file.server_id !== require('./transfer').installId(db)) throw bad(`This file comes from a copy of another SITHUB${file.server_name ? ` (${file.server_name})` : ''}: it can only be brought into the SITHUB it was broken away from`);
  const copy = db.get('SELECT * FROM main.breakaway_copies WHERE copy_id = ?', [String(file.copy_id || '')]);
  if (!copy) throw bad('This SITHUB has no record of that copy: was it broken away from here?');
  const out = { copy: { name: copy.name, made_at: copy.made_at, made_by: copy.made_by, imports: copy.imports, last_import_at: copy.last_import_at }, file: { exported_at: file.exported_at || null, exported_by: file.exported_by || null },
    new: [], updated: [], unchanged: 0, deleted: [], both: [], stock: [], stock_seen: 0, stock_left_out: [], lists: [], renumbered: [] };
  const okUid = (u) => typeof u === 'string' && /^[0-9A-Za-z-]{8,64}$/.test(u);
  const block = { maint_issues: [copy.mnt_from, copy.mnt_to], maint_parts: [copy.inv_from, copy.inv_to] };
  const accounts = new Map(db.all('SELECT id, username FROM main.accounts').map((a) => [String(a.username).toLowerCase(), a.id]));
  const run = () => {
    const seen = new Map(db.all('SELECT tbl, uid, data FROM main.breakaway_seen WHERE copy_id = ?', [copy.copy_id]).map((r) => [`${r.tbl}:${r.uid}`, parse(r.data)]));
    const saw = (t, uid, data) => db.run('INSERT INTO main.breakaway_seen (copy_id, tbl, uid, data) VALUES (?, ?, ?, ?) ON CONFLICT(copy_id, tbl, uid) DO UPDATE SET data = excluded.data', [copy.copy_id, t, uid, JSON.stringify(data)]);
    const title = (t, d) => String((t === 'maint_issues' ? d.description : d.name) || '').split('\n')[0].slice(0, 120);
    // 1. tickets and parts (parts first: the stock changes need them)
    for (const t of ['maint_parts', 'maint_issues']) {
      const cols = FIELDS[t]; const [nf] = NUM[t];
      for (const rec of Array.isArray(file.tables[t]) ? file.tables[t] : []) {
        if (!okUid(rec?.uid) || !rec.data || typeof rec.data !== 'object') continue;
        const data = pick(rec.data, cols);
        const cur = db.get(`SELECT * FROM main.${t} WHERE uid = ?`, [rec.uid]);
        const base = seen.get(`${t}:${rec.uid}`) || (rec.base && typeof rec.base === 'object' ? pick(rec.base, cols) : null);
        const item = { kind: KIND_OF[t], num: cur ? cur[nf] : rec.num || null, title: title(t, data) };
        if (!cur) {
          if (base && !diff(data, base, cols).length) { out.unchanged += 1; continue; } // deleted on the server, not changed on the copy since
          // new on the copy (or deleted on the server and changed on the copy: it comes back, listed): its own number if it's free
          const id = Number(rec.id); const [lo, hi] = block[t];
          const free = Number.isInteger(id) && lo && id >= lo && id <= hi && !db.get(`SELECT 1 AS x FROM main.${t} WHERE id = ?`, [id]);
          const row = { ...(free ? { id } : {}), uid: rec.uid, ...data, created_at: typeof rec.created_at === 'string' ? rec.created_at : undefined, created_by: accounts.get(String(rec.made_by || '').toLowerCase()) ?? null };
          const keys = Object.keys(row).filter((k) => row[k] !== undefined);
          const ins = db.get(`INSERT INTO main.${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`, keys.map((k) => row[k]));
          const num = numOf(t, ins.id);
          if (t === 'maint_parts') db.run('UPDATE main.maint_parts SET urn = ? WHERE id = ?', [num, ins.id]);
          item.num = num;
          if (!free && rec.num && rec.num !== num) out.renumbered.push({ ...item, was: rec.num });
          if (base) out.both.push({ ...item, what: 'Deleted on the server since; changed on the copy, so it is back' });
          out.new.push(item); saw(t, rec.uid, data); continue;
        }
        const theirs = base ? diff(data, base, cols) : diff(data, pick(cur, cols), cols); // what the copy changed
        const set = theirs.filter((c) => !same(cur[c], data[c]));
        if (!set.length) { out.unchanged += 1; saw(t, rec.uid, data); continue; }
        const ours = base ? diff(pick(cur, cols), base, cols) : []; // what the server changed since
        const over = set.filter((c) => ours.includes(c));
        const keys = [...set]; const vals = set.map((c) => data[c]);
        if (t === 'maint_parts' && set.some((c) => !QUIET.includes(c))) { keys.push('updated_at'); vals.push(new Date().toISOString()); }
        db.run(`UPDATE main.${t} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...vals, cur.id]);
        out.updated.push({ ...item, fields: set.map(label) });
        if (ours.length) {
          out.both.push({ ...item, what: over.length ? `The copy's ${over.map(label).join(', ')} replaced the server's change` : 'Changed on both: the copy\'s changes added to the server\'s',
            replaced: over.map((c) => ({ field: label(c), server: cur[c] ?? null, copy: data[c] ?? null })), kept: ours.filter((c) => !over.includes(c)).map(label) });
        }
        saw(t, rec.uid, data);
      }
    }
    // 2. stock changes: each added once; the part's stock follows
    const stock = (Array.isArray(file.stock) ? file.stock : []).filter((s) => okUid(s?.uid) && Number.isInteger(s.change))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const left = new Map();
    for (const s of stock) {
      if (db.get('SELECT 1 AS x FROM main.maint_stock WHERE uid = ?', [s.uid])) { out.stock_seen += 1; continue; }
      const p = okUid(s.part_uid) ? db.get('SELECT id, urn, name, quantity FROM main.maint_parts WHERE uid = ?', [s.part_uid]) : null;
      if (!p) { const k = s.part_uid; left.set(k, (left.get(k) || 0) + 1); continue; }
      const q = Math.max(0, p.quantity + s.change);
      db.run('UPDATE main.maint_parts SET quantity = ? WHERE id = ?', [q, p.id]);
      const reason = ['added', 'used', 'received', 'count', 'other'].includes(s.reason) ? s.reason : 'other';
      const txt = (v, n) => (v === null || v === undefined || v === '' ? null : String(v).slice(0, n));
      const day = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      db.run(`INSERT INTO main.maint_stock (part_id, change, qty_after, reason, machine, note, by_person, used_on, week_of, created_at, uid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${typeof s.created_at === 'string' ? '?' : 'strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\')'}, ?)`,
        [p.id, s.change, q, reason, txt(s.machine, 80), txt(s.note, 500), txt(s.by_person, 120), day(s.used_on), day(s.week_of), ...(typeof s.created_at === 'string' ? [s.created_at] : []), s.uid]);
      out.stock.push({ num: p.urn, name: p.name, change: s.change, reason, machine: s.machine || null, by: s.by_person || null, on: s.used_on || String(s.created_at || '').slice(0, 10), now: q });
    }
    for (const [, n] of left) out.stock_left_out.push({ n, why: 'its part was deleted on the server' });
    // 3. deleted on the copy: deleted here too
    for (const g of Array.isArray(file.gone) ? file.gone : []) {
      if (!FIELDS[g?.tbl] || !okUid(g.uid)) continue; const t = g.tbl; const cols = FIELDS[t];
      const cur = db.get(`SELECT * FROM main.${t} WHERE uid = ?`, [g.uid]);
      if (!cur) continue;
      const base = seen.get(`${t}:${g.uid}`) || (g.base && typeof g.base === 'object' ? pick(g.base, cols) : null);
      const item = { kind: KIND_OF[t], num: cur[NUM[t][0]], title: title(t, cur) };
      const ours = base ? diff(pick(cur, cols), base, cols) : [];
      db.run(`DELETE FROM main.${t} WHERE id = ?`, [cur.id]);
      db.run('DELETE FROM main.breakaway_seen WHERE copy_id = ? AND tbl = ? AND uid = ?', [copy.copy_id, t, g.uid]);
      out.deleted.push(item);
      if (ours.length) out.both.push({ ...item, what: `Deleted on the copy; it had been changed on the server since (${ours.map(label).join(', ')})` });
    }
    // 4. the pick lists (machine groups, where parts come from, categories): what the copy added
    if (file.lists && typeof file.lists === 'object') {
      const have = parse(setting('maint_inv_lists')) || {}; let changed = false;
      for (const k of ['groups', 'sources', 'categories']) {
        const theirs = Array.isArray(file.lists[k]) ? file.lists[k].map((v) => String(v).trim().slice(0, 80)).filter(Boolean) : [];
        if (!theirs.length) continue;
        const mine = Array.isArray(have[k]) ? have[k] : null;
        const add = mine ? theirs.filter((v) => !mine.some((m) => String(m).toLowerCase() === v.toLowerCase())) : [];
        if (!mine) { have[k] = theirs; changed = true; continue; } // the server still has the starting list: the copy's (which started from it)
        if (add.length) { have[k] = [...mine, ...add]; changed = true; out.lists.push(...add.map((v) => ({ list: k, value: v }))); }
      }
      if (changed) setSetting('maint_inv_lists', JSON.stringify(have));
    }
    out.counts = { new: out.new.length, updated: out.updated.length, unchanged: out.unchanged, deleted: out.deleted.length, stock: out.stock.length, stock_seen: out.stock_seen, both: out.both.length, lists: out.lists.length };
    out.nothing = !out.new.length && !out.updated.length && !out.deleted.length && !out.stock.length && !out.lists.length;
    if (!apply) throw new DryRun();
    if (out.nothing) return;
    const now = new Date().toISOString();
    db.run('UPDATE main.breakaway_copies SET imports = imports + 1, last_import_at = ?, last_import_by = ?, last_file_at = ? WHERE id = ?', [now, by, file.exported_at || null, copy.id]);
    const what = `Maintenance changes brought in from ${copy.name} (exported ${String(file.exported_at || '').slice(0, 16).replace('T', ' ')}): ${out.new.length} new, ${out.updated.length} updated, ${out.deleted.length} deleted, ${out.stock.length} stock changes${out.both.length ? `; ${out.both.length} also changed on the server` : ''}`;
    db.run("INSERT INTO main.audit_log (table_name, record_id, action, new_data, changed_by) VALUES ('breakaway', ?, 'IMPORT', ?, ?)", [copy.id, JSON.stringify({ what }), by]);
    out.what = what;
  };
  try { db.tx(run); } catch (err) { if (!(err instanceof DryRun)) throw err; }
  out.applied = !!apply && !out.nothing;
  return out;
}

module.exports = { KIND, FIELDS, reserve, made, copies, copyOf, blockCheck, blocksNow, exportChanges, copyStatus, importChanges };
