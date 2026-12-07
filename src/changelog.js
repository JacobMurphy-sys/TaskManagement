'use strict';
// 📦 The updates released to the shared server, from the timeline's data (docs/data.js: RELEASES, each naming the PINS
// it brought): the update number, its date and what changed, for ⋯ › What's new and the email that announces it.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = path.join(__dirname, '..', 'docs', 'data.js');
let cache = { mtime: 0, data: null };
function timeline() {
  try {
    const st = fs.statSync(FILE);
    if (cache.data && st.mtimeMs === cache.mtime) return cache.data;
    const box = { window: {} }; vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), box, { timeout: 1000 });
    cache = { mtime: st.mtimeMs, data: box.window.TIMELINE || {} };
  } catch { cache = { mtime: 0, data: {} }; }
  return cache.data;
}
// newest first, each with its changes spelled out
function releases() {
  const T = timeline(); const pins = new Map((T.PINS || []).map((p) => [p.id, p]));
  return (T.RELEASES || []).map((r) => ({
    version: String(r.version), date: r.date || null, summary: r.summary || '',
    items: (r.pins || []).map((id) => pins.get(id)).filter(Boolean).map((p) => ({ id: p.id, area: p.area, title: p.title, text: p.text || '', points: p.points || [] })),
    also: r.also || [],
  }));
}
const current = () => releases()[0]?.version || null;
const longDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');

// the announcement: a subject and a plain-text body, ready to paste into an email
function email(version = current()) {
  const r = releases().find((x) => x.version === String(version)); if (!r) return null;
  const subject = `SITHUB update ${r.version}${r.date ? ` (${longDate(r.date)})` : ''}`;
  const lines = [`Hello all,`, '', `SITHUB has been updated to version ${r.version}.${r.summary ? ` ${r.summary}` : ''}`, '', `What's new:`, ''];
  for (const it of r.items) {
    lines.push(`• ${it.title}`, `  ${it.text}`);
    for (const p of it.points) lines.push(`    – ${p}`);
    lines.push('');
  }
  if (r.also.length) { lines.push('Also:'); for (const a of r.also) lines.push(`• ${a}`); lines.push(''); }
  lines.push('To see the changes, refresh SITHUB in your browser (Ctrl+F5). The SITHUB Guide in the Library has the step-by-step instructions, and Report a bug or ask for something (the speech bubble in the top bar) reaches us with any questions or problems.');
  return { version: r.version, subject, text: lines.join('\n') };
}
// the same, as simple HTML (for pasting into Outlook with its formatting)
function emailHtml(version = current()) {
  const r = releases().find((x) => x.version === String(version)); if (!r) return null;
  const e = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<div style="font-family:Arial,sans-serif;font-size:11pt;color:#1d1b2e">
<p>Hello all,</p><p>SITHUB has been updated to <b>version ${e(r.version)}</b>.${r.summary ? ` ${e(r.summary)}` : ''}</p>
<p style="color:#430099;font-weight:bold;margin-bottom:4px">What's new</p><ul style="margin-top:0">
${r.items.map((it) => `<li style="margin-bottom:6px"><b>${e(it.title)}</b>: ${e(it.text)}${it.points.length ? `<ul>${it.points.map((p) => `<li>${e(p)}</li>`).join('')}</ul>` : ''}</li>`).join('\n')}
</ul>${r.also.length ? `<p style="color:#430099;font-weight:bold;margin-bottom:4px">Also</p><ul style="margin-top:0">${r.also.map((a) => `<li>${e(a)}</li>`).join('')}</ul>` : ''}
<p>To see the changes, refresh SITHUB in your browser (Ctrl+F5). The SITHUB Guide in the Library has the step-by-step instructions, and Report a bug or ask for something (the speech bubble in the top bar) reaches us with any questions or problems.</p></div>`;
}

module.exports = { releases, current, email, emailHtml, longDate };
