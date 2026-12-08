'use strict';
// 📦 The email announcing an update to the shared server: its number and what changed (docs/data.js › RELEASES).
//   node scripts/changelog.js          the latest update
//   node scripts/changelog.js 1.1      a given one
//   node scripts/changelog.js --list   every update, with its date
const cl = require('../src/changelog');
const arg = process.argv[2];
if (arg === '--list') { for (const r of cl.releases()) console.log(`${r.version}\t${r.date || ''}\t${r.items.length} changes${r.also.length ? ` + ${r.also.length} smaller` : ''}`); process.exit(0); }
const e = cl.email(arg || cl.current());
if (!e) { console.error(`No update ${arg || ''} in docs/data.js › RELEASES`); process.exit(1); }
console.log(`Subject: ${e.subject}\n\n${e.text}`);
