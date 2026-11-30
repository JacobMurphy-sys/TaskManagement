#!/usr/bin/env node
'use strict';
// 📦 SITHUB as a ready-to-run bundle, for a server with no internet, no Node.js and no Git installed.
//
//   GitHub server branch → a build PC (this "build": a bundle) → the office server; later versions: the branch's
//   files pushed to Gitea → the server (a Git copy: "gitupdate"; else "check" / "fetch" through Gitea's API)
//
// build   (on the sync machine, which has internet, Git and Node.js — Windows, the server's kind of machine):
//         node scripts/bundle.js build --mirror <bare mirror> --work <this checkout> --out <folder>
//              [--gitea <https://gitea.office/OWNER/REPO>] [--token-file <file>] [--copy-to <folder>] [--keep 5]
//         [--branch server]  The checkout (a clone of the server branch) gets its dependencies (npm ci, the production ones,
//         built for this machine), the commits per day for the timeline, runtime\node.exe (this Node.js)
//         and BUILD.json; then it's zipped as SITHUB-<commit>.zip in --out, published as a release on
//         Gitea (when --gitea is given) and/or copied, with latest.json, to a folder (--copy-to).
// check   (on the server, run with the bundled node.exe): exit 10 when a newer bundle is published, else 0.
//         It also brings a portable Git (MinGit, runtime\git): downloaded from Git for Windows' releases, or
//         --git-zip <a MinGit zip> when that's blocked; --no-git leaves it out.
// git-setup (on the server, once): makes the app folder a Git copy of UPDATE_FROM's branch (UPDATE_BRANCH), with
//         that Git — its files stay as they are; from then on updates are git fetch + reset to that branch
//         (node_modules, runtime, .env, data and logs kept; refused when package-lock.json changes).
// gitupdate: that update (server-run.bat and update-server.bat run it when the folder is a Git copy).
// status  (on the server): what's installed, where it looks, the newest published — or why it can't tell.
//         Exit 10: a newer one is there, 0: up to date, 1: couldn't tell (update-server.bat uses it).
// fetch   --to <folder>: downloads the newest bundle and unpacks it there, ready to be copied over the app
//         (server-run.bat does that while the app is stopped).
// Where the server looks: UPDATE_FROM in .env — the Gitea repository's address (its releases) or a folder
// (a share with latest.json); UPDATE_TOKEN — a Gitea access token, when the repository isn't public.
// UPDATE_BRANCH (e.g. main) as well: no bundles — the server takes that branch's newest files straight from the
// Gitea repository (pushed there as they are, no build) and keeps its own node_modules and runtime\node.exe; when
// the packages changed (package-lock.json), that one isn't installed: it needs a full bundle.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2); const cmd = args[0];
const opt = (k, d = null) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
const log = (...a) => console.log(...a);
const fail = (msg) => { console.error(msg); process.exit(1); };
const short = (c) => String(c || '').slice(0, 7);

// .env of this app (UPDATE_FROM, UPDATE_TOKEN), without loading the app's config
function env() {
  const out = { ...process.env }; const f = path.join(ROOT, '.env');
  if (fs.existsSync(f)) for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && (out[m[1]] === undefined || /^(UPDATE_|AUTO_UPDATE$)/.test(m[1]))) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1'); } // (the update settings: as the file says now — the app loaded it when it started, and it may have changed since)
  return out;
}
// a Gitea repository address → its API base (https://gitea.office/IT/SITHUB(.git) → …/api/v1/repos/IT/SITHUB)
function giteaApi(url) {
  const u = new URL(String(url).replace(/\.git$/, '').replace(/\/+$/, ''));
  const [owner, repo] = u.pathname.split('/').filter(Boolean).slice(-2); if (!owner || !repo) throw new Error(`not a repository address: ${url}`);
  const base = u.pathname.split('/').filter(Boolean).slice(0, -2).join('/');
  return `${u.origin}${base ? `/${base}` : ''}/api/v1/repos/${owner}/${repo}`;
}
const isUrl = (s) => /^https?:\/\//i.test(String(s || ''));
const headers = (token) => (token ? { Authorization: `token ${token}` } : {});

// ---- the zip (the app's own reader and writer: src/xlsx.js) -------------------------------------------------
const { zip, readZip } = require(path.join(ROOT, 'src', 'xlsx.js'));
function walk(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name); const rel = path.relative(base, p).split(path.sep).join('/');
    if (e.isDirectory()) { if (rel === '.git') continue; walk(p, base, out); } else if (e.isFile()) out[rel] = fs.readFileSync(p);
  }
  return out;
}
function unpack(buf, to, strip = 0) {
  const files = readZip(buf); let n = 0;
  for (const [name0, data] of Object.entries(files)) {
    if (name0.endsWith('/')) continue;
    const name = name0.split('/').slice(strip).join('/'); if (!name) continue; // (strip: a Gitea archive's top folder)
    const dest = path.resolve(to, ...name.split('/'));
    if (!dest.startsWith(path.resolve(to) + path.sep)) throw new Error(`a file outside the folder: ${name}`); // never outside it
    fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, data); n++;
  }
  return n;
}

// ---- build (sync machine) ----------------------------------------------------------------------------------
async function build() {
  const mirror = opt('mirror'); const work = path.resolve(opt('work', ROOT)); const out = path.resolve(opt('out', path.join(work, '..', 'bundles')));
  if (!mirror) fail('--mirror <the bare mirror of the repository> is needed');
  const anyPlatform = args.includes('--any-platform'); // (for trying it out elsewhere than Windows)
  if (process.platform !== 'win32' && !anyPlatform) fail('Build the bundle on Windows (the server\'s kind of machine): its dependencies and node.exe are Windows\'.');
  const [maj, min] = process.versions.node.split('.').map(Number); if (maj < 22 || (maj === 22 && min < 13)) fail(`Node.js ${process.version} is too old: SITHUB needs 22.13 or later`);
  const git = (...a) => execFileSync('git', ['--git-dir', mirror, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
  const branch = opt('branch', 'server'); // the office server's branch: live (main) + what the server needs
  const commit = git('rev-parse', branch); const date = git('log', '-1', '--format=%cI', branch); const subject = git('log', '-1', '--format=%s', branch);
  log(`Bundling ${branch} ${short(commit)} (${date.slice(0, 10)}) — ${subject}`);
  // the dependencies, as the lock file has them, for this machine (production only)
  log('Installing the dependencies (npm ci)…');
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: work, stdio: 'inherit', shell: process.platform === 'win32' });
  // the timeline's commits per day (the server has no git history)
  const counts = {}; for (const d of git('log', branch, '--format=%ad', '--date=short').split('\n').filter(Boolean)) counts[d] = (counts[d] || 0) + 1;
  const dataJs = path.join(work, 'docs', 'data.js');
  if (fs.existsSync(dataJs)) fs.writeFileSync(dataJs, fs.readFileSync(dataJs, 'utf8').replace(/\/\*activity\*\/[\s\S]*?\/\*end\*\//, `/*activity*/${JSON.stringify(Object.fromEntries(Object.keys(counts).sort().map((d) => [d, counts[d]])))}/*end*/`));
  // Node.js itself
  fs.mkdirSync(path.join(work, 'runtime'), { recursive: true });
  fs.copyFileSync(process.execPath, path.join(work, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'));
  await addGit(work, anyPlatform);
  const info = { branch, commit, short: short(commit), date, subject, built: new Date().toISOString(), node: process.version, platform: process.platform, arch: process.arch };
  fs.writeFileSync(path.join(work, 'BUILD.json'), JSON.stringify(info, null, 2));
  // zipped
  log('Packing…'); const files = walk(work); const buf = zip(files);
  fs.mkdirSync(out, { recursive: true }); const name = `SITHUB-${short(commit)}.zip`; fs.writeFileSync(path.join(out, name), buf);
  log(`${name}: ${Object.keys(files).length} files, ${(buf.length / 1048576).toFixed(1)} MB`);
  const keep = Math.max(1, Number(opt('keep', 5)) || 5);
  for (const [f] of fs.readdirSync(out).filter((f) => /^SITHUB-[0-9a-f]{7}\.zip$/.test(f) && f !== name).map((f) => [f, fs.statSync(path.join(out, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(keep - 1)) fs.unlinkSync(path.join(out, f)); // the newest few kept
  // in a folder (a share the server can read): the zip and latest.json; the oldest beyond --keep removed
  const copyTo = opt('copy-to');
  if (copyTo) {
    fs.mkdirSync(copyTo, { recursive: true }); fs.copyFileSync(path.join(out, name), path.join(copyTo, name));
    fs.writeFileSync(path.join(copyTo, 'latest.json'), JSON.stringify({ ...info, file: name }, null, 2));
    const old = fs.readdirSync(copyTo).filter((f) => /^SITHUB-[0-9a-f]{7}\.zip$/.test(f)).map((f) => [f, fs.statSync(path.join(copyTo, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).slice(keep);
    for (const [f] of old) fs.unlinkSync(path.join(copyTo, f));
    log(`Copied to ${copyTo}`);
  }
  // on Gitea: a release (tag bundle-<commit>) with the zip attached; the oldest bundle releases beyond --keep removed
  const gitea = opt('gitea');
  if (gitea) {
    const tokenFile = opt('token-file'); const token = (tokenFile && fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : process.env.GITEA_TOKEN || '').trim();
    if (!token) fail('A Gitea token is needed to publish: --token-file <file> (or GITEA_TOKEN)');
    const api = giteaApi(gitea); const h = headers(token); const tag = `bundle-${short(commit)}`;
    const ok = async (r, what) => { if (!r.ok) throw new Error(`${what}: ${r.status} ${await r.text().catch(() => '')}`.slice(0, 400)); return r; };
    let rel = await fetch(`${api}/releases/tags/${tag}`, { headers: h });
    if (rel.status === 404) {
      rel = await ok(await fetch(`${api}/releases`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag_name: tag, target_commitish: commit, name: `SITHUB ${short(commit)} — ${date.slice(0, 10)}`, body: `${subject}\n\nBuilt ${info.built} with Node.js ${info.node} (${info.platform}-${info.arch}) for an office server with no internet: unzip, or let server-run.bat update to it.` }) }), 'making the release');
    } else await ok(rel, 'reading the release');
    const R = await rel.json();
    if (!(R.assets || []).some((a) => a.name === name)) {
      const form = new FormData(); form.append('attachment', new Blob([buf], { type: 'application/zip' }), name);
      await ok(await fetch(`${api}/releases/${R.id}/assets?name=${encodeURIComponent(name)}`, { method: 'POST', headers: h, body: form }), 'attaching the bundle (is it bigger than Gitea allows? [attachment] MAX_SIZE)');
    }
    log(`Published on Gitea: ${tag}`);
    const all = await (await ok(await fetch(`${api}/releases?limit=50`, { headers: h }), 'listing the releases')).json();
    for (const r of all.filter((x) => /^bundle-/.test(x.tag_name)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(keep)) {
      await fetch(`${api}/releases/${r.id}`, { method: 'DELETE', headers: h }); await fetch(`${api}/tags/${encodeURIComponent(r.tag_name)}`, { method: 'DELETE', headers: h });
      log(`Removed the old ${r.tag_name}`);
    }
  }
}

// ---- the newest bundle published (server) --------------------------------------------------------------------
async function newest() {
  const E = env(); const from = E.UPDATE_FROM; if (!from) return null;
  if (gitMode(E)) { // a Git copy: the branch's newest commit, fetched
    const c = gitFetch(E); const subject = git(E, 'log', '-1', '--format=%s', c);
    return { kind: 'git', branch: branchOf(E), commit: c, subject, name: `branch ${branchOf(E)} (Git): ${subject.slice(0, 70)}`, get: null };
  }
  if (!isUrl(from)) {
    const f = path.join(from, 'latest.json'); if (!fs.existsSync(f)) return null;
    const L = JSON.parse(fs.readFileSync(f, 'utf8')); return { commit: L.commit, name: L.file, get: async () => fs.readFileSync(path.join(from, L.file)) };
  }
  const api = giteaApi(from); const h = headers(E.UPDATE_TOKEN);
  // a branch's newest files, as pushed (no bundle): its head commit, and the repository's archive of it
  const br = String(E.UPDATE_BRANCH || '').trim();
  if (br) {
    const r = await fetch(`${api}/branches/${encodeURIComponent(br)}`, { headers: h, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`Gitea said ${r.status}${r.status === 404 ? ` (no branch ${br}?)` : ''}`);
    const c = (await r.json()).commit || {}; if (!c.id) throw new Error(`branch ${br}: no commit`);
    const subject = String(c.message || '').split('\n')[0].trim();
    return { kind: 'source', branch: br, commit: c.id, date: c.timestamp || null, subject, name: `branch ${br}: ${subject.slice(0, 70)}`,
      get: async () => { const d = await fetch(`${api}/archive/${encodeURIComponent(br)}.zip`, { headers: h, signal: AbortSignal.timeout(600000) }); if (!d.ok) throw new Error(`download: ${d.status}`); return Buffer.from(await d.arrayBuffer()); } };
  }
  const r = await fetch(`${api}/releases?limit=20`, { headers: h, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`Gitea said ${r.status}`);
  const rel = (await r.json()).filter((x) => /^bundle-[0-9a-f]{7}$/.test(x.tag_name) && !x.draft && (x.assets || []).some((a) => /\.zip$/.test(a.name)))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  if (!rel) return null;
  const asset = rel.assets.find((a) => /\.zip$/.test(a.name));
  return { commit: rel.tag_name.slice(7), name: asset.name, get: async () => { const d = await fetch(asset.browser_download_url, { headers: h, signal: AbortSignal.timeout(600000) }); if (!d.ok) throw new Error(`download: ${d.status}`); return Buffer.from(await d.arrayBuffer()); } };
}
const installed = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'BUILD.json'), 'utf8')); } catch { return null; } };

// ---- 🌿 portable Git (MinGit) ---------------------------------------------------------------------------------
// a known MinGit, when Git for Windows' list of releases can't be read (the newest is taken when it can)
const MINGIT_PIN = 'https://github.com/git-for-windows/git/releases/download/v2.47.1.windows.1/MinGit-2.47.1-64-bit.zip';
async function addGit(work, anyPlatform) {
  if (args.includes('--no-git')) return log('Portable Git: left out (--no-git)');
  const local = opt('git-zip');
  if (process.platform !== 'win32' && !local) return log('Portable Git: left out (not on Windows; --git-zip <a MinGit zip> to add one)');
  const dest = path.join(work, 'runtime', 'git'); let buf;
  if (local) { buf = fs.readFileSync(local); log(`Portable Git: from ${local}`); }
  else {
    let url = MINGIT_PIN;
    try { const r = await fetch('https://api.github.com/repos/git-for-windows/git/releases/latest', { headers: { 'User-Agent': 'sithub-bundle' }, signal: AbortSignal.timeout(20000) });
      const a = r.ok ? ((await r.json()).assets || []).find((x) => /^MinGit-[\d.]+-64-bit\.zip$/.test(x.name)) : null; if (a) url = a.browser_download_url; } catch { /* the known one */ }
    log(`Portable Git: downloading ${url.split('/').pop()}…`);
    let d; try { d = await fetch(url, { signal: AbortSignal.timeout(600000) }); } catch (err) { d = { ok: false, status: err.message }; }
    if (!d.ok) fail(`Portable Git: the download failed (${d.status}). Download a MinGit-…-64-bit.zip from https://github.com/git-for-windows/git/releases yourself and build with --git-zip <that file>, or --no-git to leave it out`);
    buf = Buffer.from(await d.arrayBuffer());
  }
  fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true });
  // Windows' own tar unpacks zips (Windows 10 and later); else SITHUB's own reader
  const tmp = path.join(path.dirname(work), `mingit-${process.pid}.zip`); fs.writeFileSync(tmp, buf);
  try { execFileSync('tar', ['-xf', tmp, '-C', dest], { stdio: 'ignore' }); if (!fs.readdirSync(dest).length) throw new Error('empty'); } catch { fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true }); unpack(buf, dest); }
  fs.rmSync(tmp, { force: true });
  if (!fs.existsSync(path.join(dest, 'cmd', 'git.exe'))) fail('Portable Git: no cmd\\git.exe in that zip — is it a MinGit-…-64-bit.zip?');
  log('Portable Git: runtime\\git');
}
// the Git to use: the bundle's own, else one installed
function gitExe() {
  const own = path.join(ROOT, 'runtime', 'git', 'cmd', process.platform === 'win32' ? 'git.exe' : 'git'); if (fs.existsSync(own)) return own;
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return 'git'; } catch { return null; }
}
// a Git copy of Gitea: the app folder has .git, there's a Git, and UPDATE_FROM says where
const gitMode = (E = env()) => fs.existsSync(path.join(ROOT, '.git')) && !!E.UPDATE_FROM && !!gitExe();
const branchOf = (E) => String(E.UPDATE_BRANCH || 'main').trim();
const remoteOf = (E) => { const u = String(E.UPDATE_FROM || '').trim().replace(/\/+$/, ''); return /\.git$/.test(u) ? u : `${u}.git`; };
// every call: no prompts, no stored credentials, Windows' certificates, and the token (UPDATE_TOKEN) sent as Gitea
// takes it (the token as the user, x-oauth-basic as the password) — read from .env each time, never stored in .git
function git(E, ...a) {
  const c = ['-C', ROOT, '-c', 'credential.helper=', '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];
  if (process.platform === 'win32') c.push('-c', 'http.sslBackend=schannel');
  if (E.UPDATE_TOKEN) c.push('-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`${E.UPDATE_TOKEN}:x-oauth-basic`).toString('base64')}`);
  return execFileSync(gitExe(), [...c, ...a], { encoding: 'utf8', timeout: 300000, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
}
const gitErr = (err) => String(err.stderr || err.message || err).trim().split('\n').filter(Boolean).slice(-2).join(' · ');
// the branch's newest commit on Gitea (fetched into refs/remotes/origin/<branch>)
function gitFetch(E) { const br = branchOf(E); git(E, 'fetch', '--quiet', '--no-tags', remoteOf(E), `+refs/heads/${br}:refs/remotes/origin/${br}`); return git(E, 'rev-parse', `refs/remotes/origin/${br}`); }
// what's installed: the Git copy's HEAD, else BUILD.json's
function installedCommit(E) { if (gitMode(E)) { try { return git(E, 'rev-parse', 'HEAD'); } catch { return null; } } return installed()?.commit || null; }

function gitSetup() {
  const E = env(); if (!gitExe()) fail('No Git here: runtime\\git\\cmd\\git.exe (a bundle built with its portable Git) or Git installed');
  if (!E.UPDATE_FROM || !/^(https?|file):\/\//i.test(E.UPDATE_FROM)) fail('UPDATE_FROM in .env: the Gitea repository\'s address, e.g. https://server/gitea/owner/repo');
  const br = branchOf(E);
  try {
    if (!fs.existsSync(path.join(ROOT, '.git'))) git(E, 'init', '-q');
    try { git(E, 'remote', 'remove', 'origin'); } catch { /* none yet */ }
    git(E, 'remote', 'add', 'origin', remoteOf(E));
    const target = gitFetch(E);
    // the branch at Gitea's commit, the files left as they are (the next update brings them in line)
    git(E, 'symbolic-ref', 'HEAD', `refs/heads/${br}`); git(E, 'reset', '--mixed', '-q', target);
    const st = git(E, 'status', '--porcelain').split('\n').filter(Boolean);
    log(`Linked: ${ROOT} is now a Git copy of ${remoteOf(E)}, branch ${br}, at ${short(target)} — ${git(E, 'log', '-1', '--format=%s', target)}`);
    log(st.length ? `${st.length} files here differ from it or aren't in it (logs, data, .env and the like are left alone); the next update makes the app's files match Gitea's.` : 'The files here match it.');
  } catch (err) { fail(`Couldn't link it to Gitea: ${gitErr(err)}`); }
}
function gitUpdate() {
  const E = env(); if (!gitMode(E)) fail('Not a Git copy (no .git here, no Git, or no UPDATE_FROM) — run git-setup first');
  let target; try { target = gitFetch(E); } catch (err) { fail(`Couldn't fetch ${branchOf(E)} from Gitea: ${gitErr(err)}`); }
  const head = git(E, 'rev-parse', 'HEAD');
  if (target === head) return log(`Up to date: ${short(head)}`);
  // the packages: this server can't fetch them, so a version that changes them needs a full bundle
  let pkgs = false; try { git(E, 'diff', '--quiet', head, target, '--', 'package-lock.json'); } catch { pkgs = true; }
  if (pkgs) fail(`${short(target)} changes the packages (package-lock.json), and this server can't fetch them: install a full bundle for it — kept ${short(head)}`);
  try { git(E, 'reset', '--hard', '-q', target); } catch (err) { fail(`Couldn't switch to ${short(target)}: ${gitErr(err)}`); }
  log(`Updated (git): ${short(head)} → ${short(target)} — ${git(E, 'log', '-1', '--format=%s', target)}`);
}

async function check() {
  if (/^\s*(0|false|no|off)\s*$/i.test(env().AUTO_UPDATE || '')) process.exit(0);
  try { const E = env(); const n = await newest(); const mine = installedCommit(E); process.exit(n && mine && short(n.commit) !== short(mine) ? 10 : 0); } catch { process.exit(0); } // offline: never in the way
}

async function status() {
  const E = env(); const me = installed(); const gm = gitMode(E); const mine = installedCommit(E);
  log(`      Installed:   ${gm ? `${short(mine)} (a Git copy${E.UPDATE_FROM ? ` of ${remoteOf(E)}` : ''})` : me ? `${me.short} of ${String(me.date).slice(0, 10)}${me.branch ? ` (${me.branch})` : ''}` : 'unknown (no BUILD.json)'}`);
  if (!gm && fs.existsSync(path.join(ROOT, '.git'))) log('      (a .git folder is here but no Git to use it: runtime\\git is missing — updating without Git)');
  else if (!gm && gitExe() && E.UPDATE_FROM) log('      (Git is here: runtime\\node.exe scripts\\bundle.js git-setup makes this folder a Git copy of Gitea)');
  log(`      Looking in:  ${E.UPDATE_FROM || '— UPDATE_FROM isn\'t set in .env'}${E.UPDATE_BRANCH ? `, branch ${String(E.UPDATE_BRANCH).trim()} (its files as pushed, no bundle)` : ''}${E.UPDATE_FROM && isUrl(E.UPDATE_FROM) ? (E.UPDATE_TOKEN ? ' (with UPDATE_TOKEN)' : ' (no UPDATE_TOKEN: only a public repository can be read)') : ''}`);
  if (!E.UPDATE_FROM) process.exit(1);
  try {
    const n = await newest(); if (!n) { log('      Newest:      none published there yet (a release tagged bundle-<code>, with its SITHUB-<code>.zip attached)'); process.exit(1); }
    log(`      Newest:      ${short(n.commit)} (${n.name})`);
    const newer = !mine || short(n.commit) !== short(mine); log(newer ? '      → a newer version is there' : '      → up to date'); process.exit(newer ? 10 : 0);
  } catch (err) {
    const why = err.stderr ? gitErr(err) : `${err.cause?.code || ''} ${err.cause?.message || err.message}`.trim();
    log(`      Couldn't read it: ${why}`);
    if (/CERT|certificate|self.signed|issuer/i.test(why)) log('      (Gitea\'s HTTPS certificate isn\'t trusted: Node.js 22.15 or later is needed to use the certificates Windows trusts —\n       or put the company\'s CA certificate, as a .pem file, in NODE_EXTRA_CA_CERTS for the task)');
    else if (/401|403/.test(why)) log(E.UPDATE_TOKEN ? '      (Gitea refused the token: check UPDATE_TOKEN — a token of an account that can read the repository)' : '      (Gitea wants a token: put UPDATE_TOKEN=<a token with repository: read> in .env)');
    else if (/404/.test(why)) log(`      (Gitea says not found: check UPDATE_FROM — the repository's address, e.g. https://server/gitea/owner/repo${E.UPDATE_BRANCH ? ' — and UPDATE_BRANCH, a branch it has' : ''})`);
    process.exit(1);
  }
}

async function fetchTo() {
  const to = path.resolve(opt('to', path.join(ROOT, '..', 'SITHUB-update')));
  const n = await newest(); if (!n) fail('No bundle published (UPDATE_FROM in .env: the Gitea repository, or the folder with latest.json)');
  log(`Downloading ${n.name}…`); const buf = await n.get();
  fs.rmSync(to, { recursive: true, force: true }); fs.mkdirSync(to, { recursive: true });
  if (n.kind === 'source') return fromSource(n, buf, to);
  const count = unpack(buf, to);
  const B = JSON.parse(fs.readFileSync(path.join(to, 'BUILD.json'), 'utf8'));
  if (!fs.existsSync(path.join(to, 'src', 'server.js')) || !fs.existsSync(path.join(to, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'))) fail('The bundle is incomplete — not installed');
  log(`Unpacked ${count} files of ${B.short} (${String(B.date).slice(0, 10)}) to ${to}`);
}

// a branch's files as pushed: unpacked next to the app; the packages must be the ones installed here (the server has
// no internet to fetch others), so it's refused when package-lock.json changed; BUILD.json says what it is now
function fromSource(n, buf, to) {
  const count = unpack(buf, to, 1);
  if (!fs.existsSync(path.join(to, 'src', 'server.js'))) { fs.rmSync(to, { recursive: true, force: true }); fail(`branch ${n.branch} doesn't hold SITHUB (no src\\server.js at its top) — not installed`); }
  const pk = (dir) => { try { const { '': _root, ...rest } = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).packages || {}; return JSON.stringify(rest); } catch { return null; } };
  if (pk(to) !== pk(ROOT)) { fs.rmSync(to, { recursive: true, force: true }); fail('This version changes the packages (package-lock.json), and this server can\'t fetch them: install a full bundle for it (scripts\\bundle.js build on the build PC) — kept the current version'); }
  // the timeline's commits per day: kept from the version installed (no git history here)
  try { const cur = fs.readFileSync(path.join(ROOT, 'docs', 'data.js'), 'utf8').match(/\/\*activity\*\/[\s\S]*?\/\*end\*\//); const f = path.join(to, 'docs', 'data.js'); if (cur && fs.existsSync(f)) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\/\*activity\*\/[\s\S]*?\/\*end\*\//, () => cur[0])); } catch { /* none */ }
  const me = installed() || {};
  fs.writeFileSync(path.join(to, 'BUILD.json'), JSON.stringify({ ...me, kind: 'source', branch: n.branch, commit: n.commit, short: short(n.commit), date: n.date, subject: n.subject, built: new Date().toISOString() }, null, 2));
  log(`Unpacked ${count} files of branch ${n.branch} ${short(n.commit)} to ${to} (this server's node_modules and Node.js are kept)`);
}

(async () => {
  try {
    if (cmd === 'build') await build();
    else if (cmd === 'check') await check();
    else if (cmd === 'fetch') await fetchTo();
    else if (cmd === 'status') await status();
    else if (cmd === 'git-setup') gitSetup();
    else if (cmd === 'gitupdate') gitUpdate();
    else fail('node scripts/bundle.js build | check | status | fetch | git-setup | gitupdate — see the top of the file');
  } catch (err) { fail(err.message); }
})();
