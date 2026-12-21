'use strict';
// The paper machine ticket form: an Excel workbook an admin uploads, kept on the server and never handed out. What
// leaves the server is its pages as drawn (cells, styles, merges, pictures), for printing only.
//
//   pages(buf)  the workbook → its printed pages, in order: each visible sheet (its print area, if it has one), split
//               at its manual page breaks. Two pages print as the form's two sides.
//   check(buf)  the same, throwing a plain error when it can't be read or there's nothing to print

const { readBook, items, attr, section, parseSqref } = require('./xlsxread');
const { sheetView } = require('./kpi');

const MAX_PAGES = 12;

// a view cut to rows r0..r1 and columns c0..c1 (1-based, inclusive), its positions starting at 0
function crop(v, r0, r1, c0, c1) {
  const X = v.x; const Y = v.y; const x0 = X[c0 - 1]; const y0 = Y[r0 - 1];
  const x = X.slice(c0 - 1, c1 + 1).map((n) => n - x0); const y = Y.slice(r0 - 1, r1 + 1).map((n) => n - y0);
  const cells = v.cells.filter(([row, col]) => row >= r0 && row <= r1 && col >= c0 && col <= c1)
    .map(([row, col, text, s, rs, cs, rot]) => [row - r0 + 1, col - c0 + 1, text, s, Math.min(rs, r1 - row + 1), Math.min(cs, c1 - col + 1), rot]);
  const W = x[x.length - 1]; const H = y[y.length - 1];
  const images = v.images.filter((im) => im.y >= y0 - 1 && im.y < Y[r1] && im.x < X[c1])
    .map((im) => ({ ...im, x: im.x - x0, y: im.y - y0 })).filter((im) => im.x + im.w > 0 && im.y + im.h > 0 && im.x < W && im.y < H);
  return { cols: v.cols.slice(c0 - 1, c1), rows: v.rows.slice(r0 - 1, r1), x, y, cells, styles: v.styles, images, charts: [], showGrid: false };
}

function pages(buf) {
  let book; try { book = readBook(buf); } catch { throw new Error('That isn\'t an Excel workbook (.xlsx)'); }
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
    const v = sheetView(book, sh, new Map(), { maxRows: 500, maxCols: 60 });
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
      if (b >= from && out.length < MAX_PAGES) out.push({ sheet: info.name, landscape, ...crop(v, from, b, left, right) });
      from = b + 1;
    }
  });
  return out;
}

function check(buf) {
  const p = pages(buf);
  if (!p.length) throw new Error('Nothing to print in it: every sheet is hidden or empty');
  return p;
}

module.exports = { pages, check, MAX_PAGES };
