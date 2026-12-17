'use strict';
// ✨ The new layout (trial), phase 7: Capacity in the page pattern. Capacity planning's own code still draws every
// tab exactly as before (cpm.js); this file only moves its controls into the page's head, after each drawing:
//   header:  Capacity · Perso | Matching · the scenario · Apply flex · generated (⚠ out of date) · Refresh · ⚙ · ⋯
//   tabs:    CPM Monthly · CPM Daily · Site Capacity · Headcount · Flex (Config is behind ⚙)
//   toolbar: the tab's own switches (CPM Daily: ‹ month › · Cards or Items | Capacity needed · Split by priority)
// CPM Daily's "Everything is done before its cut-off" becomes a banner beside its tiles (amber when work is pushed
// past a cut-off). The controls moved are the page's own, so each does exactly what it did. Only while the trial is on.

const nlCpmOn = () => typeof nlOn === 'function' && nlOn();
// the tabs keep Capacity's own names (CPM Monthly, CPM Daily, Site Capacity, Headcount, Flex); Config is behind ⚙
const NL_CPM_TABS = CPM_TABS.filter(([k]) => k !== 'config');

if (typeof renderCpm === 'function') {
  const cpmDraw = renderCpm;
  // eslint-disable-next-line no-global-assign
  renderCpm = async function nlRenderCpm(tab) {
    // the controls moved into the head last time keep their ids until the head is drawn again; cpm.js wires its
    // handlers by id, so it would find those old ones first and leave the new ones dead after one change
    const h = document.getElementById('nl-pagehead');
    if (h?.dataset.owner === 'cpm') $$('[id]', h).forEach((el) => el.removeAttribute('id'));
    await cpmDraw(tab);
    if (nlCpmOn()) nlCpmAfter();
  };
}

function nlCpmAfter() {
  const m = main(); const body = $('#cpm-body', m); if (!body) return;
  const k = nlParts(); const tab = store.get('cpmTab', 'overview');
  const cfg = CPM_CONFIG.some(([c]) => c === tab);
  m.classList.add('nl-cpm');
  const tools = $(':scope > .kanban-tools', m); tools?.classList.add('nl-hid');
  const row = ['overview', 'day'].includes(tab) ? $('.pl-filters', body) || $(':scope > .row', body) : null;
  const pick = (sel) => (row ? $(sel, row) : null);
  const lineSeg = pick('[aria-label="Perso or Matching"]');
  const scen = pick('#cpm-day-sc, #cpm-m-sc');
  const flexLbl = pick('#cpm-day-flex, #cpm-flex, #cpm-m-flex')?.closest('label');
  const excel = row ? $$('a[download]', row) : [];

  const head = nlPageHead(); head.dataset.owner = 'cpm';
  const gen = $('#cpm-gen'); const rf = $('#cpm-refresh');
  const more = [...excel.map((a) => ({ label: /Excel\s*$/.test(a.textContent.trim()) ? 'Export to Excel' : a.textContent.trim(), href: a.getAttribute('href'), download: true })),
    { label: 'Fold every section', run: () => $('[data-fold-all="1"]')?.click() }, { label: 'Open every section', run: () => $('[data-fold-all="0"]')?.click() }];
  head.innerHTML = `${k.header({ title: 'Capacity',
      stream: lineSeg ? { items: [['perso', 'Perso'], ['match', 'Matching']], value: cpmLine(), label: 'Perso or Matching', onChange: (v) => { store.set('cpmLine', v); renderCpm(tab); } } : null,
      context: '<span class="nl-cpm-ctx"></span>',
      refresh: rf ? { run: () => rf.click(), label: 'Refresh' } : null,
      gear: { run: () => { location.hash = cfg ? '#/cpm/overview' : '#/cpm/config'; }, title: cfg ? 'Back from Capacity settings' : 'Capacity settings (Config)' }, more })}
    ${k.tabs({ items: NL_CPM_TABS, value: cfg ? '' : tab, onChange: (t) => { location.hash = `#/cpm/${t}`; }, label: 'Capacity views' })}
    <div class="nl-toolbar nl-cpm-tb" hidden><div class="nl-tb-l"></div><div class="nl-tb-r"></div></div>`;
  k.wire(head);
  if (cfg) $('.nl-head-r .nl-icon[aria-label^="Back from"]', head)?.setAttribute('aria-pressed', 'true');
  // the page's own controls, moved: the scenario and Apply flex in the head, the generated time beside Refresh
  const ctx = $('.nl-cpm-ctx', head);
  if (scen) { const w = document.createElement('label'); w.className = 'nl-ctx-l'; w.innerHTML = '<span class="small muted">Scenario</span>'; w.append(scen); scen.classList.add('nl-ctx'); ctx.append(w); }
  if (flexLbl) { flexLbl.classList.add('nl-cpm-flex'); const t = [...flexLbl.childNodes].find((n) => n.nodeType === 3 && /apply flex/i.test(n.textContent)); if (t) t.textContent = ' Apply flex'; ctx.append(flexLbl); }
  if (gen) { gen.classList.add('nl-fresh'); $('.nl-head-r', head).prepend(gen); }
  const stale = !!gen?.querySelector('.pl-warn');
  if (stale) $$('.nl-head-r .nl-btn', head).find((b) => /Refresh/.test(b.textContent))?.classList.add('nl-warn-btn');
  // the rest of the tab's switches: the toolbar
  if (row) {
    lineSeg?.classList.add('nl-hid'); excel.forEach((a) => a.classList.add('nl-hid'));
    const tb = $('.nl-cpm-tb', head); const left = $('.nl-tb-l', tb); const right = $('.nl-tb-r', tb);
    const month = $('#cpm-day-month', row);
    if (month) {
      const step = (d) => { const i = month.selectedIndex + d; if (i < 0 || i >= month.options.length) return; month.selectedIndex = i; month.dispatchEvent(new Event('change')); };
      const wrap = document.createElement('span'); wrap.className = 'nl-stepper';
      wrap.innerHTML = '<button type="button" class="nl-btn nl-icon" aria-label="The month before">‹</button><button type="button" class="nl-btn nl-icon" aria-label="The month after">›</button>';
      const [prev, next] = wrap.children; prev.onclick = () => step(-1); next.onclick = () => step(1);
      prev.disabled = month.selectedIndex <= 0; next.disabled = month.selectedIndex >= month.options.length - 1;
      wrap.insertBefore(month, next); left.append(wrap);
    }
    for (const el of [...row.children]) {
      if (el.classList.contains('nl-hid') || el === month) continue;
      if (el.matches('details.dd')) right.append(el); else left.append(el);
    }
    const prio = $('#cpm-day-prio', left)?.closest('label'); if (prio) { const t = [...prio.childNodes].find((n) => n.nodeType === 3 && /priority/.test(n.textContent)); if (t) t.textContent = ' Split by priority'; }
    tb.hidden = !left.children.length && !right.children.length;
    row.classList.add('nl-hid');
  }
  // CPM Daily: whether everything is done before its cut-off, in one place and compact. Late: the page's own box
  // with the details becomes the warning (amber, its mark); all on time: one short line above the tiles.
  if (tab === 'day') {
    const ok = $('.cpm-late-ok', body); const late = $('.cpm-late-note', body); const tiles = $('.kdb-tiles', body);
    if (late && !late.classList.contains('nl-cpm-late')) {
      late.classList.add('nl-cpm-late'); late.setAttribute('role', 'status');
      const h = $('.cpm-late-h', late); if (h && !$('.nl-sym', h)) h.insertAdjacentHTML('afterbegin', `${nlSym('warn')}<span class="nl-sr">Warning: </span>`);
    }
    if (ok && tiles && !$('.nl-cpm-ok', body)) {
      tiles.insertAdjacentHTML('beforebegin', `<p class="nl-cpm-ok" role="status">${nlSym('ok')}<b>Everything is done before its cut-off</b><span>the day worked in the order it comes in</span></p>`);
      ok.classList.add('nl-hid');
    }
  }
  head.hidden = false;
}
