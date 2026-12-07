'use strict';
// No new emoji except on the top bar (CLAUDE.md). Counts the emoji in what people see — the app's pages, styles and
// server code (messages, exports, logs) and the timeline's text — leaving out code comments, and compares each file
// with scripts/emoji-baseline.json (what was there when the rule came in). More than its baseline, or any in a new
// file, fails. Fewer is fine: the baseline is lowered with --update.
//   node scripts/emoji-check.js            check (part of npm test)
//   node scripts/emoji-check.js --update   write the current counts as the baseline (only after removing emoji, or
//                                          for a new top-bar icon: the one place emoji are allowed)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'emoji-baseline.json');
const DIRS = [['public', /\.(js|html|css)$/], ['src', /\.js$/]];
const EXTRA = ['docs/data.js', 'docs/index.html'];
const SKIP = /(^|\/)vendor\//;
const EMOJI = /\p{Extended_Pictographic}/gu;

function files() {
  const out = [];
  const walk = (dir, re) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`; if (SKIP.test(rel)) continue;
    if (e.isDirectory()) walk(rel, re); else if (re.test(e.name)) out.push(rel);
  } };
  for (const [d, re] of DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(d, re);
  return [...out, ...EXTRA.filter((f) => fs.existsSync(path.join(ROOT, f)))].sort();
}
// the text without comments: whole-line comments (// * /* <!-- --) and a trailing " // …"
function visible(text) {
  return text.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*|<!--|--\s)/.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, '').replace(/\/\*.*?\*\//g, '')).join('\n');
}
const count = (f) => (visible(fs.readFileSync(path.join(ROOT, f), 'utf8')).match(EMOJI) || []).length;

const now = Object.fromEntries(files().map((f) => [f, count(f)]));
if (process.argv.includes('--update')) {
  fs.writeFileSync(BASE, `${JSON.stringify(Object.fromEntries(Object.entries(now).filter(([, n]) => n)), null, 1)}\n`);
  console.log(`Emoji baseline written: ${Object.values(now).reduce((a, n) => a + n, 0)} in ${Object.values(now).filter(Boolean).length} files`);
  process.exit(0);
}
const base = fs.existsSync(BASE) ? JSON.parse(fs.readFileSync(BASE, 'utf8')) : {};
const over = Object.entries(now).filter(([f, n]) => n > (base[f] || 0));
if (over.length) {
  console.error('✘ New emoji in what people see (only the top bar may have them, see CLAUDE.md):');
  for (const [f, n] of over) {
    console.error(`  ${f}: ${n} (was ${base[f] || 0})`);
    visible(fs.readFileSync(path.join(ROOT, f), 'utf8')).split('\n').forEach((l, i) => { if (EMOJI.test(l)) console.error(`    ${(l.match(EMOJI) || []).join(' ')}  ${l.trim().slice(0, 100)}`); EMOJI.lastIndex = 0; });
  }
  console.error('Remove them; for a new top-bar icon, run node scripts/emoji-check.js --update.');
  process.exit(1);
}
console.log('✔ No new emoji');
