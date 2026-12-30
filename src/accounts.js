'use strict';
// 👤 Accounts for the shared SITHUB. Off until the first account is made: until then everyone
// who can reach the app uses it as before. Once there's one, every browser signs in.
// - Each account is linked to a person (a name in the contacts lists), the name used as task owner,
//   project leader, sponsor or team member: their work is gathered for them (📥 My work, in api.js).
// - Passwords are kept as scrypt hashes; a sign-in is a random token in an HttpOnly cookie, kept here
//   as its SHA-256, valid for 30 days from last use.
// - Admins manage the accounts. A forgotten admin password: scripts/reset-password.js on the server.
const crypto = require('crypto');
const express = require('express');
const db = require('./db');
const log = require('./logger');

const COOKIE = 'cim_session';
const DAYS = 30;
const nowIso = () => new Date().toISOString();

// ---- passwords ---------------------------------------------------------------------------------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`;
}
function checkPassword(pw, stored) {
  const [kind, n, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64'), want.length, { N: Number(n) || 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(want, got);
}
const passwordProblem = (pw) => (String(pw || '').length < 8 ? 'Passwords need at least 8 characters' : null);

// ---- modules: what each account can see and use ------------------------------------------------
// The basic pack is always there; the rest an admin ticks for each account (admins have them all).
// An account with none set (made before modules) has them all. Kept as a comma list in accounts.modules.
// Each module is one or more areas of the app (what pages and API paths check): Management, for one,
// is Projects and Reporting.
const MODULES = [
  { key: 'basic', label: 'Basic pack', icon: '📋', what: 'Home, Tasks, Calendar, Notebook, Library, My work, quick notes and search', always: true, areas: [] },
  { key: 'management', label: 'Management', icon: '🗂', what: 'Projects (the board, every project page and charter it sees, the projects list in the sidebar; without it, the projects you\'re on still open), People (each person\'s open work and next action) and CAPEX (planned investments)', areas: ['projects', 'team', 'capex'] },
  { key: 'ci', label: 'Continuous Improvement', icon: '💡', what: 'Ideas: the ideas, their notes and the pipeline', areas: ['ideas'] },
  { key: 'production', label: 'Prod Management', icon: '🏭', what: 'SIM (the daily briefing\'s KPIs); Production: perso, Matching, Insights (Learned, D+ due out, Timing) and search (Personnel, the teams and shifts: with Management too); Capacity planning (forecasts, flex, scenarios); Reporting\'s Weekly SC Report (the A3), its Database, Operations and ▶ Prepare this week', areas: ['planning', 'cpm', 'kpi', 'sim'] },
  { key: 'maintenance', label: 'Maintenance', icon: '🔧', what: 'Maintenance: machine tickets (each issue from restoring production to the permanent fix) and the spare parts inventory, with barcode labels to print and scan', areas: ['maint'] },
  { key: 'quality', label: 'Quality', icon: '🛡', what: 'Reporting\'s Quality (customer complaints, from the Salesforce export) and EHS (safety concern forms), month by month', areas: ['quality'] },
  { key: 'despatch', label: 'Despatch', icon: '🚚', what: 'Reporting\'s OTD: logging late deliveries against the planner\'s work orders (internal or external, and why)', areas: ['otd'] },
  { key: 'forecast', label: 'Forecast', icon: '📈', what: 'Forecast: the customer forecasts sent in (who sent which, when), uploading one, and the upload link for the people who send them without an account; what\'s sent in goes into Capacity planning', areas: ['forecast'] },
  { key: 'archive', label: 'Archive', icon: '🗄', what: 'the archived status report', areas: ['report'] },
  { key: 'admin', label: 'Admin', icon: '📇', what: 'Contacts, to edit the lists (names can still be picked as owners without it), and Reporting\'s Sources: where every source file is (changing them takes the setup right)', areas: ['contacts', 'kpi_sources'] },
];
const MODULE_KEYS = MODULES.map((m) => m.key);
const AREAS = MODULES.flatMap((m) => m.areas);
// modules ticked before they were grouped
const LEGACY = { projects: 'management', kpi: 'production', ideas: 'ci', planning: 'production', report: 'archive', contacts: 'admin' };
const keysOf = (list) => new Set((Array.isArray(list) ? list : String(list || '').split(',')).map((k) => String(k).trim()).map((k) => LEGACY[k] || k));
// the API paths each area owns (refused to an account without it): the first rule that matches decides,
// and a rule open to several areas lets in an account with any of them
// (a third 'all': an account needs every one of those areas, not any)
const MODULE_API = [
  [/^\/prod\/personnel(\/|$)/, ['planning', 'projects'], 'all'], // 👷 Production › Personnel: Prod Management and Management, both
  [/^\/(prod\/maint|maint)(\/|$)/, ['maint']], // 🔧 Maintenance: machine tickets and the parts inventory
  [/^\/kpi\/(quality|ehs)(\/|$)/, ['quality']], // 🧪 Quality and ⛑ EHS
  [/^\/kpi\/otd(\/|$)/, ['otd']], // 🚚 OTD (Despatch)
  [/^\/kpi\/refresh$/, ['kpi', 'quality', 'otd', 'kpi_sources']], // Refresh: on every Reporting dashboard
  [/^\/kpi\/calc(\/import|\/weekends)?$/, ['kpi', 'kpi_sources']], // the source files: Database and Sources both show them
[/^\/vault(\/|$)/, ['kpi', 'quality', 'otd', 'kpi_sources']], // 🗄 the report vault: anyone with a Reporting tab
  [/^\/kpi(\/|$)/, ['kpi']], // the Weekly SC Report, its Database, Operations and Prepare
  [/^\/people\/(overview|focus)(\/|$)/, ['team']], [/^\/capex(\/|$)/, ['capex']], [/^\/(ideas|idea-notes)(\/|$)/, ['ideas']],
  [/^\/(plan|prod)(\/|$)/, ['planning']], [/^\/cpm(\/|$)/, ['cpm']], [/^\/sim(\/|$)/, ['sim']], [/^\/forecasts(\/|$)/, ['forecast']], [/^\/report(\/|$)/, ['report']], [/^\/contacts(\/|$)/, ['contacts']],
];
// 🧳 a broken-away copy (ONLY_MODULES in its .env, src/breakaway.js): only those modules and the basic pack, for everyone,
// on top of what each account has; null: no limit
const COPY_KEYS = (() => { const want = keysOf(require('./config').onlyModules); return want.size ? new Set(MODULE_KEYS.filter((k) => want.has(k) || MODULES.find((m) => m.key === k).always)) : null; })();
const inCopy = (k) => !COPY_KEYS || COPY_KEYS.has(k);
const COPY_AREAS = COPY_KEYS ? MODULES.filter((m) => COPY_KEYS.has(m.key)).flatMap((m) => m.areas) : null;
// an area this copy has (an area no module owns: always)
const copyHas = (area) => !COPY_AREAS || COPY_AREAS.includes(area) || !moduleOfArea(area);
const modulesOf = (a) => accountModules(a).filter(inCopy);
function accountModules(a) {
  // 🎓 a training account shows the department view picked for the session (none picked: everything)
  if (a?.training) return a.training_view === null || a.training_view === undefined ? [...MODULE_KEYS] : MODULE_KEYS.filter((k) => keysOf(a.training_view).has(k) || MODULES.find((m) => m.key === k).always);
  if (!a || a.role === 'admin' || a.owner || a.modules === null || a.modules === undefined) return [...MODULE_KEYS];
  const set = keysOf(a.modules);
  return MODULE_KEYS.filter((k) => set.has(k) || MODULES.find((m) => m.key === k).always);
}
const areasOf = (a) => { const mods = modulesOf(a); return MODULES.filter((m) => mods.includes(m.key)).flatMap((m) => m.areas); };
const cleanModules = (list) => { const set = keysOf(list); return MODULE_KEYS.filter((k) => set.has(k) || MODULES.find((m) => m.key === k).always).join(','); };
const moduleOfArea = (area) => MODULES.find((m) => m.areas.includes(area));
// with accounts on, can this request's account use the area (projects, kpi, ideas, planning, report, contacts)? (accounts off: everyone can)
// (a broken-away copy: only its own modules, accounts on or off)
const canUse = (req, area) => (!req.account ? copyHas(area) : areasOf(req.account).includes(area));
function moduleGate(req, res, next) {
  if (!req.account && !COPY_AREAS) return next();
  const rule = MODULE_API.find(([re]) => re.test(req.path));
  if (rule && rule[2] === 'all' && !rule[1].every((area) => canUse(req, area))) {
    const need = rule[1].map(moduleOfArea); const missing = need.filter((m, i) => !canUse(req, rule[1][i]));
    if (rule[1].some((area) => !copyHas(area))) return res.status(403).json({ error: `${missing.map((m) => m.label).join(' and ')} isn't part of this copy of SITHUB`, module: missing[0].key, copy: true });
    return res.status(403).json({ error: `This needs ${need.map((m) => m.label).join(' and ')}: your account doesn't include ${missing.map((m) => m.label).join(' or ')} — ask an admin`, module: missing[0].key });
  }
  if (rule && rule[2] !== 'all' && !rule[1].some((area) => canUse(req, area))) {
    const m = moduleOfArea(rule[1][0]);
    if (!rule[1].some(copyHas)) return res.status(403).json({ error: `${m.label} isn't part of this copy of SITHUB`, module: m.key, copy: true });
    return res.status(403).json({ error: `Your account doesn't include ${m.label} — ask an admin`, module: m.key });
  }
  return next();
}

// ---- admin rights ---------------------------------------------------------------------------------
// The host account (the owner: the first account made) has everything and is the one that hands out
// admin rights. An admin has all the rights; another account can be given some of them, so day-to-day
// fixing can be done from your own PC rather than on the server.
const RIGHTS = [
  { key: 'setup', label: 'Change the setup', icon: '⚙', what: 'Settings, Planning setup and modifiers, applying learned speeds, KPI sources, importing the library, the team pack' },
  { key: 'accounts', label: 'Manage accounts', icon: '👤', what: 'add, turn off and remove accounts, set new passwords and choose their modules (not the host\'s, and not admin rights)' },
  { key: 'backups', label: 'Backups', icon: '💾', what: 'make a backup and restore one — from any PC, not only on the server' },
  { key: 'server', label: 'Server', icon: '🖥', what: 'read the server\'s log and restart it (picking up an update) from any PC' },
  { key: 'tickets', label: 'Handle tickets', icon: '🎫', what: 'set the status of bug reports and feature requests, and answer them' },
  { key: 'cards', label: 'Review new cards', icon: '🗂', what: 'told of each card added on Card database (it\'s live straight away): mark it checked, or undo it (taken out of the Access file again); and change its fixed answers' },
  { key: 'fc_link', label: 'Forecast upload link', icon: '📈', what: 'on the Forecast tab: switch the public upload link on or off, make a new one (the old one stops working) and remove a forecast sent in — the link itself needs no account (it needs the Forecast module too)' },
  { key: 'poke', label: 'Poke people', icon: '👉', what: 'send anyone a nudge about a task given to them (project leaders and sponsors can always on their own projects)' },
];
const RIGHT_KEYS = RIGHTS.map((r) => r.key);
function rightsOf(a) {
  if (!a) return [];
  if (a.owner || a.role === 'admin') return [...RIGHT_KEYS];
  const set = new Set(String(a.rights || '').split(',').map((k) => k.trim()));
  return RIGHT_KEYS.filter((k) => set.has(k));
}
const cleanRights = (list) => { const set = new Set((Array.isArray(list) ? list : String(list || '').split(',')).map((k) => String(k).trim())); return RIGHT_KEYS.filter((k) => set.has(k)).join(',') || null; };
// with accounts on, does this request's account have the right? (accounts off: whoever is here does)
const hasRight = (req, key) => (req.account ? rightsOf(req.account).includes(key) : !enabled());
const isOwner = (req) => !!req.account?.owner || !enabled();
// an existing install: the longest-standing active admin is the host
let ownerChecked = false;
function ensureOwner() {
  if (ownerChecked) return; ownerChecked = true;
  // 🔧 Maintenance became a module of its own (it was part of Prod Management): whoever had Prod Management keeps it,
  // once; after that it's ticked on its own
  try {
    if (!db.get("SELECT 1 FROM settings WHERE key = 'maint_module_given'")) {
      for (const a of db.all('SELECT id, modules FROM accounts WHERE modules IS NOT NULL')) {
        const k = keysOf(a.modules); if (k.has('production') && !k.has('maintenance')) db.run('UPDATE accounts SET modules = ? WHERE id = ?', [[...k, 'maintenance'].join(','), a.id]);
      }
      db.run("INSERT INTO settings (key, value) VALUES ('maint_module_given', '1')");
    }
  } catch { /* the next start tries again */ }
  if (db.get('SELECT 1 FROM accounts WHERE owner = 1')) return;
  const a = db.get("SELECT id FROM accounts WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1");
  if (a) db.run('UPDATE accounts SET owner = 1 WHERE id = ?', [a.id]);
}

// ---- setup is for admins ---------------------------------------------------------------------------
// With accounts on, changing how the app is set up — Settings, areas, project lists, the charter template,
// the team pack, Planning's machines/speeds/OEE/modifiers/setup, the KPI weekend split, importing or removing
// library notes, backups — is for admins. Using the app (tasks, the A3, loading and reading files, pins…) isn't.
const SETUP_API = [
  /^\/settings(\/|$)/, /^\/(areas|lookups|charter-template|team-pack)(\/|$)/,
  /^\/plan\/(machines|speeds|oee|otto\/speeds|otto\/machines|modifiers|mod-shifts|card-tags|setup|volume-rules|auto)(\/|$)/,
  /^\/kpi\/calc\/weekends$/, /^\/kpi\/history$/, /^\/kpi\/operations\/config$/, /^\/sim\/(targets|auto)(\/|$)/, /^\/library(\/import|\/folder|\/excluded|\/docs\/\d+$|$)/,
];
// settings anyone may write: when the report was last sent
const OPEN_SETTINGS = new Set(['report_last_sent']);
function setupGate(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || !req.account) return next();
  if (/^\/backups(\/|$)/.test(req.path)) return hasRight(req, 'backups') ? next() : res.status(403).json({ error: 'Backups need the Backups right — ask the host', admin: true });
  if (hasRight(req, 'setup')) return next();
  if (!SETUP_API.some((re) => re.test(req.path))) return next();
  if (req.path === '/settings' && req.body && typeof req.body === 'object' && Object.keys(req.body).length && Object.keys(req.body).every((k) => OPEN_SETTINGS.has(k))) return next();
  return res.status(403).json({ error: 'Changing the setup needs the setup right — ask the host', admin: true });
}

// ---- accounts and sessions ---------------------------------------------------------------------
const enabled = () => !!db.get('SELECT 1 FROM accounts WHERE active = 1 LIMIT 1');
const publicAccount = (a) => (a ? { id: a.id, username: a.username, person: a.person, role: a.role, must_change: !!a.must_change, active: !!a.active, last_login: a.last_login, created_at: a.created_at,
  modules: modulesOf(a), areas: areasOf(a), modules_set: a.modules !== null && a.modules !== undefined, theme: a.theme || null, nav_order: navOrderOf(a), nav_hidden: navOrderOf({ nav_order: a.nav_hidden }) || [], ui: uiOf(a), rights: rightsOf(a), owner: !!a.owner, training: !!a.training, training_view: a.training ? a.training_view ?? null : undefined, see_all: a.role === 'admin' && !!a.see_all, manages: managesOf(a), top_manager: isTopManager(a), blocked: blockOf(a) } : null);
// ⛔ Stopping access: the manager at the top of a management tree (someone's manager in the 🌳 org chart, with no manager
// of their own) can block a person reporting straight to them. A blocked account can do nothing but see that it's blocked
// (and by whom) and sign out, until the same manager releases it. Only with accounts on.
const bnorm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
function orgLinks() { try { return db.all('SELECT person, manager FROM org_links'); } catch { return []; } }
function isTopManager(a, links = orgLinks()) {
  if (!a?.person) return false; const me = bnorm(a.person);
  return links.some((l) => bnorm(l.manager) === me && bnorm(l.person) !== me) && !links.some((l) => bnorm(l.person) === me && l.manager && bnorm(l.manager) !== me);
}
function blockOf(a) {
  if (!a?.person) return null;
  try { const b = db.get('SELECT by_person, created_at FROM acct_blocks WHERE person = ? COLLATE NOCASE', [String(a.person).trim()]); return b ? { by: b.by_person, at: b.created_at } : null; } catch { return null; }
}
// what a blocked account may still ask for: who it is (to show the block), signing out
const BLOCK_OPEN = new Set(['/health', '/auth/me', '/auth/login', '/auth/logout']);

// 👔 the departments this account's person manages (ticked in the contacts)
// 🌳 the people reporting straight to this account's person in the management tree (their names, as written there)
function managesOf(a) {
  try {
    const links = db.all('SELECT person, manager FROM org_links'); const below = require('./visibility').directReportsOf(links, a.person);
    return links.filter((l) => below.has(require('./visibility').norm(l.person))).map((l) => l.person).sort((x, y) => x.localeCompare(y));
  } catch { return []; }
}
// the order of the top bar's pages, chosen by the person: ['dashboard', 'tasks', …] or null (the standard order)
// the new layout trial's choices: { trial, scope } (anything else is dropped)
function uiOf(a) { try { return cleanUi(JSON.parse(a.ui || 'null')); } catch { return {}; } }
function cleanUi(o) {
  const out = {};
  if (o && typeof o === 'object') {
    if (typeof o.trial === 'boolean') out.trial = o.trial;
    if (['mine', 'everyone'].includes(o.scope)) out.scope = o.scope;
  }
  return out;
}
function navOrderOf(a) { try { const o = JSON.parse(a.nav_order || 'null'); return Array.isArray(o) ? o : null; } catch { return null; } }
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
function cookieToken(req) {
  const m = String(req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]+)`));
  return m ? m[1] : null;
}
function accountOf(req) {
  const t = cookieToken(req);
  if (!t) return null;
  const s = db.get('SELECT * FROM sessions WHERE token_hash = ?', [sha(t)]);
  if (!s) return null;
  if (s.expires_at < nowIso()) { db.run('DELETE FROM sessions WHERE id = ?', [s.id]); return null; }
  const a = db.get('SELECT * FROM accounts WHERE id = ? AND active = 1', [s.account_id]);
  if (!a) return null;
  // used: valid for another 30 days (written at most every 10 minutes)
  if (Date.now() - new Date(s.last_seen).getTime() > 10 * 60000) db.run('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?', [nowIso(), new Date(Date.now() + DAYS * 86400000).toISOString(), s.id]);
  return a;
}
function startSession(res, account) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.run('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)', [sha(token), account.id, new Date(Date.now() + DAYS * 86400000).toISOString()]);
  db.run('UPDATE accounts SET last_login = ? WHERE id = ?', [nowIso(), account.id]);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DAYS * 86400}`);
}

// ---- the gate: with accounts on, the API needs a signed-in browser -------------------------------
const OPEN = new Set(['/health', '/auth/me', '/auth/login']);
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
function gate(req, res, next) {
  ensureOwner();
  req.account = accountOf(req);
  if (req.account && enabled() && !BLOCK_OPEN.has(req.path)) {
    const b = blockOf(req.account);
    if (b) return res.status(423).json({ error: `Your SITHUB is blocked until ${b.by} releases it`, blocked: b });
  }
  if (req.account || OPEN.has(req.path)) return next();
  if (!enabled()) return next();
  // the launcher's Stop on the server itself, and making the first account (only when there's none)
  if (req.path === '/shutdown' && isLocal(req)) return next();
  return res.status(401).json({ error: 'Sign in to SITHUB', signin: true });
}
const needRight = (req, key) => { if (enabled() && !hasRight(req, key)) { const e = new Error(`That needs the “${RIGHTS.find((r) => r.key === key).label}” right — ask the host`); e.status = 403; throw e; } };

// ---- routes ------------------------------------------------------------------------------------
const router = express.Router();
const h = (fn) => (req, res) => { try { const out = fn(req, res); if (out && out.catch) out.catch((err) => res.status(err.status || 500).json({ error: err.message })); } catch (err) { res.status(err.status || 500).json({ error: err.message }); } };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// (a broken-away copy: only its modules are offered, and copy says which areas it has and where it came from)
router.get('/auth/me', h((req, res) => res.json({ enabled: enabled(), account: publicAccount(req.account), modules: MODULES.filter((m) => inCopy(m.key)), areas: AREAS, rights: RIGHTS,
  copy: COPY_AREAS || require('./config').copy ? { areas: COPY_AREAS, modules: COPY_KEYS ? [...COPY_KEYS] : null, ...(require('./config').copy || {}) } : null })));

// a few wrong passwords in a row from one address wait a minute
const attempts = new Map();
router.post('/auth/login', h((req, res) => {
  const ip = req.ip; const now = Date.now();
  const a0 = attempts.get(ip) || { n: 0, at: now };
  if (now - a0.at > 60000) { a0.n = 0; a0.at = now; }
  if (a0.n >= 8) throw bad('Too many tries — wait a minute and try again', 429);
  const a = db.get('SELECT * FROM accounts WHERE username = ? AND active = 1', [String(req.body?.username || '').trim()]);
  if (!a || !checkPassword(req.body?.password || '', a.password_hash)) {
    a0.n++; attempts.set(ip, a0);
    log.warn(`Sign-in failed for "${String(req.body?.username || '').slice(0, 60)}" from ${ip}`);
    throw bad('Wrong username or password', 401);
  }
  attempts.delete(ip);
  startSession(res, a);
  log.info(`${a.username} (${a.person}) signed in from ${ip}`);
  res.json({ account: publicAccount(a) });
}));
// ⛔ the people a top-of-tree manager can stop: those reporting straight to them, each with whether they have an account
// and whether they're blocked (and by whom); plus anyone this manager blocked who no longer reports to them
router.get('/access-blocks', h((req, res) => {
  if (!enabled() || !req.account) throw bad('Needs accounts', 403);
  const links = orgLinks();
  if (!isTopManager(req.account, links)) throw bad('Only the manager at the top of a management tree can stop someone\'s access', 403);
  const me = bnorm(req.account.person);
  const blocks = db.all('SELECT person, by_account, by_person, created_at FROM acct_blocks');
  const names = links.filter((l) => bnorm(l.manager) === me && bnorm(l.person) !== me).map((l) => l.person);
  for (const b of blocks) if (b.by_account === req.account.id && !names.some((n) => bnorm(n) === bnorm(b.person))) names.push(b.person);
  const accts = db.all('SELECT person FROM accounts WHERE active = 1').map((x) => bnorm(x.person));
  res.json(names.sort((x, y) => x.localeCompare(y)).map((person) => {
    const b = blocks.find((x) => bnorm(x.person) === bnorm(person));
    return { person, account: accts.includes(bnorm(person)), reports: links.some((l) => bnorm(l.person) === bnorm(person) && bnorm(l.manager) === me),
      blocked: b ? { by: b.by_person, at: b.created_at, mine: b.by_account === req.account.id } : null };
  }));
}));
router.post('/access-blocks', h((req, res) => {
  if (!enabled() || !req.account) throw bad('Needs accounts', 403);
  const links = orgLinks();
  if (!isTopManager(req.account, links)) throw bad('Only the manager at the top of a management tree can stop someone\'s access', 403);
  const person = String(req.body?.person || '').trim();
  const link = links.find((l) => bnorm(l.person) === bnorm(person) && bnorm(l.manager) === bnorm(req.account.person));
  if (!person || !link || bnorm(person) === bnorm(req.account.person)) throw bad('Only someone reporting straight to you');
  if (db.get('SELECT 1 FROM acct_blocks WHERE person = ? COLLATE NOCASE', [link.person])) throw bad(`${link.person} is blocked already`, 409);
  db.run('INSERT INTO acct_blocks (person, by_account, by_person) VALUES (?, ?, ?)', [link.person, req.account.id, req.account.person]);
  log.info(`Access stopped: ${link.person}, by ${req.account.username} (${req.account.person})`);
  res.status(201).json({ person: link.person, blocked: true });
}));
router.delete('/access-blocks/:person', h((req, res) => {
  if (!enabled() || !req.account) throw bad('Needs accounts', 403);
  const b = db.get('SELECT * FROM acct_blocks WHERE person = ? COLLATE NOCASE', [String(req.params.person || '').trim()]);
  if (!b) throw bad('Not blocked', 404);
  if (b.by_account !== req.account.id) throw bad(`Only ${b.by_person}, who blocked it, can release it`, 403);
  db.run('DELETE FROM acct_blocks WHERE id = ?', [b.id]);
  log.info(`Access released: ${b.person}, by ${req.account.username} (${req.account.person})`);
  res.json({ person: b.person, blocked: false });
}));

router.post('/auth/logout', h((req, res) => {
  const t = cookieToken(req);
  if (t) db.run('DELETE FROM sessions WHERE token_hash = ?', [sha(t)]);
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
}));
// your own password: { current, next }
router.post('/auth/password', h((req, res) => {
  const a = req.account;
  if (!a) throw bad('Sign in first', 401);
  if (!checkPassword(req.body?.current || '', a.password_hash)) throw bad('Your current password isn\'t right');
  const p = passwordProblem(req.body?.next); if (p) throw bad(p);
  db.run('UPDATE accounts SET password_hash = ?, must_change = 0, updated_at = ? WHERE id = ?', [hashPassword(req.body.next), nowIso(), a.id]);
  // signed out everywhere else
  const t = cookieToken(req);
  db.run('DELETE FROM sessions WHERE account_id = ? AND token_hash <> ?', [a.id, t ? sha(t) : '']);
  log.info(`${a.username} changed their password`);
  res.json({ ok: true });
}));

// your own preferences, kept with your account so they follow you to any PC:
// { theme: auto | light | dark, nav_order: ['dashboard', 'tasks', …] | null (the standard order),
//   nav_hidden: ['capex', …] (pages taken off the top bar), ui: { trial, scope } (the new layout trial) }
router.patch('/auth/prefs', h((req, res) => {
  const a = req.account;
  if (!a) throw bad('Sign in first', 401);
  if ('theme' in (req.body || {})) {
    const t = ['auto', 'light', 'dark'].includes(req.body.theme) ? req.body.theme : null;
    db.run('UPDATE accounts SET theme = ? WHERE id = ?', [t, a.id]);
  }
  if ('nav_order' in (req.body || {})) {
    const o = req.body.nav_order;
    if (o !== null && (!Array.isArray(o) || o.length > 40 || o.some((k) => typeof k !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(k)))) throw bad('The top bar order is a list of page names');
    db.run('UPDATE accounts SET nav_order = ? WHERE id = ?', [o ? JSON.stringify([...new Set(o)]) : null, a.id]);
  }
  if ('nav_hidden' in (req.body || {})) {
    const o = req.body.nav_hidden || [];
    if (!Array.isArray(o) || o.length > 40 || o.some((k) => typeof k !== 'string' || !/^[a-z][a-z0-9_-]{0,30}$/.test(k))) throw bad('The hidden pages are a list of page names');
    db.run('UPDATE accounts SET nav_hidden = ? WHERE id = ?', [o.length ? JSON.stringify([...new Set(o)].filter((k) => k !== 'dashboard')) : null, a.id]);
  }
  if ('ui' in (req.body || {})) {
    const u = req.body.ui;
    if (u !== null && (typeof u !== 'object' || Array.isArray(u))) throw bad('The layout choices are { trial, scope }');
    const clean = cleanUi(u);
    db.run('UPDATE accounts SET ui = ? WHERE id = ?', [Object.keys(clean).length ? JSON.stringify(clean) : null, a.id]);
  }
  res.json(publicAccount(db.get('SELECT * FROM accounts WHERE id = ?', [a.id])));
}));

router.get('/accounts', h((req, res) => { needRight(req, 'accounts'); res.json(db.all('SELECT * FROM accounts ORDER BY person COLLATE NOCASE').map(publicAccount)); }));
// { username, person, role, password } — the very first account is made by whoever's there, as an
// admin, and that browser is signed in with it
router.post('/accounts', h((req, res) => {
  const first = !enabled();
  if (!first) needRight(req, 'accounts');
  const username = String(req.body?.username || '').trim();
  const person = String(req.body?.person || '').trim();
  if (!/^[A-Za-z0-9._@-]{2,40}$/.test(username)) throw bad('A username is 2–40 letters, numbers or . _ @ -');
  if (!person) throw bad('Pick the person this account is for');
  if (db.get('SELECT 1 FROM accounts WHERE username = ?', [username])) throw bad(`There's already an account called ${username}`);
  const p = passwordProblem(req.body?.password); if (p) throw bad(p);
  // admin rights are the host's to give
  const role = first ? 'admin' : req.body?.role === 'admin' && isOwner(req) ? 'admin' : 'user';
  const modules = role === 'admin' || !('modules' in (req.body || {})) ? null : cleanModules(req.body.modules);
  const rights = role === 'user' && isOwner(req) && 'rights' in (req.body || {}) ? cleanRights(req.body.rights) : null;
  db.run('INSERT INTO accounts (username, person, role, password_hash, must_change, modules, rights, owner) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [username, person, role, hashPassword(req.body.password), first ? 0 : 1, modules, rights, first ? 1 : 0]);
  const a = db.get('SELECT * FROM accounts WHERE username = ?', [username]);
  log.info(`Account ${username} (${person}, ${role}) made${req.account ? ` by ${req.account.username}` : ' — accounts are on'}`);
  if (first) startSession(res, a);
  res.status(201).json(publicAccount(a));
}));
// { person, role, active, password } — a new password must be changed at the next sign-in
router.patch('/accounts/:id', h((req, res) => {
  needRight(req, 'accounts');
  const a = db.get('SELECT * FROM accounts WHERE id = ?', [Number(req.params.id)]);
  if (!a) throw bad('No such account', 404);
  const self = req.account?.id === a.id;
  // the host's account is changed by the host only; admin rights are given by the host only
  if (a.owner && !self) throw bad('Only the host can change the host account', 403);
  if (('role' in req.body || 'rights' in req.body) && !isOwner(req)) throw bad('Only the host account can give or take admin rights', 403);
  if (a.owner && (('role' in req.body && req.body.role !== 'admin') || ('active' in req.body && !req.body.active))) throw bad('The host account stays an active admin');
  if (!a.owner && a.role === 'admin' && !isOwner(req) && ('password' in req.body || 'active' in req.body)) throw bad('Only the host can set an admin\'s password or turn them off', 403);
  const f = {};
  if ('person' in req.body) { f.person = String(req.body.person || '').trim(); if (!f.person) throw bad('Pick the person this account is for'); }
  if ('role' in req.body) f.role = req.body.role === 'admin' ? 'admin' : 'user';
  if ('active' in req.body) f.active = req.body.active ? 1 : 0;
  if ('modules' in req.body) f.modules = cleanModules(req.body.modules);
  if ('rights' in req.body) f.rights = cleanRights(req.body.rights);
  // 🎓 a training account (the host's call): works in the training copy only
  if ('training' in req.body) {
    if (!isOwner(req)) throw bad('Only the host account can make a training account', 403);
    if (a.owner) throw bad('The host account can\'t be a training account');
    f.training = req.body.training ? 1 : 0;
  }
  if ('password' in req.body) { const p = passwordProblem(req.body.password); if (p) throw bad(p); f.password_hash = hashPassword(req.body.password); f.must_change = 1; }
  const after = { ...a, ...f };
  if (after.training && after.role === 'admin') throw bad('A training account can\'t be an admin: give it the rights it should show instead');
  const admins = db.get("SELECT COUNT(*) AS n FROM accounts WHERE role = 'admin' AND active = 1 AND id <> ?", [a.id]).n;
  if ((after.role !== 'admin' || !after.active) && a.role === 'admin' && a.active && !admins) throw bad('There has to be at least one active admin');
  const keys = Object.keys(f);
  if (keys.length) db.run(`UPDATE accounts SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...keys.map((k) => f[k]), nowIso(), a.id]);
  if (f.password_hash || f.active === 0 || 'training' in f) db.run('DELETE FROM sessions WHERE account_id = ?', [a.id]); // signed out: in (or out of) training from the next sign-in
  log.info(`Account ${a.username} changed by ${req.account?.username || '?'}: ${keys.map((k) => (k === 'password_hash' ? 'new password' : k)).join(', ')}`);
  res.json(publicAccount(db.get('SELECT * FROM accounts WHERE id = ?', [a.id])));
}));
router.delete('/accounts/:id', h((req, res) => {
  needRight(req, 'accounts');
  const a = db.get('SELECT * FROM accounts WHERE id = ?', [Number(req.params.id)]);
  if (!a) throw bad('No such account', 404);
  if (a.owner) throw bad('The host account can\'t be removed');
  if (a.role === 'admin' && !isOwner(req)) throw bad('Only the host can remove an admin', 403);
  if (a.role === 'admin' && !db.get("SELECT 1 FROM accounts WHERE role = 'admin' AND active = 1 AND id <> ?", [a.id])) throw bad('There has to be at least one active admin');
  db.run('DELETE FROM accounts WHERE id = ?', [a.id]);
  log.info(`Account ${a.username} removed by ${req.account?.username || '?'}`);
  res.status(204).end();
}));

// ---- 🎓 training: a copy of live a training account works in, shown as a department sees it --------------
// The view (which modules) is switched by the training account itself; the copy is made again from live by it
// or by anyone with the Accounts right. These run on live (before db.asTraining), and write to it.
const trainingNeed = (req) => { if (!req.account?.training && !hasRight(req, 'accounts')) throw bad('That\'s for the training account', 403); };
router.get('/training', h((req, res) => {
  trainingNeed(req);
  if (req.account?.training) db.ensureTraining(); // the training account: its copy, made the first time
  res.json({ ...db.trainingInfo(), accounts: db.all('SELECT id, username, person FROM accounts WHERE training = 1 AND active = 1 ORDER BY username'),
    views: [{ key: '', label: 'Everything', modules: null }, ...MODULES.filter((m) => !m.always).map((m) => ({ key: m.key, label: `${m.icon} ${m.label}`, modules: [m.key] }))] });
}));
router.put('/training/view', h((req, res) => {
  if (!req.account?.training) throw bad('Only a training account switches its view', 403);
  const v = req.body?.modules === null || req.body?.modules === undefined ? null : cleanModules(req.body.modules);
  db.asLive(() => db.run('UPDATE accounts SET training_view = ? WHERE id = ?', [v, req.account.id]));
  res.json({ training_view: v, modules: modulesOf({ ...req.account, training_view: v }) });
}));
router.post('/training/reset', h((req, res) => {
  trainingNeed(req);
  db.asLive(() => db.resetTraining());
  log.info(`Training copy made again from live by ${req.account?.username || '?'}`);
  res.json(db.asLive(() => db.trainingInfo()));
}));

// ---- 🖥 the server, from any PC (the Server right) ------------------------------------------------
// its log (today's, the last lines), and a restart: under server-run.bat, stopping with code 75 makes
// it check for an update, install it if there is one, and start again
// with accounts on: the Server right; with them off: only on the server itself
const needServer = (req) => { if (enabled()) needRight(req, 'server'); else if (!isLocal(req)) throw bad('Only on the server itself — or turn accounts on and give someone the Server right', 403); };
router.get('/server/log', h((req, res) => {
  needServer(req);
  const config = require('./config'); const fs = require('fs'); const path = require('path');
  const files = fs.existsSync(config.logDir) ? fs.readdirSync(config.logDir).filter((f) => /^app-.*\.log$/.test(f)).sort() : [];
  const file = files[files.length - 1];
  const lines = file ? fs.readFileSync(path.join(config.logDir, file), 'utf8').split('\n').filter(Boolean) : [];
  res.json({ file: file || null, lines: lines.slice(-Math.min(2000, Math.max(50, Number(req.query.lines) || 400))), runner: process.env.CIM_SERVER === '1' });
}));
router.post('/server/restart', h((req, res) => {
  needServer(req);
  if (process.env.CIM_SERVER !== '1') throw bad('This SITHUB wasn\'t started as the server (by server-run.bat), so it can\'t restart itself. On the server PC: ⋯ › Stop server, then start it again with the SITHUB shortcut (or server-start.vbs)');
  log.info(`Restart asked for by ${req.account?.username || req.ip}`);
  res.json({ ok: true });
  setTimeout(() => process.exit(75), 300).unref();
}));

// ---- 📁 the data folder: where it is, and a change of it, done at the next start (src/datafolder.js) ------------------
function dataFolderInfo() {
  const config = require('./config'); const df = require('./datafolder');
  return { data_dir: config.dataDir, set_as: config.dataDirSet, db_file: config.dbFile, backup_dir: config.backup.dir, log_dir: config.logDir,
    app_dir: config.ROOT, set_apart: config.setApart, locked: config.dataDirLocked, pending: df.pending(config.ROOT), last: config.dataMove,
    size: df.sizeOf(config.dataDir), runner: process.env.CIM_SERVER === '1', sep: require('path').sep };
}
router.get('/server/data-folder', h((req, res) => { needServer(req); res.json(dataFolderInfo()); }));
// { folder, check: true } says what it would do; without check it's asked for, to be done at the next start
router.post('/server/data-folder', h((req, res) => {
  needServer(req);
  const config = require('./config'); const df = require('./datafolder');
  if (config.dataDirLocked) throw bad(config.dataDirLocked);
  const b = req.body || {};
  if (b.check) return res.json(df.check({ root: config.ROOT, current: config.dataDir, value: b.folder }));
  let p; try { p = df.request({ root: config.ROOT, current: config.dataDir, value: b.folder, by: req.account?.username || null }); } catch (err) { throw bad(err.message, err.status || 400); }
  log.info(`Data folder change asked for by ${req.account?.username || req.ip}: ${p.mode === 'copy' ? 'copy the data to' : 'use the data in'} ${p.to}, at the next start`);
  res.json(dataFolderInfo());
}));
router.delete('/server/data-folder', h((req, res) => {
  needServer(req);
  const config = require('./config');
  if (require('./datafolder').cancel(config.ROOT)) log.info(`Data folder change called off by ${req.account?.username || req.ip}`);
  res.json(dataFolderInfo());
}));

// ---- 🧳 Breakaway: chosen modules copied into a folder that runs on its own (src/breakaway.js) -----------------------
router.get('/server/breakaway', h((req, res) => {
  needServer(req);
  const ba = require('./breakaway');
  res.json({ offered: COPY_KEYS ? [] : ba.offered(MODULES), job: ba.status(), copy: !!COPY_KEYS, platform: process.platform, block: ba.BLOCK,
    copies: COPY_KEYS ? [] : require('./wayback').copies(), accounts: enabled() });
}));
// 🧳 who can sign in on a copy: the accounts with one of its modules (an account with no modules set has them all), and
// whoever makes it; other admins (who have every module) stay on the server. Accounts off: null (no sign-in at all).
function breakawayAccounts(keys, by) {
  if (!enabled()) return null;
  const want = keysOf(keys);
  return db.all('SELECT id, username, role, owner, modules, training FROM accounts').filter((a) => {
    if (by && String(a.username).toLowerCase() === String(by).toLowerCase()) return true;
    if (a.training || a.role === 'admin' || a.owner) return false;
    return a.modules === null || a.modules === undefined || [...keysOf(a.modules)].some((k) => want.has(k));
  }).map((a) => a.id);
}
router.post('/server/breakaway', h((req, res) => {
  needServer(req);
  if (COPY_KEYS) throw bad('This is a copy broken away already: break away from the server\'s SITHUB instead');
  const b = req.body || {};
  const by = req.account?.username || null;
  const keys = (Array.isArray(b.modules) ? b.modules : String(b.modules || '').split(',')).map((k) => String(k).trim()).filter(Boolean);
  try { res.json(require('./breakaway').start({ modules: keys, folder: b.folder, name: b.name, port: b.port, block: b.block, by, allModules: MODULES, accountIds: breakawayAccounts(keys, by) })); }
  catch (err) { throw bad(err.message, err.status || 400); }
}));
// 🧳 Maintenance's way back (src/wayback.js). On the server: a copy's changes file, previewed (nothing written) or imported.
router.post('/server/breakaway/import', express.raw({ type: () => true, limit: '60mb' }), h((req, res) => {
  needServer(req);
  if (COPY_KEYS) throw bad('This is a copy: bring its changes into the server\'s SITHUB');
  let file;
  try { file = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8').replace(/^\uFEFF/, '')) : req.body; } catch { throw bad('That file can\'t be read: pick the .json file the copy\'s Export changes made'); }
  const out = require('./wayback').importChanges(file, { apply: req.query.apply === '1', by: req.account?.person || req.account?.username || null });
  if (out.applied) log.info(out.what);
  res.json(out);
}));
// On a copy: where it stands (its numbers), and its changes as a file: downloaded, or saved into a folder (a shared drive)
const needCopyMaint = (req) => {
  if (!COPY_KEYS || !COPY_KEYS.has('maintenance')) throw bad('Only on a Maintenance copy broken away from the server', 404);
  if (!canUse(req, 'maint')) throw bad('Your account doesn\'t include Maintenance', 403);
};
router.get('/breakaway/copy', h((req, res) => { needCopyMaint(req); res.json(require('./wayback').copyStatus()); }));
router.get('/breakaway/export', h((req, res) => {
  needCopyMaint(req);
  const { file, name } = require('./wayback').exportChanges({ by: req.account?.person || null });
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.type('application/json').send(JSON.stringify(file));
}));
router.post('/breakaway/export', h((req, res) => {
  needCopyMaint(req);
  const fs = require('fs'); const path = require('path');
  const dir = String(req.body?.folder || '').trim();
  if (!dir || !path.isAbsolute(dir)) throw bad('Type the whole path of the folder, e.g. S:\\Maintenance or \\\\server\\share\\Maintenance');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw bad('That folder can\'t be found from this computer');
  const { file, name, summary } = require('./wayback').exportChanges({ by: req.account?.person || null });
  const to = path.join(dir, name);
  try { fs.writeFileSync(to, JSON.stringify(file)); } catch (err) { throw bad(`Couldn't save it there (${err.code || err.message})`); }
  try { db.run("INSERT INTO settings (key, value) VALUES ('breakaway_export_folder', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [dir]); } catch { /* not kept */ }
  log.info(`Maintenance changes exported to ${to}`);
  res.json({ file: to, ...summary });
}));

// 🔁 on timers (src/maintsync.js). On a copy: its changes saved into a folder every so often. On the server: a folder
// looked in every so often, each new or changed changes file brought in by itself. Run now does it at once.
router.get('/breakaway/auto', h((req, res) => { needCopyMaint(req); res.json(require('./maintsync').status('maint_auto_export')); }));
router.put('/breakaway/auto', h((req, res) => { needCopyMaint(req); try { res.json(require('./maintsync').setCfg('maint_auto_export', req.body || {})); } catch (err) { throw bad(err.message, err.status || 400); } }));
router.post('/breakaway/auto/run', h((req, res) => { needCopyMaint(req); const r = require('./maintsync').autoExport({ force: true }); res.json({ last: r, ...require('./maintsync').status('maint_auto_export') }); }));
router.get('/server/breakaway/auto', h((req, res) => { needServer(req); res.json(require('./maintsync').status('maint_auto_import')); }));
router.put('/server/breakaway/auto', h((req, res) => {
  needServer(req); if (COPY_KEYS) throw bad('This is a copy: its changes are brought in on the server');
  try { res.json(require('./maintsync').setCfg('maint_auto_import', req.body || {})); } catch (err) { throw bad(err.message, err.status || 400); }
}));
router.post('/server/breakaway/auto/run', h((req, res) => { needServer(req); if (COPY_KEYS) throw bad('This is a copy'); const r = require('./maintsync').autoImport({ force: true }); res.json({ last: r, ...require('./maintsync').status('maint_auto_import') }); }));
// 🔁 by hand, between any two SITHUBs (the server and a test install): every ticket, part and stock change as a file;
// brought in on the other with a preview first (?apply=1 does it)
router.get('/server/maint-sync/export', h((req, res) => {
  needServer(req); if (!canUse(req, 'maint')) throw bad('Your account doesn\'t include Maintenance', 403);
  const { file, name } = require('./maintsync').exportSync(req.account?.person || req.account?.username || null);
  res.set('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.type('application/json').send(JSON.stringify(file));
}));
router.post('/server/maint-sync/import', express.raw({ type: () => true, limit: '80mb' }), h((req, res) => {
  needServer(req); if (!canUse(req, 'maint')) throw bad('Your account doesn\'t include Maintenance', 403);
  let file; try { file = JSON.parse(req.body.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw bad('That file can\'t be read: pick the .json file Sync with another SITHUB made'); }
  try { res.json(require('./maintsync').importSync(file, { apply: req.query.apply === '1', by: req.account?.person || req.account?.username || null })); } catch (err) { throw bad(err.message, err.status || 400); }
}));

// the people (names) of the active accounts with a right: admins and the host have them all; none with accounts off
const peopleWithRight = (right) => {
  if (!enabled()) return [];
  const seen = new Map();
  for (const a of db.all('SELECT * FROM accounts WHERE active = 1')) if (rightsOf(a).includes(right) && a.person?.trim()) seen.set(a.person.trim().toLowerCase(), a.person.trim());
  return [...seen.values()];
};
// (the server PC's password reminders were taken out: what they left behind, cleared once SITHUB is up)
setTimeout(() => { try { db.run("DELETE FROM messages WHERE topic = 'server-password'"); db.run("DELETE FROM settings WHERE key LIKE 'server_pw_%'"); } catch { /* not there */ } }, 60 * 1000).unref();

module.exports = { gate, router, moduleGate, copyHas, COPY_KEYS, setupGate, hasRight, rightsOf, peopleWithRight, RIGHTS, canUse, modulesOf, MODULES, hashPassword, checkPassword, enabled, accountOf, publicAccount };
