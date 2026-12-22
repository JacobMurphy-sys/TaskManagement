'use strict';
// Meetings on projects and tasks: date/time, attendees, formatted notes and the
// actions agreed (which are real tasks). Loaded before app.js; uses its helpers.

const RT_BUTTONS = [
  ['bold', '<b>B</b>', 'Bold (Ctrl+B)'],
  ['italic', '<i>I</i>', 'Italic (Ctrl+I)'],
  ['underline', '<u>U</u>', 'Underline (Ctrl+U)'],
  ['highlight', '<mark>H</mark>', 'Highlight'],
  ['insertUnorderedList', '• List', 'Bullet points'],
  ['insertOrderedList', '1. List', 'Numbered list'],
  ['removeFormat', '✕ Format', 'Clear formatting from the selection'],
];

// the highlight: toggled (highlighted text is cleared, anything else gets the marker colour)
function rtHighlight(area) {
  const node = window.getSelection().anchorNode;
  const el = node && (node.nodeType === 1 ? node : node.parentElement);
  const lit = el && el.closest('mark, span[style*="background"]') && area.contains(el);
  document.execCommand('hiliteColor', false, lit ? 'transparent' : '#fff176');
}

// A small rich-text box (bold, italic, underline, highlight, lists). onChange(html) is called a moment after typing
// stops; the server keeps only those formats. { ribbon } (the Notebook): no bar of its own — the page's one ribbon
// (rtRibbon) works on whichever box was last typed in.
function richEditor(root, html, onChange, { ribbon = null } = {}) {
  root.innerHTML = `${ribbon ? '' : `<div class="rt-bar" role="toolbar">${RT_BUTTONS.map(([cmd, label, title]) =>
    `<button type="button" data-rt="${cmd}" title="${title}">${label}</button>`).join('')}</div>`}
    <div class="rt-area ${ribbon ? 'rt-full' : ''}" contenteditable="true" spellcheck="true"></div>`;
  const area = $('.rt-area', root);
  area.innerHTML = html || '';
  let timer = null;
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => onChange(area.innerHTML), 700); };
  if (ribbon) { area.rtChanged = changed; rtBox(ribbon, area, changed); }
  else {
    $('.rt-bar', root).addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
    $('.rt-bar', root).addEventListener('click', (e) => {
      const b = e.target.closest('[data-rt]'); if (!b) return;
      area.focus();
      if (b.dataset.rt === 'highlight') rtHighlight(area); else document.execCommand(b.dataset.rt);
      changed();
    });
  }
  area.addEventListener('input', changed);
  // Pasted text keeps the formats we support; the rest is cleaned up on save.
  area.addEventListener('blur', () => { if (timer) { clearTimeout(timer); timer = null; onChange(area.innerHTML); } });
  return { flush: () => { if (timer) { clearTimeout(timer); timer = null; onChange(area.innerHTML); } } };
}

// ---- the Notebook's ribbon: one for the page, above it --------------------------------------------------------------
// Fonts, sizes and colours come from short lists, as the server keeps them (richtext.js: class names, never styles).
const RT_STYLES = [['p', 'Normal text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3']];
// (the server keeps these by name, src/richtext.js; their classes are in styles.css)
const RT_FONTS = [['inherit', 'Default font'], ["Arial, Helvetica, sans-serif", 'Arial'], ["Calibri, Carlito, sans-serif", 'Calibri'], ["'Segoe UI', system-ui, sans-serif", 'Segoe UI'], ["Verdana, sans-serif", 'Verdana'], ["Tahoma, Verdana, sans-serif", 'Tahoma'], ["'Trebuchet MS', sans-serif", 'Trebuchet MS'], ["Georgia, 'Times New Roman', serif", 'Georgia'], ["'Times New Roman', Times, serif", 'Times New Roman'], ["Cambria, Caladea, Georgia, serif", 'Cambria'], ["Garamond, 'EB Garamond', Georgia, serif", 'Garamond'], ["Consolas, 'Courier New', monospace", 'Consolas'], ["'Courier New', Courier, monospace", 'Courier New']];
const RT_SIZES = [['2', 'Small'], ['3', 'Normal size'], ['4', 'Large'], ['5', 'Huge']];
const RT_COLOURS = [['', 'Automatic'], ['#c0392b', 'Red'], ['#d35400', 'Orange'], ['#1e8449', 'Green'], ['#2471a3', 'Blue'], ['#7d3c98', 'Purple'], ['#717d7e', 'Grey']];
const rtSel = (id, title, opts, dflt = opts[0][0]) => `<select data-rtsel="${id}" title="${title}">${opts.map(([v, l]) => `<option value="${v}" ${v === dflt ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const rtBtn = (cmd, label, title) => `<button type="button" data-rt="${cmd}" title="${title}">${label}</button>`;
const RT_RIBBON = `
    <span class="rt-grp">${rtSel('style', 'Paragraph style: normal text or a heading', RT_STYLES)}${rtSel('font', 'Font', RT_FONTS)}${rtSel('size', 'Text size', RT_SIZES, '3')}</span>
    <span class="rt-grp">${rtBtn('bold', '<b>B</b>', 'Bold (Ctrl+B)')}${rtBtn('italic', '<i>I</i>', 'Italic (Ctrl+I)')}${rtBtn('underline', '<u>U</u>', 'Underline (Ctrl+U)')}${rtBtn('strikeThrough', '<s>S</s>', 'Strikethrough')}
      <span class="rt-colour">${rtBtn('colour', '<span class="rt-a">A</span>', 'Text colour')}<span class="rt-pal" hidden>${RT_COLOURS.map(([v, l]) => `<button type="button" data-rtcol="${v}" title="${l}" style="--c:${v || 'var(--text)'}">${v ? '' : 'A'}</button>`).join('')}</span></span>
      ${rtBtn('highlight', '<mark>H</mark>', 'Highlight')}</span>
    <span class="rt-grp">${rtBtn('insertUnorderedList', '• List', 'Bullet points')}${rtBtn('insertOrderedList', '1. List', 'Numbered list')}${rtBtn('outdent', '⇤', 'Decrease indent (Shift+Tab)')}${rtBtn('indent', '⇥', 'Increase indent (Tab)')}</span>
    <span class="rt-grp">${rtBtn('justifyLeft', '<span class="rt-al l"></span>', 'Align left')}${rtBtn('justifyCenter', '<span class="rt-al c"></span>', 'Centre')}${rtBtn('justifyRight', '<span class="rt-al r"></span>', 'Align right')}</span>
    <span class="rt-grp"><span class="rt-tablewrap">${rtBtn('table', 'Table', 'Insert a table')}<span class="rt-tpick" hidden><span class="rt-tgrid">${Array.from({ length: 48 }, (x, k) => `<i data-tc="${(k % 8) + 1}" data-tr="${Math.floor(k / 8) + 1}"></i>`).join('')}</span><div class="rt-tsize">Pick its size</div></span></span><span class="rt-tbl" hidden>${rtBtn('rowAdd', '+ Row', 'Add a row below')}${rtBtn('colAdd', '+ Column', 'Add a column to the right')}${rtBtn('rowDel', '− Row', 'Delete this row')}${rtBtn('colDel', '− Column', 'Delete this column')}${rtBtn('tblDel', 'Delete table', 'Delete the whole table')}</span></span>
    <span class="rt-grp">${rtBtn('undo', '↶', 'Undo (Ctrl+Z)')}${rtBtn('redo', '↷', 'Redo (Ctrl+Y)')}${rtBtn('removeFormat', '✕ Format', 'Clear formatting from the selection')}</span>`;
// where the caret is, inside a box: its element
const rtAt = (area) => { const sel = window.getSelection(); const n = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null; const el = n && (n.nodeType === 1 ? n : n.parentElement); return el && area && area.contains(el) ? el : null; };
const rtCell = (area) => rtAt(area)?.closest('td, th');
const rtCaret = (el) => { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); };

// the ribbon, put in `bar` once for the page: it works on the box last typed in (bar.rtArea), keeping that box's
// selection while a list or palette on the ribbon is used
function rtRibbon(bar) {
  bar.classList.add('rt-bar', 'rt-ribbon'); bar.setAttribute('role', 'toolbar'); bar.innerHTML = RT_RIBBON;
  document.execCommand('styleWithCSS', false, false); document.execCommand('defaultParagraphSeparator', false, 'div');
  const area = () => (bar.rtArea && bar.rtArea.isConnected ? bar.rtArea : null) || document.querySelector('.rt-full');
  const changed = () => area()?.rtChanged?.();
  // back to the box: where its caret still is (so styles picked one after another, before typing, all apply), else
  // where it was last, else its end
  const back = () => { const a = area(); if (!a) return null; const s = window.getSelection(); const inside = s.rangeCount && a.contains(s.anchorNode); a.focus();
    if (!inside) { if (a.rtSaved) { s.removeAllRanges(); s.addRange(a.rtSaved); } else rtCaret(a); } return a; };
  bar.addEventListener('mousedown', (e) => { if (!e.target.closest('select')) e.preventDefault(); }); // keep the selection
  bar.querySelectorAll('[data-rtsel]').forEach((sel) => sel.addEventListener('change', () => { if (!back()) return; const v = sel.value;
    if (sel.dataset.rtsel === 'style') document.execCommand('formatBlock', false, `<${v}>`);
    else if (sel.dataset.rtsel === 'font') document.execCommand('fontName', false, v);
    else document.execCommand('fontSize', false, v);
    changed(); rtShow(bar, area()); }));
  const pal = bar.querySelector('.rt-pal'); const tp = bar.querySelector('.rt-tpick');
  bar.addEventListener('click', (e) => {
    const col = e.target.closest('[data-rtcol]');
    if (col) { const a = back(); pal.hidden = true; if (!a) return; document.execCommand('foreColor', false, col.dataset.rtcol || getComputedStyle(a).color); bar.querySelector('.rt-a').style.setProperty('--c', col.dataset.rtcol || ''); changed(); return; }
    const t = e.target.closest('[data-tc]');
    if (t) { const a = back(); tp.hidden = true; if (!a) return; rtTable(a, +t.dataset.tc, +t.dataset.tr); changed(); rtShow(bar, a); return; }
    const b = e.target.closest('[data-rt]'); if (!b) return; const cmd = b.dataset.rt;
    if (cmd === 'colour') { pal.hidden = !pal.hidden; tp.hidden = true; return; }
    if (cmd === 'table') { tp.hidden = !tp.hidden; pal.hidden = true; return; }
    const a = back(); if (!a) return;
    if (!rtTableCmd(cmd, a)) { if (cmd === 'highlight') rtHighlight(a); else document.execCommand(cmd); }
    changed(); rtShow(bar, a);
  });
  // the table's size: hover the grid
  tp.addEventListener('mouseover', (e) => { const c = e.target.closest('[data-tc]'); if (!c) return; const C = +c.dataset.tc; const R = +c.dataset.tr;
    tp.querySelectorAll('[data-tc]').forEach((x) => x.classList.toggle('on', +x.dataset.tc <= C && +x.dataset.tr <= R)); tp.querySelector('.rt-tsize').textContent = `${C} × ${R}`; });
  // (listeners on the page go once the ribbon has gone)
  const onDown = (e) => { if (!bar.isConnected) { document.removeEventListener('mousedown', onDown); return; } if (!e.target.closest('.rt-colour')) pal.hidden = true; if (!e.target.closest('.rt-tablewrap')) tp.hidden = true; };
  document.addEventListener('mousedown', onDown);
  // the box being typed in: the ribbon's; what it shows follows the caret
  const onSel = () => { if (!bar.isConnected) { document.removeEventListener('selectionchange', onSel); return; }
    const s = window.getSelection(); const n = s.rangeCount ? s.anchorNode : null; const el = n && (n.nodeType === 1 ? n : n.parentElement); const a = el?.closest?.('.rt-full');
    if (a) { bar.rtArea = a; a.rtSaved = s.getRangeAt(0).cloneRange(); bar.classList.remove('idle'); rtShow(bar, a); } };
  document.addEventListener('selectionchange', onSel);
  bar.classList.add('idle');
}
// what the ribbon shows: the paragraph style, font and size where the caret is, and the table tools inside a table
function rtShow(bar, area) {
  const el = rtAt(area); const inTbl = !!(el && el.closest('td, th'));
  bar.querySelector('.rt-tbl').hidden = !inTbl; bar.querySelector('[data-rt="table"]').hidden = inTbl;
  if (!el) return;
  const blk = el.closest('h1, h2, h3, p, div, li, td'); bar.querySelector('[data-rtsel="style"]').value = /^H[1-3]$/.test(blk?.tagName) ? blk.tagName.toLowerCase() : 'p';
  // the font where the caret is: by its first name, as the browser gives it (a font picked, or a class kept)
  const first = (document.queryCommandValue('fontName') || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  bar.querySelector('[data-rtsel="font"]').value = (RT_FONTS.find(([v]) => v !== 'inherit' && v.split(',')[0].trim().replace(/^'|'$/g, '').toLowerCase() === first) || ['inherit'])[0];
  const fz = el.closest('font[size]')?.getAttribute('size') || ({ 'fz-s': '2', 'fz-l': '4', 'fz-xl': '5' }[[...(el.closest('[class*="fz-"]')?.classList || [])].find((x) => x.startsWith('fz-'))] || '3');
  bar.querySelector('[data-rtsel="size"]').value = ['2', '3', '4', '5'].includes(fz) ? fz : Number(fz) > 5 ? '5' : '2';
}
// a box on the ribbon's page: Tab goes to the next cell in a table (a new row after the last), else indents;
// Shift+Tab the cell before, else outdents
function rtBox(bar, area, changed) {
  area.addEventListener('focus', () => { bar.rtArea = area; bar.classList.remove('idle'); });
  area.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
    e.preventDefault(); const c = rtCell(area);
    if (c) { const cells = () => [...c.closest('table').querySelectorAll('td, th')]; let k = cells().indexOf(c) + (e.shiftKey ? -1 : 1);
      if (k >= cells().length) { rtTableCmd('rowAdd', area); k = cells().length - c.closest('tr').children.length; } const to = cells()[Math.max(0, k)]; if (to) rtCaret(to); changed(); rtShow(bar, area); return; }
    document.execCommand(e.shiftKey ? 'outdent' : 'indent'); changed();
  });
}
// a table put in after the line the caret is on (in place of it if that line is empty), a line after it to carry on
// writing, the caret in its first cell. (Put in by hand: the browser's own insert can leave it half inside a paragraph.)
function rtTable(area, cols, rows) {
  const t = document.createElement('table'); t.innerHTML = `<tbody>${`<tr>${'<td><br></td>'.repeat(cols)}</tr>`.repeat(rows)}</tbody>`;
  let line = rtAt(area); while (line && line.parentElement !== area) line = line.parentElement;
  const after = document.createElement('div'); after.innerHTML = '<br>';
  if (!line) { area.append(t, after); }
  else if (!line.textContent.trim() && !line.querySelector('table, img')) { line.replaceWith(t); t.after(after); }
  else { line.after(t); t.after(after); }
  rtCaret(t.querySelector('td'));
}
// a table's own commands, where the caret is in one (true: done)
function rtTableCmd(cmd, area) {
  if (!['rowAdd', 'colAdd', 'rowDel', 'colDel', 'tblDel'].includes(cmd)) return false;
  const c = rtCell(area); if (!c) return true; const tr = c.closest('tr'); const tbl = c.closest('table'); const col = [...tr.children].indexOf(c);
  const blank = () => { const td = document.createElement('td'); td.innerHTML = '<br>'; return td; };
  if (cmd === 'rowAdd') { const row = document.createElement('tr'); for (let k = 0; k < tr.children.length; k++) row.appendChild(blank()); tr.after(row); rtCaret(row.children[Math.max(0, col)]); }
  else if (cmd === 'colAdd') { tbl.querySelectorAll('tr').forEach((r) => { const at = r.children[col]; const td = blank(); if (at) at.after(td); else r.appendChild(td); }); rtCaret(tr.children[col + 1]); }
  else if (cmd === 'rowDel') { const next = tr.nextElementSibling || tr.previousElementSibling; tr.remove(); if (next) rtCaret(next.children[Math.min(col, next.children.length - 1)]); else tbl.remove(); }
  else if (cmd === 'colDel') { tbl.querySelectorAll('tr').forEach((r) => r.children[col]?.remove()); if (!tbl.querySelector('td, th')) tbl.remove(); else rtCaret(tr.children[Math.max(0, col - 1)] || tbl.querySelector('td, th')); }
  else if (cmd === 'tblDel') { const p = document.createElement('div'); p.innerHTML = '<br>'; tbl.replaceWith(p); rtCaret(p); }
  return true;
}

// ---- Date & time: a date box plus a time box with a 15-minute list (type any time too) ----

// "9", "930", "9:30", "9.30", "2pm", "14:05" -> minutes after midnight (or null).
function parseTime(text) {
  const t = String(text).trim().toLowerCase().replace(/\s+/g, '').replace(/[.h]/, ':');
  const m = t.match(/^(\d{1,2})(?::(\d{1,2}))?(am|pm|a|p)?$/) || t.match(/^(\d{1,2})(\d{2})(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3][0] === 'p' ? 12 : 0);
  }
  return h > 23 || min > 59 ? null : h * 60 + min;
}
const hhmm = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;

// The fields; the chosen value is kept in a hidden "held_at" input (local "YYYY-MM-DDTHH:MM")
// that fires "change" like any other field.
function whenFieldHtml(iso) {
  const v = toLocalInput(iso);
  return `<div class="f when-field"><span>Date &amp; time</span><div class="when-row">
    <input type="date" class="when-date" value="${v.slice(0, 10)}" required>
    <span class="time-pick"><input type="text" class="when-time" value="${v.slice(11, 16)}" autocomplete="off" inputmode="numeric"
      title="Pick from the list, or type e.g. 930, 14:15 or 2pm (↑ ↓ change by 15 minutes)"><span class="tp-menu" hidden></span></span>
    <span class="small muted when-end"></span>
    <input type="hidden" name="held_at" value="${v}"></div></div>`;
}

function wireWhenField(root) {
  const dateIn = $('.when-date', root);
  const timeIn = $('.when-time', root);
  const hidden = $('input[name=held_at]', root);
  const menu = $('.tp-menu', root);
  const durSel = root.querySelector('[name=duration_min]') || root.closest('form, .form-grid')?.querySelector('[name=duration_min]');
  let current = parseTime(timeIn.value) ?? 540;
  const showEnd = () => {
    const end = current + Number(durSel?.value || 60);
    $('.when-end', root).textContent = `ends ${hhmm(end)}${end >= 1440 ? ' (next day)' : ''}`;
  };
  const commit = () => {
    const parsed = parseTime(timeIn.value);
    if (parsed === null) timeIn.classList.add('bad'); else { timeIn.classList.remove('bad'); current = parsed; }
    timeIn.value = hhmm(current);
    showEnd();
    const v = dateIn.value && `${dateIn.value}T${hhmm(current)}`;
    if (v && v !== hidden.value) {
      hidden.value = v;
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };
  const open = () => {
    menu.innerHTML = Array.from({ length: 96 }, (_, k) => k * 15).map((t) =>
      `<span class="tp-opt ${t === current ? 'on' : ''} ${t >= 420 && t < 1140 ? 'work' : ''}" data-t="${t}">${hhmm(t)}</span>`).join('');
    menu.hidden = false;
    // Float above the window (fixed), below the box or above it if there's no room.
    const r = timeIn.getBoundingClientRect();
    const below = window.innerHeight - r.bottom > 240;
    Object.assign(menu.style, { position: 'fixed', left: `${r.left}px`, top: below ? `${r.bottom + 2}px` : 'auto',
      bottom: below ? 'auto' : `${window.innerHeight - r.top + 2}px` });
    const near = $(`.tp-opt[data-t="${Math.round(current / 15) * 15 % 1440}"]`, menu);
    if (near) menu.scrollTop = near.offsetTop - menu.clientHeight / 2 + near.offsetHeight / 2;
  };
  const step = (d) => {
    current = (Math.round(current / 15) * 15 + d + 1440) % 1440;
    timeIn.value = hhmm(current);
    if (!menu.hidden) open();
    commit();
  };
  timeIn.addEventListener('focus', () => { open(); timeIn.select(); });
  timeIn.addEventListener('click', () => { if (menu.hidden) open(); });
  timeIn.addEventListener('blur', () => { menu.hidden = true; commit(); });
  timeIn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 15 : -15); }
    if (e.key === 'Enter') { e.preventDefault(); commit(); menu.hidden = true; }
    if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); menu.hidden = true; }
  });
  menu.addEventListener('mousedown', (e) => {
    const opt = e.target.closest('.tp-opt');
    e.preventDefault(); // keep focus in the box
    if (!opt) return;
    current = Number(opt.dataset.t);
    timeIn.value = hhmm(current);
    menu.hidden = true;
    commit();
  });
  dateIn.addEventListener('change', commit);
  // The list floats in place, so close it if the window behind it scrolls.
  root.closest('dialog')?.addEventListener('scroll', (e) => { if (e.target !== menu) menu.hidden = true; }, true);
  durSel?.addEventListener('change', showEnd);
  showEnd();
}

// (an all-day entry: to the end of its last day)
const meetingEnd = (m) => (m.all_day && m.end_day ? new Date(new Date(`${m.end_day}T00:00`).getTime() + 86400000) : new Date(new Date(m.held_at).getTime() + (m.duration_min || 60) * 60000));
// an all-day entry's days: "Tue 6 Jan, all day" or "Tue 6 Jan – Thu 8 Jan, all day"
const meetingSpanText = (m) => { const a = new Date(m.held_at); const l = new Date(`${m.end_day || dateKey(a)}T12:00`); const f = (x) => x.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  return dateKey(a) === dateKey(l) ? `${f(a)}, all day` : `${f(a)} – ${f(l)}, all day`; };
const meetingWhen = (m) => (m.all_day ? meetingSpanText(m) : `${fmtDateTime(m.held_at)}–${pad(meetingEnd(m).getHours())}:${pad(meetingEnd(m).getMinutes())}`);
const localMidnight = (day) => new Date(`${day}T00:00`).toISOString();
const actionsLabel = (m) => (m.action_count ? `☑ ${m.actions_done}/${m.action_count} action${m.action_count === 1 ? '' : 's'}` : '');

// The Meetings card on a project's Overview tab. wide: the room of the overview's main column — each meeting with who
// was there, the start of its notes and its actions as a bar.
const meetingSnippet = (html) => { const d = document.createElement('div'); d.innerHTML = String(html || '').replace(/<\/(p|li|div|h[1-6])>|<br\s*\/?>/gi, ' · '); const t = (d.textContent || '').replace(/\s+/g, ' ').replace(/(\s*·\s*)+/g, ' · ').replace(/^\s*·\s*|\s*·\s*$/g, '').trim(); return t.length > 180 ? `${t.slice(0, 177)}…` : t; };
function meetingsCard(p, list, { wide = false } = {}) {
  const now = new Date().toISOString();
  const upcoming = list.filter((m) => m.held_at > now).sort((a, b) => a.held_at.localeCompare(b.held_at));
  const past = list.filter((m) => m.held_at <= now);
  const showAll = store.get(`allMeetings:${p.id}`, false);
  const shown = showAll ? past : past.slice(0, 5);
  const wideRow = (m) => { const snip = meetingSnippet(m.notes); const pct = m.action_count ? Math.round((m.actions_done / m.action_count) * 100) : null;
    return `<li class="meeting-row mw-row" data-action="open-meeting" data-id="${m.id}" title="Open meeting">
      <div class="mw-when"><b>${esc(fmtShortDate(m.held_at))}</b><span class="small muted">${esc(meetingWhen(m).split(', ').pop())}</span></div>
      <div class="mw-main"><div><b>${esc(m.title)}</b>${m.task_title ? ` <span class="small muted">re: ${esc(m.task_title)}</span>` : ''}${m.location ? ` <span class="small muted">· ${esc(m.location)}</span>` : ''}</div>
        ${m.attendees ? `<div class="small muted">With ${esc(m.attendees)}</div>` : ''}
        ${snip ? `<div class="small mw-snip">${esc(snip)}</div>` : ''}</div>
      <div class="mw-acts">${pct === null ? '<span class="small muted">no actions</span>' : `<span class="small">${m.actions_done}/${m.action_count} action${m.action_count === 1 ? '' : 's'} done</span><div class="mw-bar"><i style="width:${pct}%"></i></div>`}</div></li>`; };
  const row = (m) => (wide ? wideRow(m) : rowNarrow(m));
  const rowNarrow = (m) => `<li class="meeting-row" data-action="open-meeting" data-id="${m.id}" title="Open meeting">
      <div><b>${esc(m.title)}</b>${m.task_title ? ` <span class="small muted">re: ${esc(m.task_title)}</span>` : ''}
        <div class="small muted">${esc(meetingWhen(m))}${m.location ? ` · ${esc(m.location)}` : ''}</div></div>
      <span class="small muted nowrap">${actionsLabel(m)}</span></li>`;
  return `<div class="card${wide ? ' meetings-wide' : ''}">
    <div class="list-tools"><h2 style="margin:0">Meetings <span class="muted small">${list.length}</span></h2>
      <button data-action="new-meeting" data-project="${p.id}">＋ New meeting</button></div>
    ${upcoming.length ? `<div class="small muted" style="margin-top:6px">Coming up</div><ul class="meeting-list">${upcoming.map(row).join('')}</ul>` : ''}
    ${past.length ? `${upcoming.length ? '<div class="small muted" style="margin-top:6px">Held</div>' : ''}<ul class="meeting-list">${shown.map(row).join('')}</ul>
      ${past.length > 5 ? `<button class="link small" data-action="toggle-all-meetings" data-id="${p.id}">${showAll ? 'Show fewer' : `Show all ${past.length}`}</button>` : ''}` : ''}
    ${list.length ? '' : '<div class="small muted">Record meetings with their notes and the actions agreed — actions become tasks you can tick off.</div>'}
  </div>`;
}

// The task window's Meetings section.
function taskMeetingsHtml(t) {
  return `<div class="section">
    <h3>Meetings <span class="muted small">${t.meetings.length || ''}</span></h3>
    <ul class="mini">${t.meetings.map((m) => `<li><span class="t" data-action="open-meeting" data-id="${m.id}" data-return-task="${t.id}">${esc(m.title)}
      <span class="small muted">${esc(meetingWhen(m))}</span></span> <span class="small muted">${actionsLabel(m)}</span></li>`).join('') || '<li class="empty">None yet</li>'}</ul>
    <button data-action="new-meeting" data-task="${t.id}" style="margin-top:6px">＋ New meeting</button>
  </div>`;
}

// Step 1: title and time. Step 2 (the editor) has notes, attendees and actions.
const DURATIONS = { 15: '15 min', 30: '30 min', 45: '45 min', 60: '1 hour', 90: '1½ hours', 120: '2 hours', 180: '3 hours',
  240: '4 hours', 480: 'All day (8 h)' };
const durationOptions = (current = 60) => options({ ...(DURATIONS[current] ? {} : { [current]: `${current} min` }), ...DURATIONS }, current);

// From a project or task, or from the calendar ({ at, duration, pickProject }), where the
// project can be chosen (or none).
function newMeetingDialog({ projectId, taskId, at, duration = 60, pickProject = false, title = '', location = '', calendarId = null, day = false, outlookEv = null }) {
  const now = at ? new Date(at) : new Date();
  if (!at) now.setMinutes(Math.floor(now.getMinutes() / 15) * 15, 0, 0);
  const projects = state.projects.filter((p) => p.status === 'active' || p.status === 'on_hold');
  // from the calendar: on a calendar of yours or shared with you to add to; all day (a day or days)
  const cals = pickProject ? (state.calendars?.calendars || []).filter((c) => c.role !== 'read') : [];
  const allDayOn = !!calendarId && day && store.get('calLastAllDay', false);
  openModal(`
    <div class="modal-head"><h2 style="margin:0">New meeting</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="meeting-new" class="form-grid">
      <label class="f full">Title<input type="text" name="title" required placeholder="e.g. Weekly progress review" value="${esc(title || 'Progress meeting')}"></label>
      ${cals.length ? `<label class="f">Calendar<select name="calendar_id"><option value="">— None (only who's invited sees it) —</option>
        ${cals.map((c) => `<option value="${c.id}" ${c.id === calendarId ? 'selected' : ''}>${esc(c.name)}${c.mine ? '' : ` (${esc(c.from)}'s)`}</option>`).join('')}</select></label>` : ''}
      ${pickProject ? `<label class="f mt-allday"><span>All day</span><span class="mt-allday-row"><input type="checkbox" name="all_day" ${allDayOn ? 'checked' : ''}><span class="small muted">a whole day, or several</span></span></label>` : ''}
      ${whenFieldHtml(now.toISOString())}
      ${pickProject ? `<label class="f mt-lastday" ${allDayOn ? '' : 'hidden'}>Last day<input type="date" name="end_day" value="${dateKey(now)}"></label>` : ''}
      <label class="f mt-dur" ${allDayOn ? 'hidden' : ''}>Duration<select name="duration_min">${durationOptions(duration)}</select></label>
      <label class="f">Location<input type="text" name="location" placeholder="Room, Teams… (optional)" value="${esc(location || '')}"></label>
      ${pickProject ? `<label class="f">Project<select name="project_id"><option value="">— None (a meeting of its own) —</option>
        ${projects.map((p) => `<option value="${p.id}" ${p.id === projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      <div class="full row"><div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">Create &amp; open</button></div>
    </form>`);
  const form = $('#meeting-new');
  wireWhenField(form);
  form.querySelector('[name=title]').select();
  // all day: the date (no time) to a last day, no duration
  const adBox = form.querySelector('[name=all_day]');
  const allDayShow = () => { const on = !!adBox?.checked; form.querySelector('.when-field').classList.toggle('when-dayonly', on); form.querySelector('.mt-lastday').hidden = !on; form.querySelector('.mt-dur').hidden = on;
    const first = form.querySelector('.when-date'); const last = form.querySelector('[name=end_day]'); if (on && last.value < first.value) last.value = first.value; last.min = first.value; last.disabled = !on; }; // (off: not checked by the browser, nor sent)
  if (adBox) { adBox.addEventListener('change', allDayShow); form.querySelector('.when-date').addEventListener('change', allDayShow); allDayShow(); }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form)); const allDay = !!adBox?.checked;
    if (allDay && f.end_day < form.querySelector('.when-date').value) { toast('The last day is before the first', 'error'); return; }
    if (cals.length) { store.set('calLastCal', Number(f.calendar_id) || 0); store.set('calLastAllDay', allDay); }
    try {
      const m = await api.post('/meetings', { ...f, held_at: allDay ? localMidnight(form.querySelector('.when-date').value) : fromLocalInput(f.held_at), duration_min: allDay ? 1440 : Number(f.duration_min),
        all_day: allDay ? 1 : 0, end_day: allDay ? f.end_day : null, calendar_id: Number(f.calendar_id) || null,
        project_id: (pickProject ? Number(f.project_id) : projectId) || null, task_id: taskId || null, ...(outlookEv ? { outlook_ev: outlookEv } : {}) });
      state.modalDirty = true;
      await meetingEditor(m.id, { returnTask: taskId || null });
    } catch (err) { toast(err.message, 'error'); }
  });
}

// an entry on a calendar shared with you to see: what it is, not changed here
function meetingViewer(m) {
  openModal(`<div class="modal-head"><div class="small muted">On ${m.calendar_owner ? `${esc(m.calendar_owner)}'s calendar` : 'the calendar'} “${esc(m.calendar_name || '')}” · shared with you to see</div><button class="icon" data-action="close-modal">✕</button></div>
    <h2 style="margin:0 0 4px">${esc(m.title)}</h2>
    <p style="margin:0 0 4px"><b>${esc(meetingWhen(m))}</b></p>
    ${m.location ? `<p class="muted" style="margin:0 0 4px">${esc(m.location)}</p>` : ''}${m.project_name ? `<p class="small muted" style="margin:0 0 4px">${esc(m.project_name)}</p>` : ''}
    ${m.attendees ? `<p class="small" style="margin:8px 0 0"><b>Attendees:</b> ${esc(m.attendees)}</p>` : ''}
    ${m.notes ? `<div class="section"><h3>Notes</h3><div class="rt-view">${m.notes}</div></div>` : ''}
    ${m.actions.length ? `<div class="section"><h3>Actions agreed</h3><ul class="mini">${m.actions.map((a) => `<li>${esc(a.title)} <span class="small muted">${a.owner ? esc(a.owner) : ''}${a.status === 'done' ? ' · done' : ''}</span></li>`).join('')}</ul></div>` : ''}
    ${m.attachments.length ? `<div class="section"><h3>Files</h3><ul class="mini">${m.attachments.map((a) => `<li><a href="/api/attachments/${a.id}/file" target="_blank" rel="noopener">${esc(a.name)}</a></li>`).join('')}</ul></div>` : ''}
    <p class="small muted" style="margin:12px 0 0">Only the calendar's owner, and those it's shared with to add to it, can change this.</p>
    <div class="section row"><div class="spacer"></div><button class="primary" data-action="close-modal">Close</button></div>`);
}

async function meetingEditor(id, opts = {}) {
  const m = await api.get(`/meetings/${id}`);
  if (m.read_only) return meetingViewer(m);
  const [groups, calInfo] = await Promise.all([ownerOptions(m.project_id), api.get('/calendars').catch(() => ({ calendars: [] }))]);
  const cals = calInfo.calendars.filter((c) => c.role !== 'read' || c.id === m.calendar_id);
  const where = [m.calendar_name && `<span>${esc(m.calendar_name)}</span>`, m.project_name && `<a href="#/project/${m.project_id}" data-action="close-modal-go">${esc(m.project_name)}</a>`,
    m.task_title && `<a href="#" data-action="open-task" data-id="${m.task_id}">re: ${esc(m.task_title)}</a>`].filter(Boolean).join(' · ');
  // each action: its owner's task. They (and whoever it's otherwise a task of) open and tick it; every attendee
  // follows it here: its state, % done and the updates written on it
  const actionRow = (a) => `<tr class="${a.status === 'done' ? 'done' : ''}">
      <td>${a.open === false ? '' : `<input type="checkbox" data-mt-done="${a.id}" ${a.status === 'done' ? 'checked' : ''} title="Done">`}</td>
      <td>${a.open === false ? `<span title="${esc(a.owner ? `${a.owner}'s task: followed here` : 'Followed here')}">${esc(a.title)}</span>` : `<span class="t" data-action="open-task" data-id="${a.id}">${esc(a.title)}</span>`}
        ${a.updates?.length ? `<details class="mt-upd"><summary class="small muted">${a.updates.length} update${a.updates.length === 1 ? '' : 's'}</summary>${a.updates.map((u) => `<div class="mt-upd-row"><span class="small muted">${esc(fmtDateTime(u.at))}${u.author ? ` · ${esc(u.author)}` : ''}</span><div>${esc(u.body)}</div></div>`).join('')}</details>` : ''}</td>
      <td>${a.owner ? esc(a.owner) : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${a.due_at ? dueChip(a) : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${statusChip(a.status)}${a.progress !== null && a.progress !== undefined && a.status !== 'done' ? ` <span class="small muted">${a.progress}%</span>` : ''}</td></tr>`;
  openModal(`
    <div class="modal-head">
      <div class="small muted">Meeting${where ? ` · ${where}` : ''}</div>
      <div class="row"><span class="saved-flag" id="saved-flag">✓ Saved</span><button class="icon" data-action="history" data-kind="meetings" data-id="${m.id}" data-title="${esc(m.title)}" title="History: every change, with who made it">🕘</button><button class="icon" data-action="close-modal">✕</button></div>
    </div>
    <div class="form-grid" id="meeting-form">
      <label class="f full">Title<input type="text" name="title" value="${esc(m.title)}"></label>
      ${cals.length || m.calendar_id ? `<label class="f">Calendar<select name="calendar_id"><option value="">— None (only who's invited sees it) —</option>
        ${cals.map((c) => `<option value="${c.id}" ${c.id === m.calendar_id ? 'selected' : ''}>${esc(c.name)}${c.mine ? '' : ` (${esc(c.from)}'s)`}</option>`).join('')}</select></label>` : ''}
      <label class="f mt-allday"><span>All day</span><span class="mt-allday-row"><input type="checkbox" name="all_day" ${m.all_day ? 'checked' : ''}><span class="small muted">a whole day, or several</span></span></label>
      ${m.all_day ? `<label class="f">First day<input type="date" name="first_day" value="${esc(dateKey(new Date(m.held_at)))}"></label>
      <label class="f">Last day<input type="date" name="end_day" value="${esc(m.end_day || dateKey(new Date(m.held_at)))}" min="${esc(dateKey(new Date(m.held_at)))}"></label>`
    : `${whenFieldHtml(m.held_at)}
      <div class="f resched-slot" data-resched="meeting:${m.id}"></div>
      <label class="f">Duration<select name="duration_min">${durationOptions(m.duration_min)}</select></label>`}
      <label class="f">Location<input type="text" name="location" value="${esc(m.location || '')}" placeholder="Room, Teams…"></label>
      <div class="f full"><span>Attendees</span><div id="mt-attendees"></div></div>
    </div>
    <div class="section">
      <h3>Notes</h3>
      <div class="rt" id="mt-notes"></div>
    </div>
    <div class="section">
      <h3>In your Notebook <span class="muted small">— your own notes on this meeting (only you see them)</span></h3>
      <div class="nb-linkrow">${(m.notebook || []).map((n) => `<span class="nb-chip"><a href="#/notebook/${n.id}" data-nb-open="${n.id}">${esc(n.title)}</a>${n.category ? ` <span class="muted small">${esc(n.category)}</span>` : ''}</span>`).join('') || '<span class="muted small">None yet.</span>'}</div>
      <div class="row" style="gap:6px"><button type="button" class="small" data-nb-meeting="new" data-id="${m.id}" data-title="${esc(m.title)}" data-when="${esc(m.held_at)}" data-who="${esc(m.attendees || '')}" title="A note from the Meeting notes template — title, date and attendees filled in — linked to this meeting">＋ New meeting note</button>
        <button type="button" class="small" data-nb-meeting="link" data-id="${m.id}" data-title="${esc(m.title)}" data-linked="${esc(JSON.stringify((m.notebook || []).map((n) => n.id)))}">＋ Link a note</button></div>
    </div>
    ${attachmentsHtml(m.attachments, { kind: 'meetings', id: m.id })}
    <div class="section">
      <h3>Actions agreed <span class="muted small">— each becomes a ${m.task_id ? 'subtask of the task' : 'task in the project'}, with owner and due date</span></h3>
      <table class="log mt-actions"><tbody>${m.actions.map(actionRow).join('') || ''}</tbody></table>
      <div class="mt-add">
        <input type="text" id="mt-action" placeholder="+ Action agreed… (Enter)   e.g. Send revised quote !high" autocomplete="off">
        <div id="mt-owner"></div>
        <input type="date" id="mt-due" title="Due date">
        <button id="mt-add-btn">Add</button>
      </div>
    </div>
    <div class="small muted" style="margin-top:8px">Created ${esc(fmtDateTime(m.created_at))} · Updated ${esc(fmtDateTime(m.updated_at))}</div>
    <div class="section row">
      <button class="danger" data-mt="delete">Delete meeting</button>
      <div class="spacer"></div>
      <button data-mt="copy" title="Copy the minutes (formatted, for an email)">📋 Copy minutes</button>
      ${opts.returnTask ? `<button data-mt="back">↑ Back to task</button>` : ''}
      <button class="primary" data-mt="done">Done</button>
    </div>`, { wide: true });

  const saved = () => {
    const flag = $('#saved-flag');
    if (!flag) return;
    flag.classList.add('show');
    setTimeout(() => flag.classList.remove('show'), 1200);
  };
  const save = async (body) => {
    try { await api.patch(`/meetings/${m.id}`, body); state.modalDirty = true; saved(); } catch (err) { toast(err.message, 'error'); }
  };
  if (!m.all_day) wireWhenField($('#meeting-form'));
  const again = async (body) => { editor.flush(); await save(body); await meetingEditor(m.id, opts); };
  $$('#meeting-form [name]').forEach((el) => el.addEventListener('change', () => {
    if (el.name === 'title' && !el.value.trim()) { el.value = m.title; return; }
    // all day on: the day it's on, to that day; off: that day at 9:00 for an hour
    if (el.name === 'all_day') { const d = dateKey(new Date(m.held_at)); return again(el.checked ? { all_day: 1, held_at: localMidnight(d), end_day: d } : { all_day: 0, held_at: new Date(`${d}T09:00`).toISOString(), duration_min: 60 }); }
    if (el.name === 'first_day') { // the same number of days, from the new first day
      if (!el.value) return; const first = dateKey(new Date(m.held_at)); const days = Math.round((new Date(`${m.end_day || first}T12:00`) - new Date(`${first}T12:00`)) / 86400000);
      const last = new Date(`${el.value}T12:00`); last.setDate(last.getDate() + days); return again({ held_at: localMidnight(el.value), end_day: dateKey(last) });
    }
    if (el.name === 'end_day') { if (!el.value || el.value < dateKey(new Date(m.held_at))) { toast('The last day is before the first', 'error'); el.value = m.end_day; return; } return save({ end_day: el.value }); }
    if (el.name === 'calendar_id') return again({ calendar_id: Number(el.value) || null });
    save({ [el.name]: el.name === 'held_at' ? fromLocalInput(el.value) : el.name === 'duration_min' ? Number(el.value) : el.value });
  }));
  // Attendees: type to search, or 📇 for the contacts book (project team, lists, names used before).
  ownerPicker($('#mt-attendees'), { value: m.attendees, groups, placeholder: 'Add attendee…', bookTitle: 'Choose attendees', wholeDepartments: true,
    onChange: (attendees) => save({ attendees: attendees || '' }) });
  const editor = richEditor($('#mt-notes'), m.notes, (html) => save({ notes: html }));
  modal().addEventListener('close', () => editor.flush(), { once: true }); // however it's closed
  wireAttachments($('#modal-body'), m.attachments, () => { editor.flush(); return meetingEditor(m.id, opts); });

  const ownersBox = ownerPicker($('#mt-owner'), { groups, placeholder: 'Owners', bookTitle: 'Who owns this action?' });
  const addAction = async () => {
    const title = $('#mt-action').value.trim();
    if (!title) { $('#mt-action').focus(); return; }
    try {
      await api.post(`/meetings/${m.id}/actions`, { title, owner: ownersBox.value, due_at: $('#mt-due').value || null });
      state.modalDirty = true;
      editor.flush();
      await meetingEditor(m.id, opts);
      $('#mt-action').focus();
    } catch (err) { toast(err.message, 'error'); }
  };
  $('#mt-add-btn').addEventListener('click', addAction);
  for (const sel of ['#mt-action', '#mt-owner', '#mt-due']) {
    $(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); addAction(); } });
  }
  $$('[data-mt-done]').forEach((cb) => cb.addEventListener('change', async () => {
    await api.patch(`/tasks/${cb.dataset.mtDone}`, { status: cb.checked ? 'done' : 'todo' });
    state.modalDirty = true;
    editor.flush();
    await meetingEditor(m.id, opts);
  }));
  $$('[data-mt]').forEach((b) => b.addEventListener('click', async () => {
    editor.flush();
    const act = b.dataset.mt;
    if (act === 'delete') {
      if (!confirm(`Delete the meeting "${m.title}"?${m.actions.length ? ` Its ${m.actions.length} action(s) are kept as tasks.` : ''}`)) return;
      await api.del(`/meetings/${m.id}`);
      state.modalDirty = true;
      toast('Meeting deleted');
      return opts.returnTask ? taskModal(opts.returnTask) : closeModal();
    }
    if (act === 'copy') return copyMinutes(m.id);
    if (act === 'back') return taskModal(opts.returnTask);
    closeModal();
  }));
}

// Minutes as formatted text (pastes into Outlook/Word) with a plain-text fallback.
async function copyMinutes(id) {
  const m = await api.get(`/meetings/${id}`);
  const head = [m.project_name, m.task_title && `re: ${m.task_title}`].filter(Boolean).join(' — ');
  // Only the actions still open, as "Action — owner" (no due dates).
  const open = m.actions.filter((a) => a.status !== 'done');
  const actions = open.map((a) => `${a.title}${a.owner ? ` — ${a.owner}` : ''}`);
  // No date or time in the copy: location, project and attendees under the title.
  const details = [m.location && esc(m.location), head && esc(head), m.attendees && `<b>Attendees:</b> ${esc(m.attendees)}`].filter(Boolean);
  const html = `<h3>${esc(m.title)}</h3>${details.length ? `<p>${details.join('<br>')}</p>` : ''}`
    + `${m.notes ? `<p><b>Notes</b></p>${m.notes}` : ''}`
    + `${actions.length ? `<p><b>Actions agreed</b></p><ul>${actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}`;
  const tmp = document.createElement('div');
  tmp.innerHTML = m.notes || '';
  $$('li', tmp).forEach((li) => li.prepend(li.parentElement?.tagName === 'OL' ? `${[...li.parentElement.children].indexOf(li) + 1}. ` : '• '));
  $$('ul, ol', tmp).forEach((list) => list.before('\n'));
  $$('br', tmp).forEach((br) => br.replaceWith('\n'));
  $$('li, p, div', tmp).forEach((el) => el.append('\n'));
  const text = [m.title, m.location || null, head || null, m.attendees && `Attendees: ${m.attendees}`, '',
    m.notes && 'Notes', tmp.textContent.replace(/\n{3,}/g, '\n\n').trim(), '',
    actions.length && 'Actions agreed', ...actions.map((a) => `• ${a}`)].filter((x) => x !== null && x !== undefined && x !== false).join('\n');
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
  const done = m.actions.length - open.length;
  toast(`Minutes copied${done ? ` (${done} completed action${done === 1 ? '' : 's'} left out)` : ''} — paste into an email or document`);
}
