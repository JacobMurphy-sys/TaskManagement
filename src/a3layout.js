'use strict';
// 📰 The A3's commentary (the Compliance and Executive Summary columns) as sections and topics, and the
// layout that puts them back on the sheet in the template's own cells, styles and merged boxes.
//
//   read(pkg, opts)   the saved A3 (its one sheet) → a doc: each column's sections, each section its heading
//                     and its items (topics and spare rows), each item its shape (cells, styles and merges,
//                     relative to where it sits) and what's written in it
//   write(pkg, doc)   the doc laid out down each column, row by row, into the A3 → { pkg, overflow }
//   compare(a, b)     two A3s cell by cell (value and style, resolved) and merge by merge → the differences
//
// Nothing outside the columns' areas is touched: the figures, charts and pictures stay as they are. A
// section with something worked out in it (the complaint counts, the complaints written up from
// Salesforce) is kept where it is, as it is; the others flow around it.

const { readZip, zip, xmlEsc } = require('./xlsx');
const { attr, decode, colLetters, colNum, items, textOf } = require('./xlsxread');

const SHEET = 'xl/worksheets/sheet1.xml';
// Each column of commentary starts at its first heading.
// (loose: found by its title's words whatever its style, its title row the one heading; optional: an A3 may not have it)
const COLUMNS = [
  { id: 'compliance', title: 'Compliance', first: /^customer complaints\b/i },
  { id: 'summary', title: 'Executive Summary', first: /^gm confidence\b/i },
  { id: 'volume', title: 'Volume story', first: /^comments\s*\/\s*story of the volume/i, loose: true, optional: true },
];
const key = (row, col) => `${row},${col}`;

// ---- reading the sheet ---------------------------------------------------------------------

function parseSheet(xml, shared = []) {
  const data = xml.match(/<sheetData\s*\/>|<sheetData>([\s\S]*?)<\/sheetData>/);
  const rows = new Map(); const cells = new Map();
  for (const rowXml of items(data?.[1] || '', 'row')) {
    const open = rowXml.match(/^<row\b[^>]*?(?=\/?>)/)[0];
    const r = Number(attr(`${open}>`, 'r'));
    const list = [];
    for (const cx of items(rowXml.replace(/^<row\b[^>]*>/, ''), 'c')) {
      const head = cx.match(/^<c\b[^>]*?(?=\/?>)/)[0];
      const ref = attr(`${head}>`, 'r');
      const col = colNum(ref.match(/^[A-Z]+/)[0]);
      const t = attr(`${head}>`, 't'); const s = Number(attr(`${head}>`, 's') || 0);
      const v = cx.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = '';
      let type = 's';
      if (t === 'inlineStr') value = textOf(cx.match(/<is>([\s\S]*?)<\/is>/)?.[1]);
      else if (t === 's') value = shared[Number(v)] ?? '';
      else if (t === 'str' || t === 'e') value = decode(v ?? '');
      else if (t === 'b') { value = v === '1'; type = 'b'; } else if (v !== undefined) { value = Number(v); type = 'n'; }
      const c = { row: r, col, ref, s, value, type, xml: cx };
      list.push(c); cells.set(key(r, col), c);
    }
    rows.set(r, { open, cells: list });
  }
  const merges = [...xml.matchAll(/<mergeCell ref="([A-Z]+)(\d+):([A-Z]+)(\d+)"\s*\/>/g)]
    .map((m) => ({ top: Number(m[2]), bottom: Number(m[4]), left: colNum(m[1]), right: colNum(m[3]) }));
  return { rows, cells, merges };
}

function readStyles(stylesXml) {
  const section = (tag) => stylesXml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] || '';
  const xfs = items(section('cellXfs'), 'xf'); const fonts = items(section('fonts'), 'font');
  const fills = items(section('fills'), 'fill'); const borders = items(section('borders'), 'border');
  const font = (s) => {
    const f = fonts[Number(attr(xfs[s] || '', 'fontId') || 0)] || '';
    const u = f.match(/<u\b[^>]*\/>/);
    return { sz: Number(attr(f.match(/<sz\b[^>]*\/>/)?.[0], 'val') || 11), b: /<b\s*\/>|<b val="(1|true)"\s*\/>/.test(f), u: !!u && attr(u[0], 'val') !== 'none' };
  };
  // a style as what it is (its font, fill and border written out), not its number: two A3s whose styles
  // were added in a different order still compare the same
  const resolved = (s) => {
    const xf = xfs[s] || xfs[0] || '';
    return xf.replace(/\sfontId="(\d+)"/, (m, i) => ` font="${fonts[Number(i)] || ''}"`).replace(/\sfillId="(\d+)"/, (m, i) => ` fill="${fills[Number(i)] || ''}"`)
      .replace(/\sborderId="(\d+)"/, (m, i) => ` border="${borders[Number(i)] || ''}"`).replace(/\sapply\w+="[^"]*"/g, '');
  };
  return { font, resolved };
}

const sheetOf = (files) => {
  const sst = [...(files['xl/sharedStrings.xml']?.toString('utf8') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
  return parseSheet(files[SHEET].toString('utf8'), sst);
};

// ---- sheet → doc ---------------------------------------------------------------------------

const filled = (v) => v !== null && v !== undefined && v !== '';
// The cells of rows top..bottom, columns left..right, as a shape: { rows, cells: [[dr, dc, s]], merges: [[dr, dc, rows, cols]] }
// and its slots (the boxes that can hold text: each merge's first cell and each cell not in a merge), in order.
function shapeOf(sheet, top, bottom, left, right) {
  const cells = []; const merges = [];
  for (let r = top; r <= bottom; r++) for (const c of sheet.rows.get(r)?.cells || []) if (c.col >= left && c.col <= right) cells.push([r - top, c.col - left, c.s]);
  for (const m of sheet.merges) if (m.top >= top && m.bottom <= bottom && m.left >= left && m.right <= right) merges.push([m.top - top, m.left - left, m.bottom - m.top + 1, m.right - m.left + 1]);
  merges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const covered = new Set();
  for (const [dr, dc, rs, cs] of merges) for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) covered.add(key(dr + i, dc + j));
  const slots = [];
  for (const [dr, dc] of cells) if (!covered.has(key(dr, dc))) slots.push([dr, dc]);
  for (const [dr, dc] of merges) if (!slots.some(([a, b]) => a === dr && b === dc)) slots.push([dr, dc]);
  slots.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { rows: bottom - top + 1, cells, merges, slots };
}
const span = (shape, [dr, dc]) => { const m = shape.merges.find((x) => x[0] === dr && x[1] === dc); return m ? { rows: m[2], cols: m[3] } : { rows: 1, cols: 1 }; };

// opts: edits { REF: { text, color, size } } (what was typed on the week, over the sheet's own text), kinds
// { REF: 't' | 'tf' | … } (what can be typed: a cell with a value it doesn't list as typed is worked out),
// writeups [REF] (written up by SITHUB), columns (to find them by other headings).
function read(pkg, opts = {}) {
  const files = readZip(pkg);
  const sheet = sheetOf(files);
  const styles = readStyles(files['xl/styles.xml']?.toString('utf8') || '');
  const edits = opts.edits || {}; const kinds = opts.kinds || null; const writeups = new Set(opts.writeups || []);
  const isHeading = (c) => c && filled(c.value) && typeof c.value === 'string' && (() => { const f = styles.font(c.s); return f.u && f.sz >= 14; })();
  const inMerge = (row, col) => sheet.merges.find((m) => row >= m.top && row <= m.bottom && col >= m.left && col <= m.right);
  const headText = (c) => String(c.value).trim();
  const columns = []; const errors = [];
  for (const spec of opts.columns || COLUMNS) {
    const first = [...sheet.cells.values()].filter((c) => (spec.loose ? typeof c.value === 'string' : isHeading(c)) && spec.first.test(headText(c))).sort((a, b) => a.row - b.row || a.col - b.col)[0];
    if (!first && spec.optional) continue;
    if (!first) { errors.push(`The A3 has no "${spec.title}" column (no heading like ${spec.first.source.replace(/^\^|\\b$/g, '')})`); continue; }
    const top = first.row; const left = first.col;
    // its width: the columns next to it with something in them (from its first heading down), up to the first empty one
    const used = new Set();
    for (const c of sheet.cells.values()) if (c.row >= top && filled(c.value)) used.add(c.col);
    for (const m of sheet.merges) if (m.bottom >= top) for (let col = m.left; col <= m.right; col++) used.add(col);
    let right = left;
    while (used.has(right + 1) && !columns.some((x) => x.left === right + 1)) right++;
    let bottom = top;
    for (const c of sheet.cells.values()) if (c.col >= left && c.col <= right && c.row >= top && filled(c.value)) bottom = Math.max(bottom, c.row);
    for (const m of sheet.merges) if (m.left >= left && m.right <= right && m.top >= top) bottom = Math.max(bottom, m.bottom);
    if (sheet.merges.some((m) => m.top <= bottom && m.bottom >= top && m.left <= right && m.right >= left && (m.left < left || m.right > right || m.top < top))) {
      errors.push(`A merged box crosses the edge of the ${spec.title} column`); continue;
    }
    // bands: the rows split wherever no box spans the line between them
    const breaks = [];
    for (let r = top; r < bottom; r++) if (!sheet.merges.some((m) => m.left >= left && m.right <= right && m.top <= r && m.bottom > r)) breaks.push(r);
    const bands = []; let from = top;
    for (const r of [...breaks, bottom]) { bands.push([from, r]); from = r + 1; }
    const sections = []; let cur = null;
    const item = (a, b) => {
      const shape = shapeOf(sheet, a, b, left, right);
      const values = []; const over = {};
      shape.slots.forEach(([dr, dc], i) => {
        const c = sheet.cells.get(key(a + dr, left + dc));
        const ref = `${colLetters(left + dc)}${a + dr}`;
        const e = edits[ref];
        let v = c ? c.value : '';
        if (e && e.text !== null && e.text !== undefined) {
          const n = Number(String(e.text).trim());
          v = c?.type === 'n' && String(e.text).trim() !== '' && Number.isFinite(n) ? n : String(e.text);
          if (e.size) over[i] = { ...(over[i] || {}), size: e.size };
        }
        if (e?.color) over[i] = { ...(over[i] || {}), [(kinds?.[ref] || '').includes('b') ? 'fill' : 'color']: e.color };
        values.push(v);
      });
      const out = { kind: shape.merges.length || values.some(filled) ? 'topic' : 'gap', rows: shape.rows, cells: shape.cells, merges: shape.merges, values };
      // 📝 the complaints written up from Salesforce: corrected in the editor (a change on the A3, as a figure's)
      shape.slots.forEach(([dr, dc], i) => { const ref = `${colLetters(left + dc)}${a + dr}`; if (writeups.has(ref)) out.writeup = { ref, slot: i }; });
      // which box is its label and which its text: the text the widest box (two columns or more), the label
      // the box in the column's first cell when that's another one (Projects: name → update)
      const wide = shape.slots.map((sl, k) => [k, span(shape, sl).cols]).filter(([, w]) => w > 1).sort((x, y) => y[1] - x[1] || x[0] - y[0])[0];
      if (wide && out.kind === 'topic') out.text = wide[0];
      if (out.kind === 'topic' && shape.slots[0] && shape.slots[0][1] === 0 && out.text !== 0) out.label = 0;
      if (Object.keys(over).length) out.over = over;
      // worked out (a figure) or written up by SITHUB: kept as it is, where it is
      const fixed = shape.slots.some(([dr, dc], i) => {
        const ref = `${colLetters(left + dc)}${a + dr}`;
        return writeups.has(ref) || (kinds && filled(values[i]) && !(kinds[ref] || '').includes('t'));
      });
      // only a label, one row, in the column's first cell (Headcount:)
      const labelOnly = shape.rows === 1 && values.filter(filled).length === 1 && filled(values[0]) && shape.slots[0][1] === 0 && span(shape, shape.slots[0]).cols === 1;
      return { out, fixed, labelOnly };
    };
    for (let i = 0; i < bands.length; i++) {
      const [a, b] = bands[i];
      const head = sheet.cells.get(key(a, left));
      if ((isHeading(head) || (spec.loose && a === top)) && a === b) {
        const shape = shapeOf(sheet, a, b, left, right);
        cur = { heading: headText(head), top: a, head: { rows: 1, cells: shape.cells, merges: shape.merges, values: shape.slots.map(([dr, dc]) => sheet.cells.get(key(a + dr, left + dc))?.value ?? '') }, items: [] };
        sections.push(cur);
        continue;
      }
      let it = item(a, b);
      // a label on a row of its own over a wide box (Headcount: …): one topic, the label above its text
      if (it.labelOnly && i + 1 < bands.length) {
        const [c2, d2] = bands[i + 1];
        const next = shapeOf(sheet, c2, d2, left, right);
        const nextHead = sheet.cells.get(key(c2, left));
        const s0 = next.slots[0];
        if (!isHeading(nextHead) && s0 && s0[0] === 0 && s0[1] === 0 && span(next, s0).cols > 1 && next.slots.every(([dr, dc]) => (dr === 0 && dc === 0) || !filled(sheet.cells.get(key(c2 + dr, left + dc))?.value))) {
          it = item(a, d2); i++;
        }
      }
      if (it.fixed && cur) cur.fixed = true;
      cur.items.push(it.out);
    }
    for (const s of sections) { if (!s.fixed) delete s.top; else s.rows = 1 + s.items.reduce((t, x) => t + x.rows, 0); }
    // a spare row as the column draws it: the first one-row gap, else nothing (no cells)
    const gap = sections.flatMap((s) => s.items).find((x) => x.kind === 'gap' && x.rows === 1);
    columns.push({ id: spec.id, title: spec.title, left, right, top, bottom, spare: gap ? { cells: gap.cells } : { cells: [] }, sections });
  }
  return { version: 1, columns, ...(errors.length ? { errors } : {}) };
}

// ---- doc → sheet ---------------------------------------------------------------------------

const cellXml = (ref, s, v) => {
  const sAttr = s ? ` s="${s}"` : '';
  if (!filled(v)) return `<c r="${ref}"${sAttr}/>`;
  if (typeof v === 'number') return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(String(v))}</t></is></c>`;
};

// The doc laid out on the A3: each column cleared (but for its kept sections) and filled again from its
// first row down, a section's heading and then its items, spare rows after. → { pkg, overflow: [{ column,
// section, rows }] } — what didn't fit (it isn't written; the editor says so before saving).
function write(pkg, doc) {
  const { makeStyleBaker } = require('./kpi');
  const files = readZip(pkg);
  let xml = files[SHEET].toString('utf8');
  const sheet = sheetOf(files);
  const baker = makeStyleBaker(files['xl/styles.xml'].toString('utf8'));
  const overflow = [];
  const put = new Map(); // row → [{ col, xml }]
  const merges = [];
  const clear = []; // [top, bottom, left, right]
  const placed = []; // where each heading and item went: { c, s, i (-1: the heading), row, rows }
  (doc.columns || []).forEach((col, ci) => {
    const keep = (col.sections || []).filter((s) => s.fixed).map((s) => [s.top, s.top + s.rows - 1]);
    const kept = (r) => keep.some(([a, b]) => r >= a && r <= b);
    for (let r = col.top; r <= col.bottom; r++) if (!kept(r)) clear.push([r, r, col.left, col.right]);
    let at = col.top;
    // nothing is written past the next kept section (or the column's last row)
    const limitAfter = (i) => (col.sections || []).slice(i).find((x) => x.fixed)?.top ?? col.bottom + 1;
    let limit = limitAfter(0);
    const place = (shape, values = [], over = {}, where = null) => {
      if (where) placed.push({ ...where, row: at, rows: shape.rows });
      const covered = new Set();
      for (const [dr, dc, rs, cs] of shape.merges) for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) covered.add(key(dr + i, dc + j));
      const order = [];
      for (const [dr, dc] of shape.cells) if (!covered.has(key(dr, dc))) order.push([dr, dc]);
      for (const [dr, dc] of shape.merges) if (!order.some(([a, b]) => a === dr && b === dc)) order.push([dr, dc]);
      order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const valueAt = new Map(order.map(([dr, dc], i) => [key(dr, dc), i]));
      const fits = (dr) => at + dr < limit;
      const written = new Set();
      for (const [dr, dc, s0] of shape.cells) {
        if (!fits(dr)) continue;
        const i = valueAt.get(key(dr, dc));
        let s = s0;
        const o = i === undefined ? null : over[i];
        const v = i === undefined ? '' : values[i];
        if (o?.color) s = baker.bake(s, { font: { color: o.color } });
        if (o?.fill) s = baker.bake(s, { fill: { color: o.fill } });
        if (o?.size && filled(v)) s = baker.bake(s, { font: { sz: o.size } });
        const row = at + dr;
        if (!put.has(row)) put.set(row, []);
        put.get(row).push({ col: col.left + dc, xml: cellXml(`${colLetters(col.left + dc)}${row}`, s, v) });
        written.add(key(dr, dc));
      }
      // text in a box the shape has no cell for (the sheet had none there): written all the same
      order.forEach(([dr, dc], i) => {
        if (written.has(key(dr, dc)) || !filled(values[i]) || !fits(dr)) return;
        const row = at + dr;
        if (!put.has(row)) put.set(row, []);
        put.get(row).push({ col: col.left + dc, xml: cellXml(`${colLetters(col.left + dc)}${row}`, 0, values[i]) });
      });
      for (const [dr, dc, rs, cs] of shape.merges) if (fits(dr + rs - 1)) merges.push(`${colLetters(col.left + dc)}${at + dr}:${colLetters(col.left + dc + cs - 1)}${at + dr + rs - 1}`);
      at += shape.rows;
    };
    const spare = (to) => { while (at < Math.min(to, limit)) place({ rows: 1, cells: col.spare?.cells || [], merges: [] }); };
    // the sections between two kept ones (or the column's ends) must fit there: what doesn't is reported
    // as the first section that runs past, and how many rows too many there are
    let ends = [];
    const check = (limit) => {
      const past = ends.find(([, end]) => end > limit);
      if (past) overflow.push({ column: col.id, section: past[0], rows: at - limit });
      ends = [];
    };
    for (const s of col.sections || []) {
      if (s.fixed) {
        check(s.top);
        spare(s.top);
        at = s.top + s.rows;
        limit = limitAfter(col.sections.indexOf(s) + 1);
        continue;
      }
      const si = col.sections.indexOf(s);
      place(s.head, s.head.values, {}, { c: ci, s: si, i: -1 });
      s.items.forEach((it, i) => place(it, it.values, it.over || {}, { c: ci, s: si, i }));
      ends.push([s.heading, at]);
    }
    check(col.bottom + 1);
    if (at <= col.bottom) spare(col.bottom + 1);
  });
  // clear the areas, then put the new cells in their rows (in column order) and the merges
  const inClear = (r, c) => clear.some(([a, b, l, rr]) => r >= a && r <= b && c >= l && c <= rr);
  xml = xml.replace(/<sheetData\s*\/>|<sheetData>[\s\S]*?<\/sheetData>/, () => {
    const rowsOut = [];
    const all = new Set([...sheet.rows.keys(), ...put.keys()]);
    for (const r of [...all].sort((a, b) => a - b)) {
      const row = sheet.rows.get(r);
      const list = (row?.cells || []).filter((c) => !inClear(r, c.col)).map((c) => ({ col: c.col, xml: c.xml })).concat(put.get(r) || []).sort((a, b) => a.col - b.col);
      const open = row ? row.open.replace(/\sspans="[^"]*"/, '') : `<row r="${r}"`;
      rowsOut.push(list.length ? `${open}>${list.map((c) => c.xml).join('')}</row>` : `${open}/>`);
    }
    return `<sheetData>${rowsOut.join('')}</sheetData>`;
  });
  const keptMerges = sheet.merges.filter((m) => !inClear(m.top, m.left));
  const tags = [...keptMerges.map((m) => `${colLetters(m.left)}${m.top}:${colLetters(m.right)}${m.bottom}`), ...merges].map((m) => `<mergeCell ref="${m}"/>`);
  xml = xml.replace(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>|<mergeCells\b[^>]*\/>/, '');
  if (tags.length) xml = xml.replace(/(<\/sheetData>)/, `$1<mergeCells count="${tags.length}">${tags.join('')}</mergeCells>`);
  files[SHEET] = Buffer.from(xml, 'utf8');
  files['xl/styles.xml'] = Buffer.from(baker.xml, 'utf8');
  return { pkg: zip(files), overflow, placed };
}

// ---- comparing two A3s ---------------------------------------------------------------------

// Every cell (its value and its style, written out) and every merge of two A3s → the differences, [] when
// they're the same. Optionally only within an area ({ top, bottom, left, right }).
function compare(a, b, area = null) {
  const side = (pkg) => {
    const files = readZip(pkg);
    const sheet = sheetOf(files);
    const st = readStyles(files['xl/styles.xml'].toString('utf8'));
    const inArea = (r, c) => !area || (r >= area.top && r <= area.bottom && c >= area.left && c <= area.right);
    const cells = new Map();
    for (const c of sheet.cells.values()) if (inArea(c.row, c.col)) cells.set(c.ref, `${JSON.stringify(c.value)} ${st.resolved(c.s)}`);
    const merges = new Set(sheet.merges.filter((m) => inArea(m.top, m.left)).map((m) => `${colLetters(m.left)}${m.top}:${colLetters(m.right)}${m.bottom}`));
    return { cells, merges };
  };
  const A = side(a); const B = side(b);
  const out = [];
  for (const [ref, v] of A.cells) if (B.cells.get(ref) !== v) out.push({ ref, was: v, now: B.cells.get(ref) ?? null });
  for (const [ref, v] of B.cells) if (!A.cells.has(ref)) out.push({ ref, was: null, now: v });
  for (const m of A.merges) if (!B.merges.has(m)) out.push({ merge: m, was: true, now: false });
  for (const m of B.merges) if (!A.merges.has(m)) out.push({ merge: m, was: false, now: true });
  return out;
}

// Which cells a doc lays out (its columns, but for the kept sections): owns('Z15') → true. Changes made on
// the A3 elsewhere (a figure's colour, its trend arrow, a face) stay cell edits, written in after the layout.
function owns(doc) {
  return (ref) => {
    const m = String(ref || '').toUpperCase().match(/^([A-Z]+)(\d+)$/);
    if (!m) return false;
    const row = Number(m[2]); const col = colNum(m[1]);
    return (doc.columns || []).some((c) => col >= c.left && col <= c.right && row >= c.top && row <= c.bottom
      && !(c.sections || []).some((s) => s.fixed && row >= s.top && row < s.top + s.rows));
  };
}

// The rows a doc lays out, as rectangles ({ top, bottom, left, right }): its columns but for their kept sections.
function areas(doc) {
  const out = [];
  for (const c of doc.columns || []) {
    let from = c.top;
    for (const s of (c.sections || []).filter((x) => x.fixed).sort((a, b) => a.top - b.top)) {
      if (s.top > from) out.push({ top: from, bottom: s.top - 1, left: c.left, right: c.right, id: c.id });
      from = Math.max(from, s.top + s.rows);
    }
    if (from <= c.bottom) out.push({ top: from, bottom: c.bottom, left: c.left, right: c.right, id: c.id });
  }
  return out;
}

// A doc saved for a week, checked against the A3 it's laid out on (fresh: read() of it now): the same columns
// in the same place and the same kept sections, and every shape sound (cells in its rows and its column, styles
// the A3 has, merges that fit, values that are text or numbers). → null when fine, else what's wrong. The kept
// sections are taken from the A3 (its figures), whatever the doc has.
const MAX_TEXT = 5000;
function check(doc, fresh, styleCount) {
  if (!doc || !Array.isArray(doc.columns)) return 'Not a commentary';
  if (doc.columns.length !== fresh.columns.length || doc.columns.some((c, i) => c?.id !== fresh.columns[i].id)) return 'The A3\'s columns have changed';
  for (let ci = 0; ci < doc.columns.length; ci++) {
    const c = doc.columns[ci]; const f = fresh.columns[ci];
    if (!c || c.id !== f.id || c.left !== f.left || c.right !== f.right || c.top !== f.top || c.bottom !== f.bottom) return `The ${f.title} column has moved on the A3`;
    if (!Array.isArray(c.sections) || c.sections.length > 60) return 'Not a commentary';
    const kept = (x) => x.filter((s) => s?.fixed).map((s) => `${s.heading}|${s.top}|${s.rows}`).join(';');
    if (kept(c.sections) !== kept(f.sections)) return `The ${f.title} column's figures have moved on the A3`;
    const width = c.right - c.left + 1;
    const shapeOk = (x, values) => {
      if (!x || !Number.isInteger(x.rows) || x.rows < 1 || x.rows > 60 || !Array.isArray(x.cells) || !Array.isArray(x.merges) || x.cells.length > 600 || x.merges.length > 100) return false;
      const ok = (n, max) => Number.isInteger(n) && n >= 0 && n < max;
      if (!x.cells.every((q) => Array.isArray(q) && ok(q[0], x.rows) && ok(q[1], width) && ok(q[2], styleCount))) return false;
      if (!x.merges.every((m) => Array.isArray(m) && ok(m[0], x.rows) && ok(m[1], width) && Number.isInteger(m[2]) && Number.isInteger(m[3]) && m[2] >= 1 && m[3] >= 1 && m[0] + m[2] <= x.rows && m[1] + m[3] <= width && (m[2] > 1 || m[3] > 1))) return false;
      for (let i = 0; i < x.merges.length; i++) for (let j = i + 1; j < x.merges.length; j++) {
        const [a, b] = [x.merges[i], x.merges[j]];
        if (a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]) return false;
      }
      return Array.isArray(values) && values.length <= 200 && values.every((v) => v === null || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= MAX_TEXT));
    };
    for (const s of c.sections) {
      if (s.fixed) continue;
      if (!s || typeof s.heading !== 'string' || !shapeOk(s.head, s.head?.values) || !Array.isArray(s.items) || s.items.length > 100) return 'Not a commentary';
      for (const it of s.items) {
        if (!it || !['topic', 'gap'].includes(it.kind) || !shapeOk(it, it.values)) return `A topic under ${s.heading} isn't laid out right`;
        if ((it.id !== undefined && !/^[\w-]{1,40}$/.test(String(it.id))) || (it.status !== undefined && !STATUSES.includes(it.status))
          || ['since', 'updated'].some((k) => it[k] !== undefined && it[k] !== null && !/^W\d{4}(_\d)?$/i.test(String(it[k])))) return `A topic under ${s.heading} has an odd status`;
        for (const [k, o] of Object.entries(it.over || {})) {
          if (!/^\d+$/.test(k) || !o || typeof o !== 'object') return `A topic under ${s.heading} isn't laid out right`;
          if (o.size !== undefined && !(Number(o.size) >= 6 && Number(o.size) <= 100)) return 'Font sizes are between 6 and 100 pt';
          for (const key of ['color', 'fill']) if (o[key] !== undefined && !/^[0-9A-F]{6}$/i.test(String(o[key]))) return 'Not a colour';
        }
      }
    }
  }
  return null;
}
// A doc saved before the A3's columns were all read (e.g. the volume story, read since): the parts it hasn't, as the A3
// has them now, in their place → the doc (unchanged when it has them all)
function withColumns(doc, fresh) {
  if (!doc || !Array.isArray(doc.columns) || !fresh.columns.some((f) => !doc.columns.some((c) => c?.id === f.id))) return doc;
  return { ...doc, columns: fresh.columns.map((f) => doc.columns.find((c) => c?.id === f.id) || JSON.parse(JSON.stringify(f))) };
}
// The doc with the kept sections as the A3 has them now (their figures), the rest as saved.
const withKept = (doc, fresh) => ({ ...doc, columns: doc.columns.map((c, ci) => ({ ...c, sections: c.sections.map((s) => (s.fixed ? fresh.columns[ci].sections.find((f) => f.fixed && f.top === s.top) : s)) })) });

// The font size of each style a doc uses, for the editor to shrink text from: { s: pt }
function fontSizes(pkg, doc) {
  const st = readStyles(readZip(pkg)['xl/styles.xml'].toString('utf8'));
  const out = {};
  for (const c of doc.columns || []) for (const s of c.sections || []) for (const x of [s.head, ...(s.items || [])]) for (const q of x?.cells || []) if (!(q[2] in out)) out[q[2]] = st.font(q[2]).sz;
  return out;
}
const styleCount = (pkg) => items(readZip(pkg)['xl/styles.xml'].toString('utf8').match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '', 'xf').length;

// A week's view (the page's model of the A3) with the commentary's areas drawn from a laid-out A3's cells (patch:
// { cells, styles }): the rest as it was. Its boxes are marked 'c' (edited in the commentary editor).
function mergeView(view, patch, rects) {
  const inA = (r, c) => rects.some((a) => r >= a.top && r <= a.bottom && c >= a.left && c <= a.right);
  const styles = [...view.styles];
  const styleOf = (css) => { let i = styles.indexOf(css); if (i < 0) { i = styles.length; styles.push(css); } return i; };
  const cells = view.cells.filter((c) => !inA(c[0], c[1]))
    .concat(patch.cells.filter((c) => inA(c[0], c[1])).map((c) => { const n = [...c]; n[3] = styleOf(patch.styles[c[3]]); return n; }));
  const edit = { ...(view.edit || {}) };
  for (const k of Object.keys(edit)) { const m = k.match(/^([A-Z]+)(\d+)$/); if (m && inA(Number(m[2]), colNum(m[1]))) delete edit[k]; }
  for (const c of cells) if (inA(c[0], c[1])) edit[`${colLetters(c[1])}${c[0]}`] = 'c';
  return { ...view, cells, styles, edit, commentary: rects };
}

// ---- week to week -------------------------------------------------------------------------
//
// Each topic has an id (the same from week to week, so its history can be followed), a status — new (first written
// this week), ongoing, closed (shown this week, gone the next) or once (this week only: gone the next) — the week it
// was first written (since) and the week it was last written or confirmed unchanged (updated).
const STATUSES = ['new', 'ongoing', 'closed', 'once'];
// The labels that are always there (set on Config): their topics can't be removed and always carry on, e.g.
// { 'Internal Incidents': ['Delays', …] }. Matched without case, spaces or a closing colon.
const DEFAULT_LABELS = { 'Internal Incidents': ['Delays', 'Scraps', 'Security', 'IT', 'Production', 'Audits'], 'Human Resources': ['Health & Safety', 'Headcount', 'Recruitment', 'Joined', 'Left'] };
const normLabel = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().replace(/\s*:$/, '').toLowerCase();
const labelOf = (it) => (it.label === undefined ? '' : it.values?.[it.label]);
const fixedIn = (labels, heading) => { const k = Object.keys(labels || {}).find((h) => normLabel(h) === normLabel(heading)); return new Set((k ? labels[k] : []).map(normLabel)); };
const isFixed = (labels, heading, it) => it.kind === 'topic' && fixedIn(labels, heading).has(normLabel(labelOf(it)));
const topics = (doc) => (doc.columns || []).flatMap((c) => (c.sections || []).filter((s) => !s.fixed).flatMap((s) => s.items.filter((it) => it.kind === 'topic').map((it) => ({ it, s, c }))));

// Topics without an id or status get one (read from an A3, or added before they had them): ongoing, from this week.
function stamp(doc, week) {
  for (const { it } of topics(doc)) {
    if (!it.id) it.id = require('crypto').randomBytes(5).toString('hex');
    if (!it.status) it.status = 'ongoing';
    if (!it.since) it.since = week;
  }
  return doc;
}

// A shape's text boxes in order (shapeOf's slots, for a doc's own shapes)
function slotsOf(x) {
  const covered = new Set();
  for (const [dr, dc, rs, cs] of x.merges) for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) covered.add(key(dr + i, dc + j));
  const slots = [];
  for (const [dr, dc] of x.cells) if (!covered.has(key(dr, dc))) slots.push([dr, dc]);
  for (const [dr, dc] of x.merges) if (!slots.some(([a, b]) => a === dr && b === dc)) slots.push([dr, dc]);
  return slots.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
const gapOf = (col) => { const g = { kind: 'gap', rows: 1, cells: JSON.parse(JSON.stringify(col.spare?.cells || [])), merges: [], values: [] }; g.values = slotsOf(g).map(() => ''); return g; };

// A week's commentary started from the week before's (prev): its topics carried on, but those closed or for that week
// only, which drop off (blank rows in their place at the end of their section, so the rest stays put); new ones are
// ongoing now. Topics keep their id, since and updated (so what hasn't been written this week shows). The labels that
// are always there always carry on. The kept sections (figures) are this week's. → { doc, dropped } or { error }.
function carry(prev, fresh, { from, week, labels = DEFAULT_LABELS }) {
  const doc = withKept(JSON.parse(JSON.stringify(prev)), fresh);
  stamp(doc, from);
  const dropped = [];
  for (const col of doc.columns) {
    for (const s of col.sections) {
      if (s.fixed) continue;
      let freed = 0;
      s.items = s.items.filter((it) => {
        if (it.kind !== 'topic' || isFixed(labels, s.heading, it) || !['closed', 'once'].includes(it.status)) return true;
        freed += it.rows; dropped.push({ section: s.heading, label: labelOf(it) || null, status: it.status });
        return false;
      });
      for (let i = 0; i < freed; i++) s.items.push(gapOf(col));
      for (const it of s.items) {
        if (it.kind !== 'topic') continue;
        if (it.status === 'new' || isFixed(labels, s.heading, it)) it.status = 'ongoing';
        if (!it.updated) it.updated = from;
      }
    }
  }
  return { doc, dropped };
}

// What the week's commentary looks like, section by section (for Prepare the week): { sections: [{ column, heading,
// topics, not_updated, state: 'done' | 'carried' | 'empty' }], not_updated }
function summary(doc, week) {
  const out = [];
  // (the volume story first: it comes first in the report)
  for (const c of [...(doc.columns || [])].sort((a, b) => (a.id === 'volume' ? 0 : 1) - (b.id === 'volume' ? 0 : 1))) for (const s of c.sections || []) {
    if (s.fixed) continue;
    const list = s.items.filter((it) => it.kind === 'topic' && it.values.some(filled));
    const stale = list.filter((it) => it.updated && String(it.updated).toUpperCase() !== week).length;
    out.push({ column: c.title, heading: s.heading, topics: list.length, not_updated: stale, state: !list.length ? 'empty' : stale ? 'carried' : 'done' });
  }
  return { sections: out, not_updated: out.reduce((t, x) => t + x.not_updated, 0) };
}

// A doc's fixed-label topics that another doc (the new one) no longer has → [label]
function missingFixed(before, after, labels) {
  const out = [];
  (before.columns || []).forEach((c, ci) => (c.sections || []).forEach((s, si) => {
    if (s.fixed) return;
    const now = after.columns?.[ci]?.sections?.[si];
    for (const it of s.items) if (isFixed(labels, s.heading, it) && !(now?.items || []).some((x) => x.kind === 'topic' && normLabel(labelOf(x)) === normLabel(labelOf(it)))) out.push(labelOf(it));
  }));
  return out;
}

// The values on a saved A3's sheet: [{ row, col, value }] (for reading its tables, e.g. the top 10 customers)
function cellsOf(pkg) { return [...sheetOf(readZip(pkg)).cells.values()].map((c) => ({ row: c.row, col: c.col, value: c.value })); }

module.exports = { cellsOf, withColumns, STATUSES, DEFAULT_LABELS, normLabel, stamp, carry, summary, missingFixed, topics, labelOf, mergeView, read, write, compare, owns, areas, check, withKept, fontSizes, styleCount, COLUMNS };
