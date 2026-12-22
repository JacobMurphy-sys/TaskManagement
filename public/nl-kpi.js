'use strict';
// ✨ The new layout (trial), phase 7: Reporting in the page pattern. Reporting's own code still draws every tab
// exactly as before (kpi.js, a3edit.js, quality.js, otd.js); this file moves its controls into the page's head:
//   header: Reporting · ‹ week › · built or loaded when · Rebuild · Prepare this week · ⚙ (Config) · ⋯ (Refresh first)
//   tabs:   Weekly report · Data (Database, Legacy data) · Operations · OTD · Quality · EHS
//   Weekly report: four steps, a compact tracker at the right of the tabs row (Read the source files, Check the figures, Write the commentary, Save the
//   A3), each with its state worked out from what Reporting already knows; then the commentary and the A3 side by
//   side, always (the A3 is open for editing as soon as you're on it: no separate edit mode).
// Only while the trial is on.

const nlKpiOn = () => typeof nlOn === 'function' && nlOn();

// ---- the weekly report: the A3 takes the page; a box clicked on it opens a small editor for that topic beside it (the
// quick way); the whole commentary is a sidebar on the right (a quarter of the width, folding to a thin rail) with a
// tab per column and per section, for the order of topics and the suggestions. a3edit.js draws the commentary as
// before: this sorts it into tabs after each drawing, and the quick editor is a copy of a topic whose every change is
// passed to the topic itself, so it's saved, fitted and drawn on the A3 exactly as when written in the sidebar.
const nlA3ColName = (c) => $('.a3ed-colhead h3', c)?.textContent.trim() || '';
const nlA3SecName = (d) => $('summary b', d)?.textContent.trim() || '';
const nlA3Secs = (c) => $$(':scope > details.a3ed-sec', c).filter((d) => !d.classList.contains('kept'));
const nlA3Open = () => !!store.get('nlA3Side', false);
function nlA3Side(open) {
  store.set('nlA3Side', open); nlA3Tabs();
}
// the A3 and the sidebar fill the screen from where they start down to its bottom, each scrolling in its own box: nothing
// slides under the page's head, and the sidebar stays whole beside the A3 however far it's scrolled
function nlA3Fit(lay = $('.a3ed-layout.nl-a3-side')) {
  const m = main(); if (!lay || !m || !lay.isConnected) return;
  const at = lay.getBoundingClientRect().top + m.scrollTop; // (its top on the screen with the page scrolled to the top)
  lay.style.setProperty('--nl-a3-h', `${Math.max(420, Math.round(window.innerHeight - at - 16))}px`);
}
window.addEventListener('resize', () => nlA3Fit());
function nlA3Tabs() {
  const host = $('#a3ed'); if (!host || !nlKpiOn()) return;
  const lay = host.closest('.a3ed-layout'); const was = lay?.className;
  // (the page's head, as tall as it is: the sidebar fits in the screen under it)
  nlA3Fit(lay); requestAnimationFrame(() => nlA3Fit()); // (again once the page has its head and bars)
  lay?.classList.add('nl-a3-side'); lay?.classList.toggle('closed', !nlA3Open());
  if (lay && lay.className !== was && typeof window.onresize === 'function') setTimeout(() => window.onresize()); // (the A3 fitted to its new width)
  $('.nl-a3bar', host)?.remove(); $('.nl-a3rail', host)?.remove();
  const rail = document.createElement('button'); rail.type = 'button'; rail.className = 'nl-a3rail'; rail.title = 'Open the commentary: every topic, their order and the suggestions';
  rail.innerHTML = '<span aria-hidden="true">‹</span><span class="nl-a3rail-t">Commentary</span>'; rail.onclick = () => nlA3Side(true);
  host.prepend(rail);
  const cols = $$(':scope > section.a3ed-col', host); if (!cols.length) { nlA3PopFill(); return; }
  const col = cols.find((c) => nlA3ColName(c) === store.get('nlA3Col', '')) || cols[0]; const colName = nlA3ColName(col);
  const secs = nlA3Secs(col); const sec = secs.find((d) => nlA3SecName(d) === store.get(`nlA3Sec:${colName}`, '')) || secs[0];
  const bar = document.createElement('div'); bar.className = 'nl-a3bar';
  bar.innerHTML = `<div class="nl-a3cols" role="tablist" aria-label="Commentary columns">${cols.map((c, i) => { const meter = $('.a3ed-meter', c);
      return `<button type="button" role="tab" aria-selected="${c === col}" data-nl-a3col="${i}" class="${meter?.classList.contains('over') ? 'bad' : ''}" title="${esc(`${nlA3ColName(c)}: ${meter?.textContent.trim() || ''}`)}">${esc(nlA3ColName(c))}<span class="nl-a3meter">${esc(meter?.textContent.trim().replace(/ rows used.*/, '') || '')}</span></button>`; }).join('')}
      <span class="spacer"></span><button type="button" class="nl-a3fold" data-nl-a3close title="Fold the commentary away (the A3 takes the width; click a box on it to write)" aria-label="Fold the commentary away">›</button></div>
    <div class="nl-a3secs" role="tablist" aria-label="${esc(colName)}: sections">${secs.map((d, i) => { const bad = $('summary .chip.overdue', d); const n = $('summary .small.muted', d)?.textContent.trim() || '';
      return `<button type="button" role="tab" aria-selected="${d === sec}" data-nl-a3sec="${i}" class="${bad ? 'bad' : ''}" title="${esc(`${nlA3SecName(d)}${n ? ` · ${n}` : ''}${bad ? ` · ${bad.textContent.trim()}` : ''}`)}">${esc(nlA3SecName(d))}${bad ? ' <span class="nl-a3bad" aria-hidden="true">!</span>' : ''}</button>`; }).join('')}</div>`;
  host.insertBefore(bar, cols[0]);
  cols.forEach((c) => c.classList.toggle('nl-a3-off', c !== col));
  for (const c of cols) for (const d of $$(':scope > details.a3ed-sec', c)) { const on = d === sec; d.classList.toggle('nl-a3-off', !on); if (on && !d.open) d.open = true; }
  bar.onclick = (e) => {
    const cb = e.target.closest('[data-nl-a3col]'); const sb = e.target.closest('[data-nl-a3sec]');
    if (e.target.closest('[data-nl-a3close]')) { nlA3Side(false); return; }
    if (cb) store.set('nlA3Col', nlA3ColName(cols[Number(cb.dataset.nlA3col)]));
    else if (sb) store.set(`nlA3Sec:${colName}`, nlA3SecName(secs[Number(sb.dataset.nlA3sec)]));
    else return;
    nlA3Tabs(); $('[aria-selected="true"]', cb ? $('.nl-a3cols', host) : $('.nl-a3secs', host))?.focus();
  };
  nlA3PopFill();
}
// a topic in the sidebar: its column and section shown, it brought into view (only while the sidebar is open)
function nlA3Reveal(el) {
  const c = el?.closest('section.a3ed-col'); if (!c || !nlA3Open()) return;
  const d = el.closest('details.a3ed-sec'); store.set('nlA3Col', nlA3ColName(c)); if (d && !d.classList.contains('kept')) store.set(`nlA3Sec:${nlA3ColName(c)}`, nlA3SecName(d));
  nlA3Tabs(); el.scrollIntoView({ block: 'nearest' });
}

// ---- the quick editor: the topic clicked on the A3, beside its box
const nlA3Pop = () => $('#nl-a3pop');
function nlA3PopClose() {
  const p = nlA3Pop(); if (!p || p.hidden) return;
  p.hidden = true; p.dataset.sel = '';
  if (typeof a3ed !== 'undefined' && a3ed.dirty) a3edSave(0); // (closing saves what was written, straight away)
}
function nlA3PopOpen(sel, anchor) {
  if (!$(`#a3ed ${sel}`)) return;
  let pop = nlA3Pop();
  if (!pop) {
    pop = document.createElement('div'); pop.id = 'nl-a3pop'; pop.className = 'nl-a3pop'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Write this topic'); document.body.append(pop);
    // what's typed or picked here goes to the topic itself (in the sidebar): saved, fitted and drawn as from there
    pop.addEventListener('input', (e) => {
      const t = e.target; const real = nlA3PopReal(t); if (!real) return;
      real.value = t.value; real.dispatchEvent(new Event('input', { bubbles: true }));
      const fit = real.closest('label')?.querySelector('.a3ed-fit'); const mine = t.closest('label'); mine?.querySelector('.a3ed-fit')?.remove(); if (fit && mine) mine.append(fit.cloneNode(true));
      if (t.tagName === 'TEXTAREA') t.rows = Math.min(10, Math.max(3, t.value.split('\n').length + 1));
    });
    pop.addEventListener('click', (e) => {
      if (e.target.closest('[data-pop-x]')) { nlA3PopClose(); return; }
      if (e.target.closest('[data-pop-side]')) { const el = $(`#a3ed ${pop.dataset.sel}`); nlA3PopClose(); nlA3Side(true); nlA3Reveal(el); return; }
      const b = e.target.closest('[data-a3]'); if (!b) return;
      const real = nlA3PopReal(b); if (!real || real.disabled) return;
      real.click();
      // a topic or a blank row added: the editor goes to it (a topic: ready to type)
      if (['add', 'gap'].includes(b.dataset.a3) && a3ed.focus) {
        pop.dataset.sel = `[data-key="${a3ed.focus}"]`; pop._key = a3ed.focus; nlA3PopFill();
        setTimeout(() => { const t = $('textarea, input:not([readonly])', pop); t?.focus({ preventScroll: true }); nlA3PopPlace(); }, 60);
      }
    });
    // Esc closes it, wherever the cursor is (after a button in it, it's no longer in it)
    document.addEventListener('keydown', (e) => { const p = nlA3Pop(); if (e.key === 'Escape' && p && !p.hidden) { e.stopPropagation(); nlA3PopClose(); } }, true);
    // a click anywhere else saves and closes it (a commentary box on the A3 then opens that one)
    document.addEventListener('mousedown', (e) => { const p = nlA3Pop(); if (p && !p.hidden && !p.contains(e.target)) nlA3PopClose(); }, true);
    document.addEventListener('scroll', () => { const p = nlA3Pop(); if (p && !p.hidden) nlA3PopPlace(); }, true);
    window.addEventListener('resize', () => { const p = nlA3Pop(); if (p && !p.hidden) nlA3PopPlace(); });
  }
  pop.dataset.sel = sel; pop._anchor = anchor; pop._key = sel.startsWith('[data-key=') ? sel.slice(11, -2) : null; pop.hidden = false;
  nlA3PopFill(true);
  setTimeout(() => { const t = $('textarea, input:not([readonly])', pop); if (t) { t.focus({ preventScroll: true }); try { t.setSelectionRange(t.value.length, t.value.length); } catch { /* not text */ } } }, 30);
}
// the control in the topic itself that a control in the quick editor stands for
function nlA3PopReal(el) {
  const pop = nlA3Pop(); const item = pop && $(`#a3ed ${pop.dataset.sel}`); if (!item) return null;
  if (el.matches('[data-slot]')) return $(`[data-slot="${el.dataset.slot}"]`, item);
  if (el.matches('[data-wu-text]')) return $('[data-wu-text]', item);
  if (el.matches('[data-a3s]')) return $('[data-a3s]', item);
  if (el.matches('[data-pop-add]')) return $$(`#a3ed .a3ed-add [data-a3="${el.dataset.a3}"]`).find((x) => x.dataset.sec === el.dataset.sec && (x.dataset.label || '') === (el.dataset.label || ''));
  if (el.matches('[data-a3]')) return $$(`[data-a3="${el.dataset.a3}"]`, item).find((x) => (x.dataset.sid || '') === (el.dataset.sid || '') && (x.dataset.line || '') === (el.dataset.line || ''));
  return null;
}
// (again after each drawing of the commentary: the topic as it is now, what's being typed kept as it is)
function nlA3PopFill(first = false) {
  const pop = nlA3Pop(); if (!pop || pop.hidden || !pop.dataset.sel) return;
  const real = $(`#a3ed ${pop.dataset.sel}`); if (!real) { nlA3PopClose(); return; }
  const act = pop.contains(document.activeElement) ? document.activeElement : null;
  const keep = act && (act.dataset.slot !== undefined || act.matches('[data-wu-text]')) ? { slot: act.dataset.slot, wu: act.matches('[data-wu-text]'), v: act.value, a: act.selectionStart, b: act.selectionEnd } : null;
  const col = real.closest('section.a3ed-col'); const sec = real.closest('details.a3ed-sec');
  const copy = real.cloneNode(true); copy.removeAttribute('draggable'); copy.classList.remove('on');
  copy.querySelectorAll('.a3ed-handle, [data-a3="up"], [data-a3="down"]').forEach((x) => x.remove());
  // (a copy takes the text a box was drawn with, not what's in it now)
  $$('[data-slot], [data-wu-text], [data-a3s]', real).forEach((x) => { const c = nlA3PopRealIn(copy, x); if (c) c.value = x.value; });
  copy.querySelectorAll('textarea').forEach((t) => { t.rows = Math.min(10, Math.max(3, t.value.split('\n').length + 1)); });
  pop.innerHTML = `<div class="nl-a3pop-h"><b>${esc(nlA3ColName(col))}${sec ? ` › ${esc(nlA3SecName(sec))}` : ''}</b><span class="spacer"></span>
    <button type="button" class="nl-a3pop-side" data-pop-side title="Open the commentary beside the A3: move it up or down, the other topics, the suggestions">In the commentary ›</button>
    <button type="button" class="nl-a3pop-x" data-pop-x aria-label="Close">✕</button></div>`;
  pop.append(copy);
  const adds = sec && $(':scope > .a3ed-add', sec);
  if (adds) { const f = adds.cloneNode(true); f.className = 'nl-a3pop-add'; $$('[data-a3]', f).forEach((b) => b.setAttribute('data-pop-add', '')); pop.append(f); }
  if (keep) { const t = keep.wu ? $('[data-wu-text]', pop) : $(`[data-slot="${keep.slot}"]`, pop); if (t) { t.value = keep.v; t.focus({ preventScroll: true }); try { t.setSelectionRange(keep.a, keep.b); } catch { /* not text */ } } }
  nlA3PopPlace(first);
}
const nlA3PopRealIn = (box, x) => (x.matches('[data-slot]') ? $(`[data-slot="${x.dataset.slot}"]`, box) : x.matches('[data-wu-text]') ? $('[data-wu-text]', box) : $('[data-a3s]', box));
// beside its box on the A3: under it, or above when there's no room under, kept on the screen
function nlA3PopPlace() {
  const pop = nlA3Pop(); if (!pop || pop.hidden) return;
  let els = pop._key && typeof a3edBoxes === 'function' ? a3edBoxes(pop._key).map((b) => $(`#kpi-sheet [data-cell="${b.row}:${b.col}"]`)).filter(Boolean) : [];
  if (!els.length) els = (pop._anchor || []).filter((x) => x.isConnected); if (!els.length) return;
  const rs = els.map((x) => x.getBoundingClientRect()); const r = { left: Math.min(...rs.map((x) => x.left)), right: Math.max(...rs.map((x) => x.right)), top: Math.min(...rs.map((x) => x.top)), bottom: Math.max(...rs.map((x) => x.bottom)) };
  const w = pop.offsetWidth; const h = pop.offsetHeight; const vw = window.innerWidth; const vh = window.innerHeight;
  let top = r.bottom + 8; if (top + h > vh - 8) top = r.top - h - 8 >= 8 ? r.top - h - 8 : Math.max(8, vh - h - 8);
  const left = Math.max(8, Math.min(vw - w - 8, r.left));
  pop.style.left = `${Math.round(left)}px`; pop.style.top = `${Math.round(top)}px`;
}
if (typeof a3edRender === 'function') {
  const draw = a3edRender; const focus = a3edFocus; const fromSheet = a3edFromSheet;
  // eslint-disable-next-line no-global-assign
  a3edRender = function nlA3edRender(...a) { const r = draw(...a); if (nlKpiOn()) nlA3Tabs(); return r; };
  // eslint-disable-next-line no-global-assign
  a3edFocus = function nlA3edFocus(key, scroll = true) { const r = focus(key, scroll); if (nlKpiOn()) nlA3Reveal($(`#a3ed [data-key="${key}"]`)); return r; };
  // a box on the A3: its topic in the quick editor beside it (and shown in the sidebar, when that's open)
  // eslint-disable-next-line no-global-assign
  a3edFromSheet = function nlA3edFromSheet(row, col) {
    const r = fromSheet(row, col); if (!nlKpiOn() || !r) return r;
    const on = $('#a3ed .a3ed-item.on'); if (!on) return r;
    const sel = on.dataset.key ? `[data-key="${on.dataset.key}"]` : `[data-wu="${on.dataset.wu}"]`;
    const anchor = on.dataset.key ? $$('#kpi-sheet .a3ed-on') : $$(`#kpi-sheet [data-cell="${row}:${col}"]`);
    nlA3PopOpen(sel, anchor.length ? anchor : $$(`#kpi-sheet [data-cell="${row}:${col}"]`));
    return r;
  };
}
const NL_KPI_TABS = [['a3', 'Weekly report'], ['database', 'Data'], ['operations', 'Operations'], ['otd', 'OTD'], ['quality', 'Quality'], ['ehs', 'EHS']];

if (typeof renderKpi === 'function') {
  const kpiDraw = renderKpi;
  // eslint-disable-next-line no-global-assign
  renderKpi = async function nlRenderKpi(arg, tab) {
    const a3 = (!arg || /^\d+$/.test(String(arg))) && tab !== 'database';
    // the weekly report is always open for the commentary (today's ✎ Edit A3, switched on as you arrive)
    if (nlKpiOn() && a3 && !kpiState.editing) { kpiState.editing = true; kpiState.editingAt = location.hash; }
    await kpiDraw(arg, tab);
    if (nlKpiOn()) await nlKpiAfter(arg, tab, a3);
  };
}

async function nlKpiAfter(arg, sub, a3) {
  nlA3PopClose();
  const m = main(); const k = nlParts();
  const tools = $(':scope > .kanban-tools', m) || $('.kanban-tools', m);
  const tabKey = kpiTabOf([arg, sub].filter((x) => x !== undefined));
  const onTab = tabKey === 'vault' ? 'database' : tabKey;
  const cfg = tabKey === 'sources';
  m.classList.add('nl-kpi');
  const head = nlPageHead(); head.dataset.owner = 'kpi';
  const week = a3 || tabKey === 'database' ? $('#kpi-week', m) : null;
  const meta = $('.kpi-meta', m);
  const metaText = meta ? [...meta.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim() : '';
  const rebuild = $('[data-kpi="rebuild"]', m);
  const oldMore = tools ? $(':scope > details.dd', tools) : null;
  const refresh = tools ? $(':scope > [data-kpi-refresh]', tools) : null;
  const gearOk = kpiTabOk('sources') && typeof acctAdmin === 'function' && acctAdmin();
  head.innerHTML = `${k.header({ title: 'Reporting', context: '<span class="nl-kpi-ctx"></span>',
      fresh: a3 && metaText ? { text: metaText.replace(/^W\d+\S*\s·\s/, '') } : null,
      refresh: rebuild ? { run: () => rebuild.click(), label: rebuild.textContent.replace(/^\W+/, '').trim() || 'Rebuild' } : null,
      primary: tools && $('a[href="#/kpi/prepare"]', tools) ? { label: 'Prepare this week', run: () => { location.hash = '#/kpi/prepare'; } } : null,
      gear: gearOk ? { run: () => { location.hash = cfg ? '#/kpi' : '#/kpi/sources'; }, title: cfg ? 'Back from Reporting settings' : 'Reporting settings (Config)' } : null, more: oldMore ? false : [] })}
    ${k.tabs({ items: NL_KPI_TABS.filter(([t]) => kpiTabOk(t)), value: onTab, onChange: (t) => { const id = Number($('#kpi-week')?.value) || ''; location.hash = t === 'a3' ? `#/kpi/${id}` : t === 'database' ? `#/kpi/${id || 0}/database` : KPI_TABS.find((x) => x[0] === t)?.[3] || '#/kpi'; }, label: 'Reporting views' })}
    <div class="nl-kpi-below"></div>`;
  k.wire(head);
  if (cfg) $('.nl-head-r .nl-icon[aria-label^="Back from"]', head)?.setAttribute('aria-pressed', 'true');
  const hr = $('.nl-head-r', head);
  // the page's own Refresh and ⋯ menu, moved into the head (they keep what they do)
  // Refresh goes first in ⋯ where there is one (the head has room for Rebuild and Prepare); beside it otherwise
  const panel = oldMore ? $('.dd-panel', oldMore) : null;
  if (refresh && panel) { refresh.textContent = 'Refresh: read the source files again'; panel.prepend(refresh, document.createElement('hr')); }
  else if (refresh) { refresh.classList.add('nl-btn'); hr.insertBefore(refresh, hr.querySelector('.nl-btn')); }
  if (oldMore) {
    oldMore.classList.add('nl-kpi-more'); hr.append(oldMore);
    // its items are answered by the page's own click handler (on the page), so a click here is passed to it
    oldMore.addEventListener('click', (e) => { const b = e.target.closest('[data-kpi]'); if (!b || b.disabled) return; e.preventDefault(); oldMore.open = false; m.onclick?.({ target: b, preventDefault() {} }); });
  }
  // ‹ the week ›: the page's own week picker between two steps
  if (week) {
    const step = (d) => { const i = week.selectedIndex + d; if (i < 0 || i >= week.options.length) return; week.selectedIndex = i; week.dispatchEvent(new Event('change')); };
    const w = document.createElement('span'); w.className = 'nl-stepper';
    w.innerHTML = '<button type="button" class="nl-btn nl-icon" aria-label="The week before">‹</button><button type="button" class="nl-btn nl-icon" aria-label="The week after">›</button>';
    const [prev, next] = w.children; prev.onclick = () => step(-1); next.onclick = () => step(1);
    prev.disabled = week.selectedIndex <= 0; next.disabled = week.selectedIndex >= week.options.length - 1;
    w.insertBefore(week, next); $('.nl-kpi-ctx', head).append(w);
  }
  // today's heading, tabs and edit switch are in the head now
  if (tools) $$(':scope > h1, :scope > .kpi-tabs, :scope > .spacer, :scope > a[href="#/kpi/prepare"]', tools).forEach((el) => el.classList.add('nl-hid'));
  if (tools && ![...tools.children].some((el) => !el.classList.contains('nl-hid'))) tools.classList.add('nl-hid');
  $$('[data-kpi="edit"], [data-kpi="rebuild"]', m).forEach((el) => el.classList.add('nl-hid'));
  // no edit mode: the edit bar keeps only its buttons (Undo the changes by hand, Back to Prepare) and one line
  const bar = $('.kpi-edit-bar', m);
  if (bar) {
    const keep = $$('button, a.button', bar);
    // no row of its own: the A3's ⓘ, its zoom and Back to Prepare in the tabs row of the head; how to write it is in the ⓘ
    const zoom = meta && $('.kpi-zoom', meta); const info = meta && $('details.kpi-info', meta);
    const hint = 'Click a box on the A3 to write it there; a coloured figure or a trend arrow to set it by hand. The whole commentary is in the sidebar on the right.';
    const row = $('.nl-tabs-row', head);
    if (row) {
      // (in the tabs row, between the tabs and the steps)
      const g = document.createElement('div'); g.className = 'nl-tabs-r nl-a3tools'; g.setAttribute('role', 'toolbar'); g.setAttribute('aria-label', 'The A3');
      if (info) { const pop = $('.kpi-info-pop', info); pop?.insertAdjacentHTML('afterbegin', `<div class="nl-a3hint">${esc(hint)}</div>`); $('summary', info)?.setAttribute('title', 'How to write it, and where this A3 came from'); g.append(info); }
      if (zoom) g.append(zoom);
      keep.forEach((x) => { x.classList.add('small'); if (/prepare/i.test(x.textContent)) { x.title = x.textContent.replace(/^\W+/, '').trim(); x.textContent = '‹ Prepare'; } g.append(x); });
      row.append(g); bar.classList.add('nl-hid');
    } else {
      bar.className = 'nl-kpi-editbar small muted'; bar.innerHTML = `<span>${esc(hint)}</span>`;
      if (zoom || info) { const g = document.createElement('span'); g.className = 'nl-kpi-view'; if (info) g.append(info); if (zoom) g.append(zoom); bar.append(g); }
      keep.forEach((x) => bar.append(x));
    }
    meta?.classList.add('nl-hid');
  }
  const below = $('.nl-kpi-below', head);
  // Data: Database and Legacy data, one tab
  if (onTab === 'database' && kpiTabOk('vault')) {
    const id = Number($('#kpi-week')?.value) || 0;
    below.innerHTML = `<div class="nl-toolbar"><div class="nl-tb-l">${k.seg({ items: [['database', 'Database'], ['vault', 'Legacy data']], value: tabKey, label: 'Which data', onChange: (v) => { location.hash = v === 'vault' ? '#/kpi/vault' : `#/kpi/${id}/database`; } })}</div></div>`;
    k.wire(below);
  }
  // the weekly report: the four steps
  if (a3 && week) {
    const id = Number(week.value) || null;
    const snap = id ? await api.get(`/kpi/snapshots/${id}`).catch(() => null) : null;
    const com = snap ? await api.get(`/kpi/commentary/${encodeURIComponent(snap.week)}`).catch(() => null) : null;
    if (!$('.nl-kpi-below', head)) return;
    const checks = $$('.kpi-action.notice', m).map((x) => x.querySelector('span')?.textContent.replace(/^[^\w]+/, '').trim()).filter(Boolean);
    const when = (iso) => (iso ? fmtDateTime(iso) : '');
    const steps = [
      { k: 'read', t: 'Read the source files', s: snap ? 'done' : 'todo', d: snap ? `${snap.origin === 'ci' ? 'built' : 'loaded'} ${when(snap.loaded_at)}` : 'nothing for this week yet' },
      { k: 'check', t: 'Check the figures', s: !snap ? 'todo' : checks.length || snap.errors?.length ? 'check' : 'done', d: !snap ? '' : checks[0] || (snap.errors?.length ? `${snap.errors.length} cell${snap.errors.length === 1 ? '' : 's'} with errors` : 'nothing to check') },
      { k: 'write', t: 'Write the commentary', s: !snap ? 'todo' : com?.stored ? 'done' : 'todo', d: !snap ? '' : com?.stored ? 'written for this week' : snap.commentary ? 'not written yet' : 'this A3 has no commentary columns' },
      { k: 'save', t: 'Save the A3', s: snap?.exported_at ? 'done' : 'todo', d: snap?.exported_at ? `saved ${when(snap.exported_at)}` : 'not saved yet' },
    ];
    const word = { done: 'Done', check: 'Check', todo: 'To do' };
    // a compact tracker at the right end of the tabs row: a numbered dot each, its state in colour, a short word; the
    // whole of it (what it is, its state and why) in its tooltip and for screen readers
    const short = { read: 'Read', check: 'Check', write: 'Write', save: 'Save' };
    const row = $('.nl-tabs-row', head); if (!row) return;
    const box = document.createElement('div'); box.className = 'nl-tabs-r nl-steps-r';
    box.innerHTML = `<ol class="nl-steps" aria-label="This week's steps">${steps.map((x, i) => { const full = `${i + 1}. ${x.t}: ${word[x.s]}${x.d ? ` · ${x.d}` : ''}`;
      return `${i ? '<li class="nl-step-sep" aria-hidden="true"></li>' : ''}<li><button type="button" class="nl-step ${x.s}" data-nl-step="${x.k}" title="${esc(full)}" aria-label="${esc(full)}">
        <span class="nl-step-n">${x.s === 'done' ? nlSym('ok') : x.s === 'check' ? '!' : i + 1}</span><span class="nl-step-w">${short[x.k]}</span></button></li>`; }).join('')}</ol>`;
    row.append(box);
    box.onclick = (e) => {
      const b = e.target.closest('[data-nl-step]'); if (!b) return;
      const s = b.dataset.nlStep;
      if (s === 'read') location.hash = snap ? `#/kpi/prepare/${encodeURIComponent(snap.week)}` : '#/kpi/prepare';
      else if (s === 'check') ($('.kpi-action.notice', m) || $('#kpi-wrap', m))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else if (s === 'write') { if (!nlA3Open()) nlA3Side(true); const ed = $('#a3ed', m); ed?.scrollIntoView({ behavior: 'smooth', block: 'start' }); ed?.querySelector('.a3ed-col:not(.nl-a3-off) textarea, .a3ed-col:not(.nl-a3-off) input')?.focus(); }
      else if (s === 'save') { const sv = $('[data-kpi="save"]'); if (sv && !sv.disabled) sv.click(); else toast('Set the folder the A3 is saved in on Config first', 'error'); }
    };
  }
  requestAnimationFrame(() => nlA3Fit()); setTimeout(() => nlA3Fit(), 300); // (the A3 and the sidebar fitted to the screen as drawn now)
  head.hidden = false;
}
