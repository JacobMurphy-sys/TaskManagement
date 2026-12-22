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
    bar.className = 'nl-kpi-editbar small muted';
    bar.innerHTML = '<span>Write the commentary on the left (or click its box on the A3). Click a coloured figure or a trend arrow on the A3 to set it by hand.</span>';
    keep.forEach((b) => bar.append(b));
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
      else if (s === 'write') { const ed = $('#a3ed', m); ed?.scrollIntoView({ behavior: 'smooth', block: 'start' }); ed?.querySelector('textarea, input, [contenteditable]')?.focus(); }
      else if (s === 'save') { const sv = $('[data-kpi="save"]'); if (sv && !sv.disabled) sv.click(); else toast('Set the folder the A3 is saved in on Config first', 'error'); }
    };
  }
  head.hidden = false;
}
