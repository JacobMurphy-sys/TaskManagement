'use strict';
// ✨ The new layout (trial): Settings in the page pattern and using its room. Settings draws itself as before
// (app.js, accounts.js); afterwards, while the trial is on:
//   head:     Settings, its groups (General, Accounts & server, Lists & team pack, Charter template) as the tabs
//   sections: packed in columns at their own height (no section stretched to its neighbour's); Accounts across
//   Accounts: one compact row per account: the role, its rights and modules as a line of words; "Change" opens the
//             ticks (the same boxes, so a tick saves as before), one account at a time
//   Pages:    the page list in a section of its own, with the sidebar's line icons, said as the sidebar's
// Only while the trial is on.

const nlSetOn = () => typeof nlOn === 'function' && nlOn();
const nlSetOpen = new Set(); // the accounts opened to change (by username), kept while the page is drawn again

for (const fn of ['renderSettings', 'renderMySettings']) {
  if (typeof window[fn] !== 'function') continue;
  const draw = window[fn];
  window[fn] = async function nlSettingsDraw(...a) { const r = await draw(...a); if (nlSetOn() && state.view === 'settings') nlSettingsAfter(); return r; };
}
// (renderSettings is a function declaration: the name the rest of the app calls is the window's, set above)

function nlSettingsAfter() {
  const m = main(); if (!m.querySelector('.grid.dash')) return;
  m.classList.add('nl-set');
  const k = nlParts(); const head = nlPageHead(); head.dataset.owner = 'page';
  const seg = $('.settings-tabs', m); const tabs = seg ? $$('[data-set-tab]', seg).map((b) => [b.dataset.setTab, b.textContent.trim()]) : [];
  const on = seg ? $('[data-set-tab].on', seg)?.dataset.setTab : '';
  head.innerHTML = `${k.header({ title: 'Settings', more: [] })}${tabs.length > 1 ? k.tabs({ items: tabs, value: on, label: 'Settings groups', onChange: (t) => { $(`[data-set-tab="${t}"]`, m)?.click(); nlSettingsAfter(); } }) : ''}`;
  k.wire(head); head.hidden = false;
  $(':scope > h1', m)?.classList.add('nl-hid'); seg?.classList.add('nl-hid');
  // a section with a wide table goes across both columns
  $$('.grid.dash > .card', m).forEach((c) => c.classList.toggle('nl-wide', !!c.querySelector('tr[data-acct]')));
  nlSetAccounts(m); nlSetPages(m);
}

// Accounts: each row's rights and modules as words, the ticks behind "Change"
function nlSetAccounts(m) {
  for (const tr of $$('tr[data-acct]', m)) {
    if (tr.dataset.nlDone) continue; tr.dataset.nlDone = '1';
    const user = tr.querySelector('td:nth-child(2) b')?.textContent.trim() || tr.dataset.acct;
    const ticks = $$('.mod-ticks', tr); if (!ticks.length) continue;
    const words = (box) => $$('label', box).filter((l) => l.querySelector('input')?.checked).map((l) => l.textContent.replace(NL_EMOJI, '').trim());
    for (const box of ticks) {
      const w = words(box); const sum = document.createElement('div'); sum.className = 'nl-acct-sum small';
      sum.textContent = w.length ? w.join(' · ') : box.classList.contains('acct-rights') ? 'no extra rights' : 'Basic pack only';
      box.after(sum);
    }
    const cell = tr.lastElementChild; const b = document.createElement('button'); b.type = 'button'; b.className = 'nl-btn nl-sm nl-acct-edit';
    const open = nlSetOpen.has(user); tr.classList.toggle('nl-open', open); b.textContent = open ? 'Done' : 'Change'; b.setAttribute('aria-expanded', String(open));
    b.title = 'Change this account\'s rights and modules (each tick saves straight away)';
    b.onclick = () => { const now = !tr.classList.contains('nl-open'); for (const o of $$('tr.nl-open', m)) if (o !== tr) { o.classList.remove('nl-open'); const ob = $('.nl-acct-edit', o); if (ob) { ob.textContent = 'Change'; ob.setAttribute('aria-expanded', 'false'); } }
      nlSetOpen.clear(); if (now) nlSetOpen.add(user); tr.classList.toggle('nl-open', now); b.textContent = now ? 'Done' : 'Change'; b.setAttribute('aria-expanded', String(now));
      if (!now) $$('.mod-ticks', tr).forEach((box) => { const s = box.nextElementSibling; if (s?.classList.contains('nl-acct-sum')) { const w = words(box); s.textContent = w.length ? w.join(' · ') : box.classList.contains('acct-rights') ? 'no extra rights' : 'Basic pack only'; } }); };
    cell.prepend(b);
  }
}

// the page list: the sidebar's icons and words
function nlSetPages(m) {
  const list = $('#nav-order', m); if (!list || list.dataset.nlDone) return; list.dataset.nlDone = '1';
  list.classList.add('nl-pages');
  for (const li of $$('li[data-k]', list)) {
    const w = document.createTreeWalker(li, NodeFilter.SHOW_TEXT); const hits = []; while (w.nextNode()) { NL_EMOJI.lastIndex = 0; if (NL_EMOJI.test(w.currentNode.nodeValue)) hits.push(w.currentNode); }
    hits.forEach((n) => { n.nodeValue = n.nodeValue.replace(NL_EMOJI, ''); });
    $('label.nav-show', li)?.insertAdjacentHTML('afterend', nlIco(li.dataset.k));
    const name = li.querySelector('label.nav-show + svg + span'); if (name && li.dataset.k === 'kanban') name.textContent = 'Projects';
  }
  const f = list.closest('.f'); const title = f?.querySelector(':scope > span');
  if (title && title.firstChild?.nodeType === 3) title.firstChild.nodeValue = 'Their order, and which are in the sidebar ';
  // a section of its own, so the General tab's two columns balance
  const card = f?.closest('.card');
  if (card && card.parentElement?.matches('.grid.dash')) {
    const own = document.createElement('div'); own.className = 'card nl-pages-card'; own.innerHTML = '<h2>Pages</h2>'; own.hidden = card.hidden;
    own.append(f); card.after(own);
    new MutationObserver(() => { own.hidden = card.hidden; }).observe(card, { attributes: true, attributeFilter: ['hidden'] });
  }
  const tip = f?.querySelector('.row .muted:last-child');
  if (tip) tip.textContent = 'Untick a page to take it out of the sidebar (Ctrl K still finds it). ↑ ↓ move it up or down the sidebar.';
}
