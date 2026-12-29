// 📁 The data folder, changed from Settings (Server: Data folder). SITHUB's data folder is DATA_DIR in the app's .env
// (a portable copy has DATA_DIR=data: the folder beside the app). A change is asked for while SITHUB runs and done the
// next time it starts, before anything opens the database (src/config.js): nothing written in between is lost, and
// the database is copied while it's closed. Either the data is copied to a new, empty folder (the old folder is left as
// it was, to be deleted by hand once the new one is checked), or SITHUB is pointed at a folder that already holds its
// data. A relative folder (e.g. "data") is inside the app folder, so the data moves with it.
// No dependencies on the rest of SITHUB: config.js uses it before anything else is loaded.
const fs = require('fs');
const path = require('path');

const PENDING = '.data-folder-change.json'; // in the app folder, beside .env
const DB_NAME = 'taskmgr.db';

const resolveIn = (root, value) => path.resolve(root, String(value || '').trim());
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const inside = (child, parent) => { const r = path.relative(parent, child); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// KEY=value set in an .env file: the line for it replaced (or added at the end), the rest kept as it is
function setEnv(file, key, value) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const nl = text.includes('\r\n') || (!text && process.platform === 'win32') ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const re = new RegExp(`^\\s*${key}\\s*=`, 'i');
  const at = lines.findIndex((l) => re.test(l));
  if (at >= 0) lines[at] = `${key}=${value}`; else lines.push(`${key}=${value}`);
  fs.writeFileSync(file, lines.join(nl) + nl);
}

// What a folder typed in would mean: where it is, whether SITHUB's data is there already, and what's wrong with it.
function check({ root, current, value }) {
  const typed = String(value || '').trim().replace(/^"(.*)"$/, '$1');
  if (!typed) return { problem: 'Type the folder for the data' };
  if (/[\r\n]/.test(typed)) return { problem: 'A folder is one line' };
  const to = resolveIn(root, typed);
  const out = { value: typed, to, relative: !path.isAbsolute(typed), in_app: same(to, root) || inside(to, root), has_data: false, onedrive: /onedrive/i.test(to) };
  if (same(to, current)) return { ...out, problem: 'That is the data folder already' };
  if (inside(to, current)) return { ...out, problem: 'That folder is inside the data folder now: pick one outside it' };
  if (inside(current, to)) return { ...out, problem: 'The data folder now is inside that folder: pick an empty folder of its own' };
  if (same(to, root) || inside(root, to)) return { ...out, problem: 'Not the app folder itself: a folder in it (e.g. data) or somewhere else' };
  if (out.in_app && /^(src|public|scripts|docs|node_modules|runtime|plans)$/i.test(path.relative(root, to).split(/[\\/]/)[0])) return { ...out, problem: 'That is one of the app\'s own folders: pick another (e.g. data)' };
  if (fs.existsSync(to)) {
    if (!fs.statSync(to).isDirectory()) return { ...out, problem: 'That is a file, not a folder' };
    out.has_data = fs.existsSync(path.join(to, DB_NAME));
    if (!out.has_data && fs.readdirSync(to).length) return { ...out, problem: 'That folder isn\'t empty and has no SITHUB data in it: pick an empty folder (or a new one), or one that holds SITHUB\'s data' };
  }
  // can it be written? (made if it isn't there, then left as it was found)
  const made = !fs.existsSync(to);
  try {
    fs.mkdirSync(to, { recursive: true });
    const probe = path.join(to, `.sithub-write-check-${process.pid}`); fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
  } catch (err) { return { ...out, problem: `SITHUB can't write there (${err.code || err.message})` }; }
  finally { if (made) { try { fs.rmdirSync(to); } catch { /* not empty after all: leave it */ } } }
  return out;
}

// the size of the data now (to say how much will be copied)
function sizeOf(dir) {
  let n = 0;
  const walk = (d) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { try { n += fs.statSync(p).size; } catch { /* gone */ } } } };
  walk(dir); return n;
}

const pendingFile = (root) => path.join(root, PENDING);
function pending(root) { try { return JSON.parse(fs.readFileSync(pendingFile(root), 'utf8')); } catch { return null; } }
// asked for: done at the next start. copy: the data copied there (an empty folder); use: SITHUB pointed at the data there
function request({ root, current, value, by = null }) {
  const c = check({ root, current, value });
  if (c.problem) { const err = new Error(c.problem); err.status = 400; throw err; }
  const p = { value: c.value, to: c.to, from: current, mode: c.has_data ? 'use' : 'copy', by, at: new Date().toISOString() };
  fs.writeFileSync(pendingFile(root), JSON.stringify(p, null, 2));
  return p;
}
function cancel(root) { try { fs.unlinkSync(pendingFile(root)); return true; } catch { return false; } }

// At start-up, before the database is opened: a change asked for is done (or, if it can't be, left undone and said why).
// Returns null (nothing asked for) or { value (the new DATA_DIR, when done), ok, text }.
function applyPending({ root, envFile, current }) {
  const p = pending(root); if (!p) return null;
  cancel(root); // once only: a change that fails isn't tried again at every start
  const to = resolveIn(root, p.value);
  try {
    if (p.from && !same(path.resolve(p.from), path.resolve(current))) throw new Error(`the data folder changed since it was asked for (it's ${current} now)`);
    const c = check({ root, current, value: p.value });
    if (c.problem) throw new Error(c.problem);
    if (p.mode === 'use' && !c.has_data) throw new Error(`there's no SITHUB data in ${to} any more`);
    if (p.mode === 'copy' && c.has_data) throw new Error(`${to} holds SITHUB data now: it wasn't copied over`);
    if (p.mode === 'copy' && fs.existsSync(current)) {
      fs.mkdirSync(to, { recursive: true });
      fs.cpSync(current, to, { recursive: true, errorOnExist: true, force: false });
      if (fs.existsSync(path.join(current, DB_NAME)) && fs.statSync(path.join(to, DB_NAME)).size !== fs.statSync(path.join(current, DB_NAME)).size) throw new Error('the database copy isn\'t the same size as the original');
    }
    setEnv(envFile, 'DATA_DIR', p.value);
    return { value: p.value, ok: true, at: new Date().toISOString(),
      text: p.mode === 'copy' ? `Data folder changed: the data was copied from ${current} to ${to}, which SITHUB uses from now on. The old folder is left as it was: delete it once you've checked everything is there.`
        : `Data folder changed: SITHUB now uses the data in ${to} (the data in ${current} is left as it was).` };
  } catch (err) {
    return { value: null, ok: false, at: new Date().toISOString(), text: `The data folder wasn't changed to ${to}: ${err.message}. SITHUB carries on with ${current}.` };
  }
}

module.exports = { check, request, pending, cancel, applyPending, setEnv, sizeOf, PENDING };
