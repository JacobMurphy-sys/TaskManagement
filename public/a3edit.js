'use strict';
// 📰 The A3's commentary editor: the Compliance and Executive Summary columns written as sections and topics in a
// form beside the A3, laid out by SITHUB in the template's own boxes (src/a3layout.js). Topics are added, removed,
// moved and made taller or shorter here; the rest of a section stays where it is (a topic taken out leaves blank
// rows at the end of its section, one added takes them). Text is shrunk to fit its box, down to 12pt, then said.
// The figures on the A3 (colours, arrows, faces) are still changed on the A3 itself. Loaded before app.js.
// Week to week: each topic keeps its id, status (new, ongoing, closed: gone next week, once: this week only) and the
// week it was last written (updated). A week starts from the last one's open topics; those not written since show it.
// The labels that are always there (Config) can't be removed or renamed.

const A3ED_MIN_PT = 12;
const a3ed = { touched: new Set(), week: null, doc: null, version: 0, placed: [], fonts: {}, areas: [], overflow: [], fit: {}, focus: null, timer: null, saving: false, again: false, seq: 0, dirty: false };

// a shape's boxes that hold text, in order (as src/a3layout.js's shapeOf): each merge's first cell and each cell not in one
function a3edSlots(x) {
  const covered = new Set();
  for (const [dr, dc, rs, cs] of x.merges) for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) if (i || j) covered.add(`${dr + i},${dc + j}`);
  const slots = [];
  for (const [dr, dc] of x.cells) if (!covered.has(`${dr},${dc}`)) slots.push([dr, dc]);
  for (const [dr, dc] of x.merges) if (!slots.some(([a, b]) => a === dr && b === dc)) slots.push([dr, dc]);
  return slots.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}
const a3edSpan = (x, [dr, dc]) => { const m = x.merges.find((q) => q[0] === dr && q[1] === dc); return m ? { rs: m[2], cs: m[3] } : { rs: 1, cs: 1 }; };
const a3edClone = (o) => JSON.parse(JSON.stringify(o));
const a3edFilled = (v) => v !== null && v !== undefined && v !== '';
const a3edNorm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().replace(/\s*:$/, '').toLowerCase();
const a3edLabelOf = (it) => (it.label === undefined ? '' : it.values[it.label]);
// the labels always on the A3 in a section (Config)
const a3edFixedLabels = (heading) => { const k = Object.keys(a3ed.labels || {}).find((h) => a3edNorm(h) === a3edNorm(heading)); return k ? a3ed.labels[k] : []; };
const a3edIsFixed = (heading, it) => it.kind === 'topic' && a3edFixedLabels(heading).some((l) => a3edNorm(l) === a3edNorm(a3edLabelOf(it)));
const a3edId = () => Math.random().toString(16).slice(2, 12);
// topics without an id or status (read from the A3): ongoing, from this week
function a3edStamp(doc) {
  for (const c of doc.columns || []) for (const s of c.sections || []) if (!s.fixed) for (const it of s.items) if (it.kind === 'topic') { it.id = it.id || a3edId(); it.status = it.status || 'ongoing'; it.since = it.since || a3ed.week; }
  return doc;
}
// 💡 suggestions: the one for a topic (by its section and label; one with no label: the section's first text box), the
// lists for a section; hidden ones remembered for the week on this computer
const a3edHidden = (id) => { try { return (JSON.parse(localStorage.getItem('a3edSuggHidden') || '{}')[a3ed.week] || []).includes(id); } catch { return false; } };
function a3edHide(id) {
  try { const all = JSON.parse(localStorage.getItem('a3edSuggHidden') || '{}'); all[a3ed.week] = [...new Set([...(all[a3ed.week] || []), id])]; for (const w of Object.keys(all)) if (w < a3ed.week.slice(0, 3)) delete all[w]; localStorage.setItem('a3edSuggHidden', JSON.stringify(all)); } catch { /* storage unavailable */ }
}
// (its topic: the section and label it names; on an A3 without that topic, its alternative, e.g. the week's volume
// under Volumes / Quantities where there's no volume story)
function a3edSuggTarget(sec, label, s, it) {
  return a3edNorm(sec) === a3edNorm(s.heading) && (label ? a3edNorm(label) === a3edNorm(a3edLabelOf(it)) : s.items.find((y) => y.kind === 'topic' && y.text !== undefined) === it);
}
function a3edSuggsFor(s, it) {
  if (it.kind !== 'topic' || it.text === undefined) return [];
  const all = a3ed.doc.columns.flatMap((c) => c.sections.filter((x) => !x.fixed).flatMap((x) => x.items.map((y) => [x, y])));
  return (a3ed.sugg || []).filter((x) => !x.items && x.lines?.length && !a3edHidden(x.id) && (a3edSuggTarget(x.section, x.label, s, it)
    || (x.alt && !all.some(([ss, yy]) => yy.kind === 'topic' && yy.text !== undefined && a3edSuggTarget(x.section, x.label, ss, yy)) && a3edSuggTarget(x.alt.section, x.alt.label, s, it))));
}
// a line already in the box (written as it is, whatever the spaces)
const a3edHasLine = (text, line) => String(text ?? '').split(/\n/).some((l) => a3edSameText(l, line));
const a3edSuggList = (s) => (a3ed.sugg || []).find((x) => x.items && a3edNorm(x.section) === a3edNorm(s.heading) && !a3edHidden(x.id)) || null;
const a3edSameText = (a, b) => String(a ?? '').replace(/\s+/g, ' ').trim() === String(b ?? '').replace(/\s+/g, ' ').trim();

// A topic added to a section (laid out as its others), taking blank rows → it, or null when there's nothing to lay it out like
function a3edNewTopic(ci, si, { label = null, text = null, status = 'new' } = {}) {
  const col = a3ed.doc.columns[ci]; const s = col.sections[si];
  const like = s.items.find((x) => x.kind === 'topic' && x.rows === 1 && (!label || x.label !== undefined)) || s.items.find((x) => x.kind === 'topic')
    || col.sections.flatMap((x) => (x.fixed ? [] : x.items)).find((x) => x.kind === 'topic' && x.rows === 1 && x.label !== undefined && x.text !== undefined);
  if (!like) { toast('There\'s no topic to lay a new one out like', 'error'); return null; }
  const it = a3edClone(like); it.values = it.values.map(() => ''); delete it.over;
  Object.assign(it, { id: a3edId(), status, since: a3ed.week, updated: a3ed.week });
  it.values.forEach((_, k) => a3ed.touched.add(`${it.id}:${k}`));
  if (label !== null && it.label !== undefined) it.values[it.label] = label;
  if (text !== null && it.text !== undefined) it.values[it.text] = text;
  const got = a3edTakeGaps(col, si, it.rows);
  const lastTopic = s.items.map((x) => x.kind).lastIndexOf('topic');
  s.items.splice(lastTopic + 1, 0, it);
  if (got < it.rows) toast(`No blank row left in ${col.title}: the column is ${it.rows - got} row${it.rows - got === 1 ? '' : 's'} over until a topic is shortened or removed`, 'error');
  return it;
}

const A3ED_STATUS = [['new', 'New', 'First written this week'], ['ongoing', 'Ongoing', 'Carried on from week to week'], ['closed', 'Closed', 'Shown this week, then it drops off'], ['once', 'This week only', 'Drops off next week (a visitor, a one-off)']];

// A topic made taller (delta > 0) or shorter: the boxes that reach its last row grow or shrink with it, the cells of
// its last row repeated below. → the new item, or null when it can't be (shorter than 1 row, or text in the way).
function a3edStretch(it, delta) {
  const rows = it.rows + delta;
  if (rows < 1 || rows > 30) return null;
  const n = a3edClone(it);
  const slots = a3edSlots(it);
  if (delta > 0) {
    const last = it.cells.filter((c) => c[0] === it.rows - 1);
    for (const m of n.merges) if (m[0] + m[2] === it.rows) m[2] += delta;
    // the text box a single cell: it becomes a box down to the new last row
    const t = it.text !== undefined ? slots[it.text] : null;
    if (t && !n.merges.some((m) => m[0] === t[0] && m[1] === t[1])) n.merges.push([t[0], t[1], rows - t[0], 1]);
    for (let r = it.rows; r < rows; r++) for (const c of last) n.cells.push([r, c[1], c[2]]);
  } else {
    if (n.merges.some((m) => m[0] >= rows)) return null; // a box wholly in the rows going
    for (const m of n.merges) if (m[0] + m[2] > rows) m[2] = rows - m[0];
    n.merges = n.merges.filter((m) => m[2] > 1 || m[3] > 1);
    n.cells = n.cells.filter((c) => c[0] < rows);
  }
  n.rows = rows;
  const after = a3edSlots(n);
  // the boxes keep their order (new ones come after): the values follow; text in a box that goes stops it
  if (delta < 0 && slots.slice(after.length).some((s, i) => a3edFilled(it.values[after.length + i]))) return null;
  n.values = after.map((s, i) => (i < it.values.length ? it.values[i] : ''));
  return n;
}

const a3edGap = (col) => {
  const g = { kind: 'gap', rows: 1, cells: a3edClone(col.spare?.cells || []), merges: [], values: [] };
  g.values = a3edSlots(g).map(() => '');
  return g;
};
const a3edUsed = (col) => col.sections.filter((s) => !s.fixed).reduce((t, s) => t + 1 + s.items.reduce((u, x) => u + x.rows, 0), 0);
const a3edRoom = (col) => (col.bottom - col.top + 1) - col.sections.filter((s) => s.fixed).reduce((t, s) => t + s.rows, 0);

// n blank rows taken for a section that grows: from the end of the section itself, then the sections after it, then
// those before (only blank rows: nothing written is dropped). → how many were found.
function a3edTakeGaps(col, si, n) {
  let got = 0;
  const order = [si, ...col.sections.map((_, k) => k).filter((k) => k > si), ...col.sections.map((_, k) => k).filter((k) => k < si).reverse()];
  for (const k of order) {
    const s = col.sections[k];
    if (s.fixed) continue;
    for (let i = s.items.length - 1; i >= 0 && got < n; i--) {
      const it = s.items[i];
      if (it.kind !== 'gap' || it.values.some(a3edFilled)) continue;
      if (it.rows <= n - got) { got += it.rows; s.items.splice(i, 1); } else { s.items[i] = a3edStretch(it, -(n - got)) || it; got = n; }
    }
    if (got >= n) break;
  }
  return got;
}
// rows given back by a section that shrinks: blank rows at its end, so the sections below stay where they are
const a3edGiveGaps = (col, si, n) => { for (let i = 0; i < n; i++) col.sections[si].items.push(a3edGap(col)); };

// ---- the form ------------------------------------------------------------------------------

async function a3edOpen(snap, model, repaint) {
  const host = $('#a3ed');
  if (!host) return;
  a3ed.snap = snap; a3ed.model = model; a3ed.repaint = repaint; a3ed.left = false; a3ed.dirty = false; a3ed.touched = new Set();
  host.innerHTML = '<div class="muted small" style="padding:12px">Reading the commentary…</div>';
  try { a3edTake(await api.get(`/kpi/commentary/${snap.week}`)); } catch (err) { host.innerHTML = `<div class="kpi-action notice">${esc(err.message)}</div>`; return; }
  // 💡 what SITHUB suggests for the week (offered under its topic or section; never written in by itself)
  a3ed.sugg = [];
  api.get(`/kpi/suggestions/${snap.week}`).then((r) => { if (a3ed.week !== snap.week || a3ed.left) return; a3ed.sugg = (r.suggestions || []).filter((x) => !x.error); a3edRender(); }).catch(() => {});
  a3edRender();
  a3edRefit(true);
  host.oninput = a3edInput;
  host.onclick = (e) => {
    // a section's heading: the A3 brought to it
    // (the heading opens its section and shows it on the A3; only its ▾ folds it away)
    const sum = e.target.closest('summary[data-a3sec]');
    if (sum) {
      const d = sum.parentElement;
      e.preventDefault();
      if (e.target.closest('[data-a3fold]')) { d.open = !d.open; return; }
      d.open = true;
      const [c, s] = sum.dataset.a3sec.split('.').map(Number); a3edShow(a3ed.placed.find((p) => p.c === c && p.s === s && p.i === -1));
      return;
    }
    // a topic (its box, a button on it): the A3 brought to it
    const item = e.target.closest('.a3ed-item[data-key]');
    if (item && !e.target.closest('[data-a3="remove"]')) a3edFocus(item.dataset.key, true);
    a3edClick(e);
  };
  host.onfocusin = (e) => { const k = e.target.closest('[data-key]')?.dataset.key; if (k && k !== a3ed.focus) a3edFocus(k, true); };
  a3edDrag(host);
}

// a reply from the server: the doc, where each part is on the A3 and the A3's cells there
function a3edTake(r) {
  Object.assign(a3ed, { week: r.week, version: r.version, stored: r.stored, placed: r.placed, fonts: r.fonts, areas: r.areas, overflow: r.overflow, stale: r.stale, updated_at: r.updated_at, updated_by: r.updated_by, from_week: r.from_week });
  a3ed.labels = r.labels || {};
  if (!a3ed.dirty) a3ed.doc = a3edStamp(r.doc);
  // the A3 beside it: the commentary's areas as laid out now
  const m = a3ed.model;
  if (m && r.patch?.cells?.length) {
    const inA = (row, col) => r.areas.some((a) => row >= a.top && row <= a.bottom && col >= a.left && col <= a.right);
    const styles = [...m.styles];
    const styleOf = (css) => { let i = styles.indexOf(css); if (i < 0) { i = styles.length; styles.push(css); } return i; };
    const cells = m.cells.filter((c) => !inA(c[0], c[1])).concat(r.patch.cells.filter((c) => inA(c[0], c[1])).map((c) => { const n = [...c]; n[3] = styleOf(r.patch.styles[c[3]]); return n; }));
    const edit = { ...m.edit };
    for (const k of Object.keys(edit)) if (edit[k] === 'c') delete edit[k];
    for (const c of cells) if (inA(c[0], c[1])) edit[xlRef(c[0], c[1])] = 'c';
    for (const col of (a3ed.dirty ? a3ed.doc : r.doc)?.columns || []) for (const s of col.sections || []) for (const it of s.items || []) if (it.writeup) edit[it.writeup.ref] = 'c';
    Object.assign(m, { cells, styles, edit });
    // what was typed in those boxes by hand before is in the commentary now
    if (r.stored && a3ed.snap?.edits) for (const ref of Object.keys(a3ed.snap.edits)) { const mm = ref.match(/^([A-Z]+)(\d+)$/); const col = [...mm[1]].reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0); if (inA(Number(mm[2]), col)) delete a3ed.snap.edits[ref]; }
    a3ed.repaint?.();
  }
}

const a3edKey = (c, s, i) => `${c}.${s}.${i}`;
// the parts in the order the report reads: the volume story (under the volume chart, on the left) first, then Compliance
// and the Executive Summary → [[column, its index in the doc]]
const a3edOrder = (cols) => cols.map((c, i) => [c, i]).sort((a, b) => (a[0].id === 'volume' ? 0 : 1) - (b[0].id === 'volume' ? 0 : 1) || a[1] - b[1]);
function a3edItemHtml(col, ci, s, si, it, i) {
  const key = a3edKey(ci, si, i);
  const tools = `<span class="a3ed-tools">
      <button type="button" class="icon" data-a3="up" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="icon" data-a3="down" title="Move down" ${i === s.items.length - 1 ? 'disabled' : ''}>↓</button>
      ${it.kind === 'topic' ? '<button type="button" class="icon" data-a3="taller" title="One row taller (takes a blank row)">⇕+</button><button type="button" class="icon" data-a3="shorter" title="One row shorter (leaves a blank row)" ' + (it.rows > 1 ? '' : 'disabled') + '>⇕−</button>' : ''}
      <button type="button" class="icon danger" data-a3="remove" title="${it.kind === 'gap' ? 'Remove this blank row (the sections below move up)' : 'Remove this topic (blank rows take its place)'}">✕</button></span>`;
  if (it.kind === 'gap') return `<div class="a3ed-item a3ed-gap" data-key="${key}" draggable="true"><span class="a3ed-handle" title="Drag to move">≡</span><span class="small muted">Blank row${it.rows > 1 ? `s (${it.rows})` : ''}</span><span class="spacer"></span>${tools}</div>`;
  const fit = a3ed.fit[key] || {};
  const slot = (k, cls, ph) => {
    const v = it.values[k] ?? '';
    const multi = cls === 'text';
    const f = fit[k];
    return `<label class="a3ed-${cls}">${multi ? `<textarea data-slot="${k}" rows="${Math.min(8, Math.max(2, String(v).split('\n').length + 1))}" placeholder="${esc(ph)}">${esc(v)}</textarea>` : `<input data-slot="${k}" value="${esc(v)}" placeholder="${esc(ph)}">`}
      ${f && !f.fits ? `<span class="a3ed-fit over">Too long for its box, even at ${A3ED_MIN_PT}pt: shorten it or make the topic taller</span>` : f && f.size < f.base ? `<span class="a3ed-fit shrunk">Made smaller to fit: ${f.size}pt</span>` : ''}</label>`;
  };
  const fixed = a3edIsFixed(s.heading, it);
  let label = it.label !== undefined ? slot(it.label, 'label', 'Label') : '';
  if (fixed) label = label.replace('<input ', '<input readonly title="Always on the A3 (the fixed labels on Config)" ');
  const text = it.text !== undefined ? slot(it.text, 'text', 'Text') : '';
  const stale = it.updated && String(it.updated).toUpperCase() !== a3ed.week;
  const status = fixed ? '<span class="a3ed-status small muted" title="Always on the A3 (the fixed labels on Config): carried on every week">Always there</span>'
    : `<select class="a3ed-status" data-a3s title="What happens to it next week">${A3ED_STATUS.map(([v, l, t]) => `<option value="${v}" ${it.status === v ? 'selected' : ''} title="${t}">${l}</option>`).join('')}</select>`;
  return `<div class="a3ed-item${a3ed.focus === key ? ' on' : ''}${stale ? ' stale' : ''}${it.status === 'closed' || it.status === 'once' ? ' ending' : ''}" data-key="${key}" draggable="true">
      <div class="a3ed-row"><span class="a3ed-handle" title="Drag to move">≡</span>${label || (text ? '' : slot(0, 'label', 'Label'))}<span class="spacer"></span><span class="small muted">${it.rows} row${it.rows === 1 ? '' : 's'}</span>${fixed ? tools.replace('data-a3="remove"', 'data-a3="remove" disabled') : tools}</div>
      ${text}${a3edSuggsFor(s, it).map((sg) => `<div class="a3ed-sugg"><div class="a3ed-sugg-head small"><b>Suggested</b> <span class="muted">${esc(sg.source)}${a3edNorm(sg.section) === a3edNorm(s.heading) ? '' : ` (for ${esc(sg.title)})`}</span><span class="spacer"></span>
          <button type="button" class="icon" data-a3="sugg-hide" data-sid="${esc(sg.id)}" title="Not for this week">✕</button></div>
          ${sg.lines.map((line, k) => `<div class="a3ed-sugg-row"><span class="a3ed-sugg-text">${esc(line)}</span>${a3edHasLine(it.values[it.text], line)
            ? `<span class="small a3ed-ok" title="It's in the box">in the box</span><button type="button" class="small" data-a3="sugg-unline" data-sid="${esc(sg.id)}" data-line="${k}" title="Take this line out of the box again">Remove</button>`
            : `<button type="button" class="small" data-a3="sugg-line" data-sid="${esc(sg.id)}" data-line="${k}" title="Add this line to the box (under what's there)">+ Add</button>`}</div>`).join('')}</div>`).join('')}
      <div class="a3ed-meta small">${status}
        ${stale ? `<span class="a3ed-stale" title="Carried on from ${esc(it.updated)} and not written since">Not updated since ${esc(it.updated)}</span><button type="button" class="small" data-a3="same" title="Nothing new: keep it as it is for ${esc(a3ed.week)}">No change ✓</button>` : ''}
        <span class="spacer"></span>${it.id && it.since && String(it.since).toUpperCase() !== a3ed.week ? `<button type="button" class="link small" data-a3="history" title="What it said each week">since ${esc(it.since)} · history</button>` : ''}</div></div>`;
}

function a3edRender() {
  const host = $('#a3ed');
  const doc = a3ed.doc;
  if (!host || !doc) return;
  const keep = document.activeElement && host.contains(document.activeElement) ? { key: document.activeElement.closest('[data-key]')?.dataset.key, slot: document.activeElement.dataset.slot, pos: document.activeElement.selectionStart } : null;
  if (!doc.columns?.length) { host.innerHTML = `<div class="kpi-action notice">This A3 has no commentary columns to write in${doc.errors ? `: ${esc(doc.errors.join('; '))}` : ''}.</div>`; return; }
  const over = (ci, si) => a3ed.overflow.find((o) => o.column === doc.columns[ci].id && o.section === doc.columns[ci].sections[si].heading);
  host.innerHTML = `<div class="a3ed-head"><b>Commentary · ${esc(a3ed.week)}</b><span class="spacer"></span><span class="small muted" id="a3ed-state">${a3ed.stored ? `saved${a3ed.updated_by ? ` by ${esc(a3ed.updated_by)}` : ''} ${esc(fmtDateTime(a3ed.updated_at))}` : 'as on the A3 — saved once you change something'}</span></div>
    ${a3ed.stale ? `<div class="kpi-action notice small">The commentary saved for this week no longer fits its A3 (${esc(a3ed.stale)}), so it's shown as the A3 has it. Saving replaces it.</div>` : ''}
    <div class="a3ed-actions">${a3ed.from_week ? `<button type="button" class="small${a3ed.stored ? '' : ' primary'}" data-a3="copy" title="Start this week from ${esc(a3ed.from_week)}'s topics: the open ones carry on (closed ones and those for that week only drop off); the figures stay this week's">⇩ Carry on from ${esc(a3ed.from_week)}</button>` : ''}
      ${a3ed.stored ? '<button type="button" class="small link danger" data-a3="reset" title="Forget what was written here: back to the A3\'s own text and the changes made on it by hand">Back to the A3 as it was</button>' : ''}</div>
    ${a3edOrder(doc.columns).map(([col, ci]) => {
      const used = a3edUsed(col); const room = a3edRoom(col);
      const blank = col.sections.filter((s) => !s.fixed).reduce((t, s) => t + s.items.filter((x) => x.kind === 'gap').reduce((u, x) => u + x.rows, 0), 0);
      return `<section class="a3ed-col"><div class="a3ed-colhead"><h3>${esc(col.title)}</h3><span class="spacer"></span>
          <span class="a3ed-meter${used > room ? ' over' : ''}" title="Rows written (headings and topics) and blank, of the rows this column has">${used - blank} of ${room} rows used${blank ? ` · ${blank} blank` : ''}${used > room ? ` · ${used - room} too many` : ''}</span></div>
        ${col.sections.map((s, si) => {
          if (s.fixed) {
            const wus = s.items.filter((it) => it.writeup);
            if (!wus.length) return `<details class="a3ed-sec kept"><summary><b>${esc(s.heading)}</b> <span class="small muted">figures, kept as worked out</span></summary></details>`;
            // 📝 the complaints written up from Salesforce: corrected here (the counts beside them stay worked out)
            return `<details class="a3ed-sec" open><summary><b>${esc(s.heading)}</b> <span class="small muted">counts kept as worked out</span></summary><div class="a3ed-items">${wus.map((it) => {
              const ref = it.writeup.ref; const v = it.values[it.writeup.slot] ?? ''; const changed = a3ed.snap?.edits?.[ref]?.text !== null && a3ed.snap?.edits?.[ref]?.text !== undefined;
              const f = a3ed.wuFit?.[ref];
              return `<div class="a3ed-item a3ed-wu${a3ed.focus === `wu:${ref}` ? ' on' : ''}" data-wu="${esc(ref)}"><div class="a3ed-row"><b>Written up from Salesforce</b><span class="spacer"></span><span class="small muted">${changed ? 'changed here' : 'as the export has it'}</span></div>
                <label class="a3ed-text"><textarea data-wu-text rows="${Math.min(8, Math.max(2, String(v).split('\n').length + 1))}" placeholder="No complaints opened this week">${esc(v)}</textarea>
                ${f && !f.fits ? `<span class="a3ed-fit over">Too long for its box, even at ${A3ED_MIN_PT}pt: shorten it</span>` : f && f.size < f.base ? `<span class="a3ed-fit shrunk">Made smaller to fit: ${f.size}pt</span>` : ''}</label>
                <div class="a3ed-meta small"><button type="button" class="small" data-a3="wu-refill" ${changed ? '' : 'disabled'} title="Put back what the Salesforce export says (the cases opened this week)">↻ Fill again from Salesforce</button></div></div>`;
            }).join('')}</div></details>`;
          }
          const topics = s.items.filter((x) => x.kind === 'topic').length;
          const notUpd = s.items.filter((x) => x.kind === 'topic' && x.updated && String(x.updated).toUpperCase() !== a3ed.week && x.values.some(a3edFilled)).length;
          const missing = a3edFixedLabels(s.heading).filter((l) => !s.items.some((x) => x.kind === 'topic' && a3edNorm(a3edLabelOf(x)) === a3edNorm(l)));
          const bad = s.items.some((x, i) => Object.values(a3ed.fit[a3edKey(ci, si, i)] || {}).some((f) => !f.fits));
          const o = over(ci, si);
          return `<details class="a3ed-sec" data-sec="${ci}.${si}" ${store.get(`a3edSec:${col.id}:${s.heading}`, true) ? 'open' : ''}>
            <summary data-a3sec="${ci}.${si}" title="Show it on the A3"><button type="button" class="icon a3ed-fold" data-a3fold title="Fold away / open">▾</button><b>${esc(s.heading)}</b> <span class="small muted">${topics} topic${topics === 1 ? '' : 's'}${notUpd ? ` · <span class="a3ed-stale">${notUpd} not updated</span>` : ''}</span>
              ${o ? `<span class="chip overdue">${o.rows} row${o.rows === 1 ? '' : 's'} too many: shorten or remove a topic</span>` : bad ? '<span class="chip overdue">text too long</span>' : '<span class="small a3ed-ok">fits</span>'}</summary>
            ${(() => {
              const sl = a3edSuggList(s);
              if (!sl || !sl.items.length) return '';
              const rows = sl.items.map((x, k) => {
                const have = s.items.find((y) => y.kind === 'topic' && a3edNorm(a3edLabelOf(y)) === a3edNorm(x.label));
                const same = have && have.text !== undefined && a3edSameText(have.values[have.text], x.text);
                return `<div class="a3ed-sugg-row"><span><b>${esc(x.label)}</b> <span class="muted">→</span> ${esc(x.text)}</span>
                  ${same ? '<span class="small a3ed-ok" title="The A3 says this already">on the A3</span>' : `<button type="button" class="small" data-a3="sugg-item" data-sec="${ci}.${si}" data-i="${k}" title="${have ? 'Bring its topic up to date' : 'Add it as a topic (takes a blank row)'}">${have ? 'Update' : 'Add'}</button>`}</div>`;
              }).join('');
              return `<div class="a3ed-sugg a3ed-sugg-list"><div class="a3ed-sugg-head small"><b>Suggested</b> <span class="muted">${esc(sl.source)}${sl.more ? ` (and ${sl.more} more)` : ''}</span><span class="spacer"></span><button type="button" class="icon" data-a3="sugg-hide" data-sid="${esc(sl.id)}" title="Not for this week">✕</button></div>${rows}</div>`;
            })()}
            <div class="a3ed-items" data-sec="${ci}.${si}">${s.items.map((it, i) => a3edItemHtml(col, ci, s, si, it, i)).join('')}</div>
            <div class="a3ed-add">${missing.map((l) => `<button type="button" class="small" data-a3="add" data-sec="${ci}.${si}" data-label="${esc(l)}" title="Always on the A3 (Config), missing here">+ ${esc(l)}</button>`).join('')}<button type="button" class="small" data-a3="add" data-sec="${ci}.${si}">+ Add a topic</button><button type="button" class="small link" data-a3="gap" data-sec="${ci}.${si}" title="A blank row at the end of this section">+ Blank row</button></div></details>`;
        }).join('')}</section>`;
    }).join('')}`;
  for (const d of $$('details.a3ed-sec[data-sec]', host)) d.addEventListener('toggle', () => { const [ci, si] = d.dataset.sec.split('.').map(Number); store.set(`a3edSec:${doc.columns[ci].id}:${doc.columns[ci].sections[si].heading}`, d.open); });
  if (keep?.key) {
    const el = $(`[data-key="${keep.key}"] [data-slot="${keep.slot}"]`, host);
    if (el) { el.focus(); try { el.setSelectionRange(keep.pos, keep.pos); } catch { /* not text */ } }
  }
}

const a3edAt = (key) => { const [c, s, i] = key.split('.').map(Number); return { c, s, i, col: a3ed.doc.columns[c], sec: a3ed.doc.columns[c].sections[s], it: a3ed.doc.columns[c].sections[s].items[i] }; };

// the boxes of a topic on the A3 as laid out now: [{ slot, row, col, rs, cs, s }]
function a3edBoxes(key) {
  const { c, s, i, col, it } = a3edAt(key);
  const p = a3ed.placed.find((x) => x.c === c && x.s === s && x.i === i);
  if (!p || !it) return [];
  return a3edSlots(it).map(([dr, dc], k) => ({ slot: k, row: p.row + dr, col: col.left + dc, ...a3edSpan(it, [dr, dc]), s: it.cells.find((q) => q[0] === dr && q[1] === dc)?.[2] }));
}

// Text fitted to its box: the size it takes (from its style's own, by half points, down to 12pt), or that it doesn't fit.
// all: every topic (after the layout changed), else only key's. Sizes that change are saved.
function a3edRefit(all, key = null) {
  const m = a3ed.model; const doc = a3ed.doc;
  if (!m || !doc) return;
  let changed = false;
  const keys = all ? doc.columns.flatMap((col, ci) => col.sections.flatMap((s, si) => (s.fixed ? [] : s.items.map((_, i) => a3edKey(ci, si, i))))) : [key];
  for (const k of keys) {
    const { it } = a3edAt(k);
    if (!it || it.kind !== 'topic') continue;
    const fit = {};
    for (const b of a3edBoxes(k)) {
      const v = it.values[b.slot];
      const cell = m.cells.find((x) => x[0] === b.row && x[1] === b.col);
      // a box that doesn't wrap (a label) runs on into the empty cells beside it, as in Excel: left as it is
      if (cell && !(m.styles[cell[3]] || '').includes('pre-wrap')) continue;
      // only text written here (or given a size before) is fitted: the A3's own is left as the template has it
      if (!a3ed.touched.has(`${it.id}:${b.slot}`) && !it.over?.[b.slot]?.size) continue;
      if (!cell || typeof v !== 'string' || !v) { if (it.over?.[b.slot]?.size) { delete it.over[b.slot].size; changed = true; } continue; }
      const base = a3ed.fonts[b.s] || 11;
      const f = kpiFitText(m, [b.row, b.col, v, cell[3], b.rs, b.cs], v, base);
      const size = Math.max(Math.min(base, A3ED_MIN_PT), f.size);
      const fits = f.fits && f.size >= Math.min(base, A3ED_MIN_PT);
      fit[b.slot] = { size, base, fits };
      const want = size < base ? size : undefined;
      const cur = it.over?.[b.slot]?.size;
      if (want !== cur) {
        it.over = it.over || {};
        if (want === undefined) { delete it.over[b.slot].size; if (!Object.keys(it.over[b.slot]).length) delete it.over[b.slot]; } else it.over[b.slot] = { ...(it.over[b.slot] || {}), size: want };
        if (!Object.keys(it.over).length) delete it.over;
        changed = true;
      }
      // on the A3 beside it, as it'll be
      const el = $(`#kpi-sheet [data-cell="${b.row}:${b.col}"]`);
      if (el) { const span = el.querySelector('span'); if (span) span.textContent = v; else el.innerHTML = `<span>${esc(v)}</span>`; el.style.fontSize = size < base ? `${size}pt` : ''; }
    }
    a3ed.fit[k] = fit;
  }
  if (changed) a3edSave(all ? 0 : 600);
  return changed;
}

// ---- changes -------------------------------------------------------------------------------

function a3edSave(delay = 700) {
  a3ed.dirty = true; a3ed.seq++;
  clearTimeout(a3ed.timer);
  const st = $('#a3ed-state'); if (st) st.textContent = 'not saved yet';
  a3ed.timer = setTimeout(a3edSaveNow, delay);
}
// 📝 the complaints written up: fitted to their box (as the commentary, down to 12pt) and saved as a change on the A3
function a3edWuFind(ref) {
  for (const c of a3ed.doc?.columns || []) for (const s of c.sections || []) for (const it of s.items || []) if (it.writeup?.ref === ref) return it;
  return null;
}
function a3edWuInput(t) {
  const ref = t.closest('[data-wu]').dataset.wu; const it = a3edWuFind(ref);
  if (!it) return;
  it.values[it.writeup.slot] = t.value;
  t.rows = Math.min(8, Math.max(2, t.value.split('\n').length + 1));
  const m = a3ed.model; const cell = m?.cells.find((x) => xlRef(x[0], x[1]) === ref);
  let size = null;
  if (cell && t.value) {
    const [dr, dc] = a3edSlots(it)[it.writeup.slot]; const base = a3ed.fonts[it.cells.find((q) => q[0] === dr && q[1] === dc)?.[2]] || 11;
    const f = kpiFitText(m, [cell[0], cell[1], t.value, cell[3], cell[4], cell[5]], t.value, base);
    const sz = Math.max(Math.min(base, A3ED_MIN_PT), f.size);
    a3ed.wuFit = { ...(a3ed.wuFit || {}), [ref]: { size: sz, base, fits: f.fits && f.size >= Math.min(base, A3ED_MIN_PT) } };
    if (sz < base) size = sz;
    const el = $(`#kpi-sheet [data-cell="${cell[0]}:${cell[1]}"]`);
    if (el) { const span = el.querySelector('span'); if (span) span.textContent = t.value; else el.innerHTML = `<span>${esc(t.value)}</span>`; el.style.fontSize = size ? `${size}pt` : ''; }
  }
  const label = t.closest('label'); label.querySelector('.a3ed-fit')?.remove();
  const f = a3ed.wuFit?.[ref];
  if (f && !f.fits) label.insertAdjacentHTML('beforeend', `<span class="a3ed-fit over">Too long for its box, even at ${A3ED_MIN_PT}pt: shorten it</span>`);
  else if (f && f.size < f.base) label.insertAdjacentHTML('beforeend', `<span class="a3ed-fit shrunk">Made smaller to fit: ${f.size}pt</span>`);
  clearTimeout(a3ed.wuTimer);
  if ($('#a3ed-state')) $('#a3ed-state').textContent = 'not saved yet';
  a3ed.wuPending = { ref, text: t.value, size };
  a3ed.wuTimer = setTimeout(a3edWuSave, 700);
}
async function a3edWuSave() {
  clearTimeout(a3ed.wuTimer);
  const p = a3ed.wuPending; if (!p) return;
  a3ed.wuPending = null;
  try {
    const edits = await api.put(`/kpi/edits/${a3ed.week}`, { ref: p.ref, text: p.text, size: p.size });
    if (a3ed.snap) a3ed.snap.edits = edits;
    if ($('#a3ed-state')) $('#a3ed-state').textContent = 'saved';
    const card = $(`#a3ed [data-wu="${p.ref}"]`);
    if (card) { const st = card.querySelector('.a3ed-row .muted'); if (st) st.textContent = 'changed here'; const rb = card.querySelector('[data-a3="wu-refill"]'); if (rb) rb.disabled = false; }
  } catch (err) { toast(err.message, 'error'); }
}

// (the save itself: what's written sent now; the A3 beside it updated from the reply, while the editor is still open)
async function a3edSaveNow() {
  {
    clearTimeout(a3ed.timer);
    if (a3ed.saving) { a3ed.again = true; return; }
    if (!a3ed.dirty) return;
    a3ed.saving = true;
    let done; a3ed.saved = new Promise((r) => { done = r; });
    const seq = a3ed.seq;
    if ($('#a3ed-state')) $('#a3ed-state').textContent = 'saving…';
    try {
      const r = await api.put(`/kpi/commentary/${a3ed.week}`, { doc: a3ed.doc, version: a3ed.version });
      const layoutChanged = JSON.stringify(r.placed) !== JSON.stringify(a3ed.placed);
      a3ed.dirty = a3ed.seq !== seq; // typed on while it was saving: what's here is newer
      a3edTake(r);
      if (a3ed.snap) a3ed.snap.commentary = { ...(a3ed.snap.commentary || {}), stored: true, overflow: r.overflow };
      if ($('#a3ed-state')) $('#a3ed-state').textContent = `saved ${fmtDateTime(r.updated_at)}`;
      if (layoutChanged || r.overflow.length !== a3ed.lastOver) { a3ed.lastOver = r.overflow.length; a3edRender(); }
      a3edRefit(true);
      a3edMark();
    } catch (err) {
      toast(err.message, 'error');
      if ($('#a3ed-state')) $('#a3ed-state').textContent = 'not saved';
      if (/changed .* since you opened it/.test(err.message)) { a3ed.dirty = false; if (!a3ed.left) await route(); }
    } finally {
      a3ed.saving = false;
      if (a3ed.again) { a3ed.again = false; a3ed.dirty = true; await a3edSaveNow(); }
      done();
    }
  }
}

// Leaving the editor (Done editing, another tab, week or page): what's not saved yet is saved now, and the editor lets
// go of the page (a reply coming back after doesn't touch the next one). → a promise, settled once it's saved.
async function a3edFlush() {
  a3ed.left = true; a3ed.repaint = null; a3ed.model = null; a3ed.focus = null;
  $('#a3ed-hist')?.remove();
  clearTimeout(a3ed.timer);
  await a3edWuSave();
  if (a3ed.saving) await a3ed.saved;
  if (a3ed.dirty) await a3edSaveNow();
}

// a structural change: the form drawn again and saved straight away (the A3 follows when it's back)
function a3edChanged() { a3edRender(); a3edSave(0); }

function a3edInput(e) {
  const wt = e.target.closest('[data-wu-text]');
  if (wt) { a3edWuInput(wt); return; }
  const st = e.target.closest('[data-a3s]');
  if (st) { const { it } = a3edAt(st.closest('[data-key]').dataset.key); it.status = st.value; a3edRender(); a3edSave(0); return; }
  const t = e.target.closest('[data-slot]');
  if (!t) return;
  const key = t.closest('[data-key]').dataset.key;
  const { it } = a3edAt(key);
  if (it.kind === 'topic' && it.updated !== a3ed.week) { it.updated = a3ed.week; const card = t.closest('.a3ed-item'); card.classList.remove('stale'); card.querySelector('.a3ed-stale')?.remove(); card.querySelector('[data-a3="same"]')?.remove(); }
  const old = it.values[Number(t.dataset.slot)];
  a3ed.touched.add(`${it.id}:${t.dataset.slot}`);
  it.values[Number(t.dataset.slot)] = typeof old === 'number' && t.value.trim() !== '' && Number.isFinite(Number(t.value)) ? Number(t.value) : t.value;
  if (t.tagName === 'TEXTAREA') { t.rows = Math.min(8, Math.max(2, t.value.split('\n').length + 1)); }
  a3edRefit(false, key);
  // the fit note under the box
  const f = a3ed.fit[key]?.[Number(t.dataset.slot)];
  const label = t.closest('label'); label.querySelector('.a3ed-fit')?.remove();
  if (f && !f.fits) label.insertAdjacentHTML('beforeend', `<span class="a3ed-fit over">Too long for its box, even at ${A3ED_MIN_PT}pt: shorten it or make the topic taller</span>`);
  else if (f && f.size < f.base) label.insertAdjacentHTML('beforeend', `<span class="a3ed-fit shrunk">Made smaller to fit: ${f.size}pt</span>`);
  a3edSave();
}

async function a3edClick(e) {
  const b = e.target.closest('[data-a3]');
  if (!b) return;
  const what = b.dataset.a3;
  if (what === 'copy') {
    if (a3ed.stored && !confirm(`Start ${a3ed.week}'s commentary again from ${a3ed.from_week}'s topics? What's written for ${a3ed.week} so far is replaced. The figures stay this week's.`)) return;
    try {
      a3ed.dirty = false;
      const r = await api.post(`/kpi/commentary/${a3ed.week}/copy`, { from: a3ed.from_week });
      a3edTake(r); a3edRender(); a3edRefit(true);
      toast(`Carried on from ${a3ed.from_week}${r.dropped?.length ? ` · ${r.dropped.length} closed or one-week topic${r.dropped.length === 1 ? '' : 's'} dropped off` : ''}`);
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (what === 'reset') {
    if (!confirm(`Forget the commentary written for ${a3ed.week}? The A3 goes back to its own text and the changes made on it by hand before.`)) return;
    try { await api.del(`/kpi/commentary/${a3ed.week}`); a3ed.dirty = false; toast('Back to the A3 as it was'); await route(); } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (what === 'add' || what === 'gap') {
    const [ci, si] = b.dataset.sec.split('.').map(Number);
    const col = a3ed.doc.columns[ci]; const s = col.sections[si];
    let it;
    if (what === 'gap') { it = a3edGap(col); s.items.push(it); } else {
      // laid out as the section's topics are: its first one-row topic (else its first), empty
      it = a3edNewTopic(ci, si, { label: b.dataset.label ? `${b.dataset.label}:` : null, status: b.dataset.label ? 'ongoing' : 'new' });
      if (!it) return;
    }
    a3ed.focus = a3edKey(ci, si, s.items.indexOf(it));
    a3edChanged();
    setTimeout(() => $(`#a3ed [data-key="${a3ed.focus}"] ${b.dataset.label ? 'textarea' : '[data-slot]'}`)?.focus(), 30);
    return;
  }
  if (what === 'wu-refill') {
    const ref = b.closest('[data-wu]').dataset.wu;
    if (!confirm('Put back the complaints as the Salesforce export writes them up? What was changed here goes.')) return;
    try {
      clearTimeout(a3ed.wuTimer); a3ed.wuPending = null;
      const edits = await api.put(`/kpi/edits/${a3ed.week}`, { ref, text: null });
      if (a3ed.snap) a3ed.snap.edits = edits;
      delete a3ed.wuFit?.[ref];
      a3edTake(await api.get(`/kpi/commentary/${a3ed.week}`)); a3edRender(); a3ed.repaint?.();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  // 💡 a suggestion: hidden for the week, or a list's item added (or its topic brought up to date)
  if (what === 'sugg-hide') { a3edHide(b.dataset.sid); a3edRender(); return; }
  if (what === 'sugg-item') {
    const [ci, si] = b.dataset.sec.split('.').map(Number);
    const sec = a3ed.doc.columns[ci].sections[si];
    const x = a3edSuggList(sec)?.items[Number(b.dataset.i)];
    if (!x) return;
    const have = sec.items.find((y) => y.kind === 'topic' && a3edNorm(a3edLabelOf(y)) === a3edNorm(x.label));
    if (have) { if (have.text !== undefined) { have.values[have.text] = x.text; a3ed.touched.add(`${have.id}:${have.text}`); } have.updated = a3ed.week; a3ed.focus = a3edKey(ci, si, sec.items.indexOf(have)); } else {
      const it = a3edNewTopic(ci, si, { label: x.label, text: x.text });
      if (!it) return;
      a3ed.focus = a3edKey(ci, si, sec.items.indexOf(it));
    }
    a3edChanged(); return;
  }
  const key = b.closest('[data-key]')?.dataset.key;
  if (!key) return;
  const { c, s: si, i, col, sec, it } = a3edAt(key);
  if (what === 'sugg-line') {
    const sg = a3edSuggsFor(sec, it).find((x) => x.id === b.dataset.sid); const line = sg?.lines[Number(b.dataset.line)];
    if (!line) return;
    const cur = String(it.values[it.text] ?? '').replace(/\s+$/, '');
    if (!a3edHasLine(cur, line)) it.values[it.text] = cur ? `${cur}\n${line}` : line;
    a3ed.touched.add(`${it.id}:${it.text}`);
    it.updated = a3ed.week; a3ed.focus = key;
    a3edChanged(); return;
  }
  // a suggested line added, taken out again (wherever it is in the box; the rest stays as written)
  if (what === 'sugg-unline') {
    const sg = a3edSuggsFor(sec, it).find((x) => x.id === b.dataset.sid); const line = sg?.lines[Number(b.dataset.line)];
    if (!line) return;
    it.values[it.text] = String(it.values[it.text] ?? '').split(/\n/).filter((l) => !a3edSameText(l, line)).join('\n').replace(/^\n+|\n+$/g, '');
    a3ed.touched.add(`${it.id}:${it.text}`);
    it.updated = a3ed.week; a3ed.focus = key;
    a3edChanged(); return;
  }
  if (what === 'same') { it.updated = a3ed.week; a3edRender(); a3edSave(0); return; }
  if (what === 'history') { a3edHistory(it, b); return; }
  if (what === 'remove') {
    if (it.kind === 'topic' && it.values.some(a3edFilled) && !confirm('Remove this topic and what\'s written in it?')) return;
    sec.items.splice(i, 1);
    if (it.kind === 'topic') a3edGiveGaps(col, si, it.rows);
    a3ed.focus = null;
  } else if (what === 'up' || what === 'down') {
    const j = what === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= sec.items.length) return;
    [sec.items[i], sec.items[j]] = [sec.items[j], sec.items[i]];
    a3ed.focus = a3edKey(c, si, j);
  } else if (what === 'taller' || what === 'shorter') {
    const n = a3edStretch(it, what === 'taller' ? 1 : -1);
    if (!n) { toast(what === 'taller' ? 'It can\'t be made taller' : 'It can\'t be made shorter: there\'s text in the row that would go', 'error'); return; }
    sec.items[i] = n;
    if (what === 'taller') { if (!a3edTakeGaps(col, si, 1)) toast(`No blank row left in ${col.title}: the column is a row over until a topic is shortened or removed`, 'error'); } else a3edGiveGaps(col, si, 1);
  } else return;
  a3edChanged();
}

// dragging a topic (by its ≡) to another place in its section
function a3edDrag(host) {
  let from = null;
  host.addEventListener('dragstart', (e) => {
    const item = e.target.closest?.('.a3ed-item');
    if (!item || ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) && item.contains(document.activeElement)) { e.preventDefault(); return; }
    from = item.dataset.key; e.dataTransfer.effectAllowed = 'move'; item.classList.add('dragging');
  });
  host.addEventListener('dragend', () => { from = null; $$('.a3ed-item.dragging, .a3ed-item.drop', host).forEach((x) => x.classList.remove('dragging', 'drop')); });
  host.addEventListener('dragover', (e) => {
    const to = e.target.closest?.('.a3ed-item');
    if (!from || !to || to.dataset.key.split('.').slice(0, 2).join('.') !== from.split('.').slice(0, 2).join('.')) return;
    e.preventDefault(); $$('.a3ed-item.drop', host).forEach((x) => x.classList.remove('drop')); to.classList.add('drop');
  });
  host.addEventListener('drop', (e) => {
    const to = e.target.closest?.('.a3ed-item');
    if (!from || !to) return;
    e.preventDefault();
    const a = a3edAt(from); const j = Number(to.dataset.key.split('.')[2]);
    if (to.dataset.key.split('.').slice(0, 2).join('.') !== from.split('.').slice(0, 2).join('.') || j === a.i) return;
    const [moved] = a.sec.items.splice(a.i, 1);
    a.sec.items.splice(j, 0, moved);
    a3ed.focus = a3edKey(a.c, a.s, j);
    from = null;
    a3edChanged();
  });
}

// ---- the A3 beside it ----------------------------------------------------------------------

// the topic being written: its boxes outlined on the A3; scroll=true also brings the A3 to it
function a3edFocus(key, scroll = true) {
  a3ed.focus = key;
  $$('#a3ed .a3ed-item.on').forEach((x) => x.classList.toggle('on', x.dataset.key === key));
  $(`#a3ed [data-key="${key}"]`)?.classList.add('on');
  a3edMark(scroll);
}
function a3edMark(scroll = false) {
  $$('#kpi-sheet .a3ed-on').forEach((x) => x.classList.remove('a3ed-on'));
  if (!a3ed.focus || !a3ed.doc) return;
  const els = [];
  for (const b of a3edBoxes(a3ed.focus)) { const el = $(`#kpi-sheet [data-cell="${b.row}:${b.col}"]`); if (el) { el.classList.add('a3ed-on'); els.push(el); } }
  if (scroll && els.length) a3edCentre(els[0], els);
}
// the A3 scrolled so a cell is in the middle of what's shown: up and down (page and A3), and across. The A3 scrolls
// sideways in its own box, so the boxes given (a topic's, or a heading's row across its column) are centred in it, or
// their left edge shown when they're wider than the box.
function a3edCentre(el, span = [el]) {
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
  const wrap = el.closest('#kpi-wrap'); if (!wrap || wrap.scrollWidth <= wrap.clientWidth) return;
  const rs = span.map((x) => x.getBoundingClientRect()); const w = wrap.getBoundingClientRect();
  const L = Math.min(...rs.map((r) => r.left)); const R = Math.max(...rs.map((r) => r.right));
  const at = wrap.scrollLeft + (L - w.left - wrap.clientLeft);
  const left = R - L <= wrap.clientWidth ? at - (wrap.clientWidth - (R - L)) / 2 : at - 16;
  wrap.scrollTo({ left: Math.max(0, Math.min(wrap.scrollWidth - wrap.clientWidth, Math.round(left))), behavior: 'smooth' });
}
// a heading or topic as placed ({ c, row }): the A3 brought to it
function a3edShow(p) {
  if (!p) return;
  const el = $(`#kpi-sheet [data-cell="${p.row}:${a3ed.doc.columns[p.c].left}"]`) || $$('#kpi-sheet [data-cell]').find((x) => { const [r, c] = x.dataset.cell.split(':').map(Number); return r === p.row && c >= a3ed.doc.columns[p.c].left && c <= a3ed.doc.columns[p.c].right; });
  const col = a3ed.doc.columns[p.c];
  const row = $$('#kpi-sheet [data-cell]').filter((x) => { const [r, c] = x.dataset.cell.split(':').map(Number); return r === p.row && c >= col.left && c <= col.right; });
  if (el) { a3edCentre(el, row.length ? row : [el]); el.classList.add('a3ed-flash'); setTimeout(() => el.classList.remove('a3ed-flash'), 900); }
}

// a topic's history: what it said each week it was on the A3
async function a3edHistory(it, btn) {
  $('#a3ed-hist')?.remove();
  let rows = [];
  try { rows = await api.get(`/kpi/commentary-topic/${encodeURIComponent(it.id)}`); } catch (err) { toast(err.message, 'error'); return; }
  const pop = document.createElement('div');
  pop.id = 'a3ed-hist'; pop.className = 'kpi-pop card a3ed-hist';
  const st = (v) => A3ED_STATUS.find(([k]) => k === v)?.[1] || '';
  pop.innerHTML = `<div class="row"><b>${esc(String(a3edLabelOf(it) || 'Topic').trim())}</b><span class="spacer"></span><button class="small" data-close>Close</button></div>
    ${rows.length ? rows.map((r) => `<div class="a3ed-hrow"><div class="small muted">${esc(r.week)} · ${esc(st(r.status))}${r.updated && r.updated !== r.week ? ` · <span class="a3ed-stale">as in ${esc(r.updated)}</span>` : ''}</div><div>${r.text ? esc(r.text) : '<i class="muted">empty</i>'}</div></div>`).join('') : '<div class="small muted">Only this week so far.</div>'}`;
  document.body.append(pop);
  const rr = btn.getBoundingClientRect();
  pop.style.width = '380px'; pop.style.left = `${Math.max(8, Math.min(rr.left, window.innerWidth - 390))}px`;
  pop.style.top = `${Math.max(8, Math.min(rr.bottom + 6, window.innerHeight - pop.offsetHeight - 8))}px`;
  const close = () => { pop.remove(); document.removeEventListener('mousedown', out, true); };
  const out = (e) => { if (!pop.contains(e.target)) close(); };
  pop.querySelector('[data-close]').onclick = close;
  setTimeout(() => document.addEventListener('mousedown', out, true));
}

// a box of the commentary clicked on the A3: its topic in the form
function a3edFromSheet(row, col) {
  const doc = a3ed.doc;
  if (!doc) return false;
  // the complaints written up
  if (a3edWuFind(xlRef(row, col))) {
    const el = $(`#a3ed [data-wu="${xlRef(row, col)}"]`);
    $$('#a3ed .a3ed-item.on').forEach((x) => x.classList.remove('on')); el?.classList.add('on');
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => $('textarea', el)?.focus({ preventScroll: true }), 250); }
    return true;
  }
  const p = a3ed.placed.find((x) => { const c = doc.columns[x.c]; return row >= x.row && row < x.row + x.rows && col >= c.left && col <= c.right; });
  if (!p) return false;
  const key = a3edKey(p.c, p.s, p.i < 0 ? 0 : p.i);
  const d = $(`#a3ed details[data-sec="${p.c}.${p.s}"]`); if (d && !d.open) d.open = true;
  a3edFocus(key, false);
  const el = $(`#a3ed [data-key="${key}"]`);
  if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => $('[data-slot]', el)?.focus({ preventScroll: true }), 250); }
  return true;
}
