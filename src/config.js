// Loads settings from .env (if present) and the environment. No dependencies.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const envFromFile = new Set(); // the settings that came from .env (not from the environment SITHUB was started in)
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) { process.env[m[1]] = value; envFromFile.add(m[1]); }
  }
}
const envFile = path.join(ROOT, '.env');
loadEnvFile(envFile);

const env = process.env;
const resolve = (p) => path.resolve(ROOT, p);
const num = (v, fallback) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? fallback : Number(v));

// Data lives outside the app folder so updating, re-cloning or replacing the
// code can never touch it. Windows: %LOCALAPPDATA%\CIManager.
const base = env.LOCALAPPDATA || os.homedir();
const defaultDataDir = path.join(base, env.LOCALAPPDATA ? 'CIManager' : '.cimanager');
// Before the app was renamed to SITHUB its data folder was ...\TaskManager.
const oldDataDir = path.join(base, env.LOCALAPPDATA ? 'TaskManager' : '.taskmanager');

// Moves the old data folder to the new name on first start. If it can't be moved
// (e.g. a file is open elsewhere) the old folder is used as it is.
let dataDirNote = null;
function defaultDir() {
  if (!fs.existsSync(oldDataDir) || oldDataDir === defaultDataDir) return defaultDataDir;
  if (fs.existsSync(defaultDataDir)) {
    const hasDb = (dir) => fs.existsSync(path.join(dir, 'taskmgr.db'));
    if (hasDb(defaultDataDir) || !hasDb(oldDataDir)) return defaultDataDir;
    dataDirNote = `Using the old data folder ${oldDataDir}: ${defaultDataDir} already exists without a database. Move or delete it (it has no database in it) and restart to finish the move.`;
    return oldDataDir;
  }
  try {
    fs.renameSync(oldDataDir, defaultDataDir);
    dataDirNote = `Moved the data folder from ${oldDataDir} to ${defaultDataDir}`;
    return defaultDataDir;
  } catch (err) {
    dataDirNote = `Couldn't move the data folder from ${oldDataDir} to ${defaultDataDir} (${err.code || err.message}); still using the old folder. Close anything using it and restart.`;
    return oldDataDir;
  }
}
// APP=planner runs Planning on its own (e.g. on a server for several people): its own data
// folder, database and port, set with PLANNER_DATA_DIR / PLANNER_PORT / PLANNER_HOST.
const mode = String(env.APP || '').toLowerCase() === 'planner' ? 'planner' : 'full';
const plannerDir = path.join(base, env.LOCALAPPDATA ? 'CIPlanner' : '.ciplanner');
// 📁 the data folder can be changed in Settings (Server: Data folder, src/datafolder.js) unless it's set where Settings
// can't change it: by the environment SITHUB was started in (not its .env), or Planning on its own
const dataDirLocked = mode === 'planner' ? 'Planning on its own keeps its data where PLANNER_DATA_DIR says'
  : env.DATA_DIR !== undefined && !envFromFile.has('DATA_DIR') ? 'DATA_DIR is set where SITHUB is started (not in its .env), so it can only be changed there' : null;
let dataDir = mode === 'planner'
  ? (env.PLANNER_DATA_DIR || env.DATA_DIR ? resolve(env.PLANNER_DATA_DIR || env.DATA_DIR) : plannerDir)
  : (env.DATA_DIR ? resolve(env.DATA_DIR) : defaultDir());
// a change asked for in Settings is done now, before anything opens the database
let dataMove = null;
if (!dataDirLocked && require('worker_threads').isMainThread && require.main && /server\.js$/.test(require.main.filename)) { // (SITHUB starting, not one of its threads or a script)
  // not while another SITHUB has the database open (a second start, which then stops): it waits for a real restart
  const curDb = env.DB_FILE ? resolve(env.DB_FILE) : path.join(dataDir, 'taskmgr.db');
  if (!require('./instancelock').holder(curDb)) dataMove = require('./datafolder').applyPending({ root: ROOT, envFile, current: dataDir });
  if (dataMove?.value) { env.DATA_DIR = dataMove.value; envFromFile.add('DATA_DIR'); dataDir = resolve(dataMove.value); }
}
const inData = (setting, name) => (setting ? resolve(setting) : path.join(dataDir, name));

module.exports = {
  ROOT,
  mode,
  port: mode === 'planner' ? num(env.PLANNER_PORT ?? env.PORT, 3100) : num(env.PORT, 3000),
  host: (mode === 'planner' ? env.PLANNER_HOST : null) || env.HOST || '127.0.0.1',
  // Reachable from other computers (HOST=0.0.0.0 or the server's address): one copy shared by
  // several people — the Stop button, Open folder and restores then work only on the server itself.
  get shared() { return !['127.0.0.1', 'localhost', '::1'].includes(this.host); },
  dataDir,
  dataDirNote,
  dataDirLocked,
  dataMove, // the change of data folder done (or not) at this start: { ok, text, at }
  envFile,
  // what's set on its own in .env or the environment (then it doesn't follow the data folder)
  setApart: { db: !!(mode === 'planner' ? env.PLANNER_DB_FILE : env.DB_FILE), backups: !!env.BACKUP_DIR, logs: !!env.LOG_DIR },
  dataDirSet: mode === 'planner' ? null : env.DATA_DIR ?? null, // DATA_DIR as written (e.g. "data"), or none: the default
  dbFile: inData(mode === 'planner' ? env.PLANNER_DB_FILE : env.DB_FILE, mode === 'planner' ? 'planner.db' : 'taskmgr.db'),
  // Where older versions kept their data (inside the app folder); migrated on start-up.
  // Only when the location isn't set explicitly (so e.g. the test run never touches real data).
  legacy: {
    dbFile: env.DB_FILE || mode === 'planner' ? null : path.join(ROOT, 'data', 'taskmgr.db'),
    backupDir: env.BACKUP_DIR || mode === 'planner' ? null : path.join(ROOT, 'backups'),
  },
  backup: {
    dir: inData(env.BACKUP_DIR, 'backups'),
    intervalHours: num(env.BACKUP_INTERVAL_HOURS, 24),
    keep: Math.max(1, num(env.BACKUP_KEEP, 30)),
    // gzip each backup (checked by unzipping it again) unless BACKUP_COMPRESS=0
    compress: String(env.BACKUP_COMPRESS ?? '1').trim() !== '0',
    // keep by age instead of by count: everything from the last KEEP_ALL_HOURS (default: all of KEEP_DAYS),
    // then the last backup of each day, none older than KEEP_DAYS. 0 = by count (BACKUP_KEEP).
    keepDays: Math.max(0, num(env.BACKUP_KEEP_DAYS, 0)),
    keepAllHours: Math.max(0, num(env.BACKUP_KEEP_ALL_HOURS, 0)),
  },
  logDir: inData(env.LOG_DIR, 'logs'),
  // Shared defaults (the network file paths everyone uses): DEFAULTS_FILE, else
  // cimanager-defaults.json in the folder above the app (where CIManager-Setup.bat puts the app).
  defaultsFile: env.DEFAULTS_FILE ? resolve(env.DEFAULTS_FILE)
    : env.SHARED_DIR && fs.existsSync(path.join(resolve(env.SHARED_DIR), 'cimanager-defaults.json')) ? path.join(resolve(env.SHARED_DIR), 'cimanager-defaults.json')
      : (fs.existsSync(path.join(ROOT, '..', 'cimanager-defaults.json')) ? path.join(ROOT, '..', 'cimanager-defaults.json') : null),
  // The folder things are handed out in (next to CIManager-Setup.bat on the network): SHARED_DIR,
  // else the shared paths file's folder, else the folder above the app. A planning-setup*.json
  // there (Planning's Export setup + history) is applied by itself.
  sharedDir: env.SHARED_DIR ? resolve(env.SHARED_DIR) : env.DEFAULTS_FILE ? path.dirname(resolve(env.DEFAULTS_FILE)) : path.join(ROOT, '..'),
  // Files attached to tasks and meetings (screenshots, documents…).
  attachDir: inData(env.ATTACH_DIR, 'attachments'),
  // 🧳 a copy broken away from the server (src/breakaway.js): ONLY_MODULES=maintenance,ci limits the whole copy to
  // those modules (and the basic pack), for everyone; where and when it was broken away from, shown in Settings
  onlyModules: String(env.ONLY_MODULES || '').split(',').map((k) => k.trim().toLowerCase()).filter(Boolean),
  copy: env.BROKEN_AWAY_AT ? { from: env.BROKEN_AWAY_FROM || null, at: env.BROKEN_AWAY_AT, id: env.BROKEN_AWAY_ID || null } : null,
};
