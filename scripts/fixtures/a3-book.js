'use strict';
// A made-up A3 with the commentary layout of a real one (a3-commentary.json: its Compliance and Executive Summary
// columns, placeholder text), for the smoke test and for trying the commentary editor:
//   parts({ formulas })  → { sheetXml, stylesXml } of the A3 sheet (formulas: the complaint counts worked out)
//   workbook(week, month) → a CI-like workbook (.xlsx) with that A3 and a Database sheet showing the week
const { zip } = require('../../src/xlsx');
const fx = require('./a3-commentary.json');

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const colOf = (ref) => [...ref.match(/^[A-Z]+/)[0]].reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0);
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function parts({ formulas = false } = {}) {
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>', ...fx.styles.map((st) => `<font>${st.b ? '<b/>' : ''}${st.u ? '<u/>' : ''}<sz val="${st.sz}"/>${st.color ? `<color rgb="FF${st.color}"/>` : ''}<name val="${esc(st.font)}"/></font>`)];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', ...fx.styles.map((st, i) => `<xf numFmtId="0" fontId="${i + 1}" fillId="0" borderId="0" xfId="0" applyFont="1"${st.h || st.v || st.wrap ? ` applyAlignment="1"><alignment${st.h ? ` horizontal="${st.h}"` : ''}${st.v ? ` vertical="${st.v}"` : ''}${st.wrap ? ' wrapText="1"' : ''}/></xf>` : '/>'}`)];
  const stylesXml = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs></styleSheet>`;
  const byRow = new Map();
  // the top 10 customers against the forecast, as the A3's own tables have them (MTD and YTD, two side by side)
  const top10 = [['B13', 0, 'Customer'], ['E13', 0, '% of FC'], ['G13', 0, 'Missing\nMTD'], ['I13', 0, 'Customer'], ['L13', 0, '% of FC'], ['M13', 0, 'Missing\nMTD'],
    ['B14', 0, 'Albion'], ['E14', 0, 70.5], ['G14', 0, -5.2], ['I14', 0, 'Meridian'], ['L14', 0, 105.2], ['M14', 0, 2.1],
    ['B15', 0, 'Kestrel'], ['E15', 0, 88], ['G15', 0, -1.4], ['I15', 0, 'Nordic Card'], ['L15', 0, 61], ['M15', 0, -20],
    ['B21', 0, 'Customer'], ['E21', 0, '% of FC'], ['G21', 0, 'Missing\nYTD'], ['B22', 0, 'Albion'], ['E22', 0, 76.9], ['G22', 0, -48.7]];
  for (const [ref, st, v] of [['A6', 0, 98.5], ['B7', 0, 'a figure on the left'], ...top10, ...fx.cells]) { const r = Number(ref.match(/\d+$/)[0]); if (!byRow.has(r)) byRow.set(r, []); byRow.get(r).push([ref, st, v]); }
  const sAttr = (st) => (st ? ` s="${st}"` : '');
  const cellX = ([ref, st, v]) => {
    if (formulas && /^(Z|AA|AB)[89]$/.test(ref)) return `<c r="${ref}"${sAttr(st)}><f>0*1</f><v>${v}</v></c>`;
    if (v === null || v === '') return `<c r="${ref}"${sAttr(st)}/>`;
    if (typeof v === 'number') return `<c r="${ref}"${sAttr(st)}><v>${v}</v></c>`;
    return `<c r="${ref}"${sAttr(st)} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  };
  const rowsXml = [...new Set([...Object.keys(fx.rows).map(Number), ...byRow.keys()])].sort((p, q) => p - q)
    .map((r) => `<row r="${r}"${fx.rows[r] ? ` ht="${fx.rows[r]}" customHeight="1"` : ''}>${(byRow.get(r) || []).sort((p, q) => colOf(p[0]) - colOf(q[0])).map(cellX).join('')}</row>`).join('');
  const cols = Object.entries(fx.cols).map(([l, w]) => `<col min="${colOf(l)}" max="${colOf(l)}" width="${w}" customWidth="1"/>`).join('');
  const sheetXml = `<?xml version="1.0"?><worksheet ${NS}><cols><col min="1" max="24" width="9" customWidth="1"/>${cols}</cols><sheetData>${rowsXml}</sheetData><mergeCells count="${fx.merges.length + 1}"><mergeCell ref="A1:C2"/>${fx.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells></worksheet>`;
  return { sheetXml, stylesXml };
}

function workbook(week = 'W2640', month = 'Oct') {
  const x = (s) => Buffer.from(s, 'utf8');
  const { sheetXml, stylesXml } = parts({ formulas: true });
  return zip({
    '[Content_Types].xml': x('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    '_rels/.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': x(`<?xml version="1.0"?><workbook ${NS}><sheets><sheet name="Database" sheetId="1" r:id="rId1"/><sheet name="A3 Weekly Report" sheetId="2" r:id="rId2"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'xl/styles.xml': x(stylesXml),
    'xl/worksheets/sheet1.xml': x(`<?xml version="1.0"?><worksheet ${NS}><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>${esc(month)}</t></is></c><c r="B2" t="inlineStr"><is><t>${esc(week)}</t></is></c></row></sheetData></worksheet>`),
    'xl/worksheets/sheet2.xml': x(sheetXml),
  });
}

module.exports = { parts, workbook };
