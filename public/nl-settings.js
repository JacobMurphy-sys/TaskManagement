'use strict';
// The new layout (trial): Settings in three tabs.
// Settings draws itself as before (app.js, accounts.js, charter.js); afterwards, while the trial is on, its controls
// are moved (not copied, so they save as before) into the new cards, and what's left is kept out of sight:
//   Preferences  Appearance, Money, Project charter template, My work, Shortcuts | Lists (idea areas, project
//                categories, policy deployment, one at a time) | Sidebar pages (grouped as the sidebar, with ↑ ↓)
//   Accounts     the accounts as a table; the one picked opens beside it (role, modules with presets, extra rights,
//                password, deactivate, remove); "+ Add account" opens the add form there
//   System       the shared server (log, restart), the server PC's password, Breakaway (or this copy's details),
//                backups, the activity log, Stop server
// The team pack is in the ⋯ menu. The account menu loses what moved here (dark mode, desktop alerts, change
// password, activity log, backups, stop server: nl.css); the trial's own switch stays there too. The same endpoints and rules as the old page: nothing new is saved.

const nlSetOn = () => typeof nlOn === 'function' && nlOn();
const nlSetS = { tab: null, sel: null, add: false, list: 'areas', fx: false, map: false }; // kept while the page is drawn again
let nlSetCharterRoot = null;

for (const fn of ['renderSettings', 'renderMySettings']) {
  if (typeof window[fn] !== 'function') continue;
  const draw = window[fn];
  window[fn] = async function nlSettingsDraw(...a) { const r = await draw(...a); if (nlSetOn() && state.view === 'settings') await nlSettingsAfter(); return r; };
}
// the lists and the charter template redraw themselves on their own (charter.js): into their cards again
if (typeof window.renderCharterSettings === 'function') {
  const draw = window.renderCharterSettings;
  window.renderCharterSettings = async function nlCharterDraw(root) {
    nlSetCharterRoot = root; const r = await draw(root);
    if (nlSetOn() && $('#nl-set')) { nlSetLists(); nlSetCharter(); }
    return r;
  };
}
// the server PC's password, in its own card
if (typeof window.serverPwDraw === 'function') {
  const draw = window.serverPwDraw;
  window.serverPwDraw = async function nlSrvPwDraw(d) {
    const box = $('#srv-pw'); if (!nlSetOn() || !box?.closest('#nl-set')) return draw(d);
    if (!d) { try { d = await api.get('/server/password'); } catch { box.innerHTML = ''; return; } }
    box.innerHTML = nlSrvPwHtml(d);
  };
}

const nlSetWhen = (iso) => {
  if (!iso) return 'Never';
  const t = new Date(iso); const day = (x) => x.toDateString(); const hm = t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (day(t) === day(new Date())) return `Today ${hm}`;
  if (day(t) === day(new Date(Date.now() - 86400000))) return `Yesterday ${hm}`;
  return t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const nlSetHint = (html) => (html ? `<details class="hint nl-set-hint"><summary aria-label="About this" title="About this">ⓘ</summary><div class="hint-pop">${html}</div></details>` : '');
const nlSetCard = (cls, title, aside = '') => { const c = document.createElement('section'); c.className = `card nl-scard ${cls}`; c.innerHTML = `<div class="nl-scard-h"><h2>${title}</h2>${aside}</div>`; return c; };
const nlSetText = (el, text) => { if (!el) return; for (const n of [...el.childNodes]) if (n.nodeType === 3) n.remove(); el.prepend(document.createTextNode(text)); };

async function nlSettingsAfter() {
  const m = main(); if (!m.querySelector(':scope > .grid.dash')) return;
  m.classList.add('nl-set');
  // the sidebar in the order just saved here (Standard order, a page ticked or moved)
  const want = NL_GROUPS.map(([, keys]) => nlGroupOrder(keys).filter(nlTopShown)).flat().join();
  if (typeof nlBuild === 'function' && want !== $$('#nl-side [data-nl-nav]').map((a) => a.dataset.nlNav).join()) nlBuild();
  // what the page drew, out of sight (its controls are taken from it below)
  const hold = document.createElement('div'); hold.className = 'nl-set-hold'; hold.hidden = true;
  hold.append(...m.children);
  const wrap = document.createElement('div'); wrap.id = 'nl-set';
  m.append(wrap, hold);
  hold.querySelector('#srv-pw')?.remove(); // drawn again in its own card

  const has = { accounts: !!hold.querySelector('.acct-card'), server: !!hold.querySelector('[data-srv="log"]') };
  const tabs = [['prefs', 'Preferences'], ...(has.accounts ? [['accounts', 'Accounts']] : []), ['system', 'System']];
  const asked = { accounts: 'accounts', server: 'system', system: 'system', general: 'prefs', lists: 'prefs', charter: 'prefs', prefs: 'prefs' }[location.hash.split('/')[2]];
  let tab = asked || nlSetS.tab || store.get('nlSetTab', 'prefs');
  if (!tabs.some(([k]) => k === tab)) tab = 'prefs';
  nlSetS.tab = tab;
  if (location.hash.split('/')[2] !== tab) history.replaceState(null, '', `#/settings/${tab}`); // the old #/settings/server and the rest

  wrap.innerHTML = tabs.map(([k]) => `<div class="nl-set-pane nl-set-${k}" data-nl-pane="${k}" ${k === tab ? '' : 'hidden'}></div>`).join('');
  nlSetPrefs($('[data-nl-pane="prefs"]', wrap), hold);
  nlSetSystem($('[data-nl-pane="system"]', wrap), has.server, hold);
  nlSetHead(tabs, tab, hold);
  wrap.addEventListener('click', nlSetClick); wrap.addEventListener('change', nlSetChange);
  wrap.addEventListener('keydown', (e) => { const r = e.target.closest?.('tr[data-nls="acct-pick"]'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); r.click(); } });
  nlSetDrag(wrap);
  // Go to (search) finds something on another tab: that tab
  if (typeof settingsTabs === 'function') settingsTabs.reveal = (el) => { const p = el.closest('[data-nl-pane]'); if (!p) return false; nlSetShow(p.dataset.nlPane); return true; };
  if (has.accounts) await nlSetAccounts($('[data-nl-pane="accounts"]', wrap), hold);
}

function nlSetShow(tab) {
  nlSetS.tab = tab; store.set('nlSetTab', tab);
  history.replaceState(null, '', `#/settings/${tab}`);
  $$('#nl-set [data-nl-pane]').forEach((p) => { p.hidden = p.dataset.nlPane !== tab; });
  nlSetHead(nlSetHead.tabs, tab, $('.nl-set-hold'));
}

function nlSetHead(tabs, tab, hold) {
  nlSetHead.tabs = tabs;
  const k = nlParts(); const head = nlPageHead(); head.dataset.owner = 'page';
  const team = hold?.querySelector('#team-file');
  const more = team ? [{ heading: 'Team pack' }, { label: 'Export team pack', href: 'api/team-pack', download: true }, { label: 'Add from a team pack…', run: () => team.click() }] : [];
  const addable = tab === 'accounts' && ACCT.enabled && !!$('#acct-form');
  head.innerHTML = `${k.header({ title: 'Settings', primary: addable ? { label: '+ Add account', run: () => { nlSetS.add = true; nlSetS.sel = null; nlSetAcctDraw(); nlSetPanelShow(); $('#acct-form [name=person]')?.focus({ preventScroll: true }); } } : undefined, more })}${tabs.length > 1 ? k.tabs({ items: tabs, value: tab, label: 'Settings', onChange: (t) => nlSetShow(t) }) : ''}`;
  k.wire(head); head.hidden = false;
}

// ---- Preferences ------------------------------------------------------------------------------------
function nlSetPrefs(pane, hold) {
  const cols = [1, 2, 3].map((i) => { const c = document.createElement('div'); c.className = `nl-set-col nl-set-c${i}`; return c; });
  const grid = document.createElement('div'); grid.className = 'nl-set-grid'; grid.append(...cols);
  const wide = document.createElement('div'); wide.className = 'nl-set-wide';
  pane.append(grid, wide);
  const card = (title) => [...hold.querySelectorAll('.card')].find((c) => c.querySelector(':scope > h2')?.textContent.trim().startsWith(title));

  // Appearance
  const theme = hold.querySelector('#theme-choice');
  if (theme) {
    const c = nlSetCard('nl-set-look', 'Appearance'); c.append(theme); theme.classList.add('nl-hid');
    c.insertAdjacentHTML('beforeend', `${nlSetThemeSeg()}
      <div class="nl-set-row"><span>New layout (trial) <span class="small muted">also in the account menu</span></span>
        <button type="button" class="theme-switch nl-set-switch" role="switch" aria-checked="true" data-action="toggle-nl" aria-label="New layout (trial)" title="Switch it off to go back to the usual layout"><span class="track"><span class="knob"></span></span></button></div>`);
    cols[0].append(c);
  }
  // Your account, and desktop alerts
  if (ACCT.account) {
    const a = ACCT.account; const mine = card('Your account'); const note = mine?.querySelector('p.small');
    const c = nlSetCard('nl-set-me', 'Your account');
    c.insertAdjacentHTML('beforeend', `<div class="nl-set-row"><span>Signed in as <b>${esc(a.person)}</b> <span class="small muted">${esc(a.username)}${a.owner ? ', host' : a.role === 'admin' ? ', admin' : ''}</span></span></div>
      <div class="nl-set-btns"><button type="button" class="nl-btn" data-action="change-password">Change password</button><button type="button" class="nl-btn" data-action="sign-out">Sign out</button></div>`);
    if (note) c.append(note);
    cols[0].append(c);
  }
  const al = nlSetCard('nl-set-alerts', 'Desktop alerts'); al.id = 'nl-set-alerts'; al.insertAdjacentHTML('beforeend', nlSetAlertsHtml()); cols[0].append(al);
  // Money
  const cur = hold.querySelector('#currency');
  if (cur) {
    const c = nlSetCard('nl-set-money', 'Money');
    const fx = hold.querySelector('#fx-rows'); const n = fx ? fx.querySelectorAll('.fx-row').length : 0;
    c.insertAdjacentHTML('beforeend', `<div class="nl-set-row"><label for="currency" title="Idea costs, and project budgets and costs unless a project sets its own">Currency symbol</label><span class="nl-set-cur"></span></div>
      <div class="nl-set-row"><span title="For costs logged in another currency than their project's; a cost keeps the rate it was logged at">Exchange rates <span class="small muted">${n ? `${n} set` : 'none'}</span></span>
        <button type="button" class="nl-btn" data-nls="fx" aria-expanded="${nlSetS.fx}">${nlSetS.fx ? 'Done' : 'Edit rates'}</button></div>
      <div class="nl-set-fx" ${nlSetS.fx ? '' : 'hidden'}><p class="small muted">What one of each is in ${esc(cur.value || '€')}. A cost keeps the rate it was logged at.</p></div>`);
    $('.nl-set-cur', c).append(cur);
    if (fx) { const box = $('.nl-set-fx', c); box.append(fx); const add = hold.querySelector('#fx-add')?.closest('.row'); if (add) box.append(add); }
    cols[0].append(c);
  }
  // Project charter template, My work, Shortcuts
  const ch = document.createElement('div'); ch.className = 'nl-set-charter-slot'; cols[0].append(ch);
  const xfer = hold.querySelector('.xfer-card');
  if (xfer) {
    const c = nlSetCard('nl-set-xfer', 'My work', nlSetHint(xfer.querySelector('p')?.innerHTML || ''));
    const row = document.createElement('div'); row.className = 'nl-set-btns';
    const ex = xfer.querySelector('a[href="api/transfer/export"]'); const im = xfer.querySelector('[data-xfer-file]')?.closest('label');
    [ex, im].forEach((b) => { if (b) { b.classList.add('nl-btn'); row.append(b); } });
    c.append(row); c.insertAdjacentHTML('beforeend', '<p class="small muted">Leaves out ideas, CAPEX, Reporting, Production and Capacity data.</p>');
    cols[0].append(c);
  }
  const sc = nlSetCard('nl-set-keys', 'Shortcuts');
  sc.insertAdjacentHTML('beforeend', `<dl class="nl-set-kbd">${[['Search or jump to', 'Ctrl K'], ['Quick note', 'N'], ['Add a task, on Tasks', 'T'], ['Collapse the sidebar', '['], ['Find a work order, on Production', 'F']]
    .map(([w, key]) => `<div><dt>${esc(w)}</dt><dd><kbd>${esc(key)}</kbd></dd></div>`).join('')}</dl>`);
  cols[0].append(sc);

  // Lists
  const areas = hold.querySelector('#new-area');
  if (areas) {
    const c = nlSetCard('nl-set-lists', 'Lists', '<a class="nl-set-link" href="#/contacts">People and departments</a>'); c.id = 'nl-set-lists';
    c.insertAdjacentHTML('beforeend', `<div class="nl-set-chips" role="group" aria-label="Which list"></div><div class="nl-set-lbody"></div>
      <p class="small muted nl-set-lnote">Renaming updates what already uses it. Inactive hides it from new choices; what already uses it keeps it.</p>`);
    const ac = areas.closest('.card');
    const p1 = document.createElement('div'); p1.dataset.list = 'areas';
    const t = ac.querySelector('table.log'); if (t && t.querySelector('tbody tr')) { p1.append(t); nlSetTable(t, 'Idea area', 'idea'); }
    const empty = ac.querySelector('.empty'); if (empty) p1.append(empty);
    areas.placeholder = 'Add an idea area, then Enter'; p1.append(areas);
    $('.nl-set-lbody', c).append(p1);
    const team = card('Team pack'); const net = team && [...team.querySelectorAll('p.small')].find((p) => /From the network/.test(p.textContent));
    if (net) { net.classList.add('nl-set-net'); c.append(net); }
    cols[1].append(c);
  } else { cols[1].remove(); grid.classList.add('nl-set-nolists'); }
  // Sidebar pages
  if (hold.querySelector('#nav-order')) cols[2].append(nlSetPagesCard(hold));
  nlSetLists(); nlSetCharter();
}

// desktop alerts: what this browser allows (it can only be turned off in the browser's own settings)
function nlSetAlertsHtml() {
  const p = 'Notification' in window ? Notification.permission : 'none';
  const say = { granted: ['On in this browser', 'Reminders and messages pop up on the desktop. To turn them off, use the browser\'s site settings.'],
    default: ['Off', 'Turn them on to have reminders and messages pop up on the desktop, even when SITHUB is in the background.'],
    denied: ['Blocked in this browser', 'Allow notifications for this site in the browser\'s settings, then reload the page.'],
    none: ['Not available', 'This browser doesn\'t show desktop notifications.'] }[p] || ['Off', ''];
  return `<div class="nl-set-row"><span>${p === 'granted' ? '<span class="nl-set-ok">✓ </span>' : ''}${say[0]}</span>${p === 'default' ? '<button type="button" class="nl-btn" data-nls="alerts">Turn on</button>' : ''}</div><p class="small muted">${say[1]}</p>`;
}
const nlSetThemeSeg = () => { const v = store.get('theme', 'auto');
  return `<div class="nl-seg nl-set-theme" role="radiogroup" aria-label="Light or dark">${[['auto', 'Follow Windows'], ['light', 'Light'], ['dark', 'Dark']]
    .map(([k, l]) => `<button type="button" role="radio" aria-checked="${k === v}" data-nls="theme" data-v="${k}">${l}</button>`).join('')}</div>
    <p class="small muted">${ACCT.account ? 'Kept with your account, so it\'s the same on any PC you sign in on.' : 'In this browser.'}</p>`; };

// a list's table in the card's words: "Idea area · Active · Used by", "3 ideas"
function nlSetTable(t, name, unit) {
  const th = t.querySelectorAll('thead th'); if (th[0]) th[0].textContent = name; if (th[2]) th[2].textContent = 'Used by';
  for (const td of t.querySelectorAll('tbody td.num')) { const s = td.textContent.trim(); const n = Number(s); if (s !== '' && Number.isFinite(n)) td.textContent = `${n} ${unit}${n === 1 ? '' : 's'}`; }
  for (const tr of t.querySelectorAll('tbody tr')) { // each box named for a screen reader
    const box = tr.querySelector('input[type=text]'); const on = tr.querySelector('input[type=checkbox]'); const v = box?.value || '';
    if (box) box.setAttribute('aria-label', `${name}: ${v}`); if (on) on.setAttribute('aria-label', `${v} is active`);
    tr.querySelector('button.icon')?.setAttribute('aria-label', `Delete ${v}`);
  }
  t.classList.add('nl-set-t');
}

// the lists: the chips, and the project lists from charter.js (drawn again on their own)
function nlSetLists() {
  const c = $('#nl-set-lists'); const root = nlSetCharterRoot; if (!c) return;
  const body = $('.nl-set-lbody', c);
  for (const [list, name, add] of [['category', 'Category', 'Add a project category, then Enter'], ['policy_deployment', 'Item', 'Add a policy deployment item, then Enter']]) {
    const inp = root?.querySelector(`[data-lookup-add="${list}"]`); if (!inp) continue;
    $(`[data-list="${list}"]`, body)?.remove();
    const src = inp.closest('.card'); const p = document.createElement('div'); p.dataset.list = list;
    const t = src.querySelector('table.log'); if (t && t.querySelector('tbody tr')) { p.append(t); nlSetTable(t, name, 'project'); }
    const empty = src.querySelector('.empty'); if (empty) { empty.textContent = 'Nothing yet. Add the options you use.'; p.append(empty); }
    inp.placeholder = add; p.append(inp); body.append(p);
  }
  const count = (k) => $(`[data-list="${k}"]`, body)?.querySelectorAll('tbody tr').length || 0;
  const items = [['areas', 'Idea areas'], ['category', 'Project categories'], ['policy_deployment', 'Policy deployment']].filter(([k]) => $(`[data-list="${k}"]`, body));
  if (!items.some(([k]) => k === nlSetS.list)) nlSetS.list = 'areas';
  $('.nl-set-chips', c).innerHTML = items.map(([k, l]) => `<button type="button" class="nl-set-chip" data-nls="list" data-v="${k}" aria-pressed="${k === nlSetS.list}">${l} <span class="nl-set-n">${count(k)}</span></button>`).join('');
  $$('[data-list]', body).forEach((p) => { p.hidden = p.dataset.list !== nlSetS.list; });
}

// the charter template: what's uploaded and the upload in the column; the cell mapping across the page below
function nlSetCharter() {
  const slot = $('.nl-set-charter-slot'); const root = nlSetCharterRoot; const file = root?.querySelector('#tpl-file'); if (!slot) return;
  slot.innerHTML = ''; const wide = $('.nl-set-wide'); if (wide) wide.innerHTML = '';
  if (!file) return;
  const src = file.closest('.card'); const up = file.closest('label');
  const cur = src.querySelector('.row > span.small'); const uploaded = !!cur;
  const c = nlSetCard('nl-set-charter', 'Project charter template', nlSetHint(src.querySelector(':scope > p.small')?.innerHTML || ''));
  c.insertAdjacentHTML('beforeend', `<div class="nl-set-row"><span class="nl-set-tpl ${uploaded ? '' : 'muted'}"></span><span class="nl-set-btns"></span></div>`);
  const name = $('.nl-set-tpl', c);
  if (uploaded) name.innerHTML = cur.innerHTML.replace(/^\s*Current:\s*/, ''); else name.textContent = 'No template uploaded';
  up.classList.add('nl-btn'); nlSetText(up, uploaded ? 'Replace .xlsx' : 'Upload .xlsx'); $('.nl-set-btns', c).append(up);
  const err = src.querySelector('p.chip'); if (err) c.append(err);
  if (uploaded) {
    c.insertAdjacentHTML('beforeend', `<div class="nl-set-row"><span class="small muted">Which cell each charter field goes in</span><button type="button" class="nl-btn" data-nls="map" aria-expanded="${nlSetS.map}">${nlSetS.map ? 'Hide the cell mapping' : 'Cell mapping'}</button></div>`);
    if (nlSetS.map && wide) { src.classList.add('nl-scard'); wide.append(src); }
  }
  slot.append(c);
}

// the sidebar's pages, grouped as the sidebar; ticked = in the sidebar, ↑ ↓ (or drag) within the group
function nlSetPagesCard(hold) {
  const c = nlSetCard('nl-set-pages', 'Sidebar pages');
  const btns = document.createElement('div'); btns.className = 'nl-set-btns';
  const reset = hold.querySelector('#nav-reset'); const rare = hold.querySelector('#nav-hide-rare'); const all = hold.querySelector('#nav-show-all');
  if (reset) { reset.classList.remove('link', 'small'); reset.classList.add('nl-btn'); reset.textContent = 'Standard order'; btns.append(reset); }
  if (rare) { rare.classList.remove('small'); rare.classList.add('nl-btn'); rare.textContent = rare.textContent.replace('Hide the rarely used', 'Hide rarely used'); btns.append(rare); }
  if (all) { all.classList.remove('link', 'small'); all.classList.add('nl-btn'); all.textContent = 'Show them all'; btns.append(all); }
  c.append(btns);
  const off = new Set(navHidden());
  const ok = (k) => { const a = nlTop(k); return !!a && !a.hidden; };
  c.insertAdjacentHTML('beforeend', `<p class="small muted">${ACCT.account ? 'Kept with your account.' : 'In this browser.'} Unticked pages stay reachable from search (Ctrl K). The counts are this browser's, for the last 30 days.</p>
    ${NL_GROUPS.map(([g, keys]) => { const ks = nlGroupOrder(keys).filter(ok); if (!ks.length) return '';
      return `<div class="nl-set-grp">${esc(g)}</div><ol class="nl-set-pg" data-grp="${esc(g)}">${ks.map((k, i) => { const n = navUses(k); const name = nlLabel(k);
        return `<li data-k="${esc(k)}" class="${off.has(k) ? 'off' : ''}" draggable="true" title="Drag to move it">
          <span class="nl-set-grip" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/></svg></span>
          <input type="checkbox" data-nls="pg-show" ${off.has(k) ? '' : 'checked'} ${k === 'dashboard' ? 'disabled title="Home is always in the sidebar"' : ''} aria-label="${esc(name)} in the sidebar">
          <span class="nl-set-pgname">${esc(name)}</span><span class="nl-set-pgn small muted">${n ? `${n} open${n === 1 ? '' : 's'}` : 'not opened'}</span>
          <button type="button" class="nl-btn nl-icon" data-nls="pg-move" data-d="-1" ${i ? '' : 'disabled'} aria-label="Move ${esc(name)} up">↑</button>
          <button type="button" class="nl-btn nl-icon" data-nls="pg-move" data-d="1" ${i < ks.length - 1 ? '' : 'disabled'} aria-label="Move ${esc(name)} down">↓</button></li>`; }).join('')}</ol>`; }).join('')}`);
  return c;
}
async function nlSetPageMove(k, to, after) {
  const order = nlGroupMove(k, to, after);
  try { await saveNavOrder(order); renderSettings(); } catch (err) { toast(err.message, 'error'); }
}
function nlSetDrag(wrap) {
  let from = null;
  const clear = () => $$('.nl-set-pg li.nl-over-a, .nl-set-pg li.nl-over-b').forEach((x) => x.classList.remove('nl-over-a', 'nl-over-b'));
  wrap.addEventListener('dragstart', (e) => { const li = e.target.closest?.('.nl-set-pg > li'); if (!li) return; from = li; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', li.dataset.k); li.classList.add('nl-drag'); });
  wrap.addEventListener('dragend', () => { from?.classList.remove('nl-drag'); from = null; clear(); });
  const spot = (e) => { const li = e.target.closest?.('.nl-set-pg > li'); if (!li || !from || li === from || li.parentElement !== from.parentElement) return null; const r = li.getBoundingClientRect(); return { li, after: e.clientY > r.top + r.height / 2 }; };
  wrap.addEventListener('dragover', (e) => { const s = spot(e); clear(); if (!s) return; e.preventDefault(); s.li.classList.add(s.after ? 'nl-over-b' : 'nl-over-a'); });
  wrap.addEventListener('drop', (e) => { const s = spot(e); if (!s) return; e.preventDefault(); nlSetPageMove(from.dataset.k, s.li.dataset.k, s.after); });
}

// ---- Accounts ---------------------------------------------------------------------------------------
const nlSetA = { list: [], pane: null, form: null };
async function nlSetAccounts(pane, hold) {
  const card = hold.querySelector('.acct-card');
  if (!ACCT.enabled || !hold.querySelector('tr[data-acct]')) { card.classList.add('nl-scard'); pane.append(card); return; } // the first account: the form as it is
  try { nlSetA.list = await api.get('/accounts'); } catch { nlSetA.list = []; }
  nlSetA.pane = pane;
  const form = hold.querySelector('#acct-form');
  if (form) { // the module ticks in words, the presets as the panel's chips, above the ticks
    form.classList.add('nl-set-addform'); form.querySelectorAll('button').forEach((b) => b.classList.add('nl-btn'));
    for (const l of form.querySelectorAll('.mod-ticks label')) for (const n of l.childNodes) if (n.nodeType === 3) n.nodeValue = n.nodeValue.replace(NL_EMOJI, '');
    const pre = form.querySelector('[data-mod-preset]')?.parentElement; const ticks = form.querySelector('.acct-mods .mod-ticks');
    if (pre && ticks) { pre.className = 'nl-set-chips'; ticks.before(pre); }
    const names = { '': 'Basic only', 'production,maintenance': 'Production', quality: 'Quality' };
    for (const b of form.querySelectorAll('[data-mod-preset]')) { b.className = 'nl-set-chip'; b.textContent = names[b.dataset.modPreset] || 'Manager, everything'; }
    const lab = form.querySelector('.acct-mods > span'); if (lab) lab.innerHTML = 'Modules <span class="small muted">— the basic pack is always there</span>';
    form.querySelector('[type=submit]')?.classList.add('nl-primary');
  }
  nlSetA.form = form;
  const notes = [...card.querySelectorAll(':scope > p.small')].map((p) => `<p>${p.innerHTML}</p>`).join('');
  pane.innerHTML = `<div class="nl-acct-wrap"><section class="card nl-scard nl-acct-list"><div class="nl-scard-h"><h2>Accounts <span class="nl-set-n">· ${nlSetA.list.length}</span></h2>${nlSetHint(notes)}</div><div class="nl-acct-tbl"></div></section>
    <section class="card nl-scard nl-acct-panel" aria-label="The account picked"></section></div>`;
  if (!nlSetS.add && !nlSetA.list.some((a) => a.username === nlSetS.sel)) nlSetS.sel = (nlSetA.list.find((a) => nlSetCanEdit(a)) || nlSetA.list[0])?.username || null;
  nlSetAcctDraw();
}
const nlSetCanEdit = (a) => !a.owner && (acctOwner() || a.role !== 'admin');
const nlSetExtra = () => ACCT.modules.filter((m) => !m.always);
function nlSetCanUse(a) {
  if (a.owner || a.role === 'admin') return 'Everything';
  const ex = nlSetExtra(); const on = ex.filter((m) => a.modules.includes(m.key));
  if (!on.length) return 'Basic only';
  if (on.length === ex.length) return `All ${ex.length} modules`;
  return on.length <= 2 ? on.map((m) => m.label).join(', ') : `${on.length} modules`;
}
function nlSetAcctDraw() {
  const pane = nlSetA.pane; if (!pane?.isConnected) return;
  const list = nlSetA.list;
  $('.nl-acct-tbl', pane).innerHTML = `<table class="nl-acct-t"><thead><tr><th>Person</th><th>Username</th><th>Role</th><th>Can use</th><th>Last signed in</th><th>Status</th></tr></thead><tbody>
    ${list.map((a) => { const on = !nlSetS.add && a.username === nlSetS.sel;
      return `<tr data-nls="acct-pick" data-user="${esc(a.username)}" tabindex="0" aria-selected="${on}" class="${on ? 'on' : ''}">
      <td><b>${esc(a.person)}</b></td><td>${esc(a.username)}</td>
      <td>${a.owner ? 'Host' : a.role === 'admin' ? 'Admin' : 'User'}${a.training ? ' <span class="small muted">· training</span>' : ''}</td>
      <td>${esc(nlSetCanUse(a))}</td><td>${esc(nlSetWhen(a.last_login))}</td>
      <td>${a.active ? '<span class="nl-set-ok">✓ active</span>' : '<span class="muted">✕ off</span>'}</td></tr>`; }).join('')}</tbody></table>`;
  const panel = $('.nl-acct-panel', pane);
  const x = `<button type="button" class="nl-btn nl-icon" data-nls="acct-close" aria-label="Close">${nlSym('x')}</button>`;
  if (nlSetS.add && nlSetA.form) {
    panel.innerHTML = `<div class="nl-ap-head"><div><h2>New account</h2><div class="small muted">They choose their own password when they first sign in.</div></div>${x}</div>`;
    panel.append(nlSetA.form); return;
  }
  const a = list.find((y) => y.username === nlSetS.sel);
  if (!a) { panel.innerHTML = '<p class="muted nl-ap-none">Pick an account to see and change what it can use.</p>'; return; }
  const owner = acctOwner(); const edit = nlSetCanEdit(a); const self = a.id === ACCT.account?.id;
  const ex = nlSetExtra(); const basic = ACCT.modules.find((m) => m.always);
  const presets = [['Basic only', []], ['Production', ['production', 'maintenance']], ['Quality', ['quality']], ['Manager, everything', ex.map((m) => m.key)]];
  const mods = a.modules.filter((k) => ex.some((m) => m.key === k));
  const same = (keys) => keys.length === mods.length && keys.every((k) => mods.includes(k));
  const rights = ACCT.rights.filter((r) => a.rights.includes(r.key));
  const tick = (attr, key, label, what, on, dis) => `<label title="${esc(what)}"><input type="checkbox" data-nls="${attr}" data-key="${esc(key)}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''}> ${esc(label)}</label>`;
  panel.innerHTML = `<div class="nl-ap-head"><div><h2>${esc(a.person)}</h2><div class="small muted">${esc(a.username)} · ${a.last_login ? `last signed in ${esc(nlSetWhen(a.last_login))}` : 'has not signed in yet'}${a.must_change ? ' · to choose a new password' : ''}${a.active ? '' : ' · <b>off</b>'}</div></div>${x}</div>
    ${a.owner ? '<p class="nl-ap-note">The host account: every module and every right, and it gives the admin rights. It isn\'t changed here.</p>' : `
    <div class="nl-ap-row"><span class="nl-ap-lab">Role</span>
      ${owner ? `<div class="nl-seg" role="radiogroup" aria-label="Role">${[['user', 'User'], ['admin', 'Admin']].map(([k, l]) => `<button type="button" role="radio" aria-checked="${a.role === k}" data-nls="acct-role" data-v="${k}">${l}</button>`).join('')}</div>` : `<b>${a.role === 'admin' ? 'Admin' : 'User'}</b>`}
      ${owner && a.role !== 'admin' ? `<label class="nl-ap-train" title="Works in a training copy of SITHUB only, never the real data: for leading training sessions"><input type="checkbox" data-nls="acct-training" ${a.training ? 'checked' : ''}> Training account</label>` : a.training ? '<span class="nl-chip">Training account</span>' : ''}</div>`}
    <div class="nl-ap-row"><label class="nl-ap-lab" for="nl-ap-person">Person</label><input type="text" id="nl-ap-person" data-nls="acct-person" list="acct-people" value="${esc(a.person)}" ${edit || self ? '' : 'disabled'} title="The name used as a task owner, project leader, sponsor or team member"></div>
    ${a.owner ? '' : a.role === 'admin' ? '<p class="nl-ap-note">An admin has every module and every right.</p>' : `
    <h3>Modules</h3>
    ${edit ? `<div class="nl-set-chips" role="group" aria-label="Presets">${presets.map(([l, keys]) => `<button type="button" class="nl-set-chip" data-nls="acct-preset" data-keys="${esc(keys.join(','))}" aria-pressed="${same(keys)}">${esc(l)}</button>`).join('')}</div>` : ''}
    <div class="nl-ap-grid">${ex.map((m) => tick('acct-mod', m.key, m.label, m.what, a.modules.includes(m.key), !edit)).join('')}</div>
    <p class="small muted">Always included: ${esc(basic?.what || 'the basic pack')}. A change applies the next time they open or refresh the page.</p>
    <h3>Extra rights <span class="nl-set-n">· ${rights.length || 'none'}</span></h3>
    ${owner ? `<div class="nl-ap-grid">${ACCT.rights.map((r) => tick('acct-right', r.key, r.label, r.what, a.rights.includes(r.key), false)).join('')}</div>`
      : `<p class="small muted">${rights.length ? esc(rights.map((r) => r.label).join(', ')) : 'None.'} Only the host account gives rights.</p>`}`}
    ${edit ? `<div class="nl-ap-foot"><button type="button" class="nl-btn" data-nls="acct-pw">Set a new password</button>
      <button type="button" class="nl-btn" data-nls="acct-active">${a.active ? 'Deactivate' : 'Turn back on'}</button>
      <button type="button" class="nl-btn nl-warn" data-nls="acct-del">Remove account</button></div>` : ''}`;
}
// on a narrow window the panel is under the table: brought into view
function nlSetPanelShow() { const p = $('.nl-acct-panel'); const t = $('.nl-acct-list'); if (p && t && p.getBoundingClientRect().top >= t.getBoundingClientRect().bottom - 1) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
async function nlSetAcctSave(body, msg, again) {
  const a = nlSetA.list.find((y) => y.username === nlSetS.sel); if (!a) return;
  try { const r = await api.patch(`/accounts/${a.id}`, body); if (msg) toast(msg); if (again) { renderSettings(); return; } Object.assign(a, r && r.id === a.id ? r : body); nlSetAcctDraw(); }
  catch (err) { toast(err.message, 'error'); renderSettings(); }
}

// ---- Server -----------------------------------------------------------------------------------------
// Breakaway (accounts.js breakawayCardHtml): the card the page drew, moved (not copied) into a System card of its own
function nlSetBreakaway(hold) {
  const card = [...(hold?.querySelectorAll('.card') || [])].find((c) => /^Server: (Breakaway|this copy)/.test(c.querySelector(':scope > h2')?.textContent || ''));
  if (!card) return '';
  const title = /this copy/.test(card.querySelector(':scope > h2').textContent) ? 'This copy' : 'Breakaway';
  card.querySelector(':scope > h2').remove();
  nlSetBreakaway.parts = [...card.childNodes];
  return `<section class="card nl-scard nl-set-ba"><div class="nl-scard-h"><h2>${title}</h2></div><div id="nl-set-ba"></div></section>`;
}
function nlSetSystem(pane, server, hold) {
  const ba = nlSetBreakaway(hold);
  const backups = !!$('#top-menu a[data-nav="backups"]') && !$('#top-menu a[data-nav="backups"]').hidden;
  const stop = !!$('#top-menu .stop-server');
  pane.innerHTML = `<div class="nl-srv"><div class="nl-set-col">
    ${server ? `<section class="card nl-scard"><div class="nl-scard-h"><h2>Shared SITHUB server</h2></div>
      <div class="nl-set-btns"><button type="button" class="nl-btn" data-srv="log">Server log</button><button type="button" class="nl-btn" data-srv="restart">Restart and update</button></div>
      <p class="small muted">A restart installs any update first. Everyone's pages reconnect after a few seconds.</p></section>` : ''}
    ${backups ? '<section class="card nl-scard" id="nl-set-bk"><div class="nl-scard-h"><h2>Backups</h2></div><p class="muted small">Looking…</p></section>' : ''}
    <section class="card nl-scard"><div class="nl-scard-h"><h2>Activity log</h2></div>
      <div class="nl-set-row"><span class="small muted">Every change made, when and by whom (the latest 500).</span><a class="nl-btn" href="#/log">Open the log</a></div></section>
    </div><div class="nl-set-col">
    ${server ? '<section class="card nl-scard"><div id="srv-pw"></div></section>' : ''}
    ${ba}
    ${stop ? `<section class="card nl-scard nl-set-stop"><div class="nl-scard-h"><h2>Stop SITHUB</h2></div>
      <div class="nl-set-row"><span class="small muted">Shuts SITHUB down on this PC. Reminders won't pop up until it's started again (start-hidden.vbs or start.bat in the app folder).</span>
      <button type="button" class="nl-btn nl-warn" data-action="stop-server">Stop server</button></div></section>` : ''}
    </div></div>`;
  if (ba) $('#nl-set-ba', pane)?.append(...nlSetBreakaway.parts);
  if (backups) nlSetBackups();
}
async function nlSetBackups() {
  const c = $('#nl-set-bk'); if (!c) return;
  let list = []; let info = {}; try { [list, info] = await Promise.all([api.get('/backups'), api.get('/info')]); } catch { /* shown as none */ }
  const last = list.map((b) => b.created_at).sort().pop(); const k = info.backup || {};
  c.innerHTML = `<div class="nl-scard-h"><h2>Backups</h2></div>
    <dl class="nl-set-dl"><div><dt>Last backup</dt><dd>${last ? esc(nlSetWhen(last)) : 'None yet'}</dd></div>
      <div><dt>Automatic</dt><dd>${k.interval_hours > 0 ? `Every ${k.interval_hours === 1 ? 'hour' : `${k.interval_hours} hours`}` : 'Off'} <span class="small muted">· ${list.length} kept</span></dd></div></dl>
    <div class="nl-set-btns"><button type="button" class="nl-btn" data-nls="backup">Back up now</button><a class="nl-btn" href="#/backups">All backups and restore</a></div>`;
}
function nlSrvPwHtml(d) {
  const day = (iso) => esc(new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }));
  const why = `SITHUB runs on the server PC under ${d.account ? `the Windows account <b>${esc(d.account)}</b>` : 'a Windows account'}, and its scheduled task keeps that account's password. If the password expires or is changed, SITHUB won't start after the next restart, so check it now and then: after a change, give the task the new one (Task Scheduler › <i>SITHUB server</i> › Properties › OK, or run <code>server-install.bat</code> again).`;
  return `<div class="nl-scard-h"><h2>Server PC password</h2>${nlSetHint(why)}<span class="nl-set-sp"></span>
      ${d.due ? `<span class="nl-chip warn">${nlSym('warn')}Check due</span>` : `<span class="nl-set-ok small" title="${d.checked_by ? `by ${esc(d.checked_by)}` : ''}">✓ checked ${day(d.checked_at)}</span>`}</div>
    <dl class="nl-set-dl">
      <div><dt>Next reminder</dt><dd>${!d.weeks ? 'None: reminders are off' : d.due ? 'Due now: a reminder has gone out' : `${day(d.due_at)}, to everyone with the Server right`}${d.people?.length ? ` <span class="small muted">(${esc(d.people.join(', '))})</span>` : ''}</dd></div>
      <div><dt><label for="srv-pw-weeks">Remind every</label></dt><dd><input type="number" id="srv-pw-weeks" min="0" max="52" step="1" value="${d.weeks}"> weeks <span class="small muted">0 turns reminders off</span></dd></div>
    </dl>
    <button type="button" class="nl-btn ${d.due ? 'nl-primary' : ''}" data-srv="pw-checked">✓ I have checked it</button>`;
}

// ---- what the new cards do --------------------------------------------------------------------------
async function nlSetClick(e) {
  // the charter template's and the project lists' own buttons, moved out of their root (charter.js answers there)
  const act = e.target.closest('[data-action]');
  if (act && /^(tpl-|del-lookup)/.test(act.dataset.action) && nlSetCharterRoot?.onclick && !nlSetCharterRoot.contains(act)) { nlSetCharterRoot.onclick({ target: act }); return; }
  const el = e.target.closest('[data-nls]'); if (!el || el.disabled) return;
  const k = el.dataset.nls; const v = el.dataset.v;
  if (k === 'theme') { setTheme(v); const s = $('#theme-choice'); if (s) s.value = v; $$('.nl-set-theme [role=radio]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v))); }
  else if (k === 'fx') { nlSetS.fx = !nlSetS.fx; const box = $('.nl-set-fx'); if (box) box.hidden = !nlSetS.fx; el.textContent = nlSetS.fx ? 'Done' : 'Edit rates'; el.setAttribute('aria-expanded', String(nlSetS.fx)); if (nlSetS.fx && box && !$('.fx-row', box)) $('#fx-add')?.click(); }
  else if (k === 'map') { nlSetS.map = !nlSetS.map; nlSetCharter(); if (nlSetS.map) $('.nl-set-wide .card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  else if (k === 'list') { nlSetS.list = v; nlSetLists(); }
  else if (k === 'alerts') { if ('Notification' in window) { await Notification.requestPermission(); if (typeof updateNotifyButton === 'function') updateNotifyButton(); } const a = $('#nl-set-alerts'); if (a) a.innerHTML = a.querySelector('.nl-scard-h').outerHTML + nlSetAlertsHtml(); }
  else if (k === 'backup') { el.disabled = true; try { await api.post('/backups'); toast('Backup done'); await nlSetBackups(); } catch (err) { toast(err.message, 'error'); el.disabled = false; } }
  else if (k === 'pg-move') {
    const li = el.closest('li'); const sib = Number(el.dataset.d) < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (sib) nlSetPageMove(li.dataset.k, sib.dataset.k, Number(el.dataset.d) > 0);
  }
  else if (k === 'acct-pick') { nlSetS.sel = el.dataset.user; nlSetS.add = false; nlSetAcctDraw(); nlSetPanelShow(); }
  else if (k === 'acct-close') { nlSetS.sel = null; nlSetS.add = false; nlSetAcctDraw(); }
  else if (k === 'acct-role') { const a = nlSetA.list.find((y) => y.username === nlSetS.sel); if (a && a.role !== v) nlSetAcctSave({ role: v }, 'Saved', true); }
  else if (k === 'acct-preset') { const keys = el.dataset.keys.split(',').filter(Boolean); nlSetAcctSave({ modules: keys }, 'Modules saved — they apply when that person next opens or refreshes the page'); }
  else if (k === 'acct-pw') {
    const a = nlSetA.list.find((y) => y.username === nlSetS.sel); if (!a) return;
    const pw = prompt('A new password for this account (at least 8 characters) — they choose their own at the next sign-in:'); if (!pw) return;
    nlSetAcctSave({ password: pw }, 'New password set — they\'ll be asked to change it', true);
  }
  else if (k === 'acct-active') { const a = nlSetA.list.find((y) => y.username === nlSetS.sel); if (a) nlSetAcctSave({ active: !a.active }, a.active ? 'Turned off: they can\'t sign in' : 'Turned back on'); }
  else if (k === 'acct-del') {
    const a = nlSetA.list.find((y) => y.username === nlSetS.sel); if (!a || !confirm('Remove this account? Their tasks and projects stay as they are.')) return;
    try { await api.del(`/accounts/${a.id}`); toast('Account removed'); nlSetS.sel = null; renderSettings(); } catch (err) { toast(err.message, 'error'); }
  }
}
async function nlSetChange(e) {
  const el = e.target.closest('[data-nls]'); if (!el) return;
  const k = el.dataset.nls;
  if (k === 'pg-show') {
    const key = el.closest('li').dataset.k; const off = new Set(navHidden()); if (el.checked) off.delete(key); else off.add(key);
    try { await saveNavHidden([...off]); renderSettings(); } catch (err) { toast(err.message, 'error'); }
  } else if (k === 'acct-mod' || k === 'acct-right') {
    const box = el.closest('.nl-ap-grid'); const keys = $$(`[data-nls="${k}"]`, box).filter((x) => x.checked).map((x) => x.dataset.key);
    nlSetAcctSave(k === 'acct-mod' ? { modules: keys } : { rights: keys }, `${k === 'acct-mod' ? 'Modules' : 'Rights'} saved — they apply when that person next opens or refreshes the page`);
  } else if (k === 'acct-person') nlSetAcctSave({ person: el.value }, 'Saved');
  else if (k === 'acct-training') {
    if (!confirm(el.checked ? 'Make this a training account? From its next sign-in it works in a training copy of SITHUB only (copied from the real data), and never changes the real data.' : 'Make this an ordinary account again? From its next sign-in it works on the real data.')) { el.checked = !el.checked; return; }
    nlSetAcctSave({ training: el.checked }, el.checked ? 'Training account: it signs in to the training copy' : 'An ordinary account again', true);
  }
}
