// Accounts (src/accounts.js): sign-in when they're on, your password, My work, and the
// admin's list of accounts in Settings. Off until the first account is made: nothing changes until then.
const ACCT = { enabled: false, account: null, newCount: 0, modules: [], areas: [], rights: [], copy: null };

// 👁 every password box gets an eye to show what's been typed (sign-in, changing your own, setting one for someone):
// added to any that appears, now or later; it goes back to hidden when the form is sent or the box is left empty
const PW_EYE = { show: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  hide: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M2 12s3.6-7 10-7c2 0 3.8.7 5.2 1.6M22 12s-3.6 7-10 7c-2 0-3.8-.7-5.2-1.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M4 20 20 4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>' };
function pwEyes(root = document) {
  for (const inp of root.querySelectorAll('input[type=password]:not([data-pw-eye])')) {
    inp.dataset.pwEye = '1';
    const wrap = document.createElement('span'); wrap.className = 'pw-wrap';
    inp.replaceWith(wrap); wrap.append(inp);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pw-eye'; b.tabIndex = -1; b.innerHTML = PW_EYE.show; b.title = 'Show the password'; b.setAttribute('aria-label', 'Show the password');
    const set = (shown) => { inp.type = shown ? 'text' : 'password'; b.innerHTML = shown ? PW_EYE.hide : PW_EYE.show; const t = shown ? 'Hide the password' : 'Show the password'; b.title = t; b.setAttribute('aria-label', t); b.classList.toggle('on', shown); };
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the typing where it is
    b.addEventListener('click', () => { const at = [inp.selectionStart, inp.selectionEnd]; set(inp.type === 'password'); inp.focus(); try { inp.setSelectionRange(...at); } catch { /* fine */ } });
    inp.form?.addEventListener('submit', () => set(false));
    inp.addEventListener('input', () => { if (!inp.value) set(false); });
    wrap.append(b);
  }
}
new MutationObserver((list) => { // only what was just added is looked at
  for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches('input[type=password]') || n.querySelector?.('input[type=password]'))) { pwEyes(n.parentNode || document); return; }
}).observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('DOMContentLoaded', () => pwEyes());

// Modules: the parts of the app an account can see (admins and no-accounts: all of them).
const MOD_OF_VIEW = { maintenance: 'maint', team: 'team', capex: 'capex', kanban: 'projects', project: 'projects', ideas: 'ideas', idea: 'ideas', planning: 'planning', cpm: 'cpm', sim: 'sim', cards: 'planning', forecast: 'forecast', report: 'report', contacts: 'contacts' };
// areas (projects, kpi, ideas, planning, report, contacts), each part of a module (Management: projects and kpi)
// (a copy broken away from the server, src/breakaway.js: only its own modules, for everyone)
const copyOk = (area) => !ACCT.copy?.areas || ACCT.copy.areas.includes(area) || !ACCT.areas.includes(area);
const modOk = (area) => copyOk(area) && (!ACCT.account || (ACCT.account.areas || []).includes(area));
// 🗂 projects: with Management, all of them (that the account sees); without it, still the ones it's on (leads, sponsors,
// is on the team of, made or was invited to: the only projects it sees anyway), but not the board or making new ones
const projOk = () => modOk('projects') || (typeof state !== 'undefined' && state.projects.length > 0);
// Reporting's tabs, each with the area (module) it needs: the Weekly SC Report, Database and Operations (Prod
// Management), Quality and EHS (Quality), Sources (Admin). Reporting is in the top bar for any of them.
const KPI_TABS = [['a3', 'Weekly SC Report', 'kpi', '#/kpi'], ['database', 'Database', 'kpi', '#/kpi/0/database'], ['operations', 'Operations', 'kpi', '#/kpi/operations'], ['otd', 'OTD', 'otd', '#/kpi/otd'], ['quality', 'Quality', 'quality', '#/kpi/quality'],
  ['ehs', 'EHS', 'quality', '#/kpi/ehs'], ['vault', 'Legacy Data', 'kpi', '#/kpi/vault'], ['sources', 'Config', 'kpi_sources', '#/kpi/sources']];
const kpiTabOk = (tab) => modOk(KPI_TABS.find((t) => t[0] === tab)?.[2] || 'kpi');
const reportingOk = () => KPI_TABS.some(([k]) => kpiTabOk(k));
// the Reporting tab an address is on (#/kpi/12/database → database)
const kpiTabOf = (rest) => (['sources', 'calc'].includes(rest[0]) ? 'sources' : ['quality', 'ehs', 'operations', 'otd', 'vault'].includes(rest[0]) ? rest[0] : rest[1] === 'database' ? 'database' : 'a3');
// 🔒 admin rights (src/accounts.js RIGHTS): setup, accounts, backups, server. Admins and the host have
// them all; the host gives some to other accounts. With accounts off, whoever is here has them.
const acctRight = (key) => !ACCT.enabled || (ACCT.account?.rights || []).includes(key);
const acctAdmin = () => acctRight('setup'); // the setup: Settings, Planning's setup, KPI sources, the library
const acctOwner = () => !ACCT.enabled || !!ACCT.account?.owner;
function modApply() {
  document.body.classList.toggle('not-admin', !acctAdmin());
  $$('#top-menu a[data-nav="backups"]').forEach((a) => { a.hidden = !acctRight('backups'); });
  $$('#topnav a[data-nav], #top-menu a[data-nav]').forEach((a) => { const m = MOD_OF_VIEW[a.dataset.nav]; if (m) a.hidden = !modOk(m); else if (a.dataset.nav === 'kpi') a.hidden = !reportingOk(); });
  for (const a of ACCT.areas) document.body.classList.toggle(`nomod-${a}`, !modOk(a));
}

// At start-up: who's signed in. → false when the sign-in page is showing instead of the app.
async function acctInit() {
  let me0;
  try { me0 = await api.get('/auth/me'); } catch { return true; }
  ACCT.enabled = !!me0.enabled; ACCT.account = me0.account; ACCT.modules = me0.modules || []; ACCT.areas = me0.areas || []; ACCT.rights = me0.rights || []; ACCT.copy = me0.copy || null;
  if (ACCT.enabled && !ACCT.account) { renderSignIn(); return false; }
  if (!ACCT.account && ACCT.copy) modApply(); // a broken-away copy without accounts: its modules only
  if (ACCT.account) {
    if (ACCT.account.theme) setTheme(ACCT.account.theme, { save: false }); // your appearance, from your account
    me.setName(ACCT.account.person); // who's here and who changed what: the account's person
    acctChrome(); modApply();
    if (ACCT.account.training) trainingBanner(); // 🎓 the training copy
    if (ACCT.account.blocked) { acctBlocked(ACCT.account.blocked); return true; }
    if (ACCT.account.must_change) await acctPasswordDialog(true);
    acctPoll(); setInterval(acctPoll, 60000);
  }
  return true;
}

function renderSignIn(msg = '') {
  document.body.classList.add('signin-page');
  document.getElementById('signin')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div class="signin" id="signin"><form class="card signin-card" id="signin-form">
      <h1><img src="favicon.svg" alt="" class="brand-ico lg">${brandName()}</h1><p class="muted small">Sign in with the account you were given.</p>
      <label class="f">Username<input type="text" name="username" autocomplete="username" required autofocus></label>
      <label class="f">Password<input type="password" name="password" autocomplete="current-password" required></label>
      <div class="signin-msg" id="signin-msg">${esc(msg)}</div>
      <button class="primary" type="submit">Sign in</button>
      <p class="small muted" style="margin-bottom:0">Forgotten your password? Ask an admin to set a new one.</p></form></div>`);
  document.querySelector('#signin [name=username]')?.focus();
  document.getElementById('signin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api.post('/auth/login', { username: fd.get('username'), password: fd.get('password') });
      location.reload();
    } catch (err) { document.getElementById('signin-msg').textContent = err.message; }
  });
}

// Your password: forced (a new account, or one an admin reset) or from the menu.
function acctPasswordDialog(forced = false) {
  return new Promise((resolve) => {
    const d = collabDialog(`<form method="dialog" id="pw-form"><h3 style="margin-top:0">${forced ? 'Choose your own password' : 'Change your password'}</h3>
      ${forced ? '<p class="small muted">You signed in with a password someone else set. Pick one only you know (at least 8 characters).</p>' : ''}
      <label class="f">Current password<input type="password" name="current" autocomplete="current-password" required></label>
      <label class="f">New password<input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
      <label class="f">New password again<input type="password" name="again" autocomplete="new-password" minlength="8" required></label>
      <div class="signin-msg" id="pw-msg"></div>
      <div class="row" style="margin-top:8px"><span class="spacer"></span>${forced ? '' : '<button value="cancel" formnovalidate>Cancel</button>'}<button class="primary" value="ok">Save</button></div></form>`);
    if (forced) d.addEventListener('cancel', (e) => e.preventDefault());
    d.querySelector('form').addEventListener('submit', async (e) => {
      if (e.submitter?.value === 'cancel') return;
      e.preventDefault();
      const fd = new FormData(e.target);
      if (fd.get('next') !== fd.get('again')) { d.querySelector('#pw-msg').textContent = 'The new passwords don\'t match'; return; }
      try { await api.post('/auth/password', { current: fd.get('current'), next: fd.get('next') }); ACCT.account.must_change = false; toast('Password changed'); d.close(); } catch (err) { d.querySelector('#pw-msg').textContent = err.message; }
    });
    d.addEventListener('close', () => resolve());
  });
}

// The top bar for a signed-in person: My work (with what's new), and their menu.
function acctChrome() {
  const nav = $('#topnav');
  if (nav && !$('[data-nav="mine"]', nav)) nav.insertAdjacentHTML('afterbegin', '<a href="#/mine" data-nav="mine" title="What\'s assigned to you"><span class="ico">📥</span><span class="lbl"> My work</span> <span id="mine-count" class="count" hidden>0</span></a>');
  const menu = $('#top-menu');
  if (menu && !$('[data-action="sign-out"]', menu)) {
    menu.insertAdjacentHTML('afterbegin', `<div class="small muted" style="padding:4px 10px">Signed in as <b>${esc(ACCT.account.person)}</b> (${esc(ACCT.account.username)}${ACCT.account.owner ? ', host' : ACCT.account.role === 'admin' ? ', admin' : ''})</div>
      ${ACCT.account.role === 'admin' ? `<button data-action="see-all" title="An admin's view of every task and project, not just their own and what they're invited to (it's noted in the activity log)">👁 All work: ${ACCT.account.see_all ? 'on' : 'off'}</button>` : ''}
      <button data-action="change-password">🔑 Change password</button><button data-action="sign-out">↪ Sign out</button><hr>`);
  }
  seeAllBar();
  // with an account, the name comes from it
  $$('[data-action="set-name"]').forEach((b) => { b.nextElementSibling?.tagName === 'HR' && b.nextElementSibling.remove(); b.remove(); });
}
// 👁 an admin with All work on: a bar on every page, so it's never on by mistake
function seeAllBar() {
  document.getElementById('see-all-bar')?.remove();
  if (!ACCT.account?.see_all) return;
  document.getElementById('topbar')?.insertAdjacentHTML('afterend', `<div id="see-all-bar" class="see-all-bar" role="status">👁 <b>All work is on:</b> you see every task and project, not just your own and what you're invited to.
    <button type="button" class="small" data-action="see-all">Turn it off</button></div>`);
}
async function toggleSeeAll() {
  try {
    const r = await api.put('/me/see-all', { on: !ACCT.account.see_all });
    ACCT.account.see_all = r.see_all;
    const b = $('#top-menu [data-action="see-all"]'); if (b) b.textContent = `👁 All work: ${r.see_all ? 'on' : 'off'}`;
    seeAllBar(); toast(r.see_all ? '👁 All work on: every task and project' : 'All work off: your own and what you\'re invited to'); route();
  } catch (err) { toast(err.message, 'error'); }
}

// ---- 🔒 who sees a task or project: who made it, who's on it, who's invited, and inviting someone ----------------
async function accessPanel(el, kind, id) {
  if (!el) return;
  let d; let people;
  try { [d, people] = await Promise.all([api.get(`/access/${kind}/${id}`), api.get('/access/people')]); } catch (err) { el.innerHTML = `<span class="small muted">${esc(err.message)}</span>`; return; }
  const why = { leader: 'leads it', sponsor: 'sponsors it', team: 'on the team', owner: 'owns it', 'owner of this subtask': 'owns this subtask' };
  const invited = new Set(d.invited.map((i) => i.account_id));
  const choices = people.filter((p) => p.id !== d.creator?.id && !invited.has(p.id));
  const autoChip = (a) => (a.person ? `<span class="chip acc-chip">${esc(a.person)} <span class="muted">· ${esc(why[a.why] || a.why)}</span></span>`
    : `<span class="chip acc-chip">${esc(a.why)}${a.project ? ` “${esc(a.project)}”` : a.task ? ` “${esc(a.task)}”` : ''}</span>`);
  el.innerHTML = `<div class="acc">
    <div class="acc-line small"><span class="muted">Made by</span> <b>${esc(d.creator?.person || '—')}</b></div>
    ${d.auto.length ? `<div class="acc-line small"><span class="muted">Also sees it, by being on it:</span> ${d.auto.map(autoChip).join(' ')}</div>` : ''}
    <div class="acc-line small"><span class="muted">Invited:</span> ${d.invited.length ? d.invited.map((i) => `<span class="chip acc-chip">${esc(i.person)}${d.can_invite ? ` <button type="button" class="icon acc-x" data-acc-remove="${i.account_id}" title="Stop sharing it with ${esc(i.person)}">✕</button>` : ''}</span>`).join(' ') : '<span class="muted">nobody yet</span>'}</div>
    ${d.can_invite ? `<select class="tm-quiet-select" data-acc-pick><option value="">＋ Invite someone…</option>${choices.map((p) => `<option value="${p.id}">${esc(p.person)}</option>`).join('')}</select>
      <div class="small muted">${kind === 'task' ? 'Anyone invited sees this task, its subtasks and notes.' : 'Anyone invited sees the whole project: its tasks, notes and costs. Putting someone on the team does the same.'}</div>` : ''}
    ${d.note ? `<div class="small muted">${esc(d.note)}</div>` : ''}</div>`;
  el.querySelector('[data-acc-pick]')?.addEventListener('change', async (e) => {
    const v = e.target.value; if (!v) return;
    try { await api.post(`/access/${kind}/${id}`, { account_id: Number(v) }); toast(`Shared with ${people.find((p) => p.id === Number(v))?.person || 'them'}`); accessPanel(el, kind, id); } catch (err) { toast(err.message, 'error'); }
  });
  el.querySelectorAll('[data-acc-remove]').forEach((b) => b.addEventListener('click', async () => {
    try { await api.del(`/access/${kind}/${id}/${b.dataset.accRemove}`); accessPanel(el, kind, id); } catch (err) { toast(err.message, 'error'); }
  }));
}

async function acctPoll() {
  if (!ACCT.account) return;
  try {
    const w = await api.get('/me/work');
    ACCT.newCount = w.new.length;
    const c = $('#mine-count'); if (c) { c.hidden = !w.new.length; c.textContent = w.new.length; }
  } catch { /* next time */ }
}

// ---- Access stopped -------------------------------------------------------------------------------------
// The manager at the top of a management tree can stop the access of someone reporting straight to them (👥 People ›
// Stop access). That person's SITHUB then shows this, over everything, and can't be closed: it's there again after a
// refresh or the next sign-in, until the same manager releases it (checked every 20 seconds; the server refuses
// everything else meanwhile). Signing out is still possible.
const STOP_SVG = (size = 18) => `<svg class="stop-ico" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><polygon points="7,1 17,1 23,7 23,17 17,23 7,23 1,17 1,7" fill="#c62828" stroke="#fff" stroke-width="1.5"/><rect x="5.5" y="10.5" width="13" height="3" rx="0.6" fill="#fff"/></svg>`;
let acctBlockTimer = null;
function acctBlocked(b) {
  let d = document.getElementById('acct-block');
  if (!d) {
    d = document.createElement('dialog'); d.id = 'acct-block'; d.className = 'acct-block';
    d.addEventListener('cancel', (e) => e.preventDefault()); // Esc doesn't close it
    d.addEventListener('close', () => { if (document.getElementById('acct-block') === d && d.dataset.released !== '1') d.showModal(); });
    document.body.append(d);
  }
  d.innerHTML = `<div class="acct-block-in">${STOP_SVG(72)}
    <h1>Your SITHUB is blocked</h1>
    <p>Your activity in SITHUB has been stopped until it is released by <b>${esc(b.by)}</b>.</p>
    <p class="small muted">Since ${esc(fmtDateTime(b.at))}. Only ${esc(b.by)} can release it; this screen goes by itself once they have.</p>
    <div class="row" style="justify-content:center;gap:8px"><button type="button" id="acct-block-check">Check again</button><button type="button" id="acct-block-out">Sign out</button></div></div>`;
  // nothing else on the page can be reached; other pop-ups closed
  for (const x of document.querySelectorAll('dialog[open]')) if (x !== d) x.close();
  for (const x of document.body.children) if (x !== d) x.inert = true;
  if (!d.open) d.showModal();
  d.querySelector('#acct-block-check').onclick = () => acctBlockCheck(true);
  d.querySelector('#acct-block-out').onclick = async () => { try { await fetch('api/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'TaskManager', 'Content-Type': 'application/json' }, body: '{}' }); } catch { /* signed out anyway */ } location.reload(); };
  clearInterval(acctBlockTimer); acctBlockTimer = setInterval(() => acctBlockCheck(false), 20000);
}
// released? Then the app is usable again (a fresh start of the page)
async function acctBlockCheck(byHand) {
  let m; try { m = await (await fetch('api/auth/me', { headers: { 'X-Requested-With': 'TaskManager' } })).json(); } catch { return; }
  if (m.account && m.account.blocked) { if (byHand) acctBlocked(m.account.blocked); return; }
  clearInterval(acctBlockTimer); const d = document.getElementById('acct-block'); if (d) { d.dataset.released = '1'; d.close(); }
  location.reload();
}

// 👥 People › Stop access: the people reporting straight to you, a stop button each (asked twice), and Release for
// those you blocked
async function acctStopDialog() {
  let list = [];
  try { list = await api.get('/access-blocks'); } catch (err) { toast(err.message, 'error'); return; }
  const row = (p) => { const b = p.blocked;
    return `<div class="stop-row ${b ? 'is-blocked' : ''}" data-stop-person="${esc(p.person)}">${personDot(p.person)}<div class="stop-who"><b>${esc(p.person)}</b>
      <div class="small muted">${b ? `Blocked ${esc(fmtDateTime(b.at))}${b.mine ? '' : ` by ${esc(b.by)}`}` : p.account ? 'Using SITHUB' : 'No SITHUB account'}${p.reports ? '' : ' · no longer reports to you'}</div></div>
      <span class="spacer"></span>
      ${b ? (b.mine ? '<button type="button" class="small" data-stop-release>Release</button>' : '<span class="small muted">only they can release it</span>')
        : `<button type="button" class="stop-btn" data-stop-ask ${p.account ? '' : 'disabled'} title="${p.account ? `Stop ${esc(p.person)}'s SITHUB until you release it` : 'They have no account to stop'}">${STOP_SVG(20)}</button>`}</div>`; };
  openModal(`<div class="modal-head"><h2 style="margin:0">Stop access</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">The people reporting straight to you. Stopping someone blocks their SITHUB at once (or when they next sign in) with a message that it's blocked until you release it. Only you can release it.</p>
    <div class="stop-list">${list.map(row).join('') || '<div class="empty small">No one reports straight to you in the org chart.</div>'}</div>`);
  for (const el of $$('.stop-row')) {
    const person = el.dataset.stopPerson;
    const ask = $('[data-stop-ask]', el);
    if (ask) ask.onclick = () => {
      // the second confirm, in the row: Stop / Cancel
      const spot = ask.parentElement; ask.hidden = true;
      spot.insertAdjacentHTML('beforeend', `<span class="stop-confirm"><span class="small"><b>Block ${esc(person)}?</b></span><button type="button" class="small danger" data-stop-yes>Yes, block</button><button type="button" class="small" data-stop-no>Cancel</button></span>`);
      $('[data-stop-no]', el).onclick = () => { $('.stop-confirm', el).remove(); ask.hidden = false; };
      $('[data-stop-yes]', el).onclick = async () => { try { await api.post('/access-blocks', { person }); toast(`${person}'s SITHUB is blocked until you release it`); acctStopDialog(); } catch (err) { toast(err.message, 'error'); } };
    };
    const rel = $('[data-stop-release]', el);
    if (rel) rel.onclick = async () => { try { await api.del(`/access-blocks/${encodeURIComponent(person)}`); toast(`${person}'s SITHUB is released`); acctStopDialog(); } catch (err) { toast(err.message, 'error'); } };
  }
}

// ---- My work ----------------------------------------------------------------------------------
async function renderMine() {
  if (!ACCT.account) { main().innerHTML = '<div class="card"><h2>My work</h2><p class="muted">My work is for signed-in accounts. Accounts are set up in Settings › Accounts.</p></div>'; return; }
  const w = await api.get('/me/work');
  const when = (iso) => fmtDateTime(iso);
  const taskRow = (t) => `<tr><td><span class="t" data-action="open-task" data-id="${t.id}">${esc(t.title)}</span>${t.project_name ? `<div class="small muted"><a href="#/project/${t.project_id}">${esc(t.project_name)}</a></div>` : ''}</td>
      <td>${statusChip(t.status) || `<span class="muted small">${esc(STATUS[t.status] || t.status)}</span>`}</td><td class="nowrap">${t.due_at ? dueChip(t) : '<span class="muted">—</span>'}</td><td class="small">${esc(splitOwners(t.owner).filter((n) => n.toLowerCase() !== w.account.person.toLowerCase()).join(', '))}</td></tr>`;
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">My work</h1><span class="muted">— ${esc(w.account.person)}</span><div class="spacer"></div>
      ${w.new.length ? '<button data-mine="seen">✓ Mark the new ones as seen</button>' : ''}</div>
    ${w.new.length ? `<div class="card mine-new"><h2>New for you <span class="muted small">— since ${esc(when(w.seen_at))}</span></h2><ul class="mine-list">
      ${w.new.map((n) => `<li>${n.kind === 'task' ? `✅ <span class="t" data-action="open-task" data-id="${n.id}">${esc(n.title)}</span> <span class="muted small">— a task for you</span>`
        : `📋 <a href="#/project/${n.id}">${esc(n.title)}</a> <span class="muted small">— you're ${esc(n.role === 'leader' ? 'the leader' : n.role === 'sponsor' ? 'the sponsor' : `on the team (${n.role})`)}</span>`}
        <span class="small muted">· ${n.by ? `by ${esc(n.by)}, ` : ''}${esc(when(n.at))}</span></li>`).join('')}</ul></div>` : ''}
    <div class="card"><h2>My tasks <span class="muted small">${w.tasks.length}</span></h2>
      ${w.tasks.length ? `<table class="log"><thead><tr><th>Task</th><th>Status</th><th>Due</th><th>With</th></tr></thead><tbody>${w.tasks.map(taskRow).join('')}</tbody></table>`
        : '<div class="empty">No open tasks with your name as an owner.</div>'}</div>
    <div class="card"><h2>My projects <span class="muted small">${w.projects.length}</span></h2>
      ${w.projects.length ? `<table class="log"><thead><tr><th>Project</th><th>Your part</th><th>Status</th><th>Due</th></tr></thead><tbody>
        ${w.projects.map((p) => `<tr><td><a href="#/project/${p.id}"><b>${esc(p.name)}</b></a></td><td>${esc(p.roles.join(', '))}</td><td>${esc(PSTATUS[p.status] || p.status)}</td><td>${p.due_at ? esc(fmtDate(p.due_at)) : '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">No active projects with you as leader, sponsor or on the team.</div>'}</div>
    <p class="small muted">Tasks are yours when your name (${esc(w.account.person)}) is one of their owners; projects when you're the leader, the sponsor or on the team.</p>`;
  $('[data-mine="seen"]')?.addEventListener('click', async () => { await api.post('/me/work/seen', {}); await acctPoll(); renderMine(); });
}

// ---- Settings › Accounts ------------------------------------------------------------------
async function acctSettingsHtml() {
  if (!acctRight('accounts')) return '';
  const owner = acctOwner();
  let list = [];
  if (ACCT.enabled) { try { list = await api.get('/accounts'); } catch { list = []; } }
  let people = [];
  try { const groups = await api.get('/owner-options'); const seen = new Set(); people = groups.flatMap((g) => g.names).filter((n) => !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase())); } catch { /* none */ }
  const extra = ACCT.modules.filter((m) => !m.always);
  const basic = ACCT.modules.find((m) => m.always);
  const ticks = (a) => (a.role === 'admin' ? '<span class="small muted">all — admins have every module</span>'
    : `<div class="mod-ticks">${extra.map((m) => `<label title="${esc(`${m.label}: ${m.what}`)}"><input type="checkbox" data-mod="${m.key}" ${a.modules.includes(m.key) ? 'checked' : ''}> ${m.icon} ${esc(m.label)}</label>`).join('')}</div>`);
  // admin rights: the host chooses them; others see them
  const rightsCell = (a) => {
    if (a.owner) return '<span class="acct-host">Host</span> <span class="small muted">— everything; gives the rights</span>';
    if (!owner) return a.role === 'admin' ? '<b>Admin</b> <span class="small muted">— every right</span>' : a.rights.length ? esc(ACCT.rights.filter((r) => a.rights.includes(r.key)).map((r) => `${r.icon} ${r.label}`).join(' · ')) : '<span class="muted">User</span>';
    return `<select name="role">${options({ user: 'User', admin: 'Admin — every right' }, a.role)}</select>
      ${a.role === 'admin' ? '' : `<div class="mod-ticks acct-rights">${ACCT.rights.map((r) => `<label title="${esc(`${r.label}: ${r.what}`)}"><input type="checkbox" data-right="${r.key}" ${a.rights.includes(r.key) ? 'checked' : ''}> ${r.icon} ${esc(r.label)}</label>`).join('')}</div>`}`;
  };
  const canEdit = (a) => !a.owner && (owner || a.role !== 'admin');
  const presets = [['Basic pack only', []], ['Production: Basic + Prod Management + Maintenance', ['production', 'maintenance']], ['Quality: Basic + Quality', ['quality']], ['Manager: everything', extra.map((m) => m.key)]];
  const form = (first) => `<form id="acct-form" class="row acct-form">
      <label class="f">Person <span class="muted small">(from the contacts)</span><input type="text" name="person" list="acct-people" required autocomplete="off" placeholder="e.g. Sam Taylor"></label>
      <label class="f">Username<input type="text" name="username" required pattern="[A-Za-z0-9._@\\-]{2,40}" placeholder="e.g. sam.taylor"></label>
      <label class="f">${first ? 'Your password' : 'First password'}<input type="text" name="password" required minlength="8" autocomplete="new-password" placeholder="at least 8 characters"></label>
      ${first || !owner ? '' : '<label class="f">Role<select name="role"><option value="user">User</option><option value="admin">Admin — every right</option></select></label>'}
      ${first ? '' : `<div class="f acct-mods"><span>Modules <span class="muted small">— ${esc(basic?.label || 'Basic pack')} always: ${esc(basic?.what || '')}</span></span>
        <div class="mod-ticks">${extra.map((m) => `<label title="${esc(m.what)}"><input type="checkbox" name="modules" value="${m.key}" checked> ${m.icon} ${esc(m.label)}</label>`).join('')}</div>
        <div class="row small" style="gap:6px">${presets.map(([l, keys]) => `<button type="button" class="small" data-mod-preset="${esc(keys.join(','))}">${esc(l)}</button>`).join('')}</div></div>`}
      <button class="primary" type="submit">${first ? 'Make my account and turn sign-in on' : 'Add account'}</button>
      <datalist id="acct-people">${people.map((n) => `<option value="${esc(n)}">`).join('')}</datalist></form>`;
  if (!ACCT.enabled) {
    return `<div class="card acct-card"><h2>Accounts</h2>
      <p class="small muted">Accounts are <b>off</b>: anyone who can reach SITHUB uses it, as now. Make your own account first (as the admin) to turn sign-in on — from then on everyone signs in,
        and each account is linked to a person in the contacts, so <b>My work</b> shows them the tasks they own and the projects they lead, sponsor or are on the team of, and what's new for them.</p>
      ${form(true)}</div>`;
  }
  return `<div class="card acct-card"><h2>Accounts <span class="muted small">${list.length}</span></h2>
    <p class="small muted">Each account is linked to a person: the name used as a task owner, project leader, sponsor or team member. A first password (and one an admin resets) must be changed at the next sign-in.
      A forgotten admin password can be reset on the server: <code>node scripts/reset-password.js &lt;username&gt; &lt;new password&gt;</code>.</p>
    <p class="small muted"><b>Admin rights</b> are given by the host account${owner ? ' (you)' : ''}: an <b>Admin</b> has them all, or tick some for a user — ${ACCT.rights.map((r) => `<span title="${esc(r.what)}">${r.icon} ${esc(r.label)}</span>`).join(', ')} (hover for what each covers).</p>
    <p class="small muted"><b>Modules</b> choose what each account sees and can use; ${esc(basic?.label || 'the basic pack')} (${esc(basic?.what || '')}) is always there. Hover over a module for what it covers. A change applies the next time they open or refresh the page.</p>
    <table class="log acct-table"><thead><tr><th>Person</th><th>Username</th><th>Role and rights</th><th>Modules</th><th>Last signed in</th><th>Active</th><th></th></tr></thead><tbody>
      ${list.map((a) => `<tr data-acct="${a.id}"><td><input type="text" name="person" list="acct-people" value="${esc(a.person)}" ${canEdit(a) || a.id === ACCT.account?.id ? '' : 'disabled'}></td><td><b>${esc(a.username)}</b>${a.must_change ? ' <span class="small muted">(to change password)</span>' : ''}
          ${owner && !a.owner && a.role !== 'admin' ? `<label class="small acct-training" title="Works in a training copy of SITHUB only, never the real data: for leading training sessions"><input type="checkbox" data-acct-training ${a.training ? 'checked' : ''}> Training account</label>` : a.training ? '<div><span class="chip">Training account</span></div>' : ''}</td>
        <td>${rightsCell(a)}</td><td>${ticks(a)}</td><td class="small">${a.last_login ? esc(fmtDateTime(a.last_login)) : '<span class="muted">never</span>'}</td>
        <td><input type="checkbox" name="active" ${a.active ? 'checked' : ''} ${canEdit(a) ? '' : 'disabled'}></td>
        <td class="nowrap">${canEdit(a) ? `<button class="small" data-acct-reset="${a.id}">Set a new password</button> <button class="icon" data-acct-del="${a.id}" title="Remove the account">✕</button>` : ''}</td></tr>`).join('')}
    </tbody></table>
    <h3 class="kc-sub">Add an account</h3>${form(false)}</div>`;
}
function acctSettingsWire(rerender) {
  $('#acct-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const body = Object.fromEntries(fd);
      if ($('#acct-form .acct-mods')) body.modules = fd.getAll('modules');
      await api.post('/accounts', body);
      if (!ACCT.enabled) { toast('Your account is made — sign-in is on'); setTimeout(() => location.reload(), 600); return; }
      toast(`Account ${fd.get('username')} added — give them the username and first password`);
      rerender();
    } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-mod-preset]').forEach((b) => b.addEventListener('click', () => {
    const keys = b.dataset.modPreset.split(',').filter(Boolean);
    $$('#acct-form [name=modules]').forEach((x) => { x.checked = keys.includes(x.value); });
  }));
  $$('[data-acct-training]').forEach((el) => el.addEventListener('change', async () => {
    const row = el.closest('[data-acct]');
    if (!confirm(el.checked ? 'Make this a 🎓 training account? From its next sign-in it works in a training copy of SITHUB only (copied from the real data), and never changes the real data.' : 'Make this an ordinary account again? From its next sign-in it works on the real data.')) { el.checked = !el.checked; return; }
    try { await api.patch(`/accounts/${row.dataset.acct}`, { training: el.checked }); toast(el.checked ? 'Training account: it signs in to the training copy' : 'An ordinary account again'); rerender(); } catch (err) { toast(err.message, 'error'); rerender(); }
  }));
  $$('[data-acct] [data-right]').forEach((el) => el.addEventListener('change', async () => {
    const row = el.closest('[data-acct]');
    const rights = $$('[data-right]', row).filter((x) => x.checked).map((x) => x.dataset.right);
    try { await api.patch(`/accounts/${row.dataset.acct}`, { rights }); toast('Rights saved — they apply when that person next opens or refreshes the page'); } catch (err) { toast(err.message, 'error'); rerender(); }
  }));
  $$('[data-acct] [data-mod]').forEach((el) => el.addEventListener('change', async () => {
    const row = el.closest('[data-acct]');
    const modules = $$('[data-mod]', row).filter((x) => x.checked).map((x) => x.dataset.mod);
    try { await api.patch(`/accounts/${row.dataset.acct}`, { modules }); toast('Modules saved — they apply when that person next opens or refreshes the page'); } catch (err) { toast(err.message, 'error'); rerender(); }
  }));
  // a person's username, suggested from their name
  $('#acct-form [name=person]')?.addEventListener('change', (e) => {
    const u = $('#acct-form [name=username]');
    if (!u.value) u.value = e.target.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
  });
  $$('[data-acct] [name]').forEach((el) => el.addEventListener('change', async () => {
    const id = el.closest('[data-acct]').dataset.acct;
    try { await api.patch(`/accounts/${id}`, { [el.name]: el.type === 'checkbox' ? el.checked : el.value }); toast('Saved'); if (el.name === 'role') rerender(); } catch (err) { toast(err.message, 'error'); rerender(); }
  }));
  $$('[data-acct-reset]').forEach((b) => b.addEventListener('click', async () => {
    const pw = prompt('A new password for this account (at least 8 characters) — they choose their own at the next sign-in:');
    if (!pw) return;
    try { await api.patch(`/accounts/${b.dataset.acctReset}`, { password: pw }); toast('New password set — they\'ll be asked to change it'); rerender(); } catch (err) { toast(err.message, 'error'); }
  }));
  $$('[data-acct-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Remove this account? Their tasks and projects stay as they are.')) return;
    try { await api.del(`/accounts/${b.dataset.acctDel}`); toast('Account removed'); rerender(); } catch (err) { toast(err.message, 'error'); }
  }));
}

// ---- 🖥 the server, from any PC (the Server right) -------------------------------------------------
function serverCardHtml() {
  if (!ACCT.enabled || !acctRight('server')) return '';
  return `<div class="card"><h2>Server</h2>
    <p class="small muted">Look after the shared SITHUB from your own PC: read its log, or restart it. Restarting checks for an update and installs it first; everyone's pages reconnect by themselves after a few seconds.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap"><button data-srv="log">📜 Server log</button><button data-srv="restart">🔄 Restart (and update)</button></div></div>`;
}
async function serverLog(onlyProblems = false) {
  let d; try { d = await api.get('/server/log?lines=600'); } catch (err) { toast(err.message, 'error'); return; }
  const lines = d.lines.filter((l) => !onlyProblems || /\[(WARN|ERROR)\]/.test(l)).reverse();
  openModal(`<div class="modal-head"><h2 style="margin:0">Server log <span class="muted small">${esc(d.file || 'none yet')}</span></h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:8px;margin:6px 0"><label class="row small" style="gap:4px"><input type="checkbox" id="srv-problems" ${onlyProblems ? 'checked' : ''}> Warnings and errors only</label>
      <span class="spacer"></span><button class="small" id="srv-again">↻ Refresh</button></div>
    <pre class="srv-log">${lines.length ? lines.map((l) => `<span class="${/\[ERROR\]/.test(l) ? 'srv-err' : /\[WARN\]/.test(l) ? 'srv-warn' : ''}">${esc(l)}</span>`).join('\n') : 'Nothing logged today.'}</pre>
    <p class="small muted">Today's log, newest first (the last 600 lines). Older days are in the logs folder on the server.</p>`, { wide: true });
  $('#srv-problems').addEventListener('change', (e) => serverLog(e.target.checked));
  $('#srv-again').addEventListener('click', () => serverLog($('#srv-problems').checked));
}
async function serverRestart() {
  if (!confirm('Restart SITHUB for everyone?\n\nIt checks for an update and installs it, then starts again — usually within a minute. Anything being typed on other PCs and not yet saved may be lost.')) return;
  try { await api.post('/server/restart', {}); } catch (err) { toast(err.message, 'error'); return; }
  toast('Restarting — this page reloads when it\'s back');
  const started = Date.now();
  await new Promise((r) => setTimeout(r, 4000));
  for (;;) {
    try { const r = await fetch('api/health', { cache: 'no-store' }); if (r.ok) { location.reload(); return; } } catch { /* not back yet */ }
    if (Date.now() - started > 5 * 60000) { toast('It hasn\'t come back after 5 minutes — check the server', 'error'); return; }
    await new Promise((r) => setTimeout(r, 3000));
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-srv]'); if (!b) return;
  if (b.dataset.srv === 'log') serverLog(); else if (b.dataset.srv === 'restart') serverRestart();
});

// ---- the data folder (Server right; with accounts off, on the server itself): where it is, and changing it. The change
// is done the next time SITHUB starts, before the database is opened (src/datafolder.js)
function dataFolderCardHtml() {
  if (!acctRight('server')) return '';
  return `<div class="card"><h2>Server: Data folder</h2><div id="df-box"><p class="small muted">Loading…</p></div></div>`;
}
const dfSize = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
async function dataFolderDraw(d) {
  const box = $('#df-box'); if (!box) return;
  if (!d) { try { d = await api.get('/server/data-folder'); } catch (err) { box.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; return; } }
  const how = d.locked ? 'set where SITHUB is started' : d.set_as ? (/^[a-z]:|^[\\/]/i.test(d.set_as) ? 'set in the app\'s .env' : `set in the app's .env as <code>${esc(d.set_as)}</code>: inside the app folder, so it moves with it`) : 'the standard place for this PC';
  const apart = (k, label, p) => `<li>${label}: <code>${esc(p)}</code>${d.set_apart?.[k] ? ' (set on its own: it stays where it is if the data folder changes)' : ''}</li>`;
  const restartNote = d.runner ? '' : '<p class="small">To do it: close SITHUB (its window) and start it again.</p>';
  const p = d.pending;
  box.innerHTML = `${d.last ? `<p class="small ${d.last.ok ? '' : 'bad'}"><b>${d.last.ok ? 'Changed at this start.' : 'Not changed.'}</b> ${esc(d.last.text)}</p>` : ''}
    <p><code>${esc(d.data_dir)}</code> <span class="small muted">(${how}; ${dfSize(d.size)})</span></p>
    <ul class="df-paths small">${apart('db', 'Database', d.db_file)}${apart('backups', 'Backups', d.backup_dir)}${apart('logs', 'Logs', d.log_dir)}</ul>
    ${d.locked ? `<p class="small muted">${esc(d.locked)}.</p>`
    : p ? `<div class="notice" style="margin-top:10px"><b>At the next start:</b> ${p.mode === 'copy' ? `the data (${dfSize(d.size)}) is copied to <code>${esc(p.to)}</code>, and SITHUB uses it from there. The old folder is left as it is.` : `SITHUB uses the data already in <code>${esc(p.to)}</code>; the data here is left as it is.`}
        <span class="small muted">Asked for${p.by ? ` by ${esc(p.by)}` : ''} ${esc(fmtDateTime(p.at))}.</span>
        ${restartNote}<div class="row" style="gap:8px;margin-top:6px">${d.runner ? '<button class="primary" id="df-restart">Restart now</button>' : ''}<button id="df-cancel">Call it off</button></div></div>`
    : `<form id="df-form" style="margin-top:10px"><label class="f">Change it to
        <input type="text" name="folder" required autocomplete="off" placeholder="${d.sep === '/' ? 'data, or /srv/sithub-data' : 'data, or D:\\SITHUB data'}"></label>
        <p class="small muted" style="margin:2px 0 6px">A folder of its own: an empty or new one (the data is copied there), or one that holds SITHUB's data already (it's used as it is). <b>data</b> means a folder in the app folder, so the data travels with the app, as a portable copy's does. Avoid folders OneDrive syncs for the database.</p>
        <div id="df-check" class="small"></div>
        <div class="row" style="gap:8px"><button type="submit" id="df-go" disabled>Change at the next start</button></div></form>`}`;
  if ($('#df-cancel')) $('#df-cancel').onclick = async () => { try { dataFolderDraw(await api.del('/server/data-folder')); toast('Called off'); } catch (err) { toast(err.message, 'error'); } };
  if ($('#df-restart')) $('#df-restart').onclick = () => serverRestart();
  const f = $('#df-form'); if (!f) return;
  let t = null; let ok = false;
  const look = async () => {
    const v = f.elements.folder.value.trim(); ok = false; $('#df-go').disabled = true; if (!v) { $('#df-check').innerHTML = ''; return; }
    let c; try { c = await api.post('/server/data-folder', { folder: v, check: true }); } catch (err) { $('#df-check').innerHTML = `<p class="bad">${esc(err.message)}</p>`; return; }
    if (f.elements.folder.value.trim() !== v) return; // typed on since
    if (c.problem) { $('#df-check').innerHTML = `<p class="bad">${esc(c.problem)}${c.to ? ` <span class="muted">(<code>${esc(c.to)}</code>)</span>` : ''}</p>`; return; }
    ok = true; $('#df-go').disabled = false;
    $('#df-check').innerHTML = `<p><code>${esc(c.to)}</code>${c.in_app ? ' <span class="muted">(in the app folder)</span>' : ''}: ${c.has_data ? 'it holds SITHUB data already: SITHUB will <b>use that data, as it was left there</b> (what\'s changed here since isn\'t in it), and the data here stays here, unused.' : `SITHUB will <b>copy its data there</b> (${dfSize(d.size)}) and use it from there.`}${c.onedrive ? ' <span class="bad">It looks like a OneDrive folder: syncing can damage a database in use.</span>' : ''}</p>`;
  };
  f.elements.folder.oninput = () => { clearTimeout(t); t = setTimeout(look, 350); };
  f.onsubmit = async (e) => { e.preventDefault(); if (!ok) return;
    try { dataFolderDraw(await api.post('/server/data-folder', { folder: f.elements.folder.value.trim() })); toast('Done at the next start'); } catch (err) { toast(err.message, 'error'); } };
}
new MutationObserver(() => { const box = document.getElementById('df-box'); if (box && !box.dataset.loaded) { box.dataset.loaded = '1'; dataFolderDraw(); } })
  .observe(document.documentElement, { childList: true, subtree: true });

// ---- Breakaway: chosen modules copied into a folder that runs on its own (src/breakaway.js) -----------------------
// On the server: tick the modules, type the folder, Make; and a Maintenance copy's changes brought back (src/wayback.js).
// On a copy that was broken away: what it is, where it came from, its numbers, and Export changes (for everyone on it).
const baDay = (iso) => (iso ? esc(new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })) : '');
function breakawayCardHtml() {
  if (ACCT.copy) {
    const mods = ACCT.modules.filter((m) => !m.always).map((m) => esc(m.label));
    const maint = (ACCT.copy.modules || []).includes('maintenance');
    return `<div class="card"><h2>Server: this copy</h2>
      <p>This SITHUB was broken away from ${ACCT.copy.from ? `<b>${esc(ACCT.copy.from)}</b>` : 'the server'}${ACCT.copy.at ? ` on <b>${baDay(ACCT.copy.at)}</b>` : ''}. It runs on its own${maint ? ': what\'s done here goes back to the server only through <b>Export changes</b> below' : ': nothing goes back to the server from here'}.</p>
      <p class="small muted">It has ${mods.length ? `<b>${mods.join('</b>, <b>')}</b> and the basic pack` : 'the basic pack'}; the other modules aren't part of it. Its data is in the data folder beside the app.</p>
      ${maint ? '<div id="ba-copy" class="ba-box"><p class="small muted">Loading…</p></div>' : ''}</div>`;
  }
  if (!acctRight('server')) return '';
  return `<div class="card"><h2>Server: Breakaway</h2>
    <p class="small muted">Copy chosen modules into a folder that runs on its own, e.g. Maintenance for a laptop on the floor. The folder holds the app, its own Node.js where there is one, and a database with only what those modules need (no one's own tasks, projects, notes or messages). Copy the whole folder onto the laptop and double-click <b>Start SITHUB.bat</b>. A Maintenance copy sends its changes back as a file (<b>Bring in a copy's changes</b> below); anything else done on a copy stays there.</p>
    <div id="ba-box" class="ba-box"><p class="small muted">Loading…</p></div>
    <div id="ba-back" class="ba-box"></div></div>`;
}
let baTimer = null;
async function breakawayDraw(d) {
  const box = $('#ba-box'); if (!box) return;
  if (!d) { try { d = await api.get('/server/breakaway'); } catch (err) { box.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; return; } }
  const j = d.job; const busy = j && j.status === 'working';
  const blocks = j?.blocks ? ` <span class="small">Its numbers: tickets MNT-${String(j.blocks.maint_issues[0]).padStart(4, '0')} to MNT-${String(j.blocks.maint_issues[1]).padStart(4, '0')}, parts INV-${String(j.blocks.maint_parts[0]).padStart(4, '0')} to INV-${String(j.blocks.maint_parts[1]).padStart(4, '0')}.</span>` : '';
  const who = j && j.accounts !== null && j.accounts !== undefined ? ` <span class="small">${j.accounts} account${j.accounts === 1 ? '' : 's'} came along (the people with ${esc(j.labels.join(' or '))}, and you).</span>` : '';
  const jobHtml = !j ? '' : j.status === 'working'
    ? `<div class="ba-job"><b>Working:</b> ${esc(j.step)} <span class="muted small">(${j.files} files so far)</span></div>`
    : j.status === 'error' ? `<div class="ba-job ba-err"><b>It didn't finish:</b> ${esc(j.error || '')}</div>`
      : `<div class="ba-job ba-done"><b>Done:</b> ${esc(j.labels.join(', '))} copied to <code>${esc(j.folder)}</code> <span class="muted small">(${j.files} files)</span>.
        <span class="small">Copy that folder onto the laptop and double-click <b>Start SITHUB.bat</b>; it opens at <code>http://localhost:${j.port}</code>.${j.node ? '' : ' There was no Node.js to bring along, so the laptop needs Node.js installed.'}</span>${blocks}${who}
        ${j.counts ? `<div class="small muted">${Object.entries(j.counts).filter(([t]) => /^(maint_|idea)/.test(t)).map(([t, n]) => `${esc(t.replace(/_/g, ' '))}: ${n}`).join(' · ')}</div>` : ''}</div>`;
  breakawayBackDraw(d);
  if (!d.offered.length) { box.innerHTML = `${jobHtml}<p class="small muted">${d.copy ? 'This is a copy already.' : 'No module can be broken away yet.'}</p>`; return; }
  const sep = d.platform === 'win32' ? '\\' : '/';
  const older = (d.copies || []).length;
  box.innerHTML = `${jobHtml}
    <form id="ba-form" class="ba-form">
      <div class="f"><span>Modules <span class="muted small">— the basic pack always comes along</span></span>
        <div class="mod-ticks">${d.offered.map((m) => `<label title="${esc(m.what)}"><input type="checkbox" name="ba-mod" value="${m.key}" ${d.offered.length === 1 ? 'checked' : ''}> ${esc(m.label)}</label>`).join('')}</div></div>
      <label class="f">Folder on the server <span class="muted small">— a new or empty one</span>
        <input type="text" name="folder" required placeholder="${sep === '/' ? '/srv/breakaway/maintenance' : 'D:\\Breakaway\\Maintenance'}" autocomplete="off"></label>
      <div class="row" style="gap:10px;flex-wrap:wrap">
        <label class="f" style="flex:1 1 220px">Its name <span class="muted small">— shown at the top</span><input type="text" name="name" maxlength="60" placeholder="e.g. SITHUB Maintenance"></label>
        <label class="f" style="flex:0 0 120px">Port<input type="number" name="port" min="1024" max="65535" value="3010"></label>
        <label class="f ba-block" style="flex:0 0 190px" title="A Maintenance copy numbers its new tickets and parts from a block the server sets aside for it, so a number printed on the laptop keeps for good">Numbers set aside <span class="muted small">— Maintenance</span><input type="number" name="block" min="10" max="5000" value="${d.block || 200}"></label></div>
      <p class="small muted ba-note">${d.accounts ? 'Sign-in on the copy: only the people whose accounts have the chosen modules (with their passwords), and you. ' : ''}A Maintenance copy gets its own block of ticket (MNT-) and part (INV-) numbers; the server carries on after it.${older ? ` <b>${older} Maintenance cop${older === 1 ? 'y was' : 'ies were'} made before.</b> If one is still in use, bring its changes in first (below); a new copy doesn't stop it: it keeps its numbers and its changes can still come back later.` : ''}</p>
      <div class="row" style="gap:8px"><button class="primary" type="submit" ${busy ? 'disabled' : ''}>Make the copy</button>
        <span class="small muted">Only the modules listed here can be broken away so far.</span></div>
    </form>`;
  const showBlock = () => { const f = $('#ba-form'); const on = !!f.querySelector('[name=ba-mod][value=maintenance]:checked'); f.querySelector('.ba-block').hidden = !on; };
  showBlock(); $('#ba-form').addEventListener('change', showBlock);
  $('#ba-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target; const modules = [...f.querySelectorAll('[name=ba-mod]:checked')].map((x) => x.value);
    if (older && modules.includes('maintenance') && !confirm(`${older} Maintenance cop${older === 1 ? 'y was' : 'ies were'} made before. A new copy doesn't replace ${older === 1 ? 'it' : 'them'}: ${older === 1 ? 'its' : 'their'} changes can still be brought in later. Make a new one?`)) return;
    try { await api.post('/server/breakaway', { modules, folder: f.elements.folder.value, name: f.elements.name.value, port: f.elements.port.value, block: f.elements.block.value }); } catch (err) { toast(err.message, 'error'); return; }
    toast('Making the copy: it carries on while you work');
    breakawayDraw();
  });
  clearTimeout(baTimer);
  if (busy) baTimer = setTimeout(() => { if (document.getElementById('ba-box')) breakawayDraw(); }, 1500);
}
// ---- the way back, on the server: the Maintenance copies made, and a copy's changes file brought in (preview first)
function breakawayBackDraw(d) {
  const box = $('#ba-back'); if (!box || box.dataset.busy) return;
  const cs = d.copies || [];
  const num = (p, n) => `${p}-${String(n).padStart(4, '0')}`;
  box.innerHTML = `<h3 class="ba-h">Bring in a copy's changes <span class="muted small">— Maintenance</span></h3>
    ${cs.length ? `<table class="log ba-copies"><thead><tr><th>Copy</th><th>Made</th><th>Its numbers</th><th>Changes last brought in</th></tr></thead><tbody>${cs.map((c) => `<tr>
      <td><b title="${esc(c.folder || '')}">${esc(c.name)}</b></td><td>${baDay(c.made_at)}${c.made_by ? `<div class="small muted">by ${esc(c.made_by)}</div>` : ''}</td>
      <td class="small ba-nums">${num('MNT', c.mnt_from)} to ${num('MNT', c.mnt_to)}<br>${num('INV', c.inv_from)} to ${num('INV', c.inv_to)}</td>
      <td class="small">${c.last_import_at ? `${baDay(c.last_import_at)}${c.last_import_by ? ` by ${esc(c.last_import_by)}` : ''}<div class="muted">${c.imports} time${c.imports === 1 ? '' : 's'}</div>` : '<span class="muted">Not yet</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="small muted">No Maintenance copy has been made yet.</p>'}
    <p class="small muted">On the copy: Settings › <b>Export changes</b> saves a file (e.g. on a shared drive). Pick it here: you see what it would change before anything is written. Where a ticket or part was changed on both sides, the copy's change wins and it's listed for you to look at. Stock changes are added, so what was taken on either side counts. The same file brought in twice changes nothing.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap"><input type="file" id="ba-file" accept=".json,application/json" ${cs.length ? '' : 'disabled'}><span class="small muted" id="ba-file-note"></span></div>
    <div id="ba-preview"></div>
    ${cs.length ? '<div id="ba-auto" class="ba-auto"></div>' : ''}
    <div id="ba-sync" class="ba-auto"></div>`;
  if (cs.length) baAutoDraw($('#ba-auto'), 'import');
  baSyncDraw($('#ba-sync'));
}
function baList(rows, f) { return rows.length ? `<ul class="ba-list">${rows.slice(0, 200).map(f).join('')}${rows.length > 200 ? `<li class="muted">and ${rows.length - 200} more</li>` : ''}</ul>` : ''; }
function baPreviewHtml(r, applied) {
  const c = r.counts; const item = (x) => `<b>${esc(x.num || '')}</b> ${esc(x.title || '')}`;
  const val = (v) => (v === null || v === undefined || v === '' ? '<span class="muted">(none)</span>' : esc(String(v).length > 80 ? `${String(v).slice(0, 77)}…` : String(v)));
  const tiles = [['New', c.new], ['Updated', c.updated], ['Unchanged', c.unchanged], ['Stock changes', c.stock], ['Deleted', c.deleted], ['Changed on both sides', c.both]];
  return `<div class="ba-result ${applied ? 'ba-done' : ''}">
    <p>${applied ? '<b>Brought in.</b> ' : ''}From <b>${esc(r.copy.name)}</b>, exported ${baDay(r.file.exported_at)}${r.file.exported_by ? ` by ${esc(r.file.exported_by)}` : ''}${r.copy.last_import_at && !applied ? `; its changes were last brought in ${baDay(r.copy.last_import_at)}` : ''}.</p>
    <div class="ba-tiles">${tiles.map(([l, n]) => `<div class="ba-tile ${l === 'Changed on both sides' && n ? 'warn' : ''}"><b>${n}</b><span>${l}</span></div>`).join('')}</div>
    ${r.nothing ? `<p><b>Nothing new:</b> everything in this file is on the server already${r.counts.stock_seen ? ` (${r.counts.stock_seen} stock changes brought in before)` : ''}.</p>` : ''}
    ${r.both.length ? `<div class="ba-both"><h4>Changed on both sides: ${applied ? 'the copy\'s change went in' : 'the copy\'s change goes in'}, look these over</h4>${baList(r.both, (x) => `<li>${x.kind} ${item(x)}: ${esc(x.what)}${x.replaced?.length ? `<div class="small">${x.replaced.map((f) => `${esc(f.field)}: server had ${val(f.server)}, now ${val(f.copy)}`).join('<br>')}</div>` : ''}${x.kept?.length ? `<div class="small muted">The server's own change kept: ${esc(x.kept.join(', '))}</div>` : ''}</li>`)}</div>` : ''}
    ${r.new.length ? `<h4>New</h4>${baList(r.new, (x) => `<li>${x.kind} ${item(x)}</li>`)}` : ''}
    ${r.renumbered.length ? `<p class="small">Numbered anew (their own number was taken): ${r.renumbered.map((x) => `${esc(x.was)} is now ${esc(x.num)}`).join(', ')}</p>` : ''}
    ${r.updated.length ? `<h4>Updated</h4>${baList(r.updated, (x) => `<li>${x.kind} ${item(x)} <span class="small muted">${esc(x.fields.join(', '))}</span></li>`)}` : ''}
    ${r.stock.length ? `<h4>Stock changes ${applied ? 'added' : 'to add'}</h4>${baList(r.stock, (x) => `<li><b>${esc(x.num)}</b> ${esc(x.name)}: ${x.change > 0 ? '+' : ''}${x.change} <span class="small muted">${esc([x.reason, x.machine, x.by, x.on].filter(Boolean).join(' · '))}; then ${x.now} in stock</span></li>`)}` : ''}
    ${r.stock_left_out.length ? `<p class="small">Left out: ${r.stock_left_out.map((x) => `${x.n} stock change${x.n === 1 ? '' : 's'} (${esc(x.why)})`).join('; ')}</p>` : ''}
    ${r.deleted.length ? `<h4>Deleted on the copy${applied ? ', and here' : ': deleted here too'}</h4>${baList(r.deleted, (x) => `<li>${x.kind} ${item(x)}</li>`)}` : ''}
    ${r.lists.length ? `<p class="small">Added to the pick lists: ${r.lists.map((x) => esc(x.value)).join(', ')}</p>` : ''}
    ${applied || r.nothing ? '' : '<div class="row" style="gap:8px;margin-top:8px"><button class="primary" id="ba-apply">Import</button><button id="ba-cancel">Cancel</button><span class="small muted">Nothing has been written yet.</span></div>'}
  </div>`;
}
async function breakawayImport(file, apply) {
  const box = $('#ba-preview'); const back = $('#ba-back');
  const res = await fetch(`api/server/breakaway/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) { box.innerHTML = `<div class="ba-job ba-err">${esc(r.error || res.statusText)}</div>`; return; }
  box.innerHTML = baPreviewHtml(r, apply);
  if (apply) { toast('Brought in'); delete back.dataset.busy; try { const d = await api.get('/server/breakaway'); const keep = box.innerHTML; breakawayBackDraw(d); $('#ba-preview').innerHTML = keep; } catch { /* the list as it was */ } return; }
  back.dataset.busy = '1';
  $('#ba-apply')?.addEventListener('click', async (e) => { e.target.disabled = true; await breakawayImport(file, true); });
  $('#ba-cancel')?.addEventListener('click', () => { box.innerHTML = ''; delete back.dataset.busy; const inp = $('#ba-file'); if (inp) inp.value = ''; });
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'ba-file' || !e.target.files?.[0]) return;
  $('#ba-preview').innerHTML = '<p class="small muted">Reading the file…</p>';
  breakawayImport(e.target.files[0], false).catch((err) => { $('#ba-preview').innerHTML = `<div class="ba-job ba-err">${esc(err.message)}</div>`; });
});
// ---- the way back, on a Maintenance copy: its numbers, and Export changes (into a folder, or downloaded)
async function breakawayCopyDraw() {
  const box = $('#ba-copy'); if (!box) return;
  let d; try { d = await api.get('/breakaway/copy'); } catch (err) { box.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; return; }
  if (!d.copy) { box.innerHTML = '<p class="small muted">This copy was made before its changes could go back to the server: take a fresh copy from the server to have <b>Export changes</b>.</p>'; return; }
  const b = d.blocks || {}; const blk = (x, what) => (x ? `<div class="ba-blk ${x.left ? (x.low ? 'warn' : '') : 'out'}"><b>${what}</b> ${esc(x.from)} to ${esc(x.to)}: ${x.used} used, <b>${x.left}</b> left${x.left ? (x.low ? '. Running low: export the changes and take a fresh copy soon' : '') : '. Used up: no more can be added here until a fresh copy is taken'}</div>` : '');
  const le = d.last_export;
  box.innerHTML = `<h3 class="ba-h">Its numbers</h3>
    <p class="small muted">New tickets and parts made here are numbered from a block the server set aside for this copy, so a number printed here (a shelf card, a paper form) keeps it on the server too.</p>
    ${blk(b.maint_issues, 'Tickets')}${blk(b.maint_parts, 'Parts')}
    <h3 class="ba-h">Export changes</h3>
    <p class="small muted">Everything changed here since the copy was made (tickets, parts, every stock change, deletions, the pick lists), as one file. Put it on a shared drive; on the server, Settings › Server: Breakaway › <b>Bring in a copy's changes</b> brings it in. Exporting again is fine: the server takes only what it hasn't had.</p>
    <form id="ba-export" class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      <label class="f" style="flex:1 1 260px;margin:0">Save into a folder <span class="muted small">— e.g. a shared drive</span><input type="text" name="folder" value="${esc(d.folder || '')}" placeholder="S:\\Maintenance\\SITHUB" autocomplete="off"></label>
      <button class="primary" type="submit">Export changes</button><a class="btn" href="api/breakaway/export" download id="ba-download">Download the file</a></form>
    <p class="small muted" id="ba-export-note">${le ? `Last exported ${baDay(le.at)}${le.by ? ` by ${esc(le.by)}` : ''}: ${le.tickets} ticket${le.tickets === 1 ? '' : 's'}, ${le.parts} part${le.parts === 1 ? '' : 's'}, ${le.stock} stock change${le.stock === 1 ? '' : 's'}, ${le.deleted} deleted.` : 'Not exported yet.'}</p>`;
  $('#ba-export').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { const r = await api.post('/breakaway/export', { folder: e.target.elements.folder.value }); toast('Exported'); $('#ba-export-note').innerHTML = `Saved as <code>${esc(r.file)}</code>: ${r.tickets} ticket${r.tickets === 1 ? '' : 's'}, ${r.parts} part${r.parts === 1 ? '' : 's'}, ${r.stock} stock change${r.stock === 1 ? '' : 's'}, ${r.deleted} deleted.`; }
    catch (err) { toast(err.message, 'error'); }
  });
  $('#ba-download').addEventListener('click', () => setTimeout(() => breakawayCopyDraw(), 1500));
  box.insertAdjacentHTML('beforeend', '<div id="ba-auto" class="ba-auto"></div>'); baAutoDraw($('#ba-auto'), 'export');
}
// 🔁 on a timer (src/maintsync.js). export: on a copy, its changes saved into a folder every so often (written only when
// something changed). import: on the server, a folder looked in every so often, each new or changed changes file brought
// in by itself, and the admins told what it did by message.
async function baAutoDraw(box, kind) {
  if (!box) return; const url = kind === 'export' ? '/breakaway/auto' : '/server/breakaway/auto';
  let d; try { d = await api.get(url); } catch (err) { box.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; return; }
  const last = d.last; const lastLine = !last ? 'Not run yet.' : kind === 'export'
    ? (last.ok ? `${baDay(last.at)}: ${esc(last.what)}${last.file && !last.nothing ? ` (<code>${esc(last.file)}</code>)` : ''}` : `<span class="ba-err-t">${baDay(last.at)}: ${esc(last.error)}</span>`)
    : `${baDay(last.at)}: ${(last.files || []).length ? last.files.map((x) => (x.ok ? `${esc(x.copy || x.file)}: ${x.nothing ? 'nothing new' : esc(x.what || 'brought in')}` : `<span class="ba-err-t">${esc(x.file || 'the folder')}: ${esc(x.error)}</span>`)).join('<br>') : 'nothing new in the folder'}`;
  box.innerHTML = `<h3 class="ba-h">${kind === 'export' ? 'Export on a timer' : 'Bring in by itself'} <span class="muted small">— ${kind === 'export' ? 'into a folder the server looks in' : 'from a folder the copies save into'}</span></h3>
    <p class="small muted">${kind === 'export'
    ? 'Every so often, this copy\'s changes are saved into the folder, always under the same name (written only when something changed, and never left half-written). Set the server\'s <b>Bring in by itself</b> to the same folder and they go across without anyone doing anything.'
    : 'Every so often, the folder is looked in and each copy\'s changes file that\'s new or changed is brought in, as a picked file is (the copy\'s change wins where both changed something). The admins get a message saying what it did, or what went wrong. Other files there are left alone.'}</p>
    <form class="ba-auto-f row" style="gap:8px;flex-wrap:wrap;align-items:flex-end">
      <label class="row small" style="gap:6px;margin:0 0 8px"><input type="checkbox" name="on" ${d.on ? 'checked' : ''}> On</label>
      <label class="f" style="flex:1 1 260px;margin:0">Folder<input type="text" name="folder" value="${esc(d.folder || '')}" placeholder="e.g. S:\\Maintenance\\SITHUB or \\\\server\\share\\Maintenance" spellcheck="false"></label>
      <label class="f" style="margin:0">Every<select name="every">${d.choices.map((c) => `<option value="${c.minutes}" ${c.minutes === d.every ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>
      <button type="submit" class="primary">Save</button><button type="button" data-ba-run>${kind === 'export' ? 'Export now' : 'Look now'}</button></form>
    <p class="small muted">Last: ${lastLine}${d.on && d.next_at ? ` · next about ${baDay(d.next_at)}` : ''}</p>`;
  const form = $('.ba-auto-f', box);
  form.addEventListener('submit', async (e) => { e.preventDefault(); const el = form.elements;
    try { await api.put(url, { on: el.on.checked, folder: el.folder.value, every: Number(el.every.value) }); toast(el.on.checked ? `On: every ${el.every.selectedOptions[0].textContent}` : 'Off'); baAutoDraw(box, kind); } catch (err) { toast(err.message, 'error'); } });
  $('[data-ba-run]', box).addEventListener('click', async (e) => { e.target.disabled = true;
    try { const r = await api.post(`${url}/run`, {}); toast(kind === 'export' ? (r.last?.ok ? (r.last.nothing ? 'Nothing changed since the last time' : 'Exported') : r.last?.error || 'Not exported') : 'Looked in the folder'); baAutoDraw(box, kind); if (kind === 'import') try { breakawayBackDraw(await api.get('/server/breakaway')); } catch { /* */ } } catch (err) { toast(err.message, 'error'); e.target.disabled = false; } });
}
// 🔁 by hand, between any two SITHUBs (the server and a test install, either way): every ticket, part and stock change
async function baSyncDraw(box) {
  if (!box) return;
  box.innerHTML = `<h3 class="ba-h">Sync with another SITHUB <span class="muted small">— Maintenance, either way</span></h3>
    <p class="small muted">Every machine ticket, part and stock change as one file, to bring into another SITHUB (e.g. the server and a test install). There, each one is found by its own ID: what changed more recently on that side wins, one that's new there takes its next number, and a stock change is added once. You see what it would do first. Deleted ones aren't carried.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center"><a class="button" href="api/server/maint-sync/export" download>Export the sync file</a>
      <label class="button">Bring in a sync file…<input type="file" id="ba-sync-file" accept=".json,application/json" hidden></label></div>
    <div id="ba-sync-res"></div>`;
  $('#ba-sync-file').onchange = async (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) baSyncRun(file, false); };
}
async function baSyncRun(file, apply) {
  const res = $('#ba-sync-res'); res.innerHTML = '<p class="small muted">Reading the file…</p>';
  let r; try { const x = await fetch(`api/server/maint-sync/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }); r = await x.json(); if (!x.ok) throw new Error(r.error || 'Not read'); }
  catch (err) { res.innerHTML = `<div class="ba-job ba-err">${esc(err.message)}</div>`; return; }
  const c = r.counts; const it = (x) => `<li><b>${esc(x.num || '')}</b> ${esc(x.title || '')}${x.fields ? ` <span class="muted small">(${esc(x.fields.join(', '))})</span>` : ''}${x.was ? ` <span class="muted small">(was ${esc(x.was)} there)</span>` : ''}</li>`;
  const list = (rows) => (rows.length ? `<ul class="ba-list">${rows.slice(0, 100).map(it).join('')}${rows.length > 100 ? `<li class="muted">and ${rows.length - 100} more</li>` : ''}</ul>` : '');
  res.innerHTML = `<div class="ba-result ${apply ? 'ba-done' : ''}"><p><b>${esc(file.name)}</b>${r.from ? ` from <b>${esc(r.from.name || '')}</b>, exported ${baDay(r.from.at)}` : ''}: ${apply ? 'brought in' : r.nothing ? 'nothing to bring in' : 'what it would do'}</p>
    <div class="ba-tiles">${[['New', c.new], ['Updated', c.updated], ['Kept as here', c.kept], ['Unchanged', c.unchanged], ['Stock changes', c.stock], ['Sheet numbers', c.sheets]].map(([l, n]) => `<div class="ba-tile"><b>${n}</b><span>${l}</span></div>`).join('')}</div>
    ${r.new.length ? `<h4>New here</h4>${list(r.new)}` : ''}${r.updated.length ? `<h4>Updated (changed more recently there)</h4>${list(r.updated)}` : ''}${r.kept.length ? `<h4>Kept as they are here (changed more recently here)</h4>${list(r.kept)}` : ''}
    ${r.lists.length ? `<p class="small">Added to the pick lists: ${r.lists.map(esc).join(', ')}</p>` : ''}
    ${!apply && !r.nothing ? '<div class="row" style="gap:8px"><button type="button" class="primary" id="ba-sync-go">Bring it in</button><button type="button" id="ba-sync-no">Cancel</button></div>' : ''}</div>`;
  $('#ba-sync-go')?.addEventListener('click', (e) => { e.target.disabled = true; baSyncRun(file, true).then(() => toast('Brought in')); });
  $('#ba-sync-no')?.addEventListener('click', () => { res.innerHTML = ''; });
}
new MutationObserver(() => {
  const box = document.getElementById('ba-box'); if (box && !box.dataset.loaded) { box.dataset.loaded = '1'; breakawayDraw(); }
  const cb = document.getElementById('ba-copy'); if (cb && !cb.dataset.loaded) { cb.dataset.loaded = '1'; breakawayCopyDraw(); }
}).observe(document.documentElement, { childList: true, subtree: true });

// ---- 🎓 training: a banner on every page of the training copy; which department's view it shows; a fresh copy --------
async function trainingBanner() {
  document.body.classList.add('in-training');
  let t = null; try { t = await api.get('/training'); } catch { /* shown without the details */ }
  const view = ACCT.account.training_view;
  const views = t?.views || [];
  const mine = view ? view.split(',').filter((k) => k && k !== 'basic').join(',') : null;
  const cur = views.find((v) => (v.modules ? v.modules.join(',') : null) === (mine || null))?.key ?? 'custom';
  const old = document.getElementById('training-bar'); if (old) old.outerHTML = '';
  document.getElementById('topbar')?.insertAdjacentHTML('afterend', `<div id="training-bar" class="training-bar" role="status">
    <b>Training</b><span class="tb-what">a practice copy of SITHUB${t?.copied_at ? `, copied from the real data ${esc(fmtDateTime(t.copied_at))}` : ''}: the site's planning and reporting data, with no one's tasks, projects or notes. Nothing here changes the real SITHUB.</span>
    <label class="tb-view">Viewing as <select id="training-view">${views.map((v) => `<option value="${esc(v.key)}" ${v.key === cur ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}${cur === 'custom' ? '<option value="custom" selected>Custom</option>' : ''}</select></label>
    <button type="button" class="small" id="training-reset" title="Throw away what's been done in training and copy the real data again">↺ Fresh copy from live</button></div>`);
  $('#training-view')?.addEventListener('change', async (e) => {
    const v = views.find((x) => x.key === e.target.value); if (!v) return;
    try { await api.put('/training/view', { modules: v.modules }); toast(`Viewing as ${v.label}`); setTimeout(() => location.reload(), 300); } catch (err) { toast(err.message, 'error'); }
  });
  $('#training-reset')?.addEventListener('click', async () => {
    if (!confirm('Make a fresh training copy from the real data? Everything done in training so far is thrown away. The real SITHUB isn\'t touched.')) return;
    try { await api.post('/training/reset', {}); toast('A fresh copy from live'); setTimeout(() => location.reload(), 400); } catch (err) { toast(err.message, 'error'); }
  });
}
