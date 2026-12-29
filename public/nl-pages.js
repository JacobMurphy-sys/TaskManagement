'use strict';
// ✨ The new layout (trial), phase 8: the remaining pages get the shell's page pattern only, their content as it is
// (Projects, Ideas, Forecast, Maintenance, SIM, Calendar, My work, Library, Contacts, the report, the card database,
// Settings, the log, backups). Each page still draws its own row of controls; this moves its parts into the head:
//   the page's name (as in the sidebar) · its main action (the primary button) · its tabs · ⚙ when it has a Config tab
//   · ⋯ (its own menu, and its exports: an Excel or a download link)
// and leaves the rest of the row as the page's toolbar, or, when only a little is left, moves that up into the head
// too (nlPageRowUp). The parts moved are the page's own, so each does what it did. Only while the trial is on.

const NL_PAGE_OWN = new Set(['settings', 'planning', 'tasks', 'team', 'dashboard', 'panels', 'notebook', 'cpm', 'kpi', 'capex', 'project', 'nl-kit', 'runs']);
let nlPageObs = null;

// Up to three controls, no wider together than NL_ROW_UP px: they go to the left of the main action, and the row
// goes. Words left in the row: a short line beside the title, a long one behind an ⓘ. Wider rows (SIM's day, the
// calendar's) stay as the page's toolbar. The controls are moved, not copied, so each does what it did.
const NL_ROW_UP = 560;
// A page that draws itself again (the log as you search, a filter) looks its controls up by id straight after
// replacing #main's content: the moved ones from before must be gone by then, or it finds those instead of its
// new ones. So they leave the head the moment #main's content is replaced; the new row then comes up as before.
// The main action and the tabs stay in the head until it's drawn again, so they give up their ids at that moment
// (Forecast's Upload wired the old file box, and a second upload did nothing).
(() => {
  const el = document.getElementById('main'); const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (!el || !d) return;
  Object.defineProperty(el, 'innerHTML', { configurable: true, get() { return d.get.call(this); },
    set(v) {
      document.querySelectorAll('#nl-pagehead .nl-pg-up').forEach((x) => x.remove());
      document.querySelectorAll('#nl-pagehead[data-owner="page"] [id]').forEach((x) => x.removeAttribute('id'));
      d.set.call(this, v);
    } });
})();
function nlPageRowUp(tools, head, primary) {
  // (a control the page shows a moment later, e.g. Contacts' departments once loaded, goes along; it's counted as a
  // select would be: about 200px)
  const left = [...tools.children].filter((el) => !el.classList.contains('nl-hid') && !el.classList.contains('spacer'));
  const words = left.filter((el) => el.matches('span, p, small') && !el.querySelector('input, select, button, a'));
  const ctl = left.filter((el) => !words.includes(el));
  const w = ctl.reduce((n, el) => n + (el.offsetParent !== null ? el.getBoundingClientRect().width : 200), 0);
  // up to three controls; up to five when they're all plain buttons (Maintenance's Blank cards, Lists, ABC, Report), which
  // take less room than a box or a list
  const plain = ctl.every((el) => el.matches('button, a.button, label.button'));
  if (ctl.length > (plain ? 5 : 3) || w > NL_ROW_UP) return;
  const ctx = $('.nl-pg-ctx', head); const hr = $('.nl-head-r', head);
  for (const el of words) {
    if (el.textContent.trim().length <= 90) { el.classList.add('nl-pg-note'); el.title = el.textContent.trim(); ctx.append(el); continue; }
    ctx.insertAdjacentHTML('beforeend', '<details class="hint nl-pg-hint"><summary aria-label="About this page" title="About this page">ⓘ</summary><div class="hint-pop"></div></details>');
    $('.hint-pop', ctx.lastElementChild).append(el);
  }
  if (ctl.length) {
    // a box being typed in (the log's search draws itself again as you type) keeps the cursor where it was
    const a = document.activeElement; const typing = a && ctl.some((el) => el.contains(a)) ? { el: a, s: a.selectionStart, e: a.selectionEnd } : null;
    const box = document.createElement('div'); box.className = 'nl-pg-up'; box.append(...ctl); hr.insertBefore(box, primary && primary.parentElement === hr ? primary : hr.firstChild);
    if (typing) { typing.el.focus({ preventScroll: true }); try { typing.el.setSelectionRange(typing.s, typing.e); } catch { /* not a text box */ } }
  }
  tools.classList.add('nl-hid');
}

function nlPageAfter(view) {
  if (!(typeof nlOn === 'function' && nlOn()) || NL_PAGE_OWN.has(view)) return;
  const m = main();
  // Backups' line on the data folder names where it moves in the old Settings; here it's System › Data folder (nl-settings.js)
  if (view === 'backups') $$('span', m).filter((s) => / Settings › Accounts & server › $/.test(s.querySelector('i')?.previousSibling?.textContent || '') && s.querySelector('i').textContent === 'Server: Data folder')
    .forEach((s) => { const i = s.querySelector('i'); i.previousSibling.textContent = i.previousSibling.textContent.replace('Accounts & server › ', 'System › '); i.textContent = 'Data folder'; });
  // pages that draw themselves again (a filter, a tab) bring their row back: lifted again as it appears
  if (!nlPageObs) {
    // (straight away, in the observer's own turn: before the screen is drawn, so the row never shows in its old place)
    nlPageObs = new MutationObserver(() => { const f = $(':scope > .kanban-tools, :scope > h1', main()); if (nlOn() && !NL_PAGE_OWN.has(state.view) && f && !f.dataset.nlLifted) nlPageAfter(state.view); });
    nlPageObs.observe(m, { childList: true });
  }
  const tools = $(':scope > .kanban-tools', m); const bareH1 = !tools ? $(':scope > h1', m) : null;
  // (the same page with no row this time, one idea open say: the head kept from before goes)
  if (!tools && !bareH1) { const h0 = $('#nl-pagehead'); if (h0?.dataset.owner === 'page' && typeof nlHeadClear === 'function') nlHeadClear(); return; }
  if ((tools || bareH1).dataset.nlLifted) return; // (this row's parts are in the head already)
  // a row with no main action of its own, and straight under it a section heading that has one (Maintenance's Machine
  // tickets: "Maintenance issues", a line about it, Excel, PDF, + New issue): its actions join the row, so they come up
  // into the head as any row's do; its heading goes (the tab says it), its line becomes the page's note
  if (tools && !$(':scope > .primary', tools)) {
    const sec = tools.nextElementSibling;
    if (sec && sec.matches('.row') && $(':scope > div > h2', sec) && $(':scope > .primary', sec)) {
      const line = $(':scope > div > .small', sec);
      if (line) { const note = document.createElement('span'); note.className = 'small muted'; note.textContent = line.textContent.trim(); tools.append(note); }
      const acts = [...sec.children].filter((el) => el.matches('a, button, label.button'));
      // (the page listens for clicks on #main as a whole — Machine tickets' + New issue: out of it in the head, a click is
      // handed to that listener as if it were still there)
      for (const el of acts.filter((x) => x.matches('button'))) {
        el.addEventListener('click', (e) => { const m2 = main(); if (m2.contains(el) || typeof m2.onclick !== 'function') return;
          m2.onclick.call(m2, { target: e.target, currentTarget: m2, preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() }); });
      }
      tools.append(...acts);
      sec.classList.add('nl-hid');
    }
  }
  const h1 = tools ? $(':scope > h1', tools) : bareH1;
  const k = nlParts(); const head = nlPageHead(); head.dataset.owner = 'page'; head.dataset.view = view;
  const title = (typeof nlTop === 'function' && nlTop(view) && nlLabel(view)) || h1?.textContent.trim() || '';
  const kids = tools ? [...tools.children] : [];
  const primary = kids.find((el) => el.matches('.primary, button.primary, label.primary, a.primary'));
  const dd = kids.find((el) => el.matches('details.dd'));
  const exports = kids.filter((el) => el.matches('a[download], a.button[href^="api/"]'));
  // the page's less-used buttons (data-nl-more="its label in the menu": Inventory's Blank cards and Config) go in ⋯ too
  const menuBtns = dd ? [] : kids.filter((el) => el.matches('[data-nl-more]'));
  // a button marked data-nl-tabs-end (Inventory's basket) goes at the right end of the tabs row, under the head's actions
  const tabEnd = kids.filter((el) => el.matches('[data-nl-tabs-end]'));
  const tabsEl = kids.find((el) => el.matches('.page-tabs, .pl-halves'));
  const tabLinks = tabsEl ? $$('a', tabsEl) : [];
  const cfgLink = tabLinks.find((a) => /^(config|settings)$/i.test(a.textContent.trim()));
  const tabs = tabLinks.filter((a) => a !== cfgLink).map((a) => [a.getAttribute('href'), a.textContent.trim(), a.closest('.on, .pl-half.on') || a.classList.contains('on')]);
  head.innerHTML = `${k.header({ title, context: '<span class="nl-pg-ctx"></span>',
      gear: cfgLink ? { run: () => { location.hash = cfgLink.getAttribute('href'); }, title: `${title} settings (Config)` } : null,
      more: dd ? false : [...menuBtns.map((b) => ({ label: b.dataset.nlMore || b.textContent.trim(), run: () => b.click() })),
        ...exports.map((a) => ({ label: /excel/i.test(a.textContent) ? 'Export to Excel' : a.textContent.replace(/^\W+/, '').trim() || 'Download', href: a.getAttribute('href'), download: a.hasAttribute('download') }))] })}
    ${tabs.length ? k.tabs({ items: tabs.map(([h, l]) => [h, l]), value: tabs.find((x) => x[2])?.[0] || '', onChange: (h) => { location.hash = h; }, label: `${title} views` }) : ''}`;
  k.wire(head);
  if (cfgLink && (cfgLink.closest('.on') || cfgLink.classList.contains('on'))) $('.nl-head-r .nl-icon[aria-label$="(Config)"]', head)?.setAttribute('aria-pressed', 'true');
  const hr = $('.nl-head-r', head);
  if (tabEnd.length) {
    const row = $('.nl-tabs-row', head);
    if (row) { let r = $(':scope > .nl-tabs-r', row); if (!r) { r = document.createElement('div'); r.className = 'nl-tabs-r'; row.append(r); } r.append(...tabEnd); }
    else hr.append(...tabEnd);
    tabEnd.forEach((b) => b.classList.add('nl-tab-end'));
  }
  if (primary) { primary.classList.add('nl-btn', 'nl-primary'); hr.insertBefore(primary, hr.firstChild); }
  if (dd) {
    dd.classList.add('nl-kpi-more'); const panel = $('.dd-panel', dd);
    if (panel && exports.length) { exports.reverse().forEach((a) => panel.prepend(a)); panel.insertBefore(document.createElement('hr'), panel.children[exports.length] || null); }
    hr.append(dd);
  } else { exports.forEach((a) => a.classList.add('nl-hid')); menuBtns.forEach((b) => b.classList.add('nl-hid')); } // (still there, hidden: the menu clicks them)
  // what's left of the row is the page's toolbar; a row with only a little in it goes up into the head instead
  h1?.classList.add('nl-hid'); tabsEl?.classList.add('nl-hid');
  if (tools) {
    tools.dataset.nlLifted = '1'; tools.classList.add('nl-pg-tools');
    if (![...tools.children].some((el) => !el.classList.contains('nl-hid') && !el.classList.contains('spacer'))) tools.classList.add('nl-hid');
    else nlPageRowUp(tools, head, primary);
  } else bareH1.dataset.nlLifted = '1';
  head.hidden = false;
}
