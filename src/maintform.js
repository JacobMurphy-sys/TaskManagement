'use strict';
// The paper machine ticket form: an Excel workbook an admin uploads, kept on the server and never handed out. What
// leaves the server is its pages as drawn (cells, styles, merges, pictures), for printing only.
//
//   pages(buf, layout)  the workbook → its printed pages, in order. With a layout (the admin's: [{ sheet, ref: 'A1:K45' }],
//               one entry a page), those cells make each page; without, each visible sheet (its print area, if it has
//               one), split at its manual page breaks. Two pages print as the form's two sides.
//   sheets(buf) the visible sheets and the cells each one uses ({ name, ref: 'A1:K92' }), to set a layout against
//   check(buf, layout)  pages(), throwing a plain error when it can't be read, a page's cells aren't right, or there's
//               nothing to print
//   cleanLayout(x)  a layout as sent → [{ sheet, ref }] (refs upper-cased, $ dropped), or a plain error

const { readBook, items, attr, section, parseSqref, colLetters } = require('./xlsxread');
const { sheetView } = require('./kpi');

const MAX_PAGES = 12;

// ☐ a form's tick boxes are Excel checkboxes, each linked to a cell that holds TRUE or FALSE: printed, that cell is the box
// to tick (an empty square), not the word (a box already ticked in the form prints filled in)
const tickBox = (text) => (text === 'FALSE' ? '\u25A1' : text === 'TRUE' ? '\u25A0' : text);
// a view cut to rows r0..r1 and columns c0..c1 (1-based, inclusive), its positions starting at 0
function crop(v, r0, r1, c0, c1) {
  const X = v.x; const Y = v.y; const x0 = X[c0 - 1]; const y0 = Y[r0 - 1];
  const x = X.slice(c0 - 1, c1 + 1).map((n) => n - x0); const y = Y.slice(r0 - 1, r1 + 1).map((n) => n - y0);
  const cells = v.cells.filter(([row, col]) => row >= r0 && row <= r1 && col >= c0 && col <= c1)
    .map(([row, col, text, s, rs, cs, rot]) => [row - r0 + 1, col - c0 + 1, tickBox(text), s, Math.min(rs, r1 - row + 1), Math.min(cs, c1 - col + 1), rot]);
  const W = x[x.length - 1]; const H = y[y.length - 1];
  const images = v.images.filter((im) => im.y >= y0 - 1 && im.y < Y[r1] && im.x < X[c1])
    .map((im) => ({ ...im, x: im.x - x0, y: im.y - y0 })).filter((im) => im.x + im.w > 0 && im.y + im.h > 0 && im.x < W && im.y < H);
  return { cols: v.cols.slice(c0 - 1, c1), rows: v.rows.slice(r0 - 1, r1), x, y, cells, styles: v.styles, images, charts: [], showGrid: false };
}

const open = (buf) => { try { return readBook(buf); } catch { throw new Error('That isn\'t an Excel workbook (.xlsx)'); } };
const view = (book, sh) => sheetView(book, sh, new Map(), { maxRows: 500, maxCols: 60 });
const visible = (book) => book.sheets.filter((s) => !s.hidden);

function cleanLayout(x) {
  if (x === null || x === undefined || (Array.isArray(x) && !x.length)) return null;
  if (!Array.isArray(x) || x.length > MAX_PAGES) throw new Error(`The pages: a list of up to ${MAX_PAGES}`);
  return x.map((p, i) => {
    const ref = String(p?.ref ?? '').replace(/\$/g, '').replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{1,3}\d{1,5}:[A-Z]{1,3}\d{1,5}$/.test(ref) || !parseSqref(ref)[0]) throw new Error(`Page ${i + 1}: its cells as a range, like A1:K45 (it says “${String(p?.ref ?? '').slice(0, 20)}”)`);
    return { sheet: String(p?.sheet ?? '').trim().slice(0, 31) || null, ref };
  });
}

function sheets(buf) {
  const book = open(buf);
  return visible(book).map((info) => { const sh = book.sheet(info.name); const v = sh ? view(book, sh) : null;
    return { name: info.name, ref: v && v.rows.length && v.cols.length ? `A1:${colLetters(v.cols.length)}${v.rows.length}` : null }; });
}

function pages(buf, layout = null) {
  const book = open(buf);
  if (layout?.length) {
    const vis = visible(book); const views = new Map();
    return layout.map((p, i) => {
      const info = (p.sheet && vis.find((s) => s.name === p.sheet)) || (!p.sheet && vis[0]);
      if (!info) throw new Error(`Page ${i + 1}: there's no sheet “${p.sheet}” in the workbook (or it's hidden)`);
      if (!views.has(info.name)) { const sh = book.sheet(info.name); views.set(info.name, { sh, v: view(book, sh) }); }
      const { sh, v } = views.get(info.name); const a = parseSqref(p.ref)[0];
      if (a.top > v.rows.length || a.left > v.cols.length) throw new Error(`Page ${i + 1}: ${p.ref} is past what “${info.name}” uses (it goes to ${colLetters(v.cols.length)}${v.rows.length})`);
      const landscape = attr(sh.xml.match(/<pageSetup\b[^>]*>/)?.[0], 'orientation') === 'landscape';
      return { sheet: info.name, ref: p.ref, landscape, ...crop(v, a.top, Math.min(a.bottom, v.rows.length), a.left, Math.min(a.right, v.cols.length)) };
    });
  }
  // the print areas, by sheet ('Form'!$A$1:$K$52)
  const areas = new Map();
  for (const t of items(section(book.workbookXml, 'definedNames'), 'definedName')) {
    if (attr(t, 'name') !== '_xlnm.Print_Area' || attr(t, 'localSheetId') === null) continue;
    const ref = String(t.replace(/^<definedName\b[^>]*>|<\/definedName>$/g, '')).split(',')[0].replace(/^.*!/, '');
    const a = parseSqref(ref)[0]; if (a) areas.set(Number(attr(t, 'localSheetId')), a);
  }
  const out = [];
  book.sheets.forEach((info, i) => {
    if (info.hidden || out.length >= MAX_PAGES) return;
    const sh = book.sheet(info.name); if (!sh) return;
    const v = view(book, sh);
    if (!v.rows.length || !v.cols.length) return;
    const setup = sh.xml.match(/<pageSetup\b[^>]*>/)?.[0];
    const landscape = attr(setup, 'orientation') === 'landscape';
    const area = areas.get(i); const last = (n, max) => Math.max(1, Math.min(n, max));
    const top = last(area?.top || 1, v.rows.length); const bottom = last(area?.bottom || v.rows.length, v.rows.length);
    const left = last(area?.left || 1, v.cols.length); const right = last(area?.right || v.cols.length, v.cols.length);
    // manual page breaks (after the row named): each part its own page
    const breaks = items(section(sh.xml, 'rowBreaks'), 'brk').map((t) => Number(attr(t, 'id'))).filter((n) => n >= top && n < bottom).sort((a, b) => a - b);
    let from = top;
    for (const b of [...breaks, bottom]) {
      if (b >= from && out.length < MAX_PAGES) out.push({ sheet: info.name, ref: `${colLetters(left)}${from}:${colLetters(right)}${b}`, landscape, ...crop(v, from, b, left, right) });
      from = b + 1;
    }
  });
  return out;
}

function check(buf, layout = null) {
  const p = pages(buf, layout);
  if (!p.length) throw new Error('Nothing to print in it: every sheet is hidden or empty');
  return p;
}

module.exports = { pages, sheets, check, cleanLayout, MAX_PAGES };
