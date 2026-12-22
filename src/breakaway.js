'use strict';
// 🧳 Breakaway (plans/breakaway.md): one or more modules copied out of this SITHUB into a folder that runs on its own,
// e.g. a Maintenance copy for a laptop on the floor. One way: the copy lives its own life from then on.
// The folder holds the app (this one's own files, with its packages and runtime\node.exe), a data folder whose database
// keeps only what the chosen modules need (a copy of live, then everything else emptied, as the training copy is
// made), an .env that limits it to those modules and names it, and a start file.
// The database is built in a worker thread and the files are copied with the async fs, so the server keeps answering
// (the watchdog stops an app that doesn't answer for 5 minutes).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

// What each module that can be broken away brings along: its own tables, and its folders in the data folder.
// Only modules mapped here are offered: one whose data reaches into everyone's own work (projects, tasks) or that
// reads the network's files (Prod Management, Quality, Despatch) isn't safe to break away yet.
const MAPPED = {
  maintenance: { tables: ['maint_issues', 'maint_parts', 'maint_stock', 'plan_machines', 'plan_otto_machines'], dirs: ['maintenance'] },
  ci: { tables: ['ideas', 'idea_notes'], dirs: [] },
};
// Kept for every copy: the setup and the lists people pick from, and the accounts of the people who use its modules
// (accountIds: see accounts.js). Everything else, sign-ins included, is emptied.
const BASE = ['settings', 'lookups', 'name_lists', 'name_list_items', 'areas', 'accounts'];
// a kept row pointing at an emptied table: the link is cleared
const LINKS = [['maint_issues', 'project_id', 'projects'], ['ideas', 'project_id', 'projects']];
// settings that belong to this copy alone
const OWN_SETTINGS = ['install_id', 'training_copied_at'];
// What of the app folder isn't copied: its history, its own settings and data, plans and company files
const SKIP_TOP = new Set(['.git', '.github', '.claude', '.env', 'data', 'backups', 'logs', 'plans', 'for-the-share', 'cimanager-defaults.json', 'READ ME - where things are.txt', 'READ ME - where things are.md']);

// ---- the database, in the worker --------------------------------------------------------------------------------
// wayback (a Maintenance copy): { copy: the copy's own record (settings 'breakaway_copy'), blocks: { table: [from, to] } }
function buildDb({ source, target, keep, accountIds = null, wayback = null }) {
  const { DatabaseSync } = require('node:sqlite');
  const schema = require('./schema');
  const src = new DatabaseSync(source);
  try { src.exec('PRAGMA busy_timeout = 5000'); src.prepare('VACUUM INTO ?').run(target); } finally { src.close(); }
  const c = new DatabaseSync(target);
  const counts = {};
  try {
    c.exec('PRAGMA foreign_keys = OFF');
    c.exec(schema.dropTriggersSql()); // emptying isn't a change to log
    const tables = c.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const kept = new Set(keep);
    const emptied = [];
    for (const t of tables) {
      if (kept.has(t)) continue;
      if (t === 'audit_log') { // the history of the kept module's own records stays (a ticket's changes)
        const own = keep.filter((k) => !BASE.includes(k));
        c.exec(own.length ? `DELETE FROM audit_log WHERE table_name NOT IN (${own.map((k) => `'${k}'`).join(',')})` : 'DELETE FROM audit_log');
        continue;
      }
      c.exec(`DELETE FROM "${t.replace(/"/g, '""')}"`); emptied.push(t);
    }
    if (emptied.length) { try { c.exec(`DELETE FROM sqlite_sequence WHERE name IN (${emptied.map((t) => `'${t}'`).join(',')})`); } catch { /* none */ } }
    for (const [t, col, ref] of LINKS) if (kept.has(t) && emptied.includes(ref)) c.exec(`UPDATE ${t} SET ${col} = NULL WHERE ${col} IS NOT NULL`);
    c.exec(`DELETE FROM settings WHERE key IN (${OWN_SETTINGS.map((k) => `'${k}'`).join(',')})`);
    // sign-in: only the people who use the copy's modules (and whoever made it)
    if (Array.isArray(accountIds)) c.exec(accountIds.length ? `DELETE FROM accounts WHERE id NOT IN (${accountIds.map(Number).join(',')})` : 'DELETE FROM accounts');
    if (wayback) {
      // its numbers: the block the server set aside for it (the next new ticket or part takes the first)
      for (const [t, [from]] of Object.entries(wayback.blocks)) {
        if (c.prepare('SELECT 1 FROM sqlite_sequence WHERE name = ?').get(t)) c.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(from - 1, t);
        else c.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(t, from - 1);
      }
      // each ticket and part as it is now: what the copy changes is told from it when its changes are exported
      c.exec('DELETE FROM breakaway_base; DELETE FROM breakaway_gone');
      const fields = require('./wayback').FIELDS;
      const ins = c.prepare('INSERT INTO breakaway_base (tbl, uid, data) VALUES (?, ?, ?)');
      for (const [t, cols] of Object.entries(fields)) {
        for (const r of c.prepare(`SELECT uid, ${cols.join(', ')} FROM ${t} WHERE uid IS NOT NULL`).all()) {
          const { uid, ...data } = r; ins.run(t, uid, JSON.stringify(data));
        }
      }
      const stockAfter = c.prepare('SELECT coalesce(max(id), 0) AS n FROM maint_stock').get().n;
      c.prepare("INSERT INTO settings (key, value) VALUES ('breakaway_copy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(JSON.stringify({ ...wayback.copy, blocks: wayback.blocks, stock_after: stockAfter }));
    }
    c.exec(schema.triggersSql());
    c.exec('PRAGMA foreign_keys = ON');
    c.exec('VACUUM'); // the emptied rows are gone from the file too, not only hidden
    for (const t of keep) { try { counts[t] = c.prepare(`SELECT count(*) AS n FROM "${t}"`).get().n; } catch { /* not there */ } }
  } finally { c.close(); }
  return counts;
}
if (!isMainThread && workerData?.breakaway) {
  try { parentPort.postMessage({ ok: true, counts: buildDb(workerData) }); } catch (err) { parentPort.postMessage({ ok: false, error: err.message }); }
}

// ---- in the app ---------------------------------------------------------------------------------------------------
const config = isMainThread ? require('./config') : null;
const log = isMainThread ? require('./logger') : null;

// a Maintenance copy's block of MNT- and INV- numbers, unless another size is asked for
const BLOCK = 200;
const offered = (modules) => modules.filter((m) => MAPPED[m.key]).map((m) => ({ key: m.key, label: m.label, what: m.what }));
const nameFor = (labels) => `SITHUB ${labels.join(' and ')}`;
const inside = (child, parent) => { const r = path.relative(parent, child); return !r || (!r.startsWith('..') && !path.isAbsolute(r)); };

function dbInWorker(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { breakaway: true, ...data } });
    w.once('message', (m) => (m.ok ? resolve(m.counts) : reject(new Error(m.error))));
    w.once('error', reject);
    w.once('exit', (code) => { if (code) reject(new Error(`The database step stopped (${code})`)); });
  });
}

let job = null; // the one breakaway at a time: { id, status, step, files, folder, modules, … }
const status = () => job && { ...job };

// Checks what's asked and starts the breakaway (it carries on in the background; status() follows it).
// modules: keys; folder: where the copy goes (made, or an empty folder); name, port: optional.
// block: how many MNT- and INV- numbers a Maintenance copy is given (BLOCK by default); accountIds: the accounts that
// come along (null: all of them, e.g. accounts off)
function start({ modules, folder, name, port, by, allModules, block, accountIds = null, dbFile = config.dbFile, dataDir = config.dataDir, root = config.ROOT }) {
  if (job && !['done', 'error'].includes(job.status)) throw Object.assign(new Error('A breakaway is already being made — wait for it to finish'), { status: 409 });
  const keys = [...new Set((Array.isArray(modules) ? modules : String(modules || '').split(',')).map((k) => String(k).trim()).filter((k) => MAPPED[k]))];
  if (!keys.length) throw Object.assign(new Error(`Tick at least one module (${Object.keys(MAPPED).map((k) => allModules.find((m) => m.key === k)?.label || k).join(' or ')})`), { status: 400 });
  const dest = String(folder || '').trim();
  if (!dest || !path.isAbsolute(dest)) throw Object.assign(new Error('Type the whole path of a folder on the server, e.g. D:\\Breakaway\\Maintenance'), { status: 400 });
  const to = path.resolve(dest);
  if (inside(to, root) || inside(root, to) || inside(to, dataDir) || inside(dataDir, to)) throw Object.assign(new Error('Pick a folder outside SITHUB\'s own app and data folders'), { status: 400 });
  if (fs.existsSync(to) && (!fs.statSync(to).isDirectory() || fs.readdirSync(to).length)) throw Object.assign(new Error('That folder isn\'t empty: pick a new or empty one'), { status: 400 });
  const p = port === undefined || port === '' ? 3010 : Number(port);
  if (!Number.isInteger(p) || p < 1024 || p > 65535) throw Object.assign(new Error('The port is a whole number from 1024 to 65535'), { status: 400 });
  const size = block === undefined || block === null || block === '' ? BLOCK : Number(block);
  if (keys.includes('maintenance') && (!Number.isInteger(size) || size < 10 || size > 5000)) throw Object.assign(new Error('The block of numbers: a whole number from 10 to 5000'), { status: 400 });
  const labels = keys.map((k) => allModules.find((m) => m.key === k)?.label || k);
  const copyName = String(name || '').trim().slice(0, 60) || nameFor(labels);
  const at = new Date().toISOString();
  job = { id: Date.now(), status: 'working', step: 'Copying the app', files: 0, folder: to, modules: keys, labels, name: copyName, port: p, by: by || null, started_at: at, finished_at: null, counts: null, error: null, node: null, accounts: Array.isArray(accountIds) ? accountIds.length : null, blocks: null };
  // a Maintenance copy: its numbers set aside now, before anything else can take them (the server carries on after them)
  let wayback = null;
  if (keys.includes('maintenance')) {
    wayback = require('./wayback').reserve({ name: copyName, modules: keys, folder: to, by, at, size });
    job.blocks = wayback.blocks; job.copy_id = wayback.copy.copy_id;
  }
  run(job, { dbFile, dataDir, root, accountIds, wayback }).then(() => { if (wayback) require('./wayback').made(wayback.copy.copy_id, 'made'); }).catch((err) => {
    job.status = 'error'; job.error = err.message; job.finished_at = new Date().toISOString();
    if (wayback) require('./wayback').made(wayback.copy.copy_id, 'failed');
    log.warn(`Breakaway to ${to}`, err.message);
  });
  return status();
}

async function run(j, { dbFile, dataDir, root, accountIds, wayback }) {
  const to = j.folder;
  await fs.promises.mkdir(to, { recursive: true });
  // 1. the app: this one's own folder, without its history, settings and data
  await fs.promises.cp(root, to, {
    recursive: true, verbatimSymlinks: true,
    filter: (src) => {
      const rel = path.relative(root, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      if (SKIP_TOP.has(top) || (top === rel && /\.lnk$/i.test(top))) return false;
      j.files += 1; return true;
    },
  });
  // its own Node.js: the runtime folder came along if there is one; otherwise, on Windows, the node.exe running this
  const bundled = path.join(to, 'runtime', 'node.exe');
  if (!fs.existsSync(bundled) && process.platform === 'win32' && /node\.exe$/i.test(process.execPath)) {
    j.step = 'Copying Node.js'; await fs.promises.mkdir(path.dirname(bundled), { recursive: true }); await fs.promises.copyFile(process.execPath, bundled);
  }
  j.node = fs.existsSync(bundled);
  // 2. the database: only what the chosen modules need
  j.step = 'Making the database';
  const data = path.join(to, 'data');
  await fs.promises.mkdir(data, { recursive: true });
  const keep = [...new Set([...BASE, ...j.modules.flatMap((k) => MAPPED[k].tables)])];
  j.counts = await dbInWorker({ source: dbFile, target: path.join(data, 'taskmgr.db'), keep, accountIds, wayback });
  // 3. the modules' own files in the data folder (Maintenance's ticket form)
  j.step = 'Copying the modules\' files';
  for (const d of j.modules.flatMap((k) => MAPPED[k].dirs)) {
    const from = path.join(dataDir, d);
    if (fs.existsSync(from)) await fs.promises.cp(from, path.join(data, d), { recursive: true });
  }
  // 4. its settings and the start file
  j.step = 'Writing the settings';
  const at = j.started_at;
  let fromId = null;
  try { fromId = require('./transfer').installId(require('./db')); } catch { /* none */ }
  const env = [
    `# SITHUB broken away from ${os.hostname()} on ${at.slice(0, 10)} (Settings, Server: Breakaway).`,
    '# It runs on its own: double-click "Start SITHUB.bat". Its data is in the data folder beside this file.',
    `SITHUB_NAME=${j.name}`,
    'SITHUB_TAG=Portable',
    'SITHUB_EDITION=offline',
    `ONLY_MODULES=${j.modules.join(',')}`,
    'DATA_DIR=data',
    `PORT=${j.port}`,
    'HOST=127.0.0.1',
    'AUTO_UPDATE=0',
    `BROKEN_AWAY_FROM=${os.hostname()}`,
    `BROKEN_AWAY_AT=${at}`,
    ...(fromId ? [`BROKEN_AWAY_ID=${fromId}`] : []),
    '',
  ];
  await fs.promises.writeFile(path.join(to, '.env'), env.join('\r\n'));
  const bat = [
    '@echo off',
    `REM ${j.name} (portable): double-click to start it; it opens in the browser at http://localhost:${j.port}`,
    'cd /d "%~dp0"',
    'set "NODE=node"',
    'if exist "runtime\\node.exe" set "NODE=runtime\\node.exe"',
    `start "" http://localhost:${j.port}`,
    '"%NODE%" src\\server.js',
    'pause',
    '',
  ];
  await fs.promises.writeFile(path.join(to, 'Start SITHUB.bat'), bat.join('\r\n'));
  j.status = 'done'; j.step = 'Done'; j.finished_at = new Date().toISOString();
  log.info(`Breakaway: ${j.labels.join(', ')} to ${to} (${j.files} files${j.by ? `, by ${j.by}` : ''})`);
}

// a copy that was broken away: what it holds and where it came from (from its .env), or null
const copyInfo = () => {
  if (!config.onlyModules.length && !config.copy) return null;
  return { modules: config.onlyModules, from: config.copy?.from || null, at: config.copy?.at || null };
};

module.exports = { MAPPED, BASE, BLOCK, offered, start, status, copyInfo, buildDb };
