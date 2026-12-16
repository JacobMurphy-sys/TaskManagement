'use strict';
// ✨ The new layout (trial), phase 8: the remaining pages get the shell's page pattern only, their content as it is
// (Projects, Ideas, Forecast, Maintenance, SIM, Calendar, My work, Library, Contacts, the report, the card database,
// Settings, the log, backups). Each page still draws its own row of controls; this moves its parts into the head:
//   the page's name (as in the sidebar) · its main action (the primary button) · its tabs · ⚙ when it has a Config tab
//   · ⋯ (its own menu, and its exports: an Excel or a download link)
// and leaves the rest of the row as the page's toolbar. A person drop-down that the sidebar's Mine / Everyone already
// sets is hidden. The parts moved are the page's own, so each does what it did. Only while the trial is on.

const NL_PAGE_OWN = new Set(['settings', 'planning', 'tasks', 'team', 'dashboard', 'panels', 'notebook', 'cpm', 'kpi', 'capex', 'project', 'nl-kit']);
const NL_PAGE_PERSON = { kanban: 'boardPerson' }; // pages whose person drop-down Mine / Everyone sets (nl.js)
let nlPageObs = null;

function nlPageAfter(view) {
  if (!(typeof nlOn === 'function' && nlOn()) || NL_PAGE_OWN.has(view)) return;
  const m = main();
  // pages that draw themselves again (a filter, a tab) bring their row back: lifted again as it appears
  if (!nlPageObs) {
    let t = null;
    nlPageObs = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { const f = $(':scope > .kanban-tools, :scope > h1', main()); if (nlOn() && !NL_PAGE_OWN.has(state.view) && f && !f.dataset.nlLifted) nlPageAfter(state.view); }, 30); });
    nlPageObs.observe(m, { childList: true });
  }
  const tools = $(':scope > .kanban-tools', m); const bareH1 = !tools ? $(':scope > h1', m) : null;
  if (!tools && !bareH1) return;
  if ((tools || bareH1).dataset.nlLifted) return; // (this row's parts are in the head already)
  const h1 = tools ? $(':scope > h1', tools) : bareH1;
  const k = nlParts(); const head = nlPageHead(); head.dataset.owner = 'page';
  const title = (typeof nlTop === 'function' && nlTop(view) && nlLabel(view)) || h1?.textContent.trim() || '';
  const kids = tools ? [...tools.children] : [];
  const primary = kids.find((el) => el.matches('.primary, button.primary, label.primary, a.primary'));
  const dd = kids.find((el) => el.matches('details.dd'));
  const exports = kids.filter((el) => el.matches('a[download], a.button[href^="api/"]'));
  const tabsEl = kids.find((el) => el.matches('.page-tabs, .pl-halves'));
  const tabLinks = tabsEl ? $$('a', tabsEl) : [];
  const cfgLink = tabLinks.find((a) => /^(config|settings)$/i.test(a.textContent.trim()));
  const tabs = tabLinks.filter((a) => a !== cfgLink).map((a) => [a.getAttribute('href'), a.textContent.trim(), a.closest('.on, .pl-half.on') || a.classList.contains('on')]);
  head.innerHTML = `${k.header({ title, context: '<span class="nl-pg-ctx"></span>',
      gear: cfgLink ? { run: () => { location.hash = cfgLink.getAttribute('href'); }, title: `${title} settings (Config)` } : null,
      more: dd ? false : exports.map((a) => ({ label: /excel/i.test(a.textContent) ? 'Export to Excel' : a.textContent.replace(/^\W+/, '').trim() || 'Download', href: a.getAttribute('href'), download: a.hasAttribute('download') })) })}
    ${tabs.length ? k.tabs({ items: tabs.map(([h, l]) => [h, l]), value: tabs.find((x) => x[2])?.[0] || '', onChange: (h) => { location.hash = h; }, label: `${title} views` }) : ''}`;
  k.wire(head);
  if (cfgLink && (cfgLink.closest('.on') || cfgLink.classList.contains('on'))) $('.nl-head-r .nl-icon[aria-label$="(Config)"]', head)?.setAttribute('aria-pressed', 'true');
  const hr = $('.nl-head-r', head);
  if (primary) { primary.classList.add('nl-btn', 'nl-primary'); hr.insertBefore(primary, hr.firstChild); }
  if (dd) {
    dd.classList.add('nl-kpi-more'); const panel = $('.dd-panel', dd);
    if (panel && exports.length) { exports.reverse().forEach((a) => panel.prepend(a)); panel.insertBefore(document.createElement('hr'), panel.children[exports.length] || null); }
    hr.append(dd);
  } else exports.forEach((a) => a.classList.add('nl-hid'));
  // the person drop-down the sidebar's Mine / Everyone sets
  const pk = NL_PAGE_PERSON[view];
  if (pk && tools) $$('label.person-pick', tools).forEach((l) => { const s = $('select', l); if (s && /everyone/i.test(s.options[0]?.text || '')) l.classList.add('nl-hid'); });
  // what's left of the row is the page's toolbar
  h1?.classList.add('nl-hid'); tabsEl?.classList.add('nl-hid');
  if (tools) {
    tools.dataset.nlLifted = '1'; tools.classList.add('nl-pg-tools');
    if (![...tools.children].some((el) => !el.classList.contains('nl-hid') && !el.classList.contains('spacer'))) tools.classList.add('nl-hid');
  } else bareH1.dataset.nlLifted = '1';
  head.hidden = false;
}
