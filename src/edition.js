'use strict';
// 🎨 Which SITHUB this is, so it can be told apart at a glance: its name, colours and icon.
//   server   the shared server (reachable from other computers): SITHUB, purple with periwinkle, as it always was
//   offline  a computer's own copy from main (live): SITHUB Offline, the colours the other way round (blue first),
//            part of the server's fallback: if the server goes down, a local copy picks up where it left off
//   dev      a copy on dev (or any other work branch): SITHUB with a Dev tag, deep magenta
// SITHUB_EDITION=server|offline|dev in .env says it outright; otherwise it's worked out: shared → server, else the
// branch the copy is on (main → offline, server → server, anything else → dev; not a git copy → offline).
const fs = require('fs');
const path = require('path');
const config = require('./config');

const EDITIONS = {
  server: { name: 'SITHUB', tag: null, colors: ['#7382e6', '#430099'] },
  offline: { name: 'SITHUB Offline', tag: null, colors: ['#8a5ad6', '#2c3e9e'] },
  dev: { name: 'SITHUB', tag: 'Dev', colors: ['#e0559f', '#a0025c'] },
};

// the branch a git copy is on (a worktree's .git is a file pointing at its own folder), or null
function branch(root = config.ROOT) {
  try {
    let dir = path.join(root, '.git');
    if (fs.statSync(dir).isFile()) dir = path.resolve(root, fs.readFileSync(dir, 'utf8').match(/gitdir:\s*(.+)/)[1].trim());
    const head = fs.readFileSync(path.join(dir, 'HEAD'), 'utf8').trim();
    return head.match(/^ref:\s*refs\/heads\/(.+)$/)?.[1] || null;
  } catch { return null; }
}

function detect({ env = process.env, shared = config.shared, onBranch = branch } = {}) {
  const want = String(env.SITHUB_EDITION || '').trim().toLowerCase();
  if (EDITIONS[want]) return want;
  if (shared) return 'server';
  const b = onBranch();
  if (!b || b === 'main' || b === 'master') return 'offline';
  if (b === 'server') return 'server';
  return 'dev';
}

let current = null;
function edition() {
  // 🧳 a broken-away copy names itself (SITHUB_NAME, SITHUB_TAG in its .env: e.g. SITHUB Maintenance, Portable)
  if (!current) {
    const id = detect(); const n = String(process.env.SITHUB_NAME || '').trim(); const t = String(process.env.SITHUB_TAG || '').trim();
    current = { id, ...EDITIONS[id], ...(n ? { name: n.slice(0, 60) } : {}), ...(t ? { tag: t.slice(0, 20) } : {}) };
  }
  return current;
}

module.exports = { edition, detect, branch, EDITIONS };
