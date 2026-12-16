'use strict';
// ✨ The new layout (trial), phase 7: CAPEX. The list keeps its content under the standard head (CAPEX · which
// investments · + New investment · ⋯); the person drop-down is the sidebar's Mine / Everyone. Opening an investment
// goes to a page of its own (#/capex/<id>, #/capex/new) instead of the window: a breadcrumb, the title and its status,
// One-pager and IR pack, a strip of its figures (cost, payback, NPV, ROI, who asked), then today's form exactly as it
// is (approval, the steps on the left and the step's questions on the right), with "Required" and "Important" in
// words, Back and Next naming the steps beside it, and each step's state in a word. The form is capexForm's own, moved onto the page, so saving,
// approving and the IR pack do what they did. Only while the trial is on.

const nlCxOn = () => typeof nlOn === 'function' && nlOn();

if (typeof renderCapex === 'function' && typeof capexForm === 'function') {
  const cxDraw = renderCapex; const cxForm = capexForm;
  // eslint-disable-next-line no-global-assign
  renderCapex = async function nlRenderCapex(openId) {
    if (!nlCxOn()) return cxDraw(openId);
    // drawn again without an investment (after a save, a decision) while one is open: back to the list
    if (!openId && /^#\/capex\/./.test(location.hash)) { location.hash = '#/capex'; return; }
    await cxDraw(openId === 'new' ? undefined : openId);
    if (openId === 'new') { const d = await api.get('/capex'); capexForm(null, d); return; }
    if (!$('.nl-cx-page', main())) nlCxListHead();
  };
  // eslint-disable-next-line no-global-assign
  capexForm = function nlCapexForm(x, d) {
    if (!nlCxOn()) return cxForm(x, d);
    const want = `#/capex/${x ? x.id : 'new'}`;
    if (location.hash !== want) { location.hash = want; return; } // the page opens from its address (Back works)
    cxForm(x, d); nlCxToPage(x, d);
  };
}

// the list: the standard head
function nlCxListHead() {
  const m = main(); const tools = $(':scope > .kanban-tools', m); if (!tools) return;
  const k = nlParts(); const head = nlPageHead(); head.dataset.owner = 'capex';
  const seg = $(':scope > .seg', tools); const dd = $(':scope > details.dd', tools); const nw = $('#cx-new', tools);
  head.innerHTML = k.header({ title: 'CAPEX', context: '<span class="nl-cx-ctx"></span>', primary: nw ? { label: '+ New investment', run: () => nw.click() } : null, more: dd ? false : [] });
  k.wire(head);
  if (seg) { seg.classList.add('nl-cx-seg'); $('.nl-cx-ctx', head).append(seg); }
  if (dd) { dd.classList.add('nl-kpi-more'); $('.nl-head-r', head).append(dd); }
  tools.classList.add('nl-hid');
  $('#cx-who', m)?.closest('label')?.classList.add('nl-hid'); // the person: Mine / Everyone in the sidebar
  head.hidden = false;
}

// an investment: today's window, moved onto a page of its own
async function nlCxToPage(x, d) {
  const body = $('#modal-body'); if (!body) return;
  const mh = $('.modal-head', body);
  const one = mh ? $('a[href$="onepager.pdf"]', mh) : null; const pack = mh ? $('details.dd', mh) : null;
  const page = document.createElement('div'); page.className = 'nl-cx-page';
  const form = document.createElement('div'); form.className = 'nl-cx-form';
  [...body.childNodes].forEach((n) => { if (n !== mh) form.append(n); });
  if (typeof modal === 'function' && modal().open) modal().close();
  const S = d.statuses || {}; const cur = x?.currency || state.settings.currency;
  const withWho = x ? cxWith(x).replace(/<[^>]+>/g, '').trim() : '';
  const m = main(); m.innerHTML = ''; m.append(page);
  const head = nlPageHead(); head.dataset.owner = 'capex';
  head.innerHTML = `<nav class="nl-crumb small"><a href="#/capex">CAPEX</a> › ${esc(x ? x.ref || '' : 'New investment')}</nav>
    <header class="nl-head"><div class="nl-head-l"><h1>${esc(x ? x.title : 'New investment')}</h1>${x ? `<span class="nl-chip nl-cx-st" style="--sc:${CAPEX_STATUS_COL[x.status] || '#888'}">${esc(S[x.status] || x.status)}${withWho ? ` · ${esc(withWho)}` : ''}</span>` : ''}</div>
      <div class="nl-head-r"></div></header>`;
  const hr = $('.nl-head-r', head);
  if (one) { one.className = 'nl-btn'; one.textContent = 'One-pager'; hr.append(one); }
  if (pack) { pack.classList.add('nl-kpi-more', 'nl-cx-pack'); const s = $('summary', pack); if (s) s.textContent = 'Download IR pack'; hr.append(pack); }
  head.hidden = false;
  // the figures, as last saved (the model's own results, as the form shows them)
  if (x) {
    page.insertAdjacentHTML('afterbegin', `<div class="nl-kpis nl-cx-sum" style="--n:5">
      <div class="nl-kpi"><span class="nl-kpi-l">Cost</span><span class="nl-kpi-v">${esc(money(x.amount, cur))}</span><span class="nl-kpi-s">${esc([x.category, x.planned_date ? `planned ${capexQuarter(x.planned_date)}` : ''].filter(Boolean).join(' · '))}</span></div>
      <div class="nl-kpi" data-nl-cx="payback"><span class="nl-kpi-l">Payback</span><span class="nl-kpi-v">—</span><span class="nl-kpi-s">as the model works it out</span></div>
      <div class="nl-kpi" data-nl-cx="npv"><span class="nl-kpi-l">NPV</span><span class="nl-kpi-v">—</span><span class="nl-kpi-s">as last saved</span></div>
      <div class="nl-kpi" data-nl-cx="roi"><span class="nl-kpi-l">ROI</span><span class="nl-kpi-v">—</span><span class="nl-kpi-s">as last saved</span></div>
      <div class="nl-kpi"><span class="nl-kpi-l">Requested by</span><span class="nl-kpi-v nl-cx-who">${esc(x.owner || '—')}</span><span class="nl-kpi-s">priority: ${esc(String(PRIORITY[x.priority] || '').toLowerCase())}</span></div></div>`);
    api.get(`/capex/${x.id}/ir`).then((s) => {
      const R = s?.results || {}; const set = (key, v) => { const el = $(`[data-nl-cx="${key}"] .nl-kpi-v`, page); if (el && v) el.textContent = v; };
      set('payback', R.payback_years !== null && R.payback_years !== undefined ? `${Math.round(R.payback_years * 12)} months` : x.payback_months ? `${x.payback_months} months` : '');
      set('npv', R.npv !== null && R.npv !== undefined ? `${Math.round(R.npv).toLocaleString('en-GB')} k${cur}` : '');
      set('roi', R.roi !== null && R.roi !== undefined ? `${Math.round(R.roi)}%` : '');
    }).catch(() => {});
  }
  page.append(form);
  // Cancel (today's "close the window") goes back to the list
  page.addEventListener('click', (e) => { if (e.target.closest('[data-action="close-modal"]')) { e.stopPropagation(); e.preventDefault(); location.hash = '#/capex'; } }, true);
  // the steps' words: Required and Important (optional ones unmarked), Back and Next naming their step, each step's state
  const ir = $('#cx-ir', form); if (!ir) return;
  const tidy = () => {
    $$('.cxg-tag.cxg-p1:not([data-nl])', ir).forEach((t) => { t.textContent = 'Required'; t.dataset.nl = 1; });
    $$('.cxg-tag.cxg-p2:not([data-nl])', ir).forEach((t) => { t.textContent = 'Important'; t.dataset.nl = 1; });
    $$('.cxg-tag.cxg-p3', ir).forEach((t) => t.classList.add('nl-hid'));
    $$('.cxg-legend', ir).forEach((l) => l.classList.add('nl-hid'));
    const steps = $$('.cxg-steps [data-cxg-go]', ir); const title = (k) => steps.find((b) => b.dataset.cxgGo === k)?.textContent.replace(/^\s*(✓|\d+)\s*/, '').replace(/\s*(done|check|to do)\s*$/, '').trim();
    $$('.cxg-body [data-cxg-go]:not([data-nl])', ir).forEach((b) => { const t = title(b.dataset.cxgGo); if (t) b.textContent = `${/Back/.test(b.textContent) ? 'Back' : 'Next'}: ${t}`; b.dataset.nl = 1; });
    steps.forEach((b) => { if (b.querySelector('.nl-cx-stw')) return; const st = b.classList.contains('ok') ? '' : b.classList.contains('part') ? 'check' : 'to do';
      if (st) b.insertAdjacentHTML('beforeend', `<span class="nl-cx-stw ${st === 'check' ? 'warn' : ''}">${st}</span>`); });
  };
  new MutationObserver(tidy).observe(ir, { childList: true, subtree: true }); tidy();
}
