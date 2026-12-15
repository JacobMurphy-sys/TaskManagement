'use strict';
// 📓 Notebook notes to PDF or Word (.docx), in SITHUB's export style (the CAPEX and charter one-pagers): the purple band
// with the blue stripe and the note's title, its facts as small tiles (never which template it came from), each part of its template under a purple
// heading with the blue rule, then the tasks made from it and its links; "SITHUB · Notebook · printed …" at the foot.
// One note or several: each starts on its own page. Parts left empty are left out.
const PDFDocument = require('pdfkit');
const NBT = require('./nbtemplates');
const { pdf } = require('./capex');
const { zip, xmlEsc } = require('./xlsx');
const { RT_FONTS } = require('./richtext');

const { band, BRAND, BRAND2, INK, MUTED, LINE } = pdf;
const PRIORITY = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Critical' };
const PRIO_COL = { 1: '#6b6985', 2: '#7382e6', 3: '#b86e00', 4: '#c93636' };
const STATUS = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', on_hold: 'On hold', done: 'Done' };
const KIND = { note: 'Notes', task: 'Tasks', meeting: 'Meetings' };
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const dayTime = (d) => { if (!d) return ''; const t = new Date(String(d).length <= 16 ? `${d}:00` : d); return Number.isNaN(t.getTime()) ? String(d) : `${t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`; };
// the PDF's fonts know Latin-1 and a few more: anything else (emoji, symbols) is left out — keeping the spaces, unlike capex's clean()
const pdfText = (s) => String(s ?? '').replace(/[▶►]/g, '>').replace(/[^\x20-\x7E -ÿ–—‘’“”•…€\n]/gu, '');

// ---- a box with formatting (safe HTML, richtext.js) as blocks: paragraphs, headings, list items and tables, each a
// list of runs. A block knows its heading level (h1–h3), its indent (blockquotes) and its alignment; a run its font,
// size and colour (the class names richtext.js keeps). A table is a block of rows of cells, each cell a list of runs.
const RT_COL = { 'tc-red': '#c0392b', 'tc-orange': '#d35400', 'tc-green': '#1e8449', 'tc-blue': '#2471a3', 'tc-purple': '#7d3c98', 'tc-grey': '#717d7e' };
function htmlBlocks(html) {
  const blocks = []; let cur = null; const f = { b: 0, i: 0, u: 0, s: 0, mark: 0 }; const lists = []; const looks = []; // spans' classes, innermost last
  let quote = 0; let head = 0; let align = ''; let table = null; let cell = null;
  const start = (kind) => {
    const l = lists[lists.length - 1];
    cur = { kind, runs: [], level: Math.max(0, lists.length - 1), ordered: !!l?.ordered, n: kind === 'li' && l ? ++l.n : 0, head, indent: quote, align };
    blocks.push(cur);
  };
  const decode = (t) => t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
  const look = () => { const c = looks.flat(); const of = (p) => c.filter((x) => x.startsWith(p)).pop() || '';
    return { font: of('ff-'), size: of('fz-').slice(3), color: RT_COL[of('tc-')] || null }; };
  const push = (r) => { if (cell) { cell.runs.push(r); return; } if (!cur) start('p'); cur.runs.push(r); };
  for (const part of String(html || '').split(/(<[^>]*>)/)) {
    if (!part) continue;
    if (part[0] !== '<') { const t = decode(part); if (!t) continue; push({ text: t, b: f.b > 0 || (head > 0 && !cell), i: f.i > 0, u: f.u > 0, s: f.s > 0, mark: f.mark > 0, ...look() }); continue; }
    const m = part.match(/^<\s*(\/)?\s*([a-z0-9]+)([^>]*)/i); if (!m) continue;
    const d = m[1] ? -1 : 1; const tag = m[2].toLowerCase(); const cls = (m[3].match(/class="([^"]*)"/) || [])[1] || '';
    const al = /\bal-c\b/.test(cls) ? 'center' : /\bal-r\b/.test(cls) ? 'right' : '';
    if (tag === 'b' || tag === 'strong') f.b += d;
    else if (tag === 'i' || tag === 'em') f.i += d;
    else if (tag === 'u') f.u += d;
    else if (tag === 's' || tag === 'strike' || tag === 'del') f.s += d;
    else if (tag === 'mark') f.mark += d;
    else if (tag === 'span') { if (d > 0) looks.push(cls.split(/\s+/).filter(Boolean)); else looks.pop(); }
    else if (tag === 'br') push({ text: '\n' });
    else if (tag === 'table') { if (d > 0) { table = { kind: 'table', rows: [], runs: [{ text: 'table' }], indent: quote }; blocks.push(table); } else table = null; cur = null; }
    else if (tag === 'tr' && table) { if (d > 0) table.rows.push([]); }
    else if (tag === 'td' && table) { if (d > 0) { cell = { runs: [], align: al }; table.rows[table.rows.length - 1]?.push(cell); } else { while (cell?.runs.length && cell.runs[cell.runs.length - 1].text === '\n') cell.runs.pop(); cell = null; } }
    else if (cell && ['p', 'div', 'h1', 'h2', 'h3', 'li'].includes(tag)) { if (d < 0 && cell.runs.length && cell.runs[cell.runs.length - 1].text !== '\n') cell.runs.push({ text: '\n' }); }
    else if (tag === 'ul' || tag === 'ol') { if (d > 0) lists.push({ ordered: tag === 'ol', n: 0 }); else lists.pop(); cur = null; }
    else if (tag === 'li') { if (d > 0) { align = al; start('li'); } else { cur = null; align = ''; } }
    else if (tag === 'blockquote') { quote = Math.max(0, quote + d); cur = null; }
    else if (/^h[1-3]$/.test(tag)) { head = d > 0 ? Number(tag[1]) : 0; align = d > 0 ? al : ''; cur = null; }
    else if (tag === 'p' || tag === 'div') { align = d > 0 ? al : ''; cur = null; }
  }
  for (const bk of blocks) { while (bk.runs.length && bk.runs[bk.runs.length - 1].text === '\n') bk.runs.pop(); } // (a box's last line break)
  return blocks.filter((bk) => (bk.kind === 'table' ? bk.rows.some((r) => r.length) : bk.runs.some((r) => String(r.text).trim())));
}

// ---- a note as parts to print: [{ label, kind, ... }] — empty ones left out --------------------------------------
function partsOf(n) {
  const tpl = NBT.templateOf(n.template); const a = n.answers || {}; const out = [];
  const taskOf = (id) => (n.tasks || []).find((t) => t.id === id);
  for (const fd of tpl.fields) {
    const v = a[fd.key];
    if (fd.kind === 'rich') { const blocks = htmlBlocks(v); if (blocks.length) out.push({ label: fd.label, kind: 'rich', blocks }); }
    else if (fd.kind === 'checklist') {
      const items = (v || []).filter((x) => String(x.text || '').trim()).map((x) => { const t = x.task_id ? taskOf(x.task_id) : null;
        return { text: x.text.trim(), done: !!x.done, task: t ? `task: ${STATUS[t.status] || t.status}${t.due_at ? `, due ${day(t.due_at)}` : ''}${t.owner ? `, ${t.owner}` : ''}` : x.task_id ? 'task' : '' }; });
      if (items.length) out.push({ label: fd.label, kind: 'checklist', items });
    } else if (fd.kind === 'schedule') {
      const rows = (v || []).filter((x) => String(x.what || '').trim()).map((x) => ({ time: x.time || '', what: x.what.trim() }));
      if (rows.length) out.push({ label: fd.label, kind: 'schedule', rows });
    } else {
      const t = fd.kind === 'date' ? day(v) : fd.kind === 'datetime' ? dayTime(v) : String(v || '').trim();
      if (t) out.push({ label: fd.label, kind: 'line', text: t });
    }
  }
  if ((n.tasks || []).length) out.push({ label: 'Tasks from this note', kind: 'tasks', rows: n.tasks.map((t) => ({ title: t.title, done: t.status === 'done',
    sub: [STATUS[t.status] || t.status, t.due_at && `due ${day(t.due_at)}`, t.owner, t.project_name, t.priority !== 2 && PRIORITY[t.priority]].filter(Boolean).join(' · ') })) });
  const links = (n.links || []).map((l) => `${KIND[l.kind].replace(/s$/, '')}: ${l.ref.title}${l.kind === 'meeting' && l.ref.held_at ? ` (${day(l.ref.held_at)})` : ''}`);
  for (const b of n.backlinks || []) links.push(`Linked from the note: ${b.title}`);
  if (links.length) out.push({ label: 'Links', kind: 'list', items: links });
  return out;
}
const tilesOf = (n) => [
  ...(n.person ? [['Person', n.person]] : []),
  ...(n.project_name ? [['Project', [n.project_code, n.project_name].filter(Boolean).join(' ')]] : []),
  ['Filed in', [n.book_name, n.section_name].filter(Boolean).join(' › ') || n.category || '—'],
  ['Made', day(n.created_at)],
  ['Last changed', day(n.updated_at)],
  ['Tasks made from it', (n.tasks || []).length ? `${n.tasks.filter((t) => t.status !== 'done').length} open of ${n.tasks.length}` : 'None'],
];

// ======================================================= PDF =====================================================
async function toPdf(notes, { stamp = '' } = {}) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 36, left: 36, right: 36, bottom: 46 }, bufferPages: true, autoFirstPage: false,
    info: { Title: pdfText(notes.length === 1 ? notes[0].title : `Notebook — ${notes.length} notes`), Creator: 'SITHUB' } });
  const chunks = []; doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const L = 36; let current = '';
  // a page after the first of a note: a slim band and the note's name, so a loose page still says what it is
  doc.on('pageAdded', () => {
    if (!current) return;
    const W = doc.page.width; doc.rect(0, 0, W, 6).fill(BRAND); doc.rect(0, 6, W, 2).fill(BRAND2);
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(`${pdfText(current)} (continued)`, L, 18, { width: W - 72, lineBreak: false, ellipsis: true });
    doc.x = L; doc.y = 38;
  });
  const R = () => doc.page.width - 36; const bottom = () => doc.page.height - doc.page.margins.bottom;
  const room = (h) => { if (doc.y + h > bottom()) doc.addPage(); };
  const heading = (t) => {
    room(44); doc.y += 8; const y = doc.y;
    doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(10.5).text(pdfText(t), L, y, { lineBreak: false });
    doc.moveTo(L, y + 14).lineTo(R(), y + 14).lineWidth(1).strokeColor(BRAND2).stroke(); doc.x = L; doc.y = y + 20;
  };
  // runs of formatted text, flowing (bold, italic, underline, struck through; highlighted shown in amber; a font, size
  // and colour from the box's ribbon; a heading bigger and bold)
  const FAM = { '': ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'], serif: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'], mono: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] };
  const SIZE = { s: 8, '': 9.5, l: 12, xl: 15 }; const HEAD = { 1: 15, 2: 12.5, 3: 10.5 };
  const fontOf = (r) => (FAM[RT_FONTS[r.font]?.pdf || ''] || FAM[''])[(r.b ? 1 : 0) + (r.i ? 2 : 0)]; // the nearest the PDF has
  const sizeOf = (r, h) => (r.size ? SIZE[r.size] : h ? HEAD[h] : SIZE['']) || SIZE[''];
  const runs = (rs, x, width, { head = 0, align } = {}) => {
    const list = rs.filter((r) => r.text);
    list.forEach((r, i) => {
      doc.font(fontOf(r)).fontSize(sizeOf(r, head)).fillColor(r.mark ? '#8a5a00' : r.color || (head ? BRAND : INK));
      const opts = { continued: i < list.length - 1, underline: !!r.u, strike: !!r.s, lineGap: 1.5, align: align || 'left' };
      if (i === 0) doc.text(pdfText(r.text), x, doc.y, { ...opts, width }); else doc.text(pdfText(r.text), opts);
    });
  };
  // a table: equal columns, each row as tall as its tallest cell, ruled
  const table = (rows, x, width) => {
    const cols = Math.max(...rows.map((r) => r.length)); if (!cols) return; const cw = width / cols; const pad = 4;
    const cellH = (c) => { if (!c || !c.runs.length) return 10; doc.font('Helvetica').fontSize(9.5); return doc.heightOfString(pdfText(c.runs.map((r) => r.text).join('')), { width: cw - 2 * pad, lineGap: 1.5 }); };
    rows.forEach((row, ri) => {
      const h = Math.max(...row.map(cellH), 10) + 2 * pad; room(h); const y = doc.y;
      if (ri === 0) doc.rect(x, y, width, h).fill('#f5f4fc');
      for (let k = 0; k < cols; k++) {
        const c = row[k]; doc.rect(x + k * cw, y, cw, h).lineWidth(0.6).strokeColor(LINE).stroke();
        if (c && c.runs.length) { doc.y = y + pad; runs(ri === 0 ? c.runs.map((r) => ({ ...r, b: true })) : c.runs, x + k * cw + pad, cw - 2 * pad, { align: c.align }); }
      }
      doc.x = x; doc.y = y + h;
    });
    doc.y += 4;
  };
  const box = (x, y, ticked) => {
    doc.roundedRect(x, y, 8, 8, 1.5).lineWidth(0.9).strokeColor(ticked ? BRAND : MUTED).stroke();
    if (ticked) doc.moveTo(x + 1.8, y + 4.2).lineTo(x + 3.6, y + 6.2).lineTo(x + 6.6, y + 1.8).lineWidth(1.2).strokeColor(BRAND).stroke();
  };

  for (const n of notes) {
    current = ''; doc.addPage(); current = n.title;
    const pill = Object.assign(new String(`${PRIORITY[n.priority] || ''} priority`), { col: PRIO_COL[n.priority] || '#ffffff33' });
    band(doc, pdfText(n.title), pdfText([n.book_name || 'Notebook', n.section_name || n.category].filter(Boolean).join(' › ')), pill);
    // its facts as tiles, as the one-pagers
    const W = doc.page.width; const y0 = 92; const tiles = tilesOf(n); const tw = (W - 72 - (tiles.length - 1) * 8) / tiles.length;
    tiles.forEach(([l, v], i) => {
      const tx = L + i * (tw + 8);
      doc.roundedRect(tx, y0, tw, 44, 6).lineWidth(1).fillAndStroke('#f5f4fc', LINE); doc.rect(tx, y0, 3, 44).fill(i ? BRAND2 : BRAND);
      doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(l.toUpperCase(), tx + 10, y0 + 7, { lineBreak: false });
      doc.fillColor(INK).font('Helvetica-Bold').fontSize(11.5).text(pdfText(v), tx + 10, y0 + 19, { width: tw - 14, height: 16, ellipsis: true, lineBreak: false });
    });
    doc.x = L; doc.y = y0 + 52;
    const parts = partsOf(n);
    if (!parts.length) { doc.y += 10; doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9.5).text('Nothing written in this note yet.', L, doc.y); }
    for (const p of parts) {
      heading(p.label);
      const W2 = R() - L;
      if (p.kind === 'line') { doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(pdfText(p.text), L, doc.y, { width: W2 }); }
      else if (p.kind === 'rich') {
        for (const bk of p.blocks) {
          room(bk.head ? 30 : 14); const x0 = L + (bk.indent || 0) * 18;
          if (bk.kind === 'table') table(bk.rows, x0, R() - x0);
          else if (bk.kind === 'li') {
            const ind = x0 + 4 + bk.level * 14; const y = doc.y;
            doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(9.5).text(bk.ordered ? `${bk.n}.` : '•', ind, y, { width: 14, lineBreak: false });
            doc.y = y; runs(bk.runs, ind + 14, R() - ind - 14, { align: bk.align });
          } else { if (bk.head) doc.y += 4; runs(bk.runs, x0, R() - x0, { head: bk.head, align: bk.align }); }
          doc.y += 3;
        }
      } else if (p.kind === 'checklist') {
        for (const it of p.items) {
          room(14); const y = doc.y; box(L + 2, y + 1.5, it.done);
          doc.fillColor(it.done ? MUTED : INK).font('Helvetica').fontSize(9.5).text(pdfText(it.text), L + 16, y, { width: W2 - 16, strike: it.done, continued: !!it.task });
          if (it.task) doc.fillColor(MUTED).fontSize(8.5).text(`   ${pdfText(it.task)}`, { strike: false });
          doc.y += 3;
        }
      } else if (p.kind === 'schedule') {
        for (const r of p.rows) {
          room(14); const y = doc.y;
          doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(9.5).text(pdfText(r.time), L, y, { width: 44, lineBreak: false });
          doc.fillColor(INK).font('Helvetica').fontSize(9.5).text(pdfText(r.what), L + 48, y, { width: W2 - 48 });
          doc.moveTo(L, doc.y + 1.5).lineTo(R(), doc.y + 1.5).lineWidth(0.4).strokeColor(LINE).stroke(); doc.y += 4;
        }
      } else if (p.kind === 'tasks') {
        for (const t of p.rows) {
          room(24); const y = doc.y; box(L + 2, y + 1.5, t.done);
          doc.fillColor(t.done ? MUTED : INK).font('Helvetica-Bold').fontSize(9.5).text(pdfText(t.title), L + 16, y, { width: W2 - 16 });
          if (t.sub) doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(pdfText(t.sub), L + 16, doc.y, { width: W2 - 16 });
          doc.y += 3;
        }
      } else if (p.kind === 'list') {
        for (const t of p.items) { room(13); const y = doc.y; doc.fillColor(BRAND).font('Helvetica-Bold').fontSize(9.5).text('•', L + 4, y, { lineBreak: false }); doc.fillColor(INK).font('Helvetica').text(pdfText(t), L + 18, y, { width: W2 - 18 }); doc.y += 2; }
      }
      doc.x = L;
    }
  }
  current = '';
  // the foot of every page: what it is, when printed, and the page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i); const keep = doc.page.margins.bottom; doc.page.margins.bottom = 0; const y = doc.page.height - 26;
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(`Page ${i + 1} of ${range.count}`, 36, y, { width: 120, lineBreak: false });
    doc.text(`SITHUB · Notebook · printed ${pdfText(stamp)}`, 36, y, { width: doc.page.width - 72, align: 'right', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
  return done;
}

// ======================================================= Word ====================================================
const hex = (c) => c.replace('#', '').toUpperCase();
const t = (s) => `<w:t xml:space="preserve">${xmlEsc(String(s ?? ''))}</w:t>`;
// (Word wants a run's, a paragraph's and a cell's settings in the schema's order)
const run = (text, { b, i, u, s, mark, color, size, font, shade } = {}) => {
  const rpr = `${font ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>` : ''}${b ? '<w:b/>' : ''}${i ? '<w:i/>' : ''}${s ? '<w:strike/>' : ''}${color ? `<w:color w:val="${hex(color)}"/>` : ''}${size ? `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>` : ''}${mark ? '<w:highlight w:val="yellow"/>' : ''}${u ? '<w:u w:val="single"/>' : ''}${shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(shade)}"/>` : ''}`;
  return String(text).split('\n').map((part, k) => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}${k ? '<w:br/>' : ''}${t(part)}</w:r>`).join('');
};
const para = (inner, { style, ind, after = 60, before = 0, keepNext, align } = {}) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${keepNext ? '<w:keepNext/>' : ''}${style ? '' : `<w:spacing w:before="${before}" w:after="${after}"/>`}${ind ? `<w:ind w:left="${ind[0]}" w:hanging="${ind[1]}"/>` : ''}${align ? `<w:jc w:val="${align}"/>` : ''}</w:pPr>${inner}</w:p>`;
const TAB = '<w:r><w:tab/></w:r>';
const cellBorders = (spec) => `<w:tcBorders>${['top', 'left', 'bottom', 'right'].filter((k) => spec[k]).map((k) => [k, spec[k]]).map(([k, v]) => `<w:${k} w:val="single" w:sz="${v[0]}" w:space="0" w:color="${hex(v[1])}"/>`).join('')}</w:tcBorders>`;
const NOBORDERS = '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>';

function docxNote(n) {
  const out = [];
  // the band: the title on the purple, the blue stripe under it, the priority on the right
  const sub = [n.book_name || 'Notebook', n.section_name || n.category].filter(Boolean).join(' › ');
  out.push(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${NOBORDERS}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="160" w:type="dxa"/><w:left w:w="220" w:type="dxa"/><w:bottom w:w="140" w:type="dxa"/><w:right w:w="220" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:tblGrid><w:gridCol w:w="8166"/><w:gridCol w:w="2300"/></w:tblGrid><w:tr>
    <w:tc><w:tcPr><w:tcW w:w="8166" w:type="dxa"/>${cellBorders({ bottom: [36, BRAND2] })}<w:shd w:val="clear" w:color="auto" w:fill="${hex(BRAND)}"/></w:tcPr>
      ${para(run(n.title, { b: true, color: '#FFFFFF', size: 38 }), { after: 40 })}${para(run(sub, { color: '#E4E0FF', size: 19 }), { after: 0 })}</w:tc>
    <w:tc><w:tcPr><w:tcW w:w="2300" w:type="dxa"/>${cellBorders({ bottom: [36, BRAND2] })}<w:shd w:val="clear" w:color="auto" w:fill="${hex(BRAND)}"/><w:vAlign w:val="center"/></w:tcPr>
      ${para(run(` ${PRIORITY[n.priority] || ''} priority `, { b: true, color: '#FFFFFF', size: 18, shade: PRIO_COL[n.priority] || BRAND2 }), { after: 0, align: 'right' })}</w:tc>
    </w:tr></w:tbl>`);
  out.push(para('', { after: 120 }));
  // the tiles
  const tiles = tilesOf(n); const tw = Math.floor(10466 / tiles.length);
  out.push(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${NOBORDERS}<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="160" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:tblGrid>${tiles.map(() => `<w:gridCol w:w="${tw}"/>`).join('')}</w:tblGrid><w:tr>${tiles.map(([l, v], i) => `<w:tc><w:tcPr><w:tcW w:w="${tw}" w:type="dxa"/>${cellBorders({ left: [24, i ? BRAND2 : BRAND], top: [4, LINE], bottom: [4, LINE], right: [4, LINE] })}<w:shd w:val="clear" w:color="auto" w:fill="F5F4FC"/></w:tcPr>
      ${para(run(l.toUpperCase(), { color: MUTED, size: 15 }), { after: 20 })}${para(run(v, { b: true, color: INK, size: 22 }), { after: 0 })}</w:tc>`).join('')}</w:tr></w:tbl>`);
  const parts = partsOf(n);
  if (!parts.length) out.push(para(run('Nothing written in this note yet.', { i: true, color: MUTED }), { after: 0, before: 200 }));
  const box = (on) => run(on ? '☒' : '☐', { font: 'Segoe UI Symbol', color: on ? BRAND : MUTED });
  for (const p of parts) {
    out.push(para(run(p.label), { style: 'NbHeading', keepNext: true }));
    if (p.kind === 'line') out.push(para(run(p.text)));
    else if (p.kind === 'rich') {
      const W_SIZE = { s: 16, l: 24, xl: 30 }; const W_HEAD = { 1: 30, 2: 25, 3: 21 };
      const wrun = (r, head) => run(r.text, { ...r, font: RT_FONTS[r.font]?.name, size: W_SIZE[r.size] || W_HEAD[head], color: r.color || (head ? BRAND : null) });
      const jc = (a) => (a === 'center' ? 'center' : a === 'right' ? 'right' : undefined);
      for (const bk of p.blocks) {
        const ind = (bk.indent || 0) * 540;
        if (bk.kind === 'table') {
          const cols = Math.max(...bk.rows.map((r) => r.length)); const cw = Math.floor((10466 - ind) / cols); const bd = [6, LINE];
          out.push(`<w:tbl><w:tblPr><w:tblW w:w="${cw * cols}" w:type="dxa"/>${ind ? `<w:tblInd w:w="${ind}" w:type="dxa"/>` : ''}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${cw}"/>`).join('')}</w:tblGrid>${bk.rows.map((row, ri) => `<w:tr>${Array.from({ length: cols }, (x, k) => row[k]).map((c) => `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/>${cellBorders({ top: bd, left: bd, bottom: bd, right: bd })}${ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F5F4FC"/>' : ''}</w:tcPr>${para((c?.runs || []).map((r) => wrun(ri === 0 ? { ...r, b: true } : r)).join(''), { after: 20, align: jc(c?.align) })}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`);
          out.push(para('', { after: 60 }));
        } else if (bk.kind === 'li') out.push(para(`${run(bk.ordered ? `${bk.n}.` : '•', { b: true, color: BRAND })}${TAB}${bk.runs.map((r) => wrun(r)).join('')}`, { ind: [ind + 360 + bk.level * 360, 300], align: jc(bk.align) }));
        else out.push(para(bk.runs.map((r) => wrun(r, bk.head)).join(''), { ind: ind ? [ind, 0] : undefined, align: jc(bk.align), before: bk.head ? 120 : 0, keepNext: !!bk.head }));
      }
    } else if (p.kind === 'checklist') {
      for (const it of p.items) out.push(para(`${box(it.done)}${TAB}${run(it.text, { s: it.done, color: it.done ? MUTED : null })}${it.task ? run(`   ${it.task}`, { color: MUTED, size: 17 }) : ''}`, { ind: [360, 360] }));
    } else if (p.kind === 'schedule') {
      out.push(`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>${NOBORDERS}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1100"/><w:gridCol w:w="9366"/></w:tblGrid>${p.rows.map((r) => `<w:tr>
        <w:tc><w:tcPr><w:tcW w:w="1100" w:type="dxa"/>${cellBorders({ bottom: [4, LINE] })}</w:tcPr>${para(run(r.time, { b: true, color: BRAND }), { after: 40 })}</w:tc>
        <w:tc><w:tcPr><w:tcW w:w="9366" w:type="dxa"/>${cellBorders({ bottom: [4, LINE] })}</w:tcPr>${para(run(r.what), { after: 40 })}</w:tc></w:tr>`).join('')}</w:tbl>`);
    } else if (p.kind === 'tasks') {
      for (const tk of p.rows) out.push(para(`${box(tk.done)}${TAB}${run(tk.title, { b: true, color: tk.done ? MUTED : INK })}${tk.sub ? `${run('\n')}${run(tk.sub, { color: MUTED, size: 17 })}` : ''}`, { ind: [360, 360] }));
    } else if (p.kind === 'list') {
      for (const x of p.items) out.push(para(`${run('•', { b: true, color: BRAND })}${TAB}${run(x)}`, { ind: [360, 300] }));
    }
  }
  return out.join('');
}

function toDocx(notes, { stamp = '' } = {}) {
  const PAGE = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  const body = notes.map((n) => docxNote(n)).join(PAGE);
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}
    <w:sectPr><w:footerReference w:type="default" r:id="rIdFoot"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="900" w:left="720" w:header="360" w:footer="400" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${NS}><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="10466"/></w:tabs><w:spacing w:after="0"/></w:pPr>
    ${run('Page ', { color: MUTED, size: 15 })}<w:fldSimple w:instr="PAGE">${run('1', { color: MUTED, size: 15 })}</w:fldSimple>${run(' of ', { color: MUTED, size: 15 })}<w:fldSimple w:instr="NUMPAGES">${run('1', { color: MUTED, size: 15 })}</w:fldSimple>
    ${TAB}${run(`SITHUB · Notebook · printed ${stamp}`, { color: MUTED, size: 15 })}</w:p></w:ftr>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:color w:val="${hex(INK)}"/><w:sz w:val="20"/><w:szCs w:val="20"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>
      <w:pPrDefault><w:pPr><w:spacing w:after="60" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
    <w:style w:type="paragraph" w:styleId="NbHeading"><w:name w:val="Note heading"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
      <w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="2" w:color="${hex(BRAND2)}"/></w:pBdr><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
      <w:rPr><w:b/><w:color w:val="${hex(BRAND)}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>
    <w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
  </w:styles>`;
  const title = notes.length === 1 ? notes[0].title : `Notebook — ${notes.length} notes`;
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    'docProps/core.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlEsc(title)}</dc:title><dc:creator>SITHUB</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>`,
    'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdFoot" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
    'word/document.xml': document,
    'word/styles.xml': styles,
    'word/footer1.xml': footer,
  });
}

module.exports = { toPdf, toDocx, htmlBlocks, partsOf };
