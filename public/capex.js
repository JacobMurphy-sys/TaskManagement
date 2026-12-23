// CAPEX planner: the pending investments and larger projects — what's asked for, why, what it
// costs, when, and where it stands. A detailed Excel export to edit and examine, and PDF one-pagers to
// present: one investment, or the whole plan on a page.

const CAPEX_STATUS_COL = { draft: '#8a8a9a', submitted: '#7382e6', approved: '#238446', ordered: '#0e7490', installed: '#430099', closed: '#555555', rejected: '#c93636', on_hold: '#b86e00' };
const CAPEX_OPEN = ['draft', 'submitted', 'approved', 'ordered', 'on_hold'];
const capexQuarter = (d) => (d ? `${String(d).slice(0, 4)} Q${Math.floor((Number(String(d).slice(5, 7)) - 1) / 3) + 1}` : '');
const capexPill = (st, label) => `<span class="cx-pill" style="--sc:${CAPEX_STATUS_COL[st] || '#888'}">${esc(label || st)}</span>`;
// ✅ who it's with (submitted, with accounts on): the approver whose turn it is, and how far up the chain it has got
const cxWith = (x) => { const a = x.approval; if (!a?.on || x.status !== 'submitted' || !a.current) return '';
  return `<div class="small ${a.my_turn ? 'cx-turn' : 'muted'}">${a.my_turn ? 'Your approval' : `with ${esc(a.current.approver || 'an admin')}`} · ${a.current.step} of ${a.steps.length}</div>`; };

async function renderCapex(openId) {
  const d = await api.get('/capex');
  const S = d.statuses; const cur = state.settings.currency;
  const mineN = d.items.filter((x) => x.approval?.my_turn).length;
  if (store.get('cxStatus', 'open') === 'mine' && !mineN) store.set('cxStatus', 'open');
  const f = { status: store.get('cxStatus', 'open'), cat: store.get('cxCat', ''), who: store.get('cxWho', ''), year: store.get('cxYear', ''), q: store.get('cxQ', '') };
  const years = [...new Set(d.items.map((x) => String(x.planned_date || '').slice(0, 4)).filter(Boolean))].sort();
  const owners = [...new Set(d.items.map((x) => x.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const list = d.items.filter((x) => (f.status === 'all' || (f.status === 'mine' ? x.approval?.my_turn : f.status === 'open' ? CAPEX_OPEN.includes(x.status) : x.status === f.status))
    && (!f.cat || x.category === f.cat) && (!f.who || sameName(x.owner, f.who)) && (!f.year || String(x.planned_date).startsWith(f.year))
    && (!f.q || `${x.ref} ${x.title} ${x.supplier || ''} ${x.department || ''}`.toLowerCase().includes(f.q.toLowerCase())));
  const amt = (xs) => xs.reduce((a, x) => a + (x.amount || 0), 0);
  const mineCur = d.items.filter((x) => (x.currency || cur) === cur); const others = d.items.length - mineCur.length;
  const tile = (label, xs, col, sub) => `<div class="kdb-tile cx-tile" style="border-top-color:${col}"><div class="kdb-tile-l">${label}</div><div class="kdb-tile-v">${money(amt(xs))}</div><div class="kdb-tile-s">${xs.length} investment${xs.length === 1 ? '' : 's'}${sub ? ` · ${sub}` : ''}</div></div>`;
  const yr = String(new Date().getFullYear());
  // the pipeline: one bar, a segment per status, sized by cost
  const open = mineCur.filter((x) => CAPEX_OPEN.includes(x.status)); const openTot = amt(open) || 1;
  const pipe = CAPEX_OPEN.map((st) => [st, amt(open.filter((x) => x.status === st))]).filter(([, v]) => v > 0);
  const row = (x) => `<tr class="clickable ${x.approval?.my_turn ? 'cx-myturn' : ''}" data-cx="${x.id}">
      <td class="nowrap small muted">${esc(x.ref || '')}</td>
      <td><b>${esc(x.title)}</b>${x.missing?.length ? ` <span class="cx-incomplete" title="Still to answer before it's submitted: ${esc(x.missing.join(', '))}">Incomplete · ${x.missing.length} to answer</span>` : ''}${x.next_action && CAPEX_OPEN.includes(x.status) ? `<div class="next-action small">▶ ${esc(x.next_action)}</div>` : ''}</td>
      <td class="small">${x.category ? esc(x.category) : '<span class="muted">—</span>'}</td><td>${x.owner ? personChip(x.owner) : '<span class="muted">—</span>'}</td>
      <td class="nowrap small" title="${esc(fmtDate(x.planned_date))}">${esc(capexQuarter(x.planned_date))}</td>
      <td class="num nowrap"><b>${money(x.amount, x.currency || cur)}</b>${x.actual_cost !== null && x.actual_cost !== undefined ? `<div class="small ${x.amount != null && x.actual_cost > x.amount ? 'pl-late' : 'muted'}">actual ${money(x.actual_cost, x.currency || cur)}</div>` : ''}</td>
      <td>${capexPill(x.status, S[x.status])}${cxWith(x)}</td><td>${prioPill(x.priority)}</td>
      <td><a class="icon" href="api/capex/${x.id}/onepager.pdf" title="One-pager (PDF)" download>📄</a></td></tr>`;
  const qs = new URLSearchParams({ ...(f.status !== 'all' ? { status: f.status } : {}), ...(list.length !== d.items.length ? { ids: list.map((x) => x.id).join(',') } : {}) }).toString();
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">CAPEX</h1>
      <div class="seg">${[...(mineN ? [['mine', `Waiting for me (${mineN})`]] : []), ['open', 'Open'], ['all', 'All'], ...Object.entries(S).filter(([k]) => !CAPEX_OPEN.includes(k))].map(([k, l]) => `<button type="button" data-cx-status="${k}" class="${f.status === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="spacer"></div>
      <button class="primary" id="cx-new">＋ New investment</button>
      ${ddMenu('⋯', `<a href="api/capex/export.xlsx?${qs}" download>⬇ Excel — the register to edit and examine</a><a href="api/capex/overview.pdf?${qs}" download>📄 The plan on a page (PDF)</a><hr><button type="button" id="cx-irtpl">📑 IR templates…</button>`, { title: 'Excel export, PDF one-pager, IR templates' })}
    </div>
    ${typeof ACCT !== 'undefined' && ACCT.enabled ? `<div class="small muted" style="margin:-4px 0 8px">🔒 ${d.chain_on ? 'You see the investments you raised, requested or sponsor, and those you approve: a submitted investment goes to the requester\'s manager, then theirs, up to the top of the management tree.' : 'You see the investments you raised, requested or sponsor.'} Each is seen by whoever raised it, its requester and sponsor, and every manager (anyone with someone below them in the 🌳 management tree).</div>` : ''}
    <div class="kdb-tiles pl-tiles">
      ${tile('Pending decision', mineCur.filter((x) => ['draft', 'submitted', 'on_hold'].includes(x.status)), '#7382e6', 'draft, submitted or on hold')}
      ${tile('Approved, not ordered', mineCur.filter((x) => x.status === 'approved'), '#238446')}
      ${tile('Committed', mineCur.filter((x) => x.status === 'ordered'), '#0e7490', 'ordered')}
      ${tile(`Delivered ${yr}`, mineCur.filter((x) => ['installed', 'closed'].includes(x.status) && String(x.approved_on || x.planned_date || '').startsWith(yr)), '#430099')}
    </div>
    ${others ? `<div class="kc-note notice notice-info">${others} investment${others === 1 ? ' is' : 's are'} in another currency than ${esc(cur)} — not in the totals above (the Excel summary has a section per currency).</div>` : ''}
    ${pipe.length ? `<div class="card cx-pipe-card"><div class="cx-pipe">${pipe.map(([st, v]) => `<div class="cx-seg" style="flex:${v / openTot};--sc:${CAPEX_STATUS_COL[st]}" title="${esc(S[st])}: ${esc(money(v))}"><span>${esc(S[st])}</span><b>${esc(money(v))}</b></div>`).join('')}</div>
      <div class="small muted" style="margin-top:4px">The open pipeline, ${esc(money(amt(open)))} — by where each investment stands</div></div>` : ''}
    <div class="card">
      <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <input type="search" id="cx-q" placeholder="Find…" value="${esc(f.q)}" style="max-width:200px">
        <select id="cx-cat" style="width:auto"><option value="">All categories</option>${[...new Set([...d.categories, ...d.categories_used])].map((c) => `<option ${c === f.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <label class="person-pick" style="margin:0">${f.who ? personDot(f.who) : '👤'}<select id="cx-who"><option value="">Everyone</option>${owners.map((n) => `<option ${sameName(n, f.who) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <select id="cx-year" style="width:auto"><option value="">Any year</option>${years.map((y) => `<option ${y === f.year ? 'selected' : ''}>${y}</option>`).join('')}</select>
        <div class="spacer"></div><span class="small muted">${list.length} shown · ${esc(money(amt(list.filter((x) => (x.currency || cur) === cur))))}</span></div>
      ${list.length ? `<div class="kdb-scroll"><table class="log cx-table"><thead><tr><th>Ref</th><th>Investment <span class="small muted">· next action</span></th><th>Category</th><th>Requested by</th><th>Planned</th><th class="num">Cost</th><th>Status</th><th>Priority</th><th></th></tr></thead>
        <tbody>${list.map(row).join('')}</tbody></table></div>` : `<div class="empty">${d.items.length ? 'Nothing matches.' : 'No investments yet — ＋ New investment to log the first one.'}</div>`}
    </div>`;
  const set = (k, v) => { store.set(k, v); renderCapex(); };
  $$('[data-cx-status]').forEach((b) => { b.onclick = () => set('cxStatus', b.dataset.cxStatus); });
  $('#cx-cat').onchange = (e) => set('cxCat', e.target.value); $('#cx-who').onchange = (e) => set('cxWho', e.target.value); $('#cx-year').onchange = (e) => set('cxYear', e.target.value);
  let qt = null; $('#cx-q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { store.set('cxQ', e.target.value); renderCapex().then(() => { const i = $('#cx-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
  $('#cx-new').onclick = () => capexForm(null, d);
  $('#cx-irtpl').onclick = () => cxIrTemplates();
  $$('tr[data-cx]').forEach((tr) => { tr.onclick = (e) => { if (e.target.closest('a')) return; capexForm(d.items.find((x) => String(x.id) === tr.dataset.cx), d); }; });
  if (openId) { const x = d.items.find((y) => String(y.id) === String(openId)); if (x) capexForm(x, d); }
}

// the window: one guided form (capexir.js) — the essentials first (enough to save a draft), then the case and the IR
// pack, then approval and purchase; each fact asked once
function capexForm(x, d) {
  const isNew = !x;
  openModal(`
    <div class="modal-head"><h2 style="margin:0">${isNew ? 'New investment' : `${esc(x.ref)} — ${esc(x.title)}`}</h2>${isNew ? '' : `<a class="button small" href="api/capex/${x.id}/onepager.pdf" download>📄 One-pager</a>
      ${ddMenu('⬇ IR pack', `<a href="api/capex/${x.id}/ir/deck.pptx" data-cx-dl>IR deck (PowerPoint)</a><a href="api/capex/${x.id}/ir/model.xlsx" data-cx-dl>Financial model (Excel)</a>`, { title: 'The corporate IR deck and financial model, filled in from this investment (saved first)' })}`}<button class="icon" data-action="close-modal">✕</button></div>
    <form id="cx-form" novalidate>
      ${!isNew && d.chain_on ? cxApprovalHtml(x) : ''}
      <div id="cx-ir"></div>
      <div class="cx-todo small" id="cx-todo" hidden></div>
      <div class="full row" style="margin-top:10px">${isNew ? '' : '<button type="button" class="danger" id="cx-del">Delete…</button>'}<div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        ${isNew && d.chain_on ? '<button type="submit" data-cx-addsubmit title="Add it and send it to your manager for approval straight away">Add and submit for approval</button>' : ''}
        <button class="primary" type="submit">${isNew ? (d.chain_on ? 'Add as a draft' : 'Add investment') : 'Save'}</button></div>
    </form>`, { wide: true, cls: 'cx-big' });
  const irCtl = cxIrPanes($('#cx-ir'), isNew ? null : x, { ...d, priorities: PRIORITY });
  const byChain = d.chain_on && !d.is_admin;
  const bodyOf = () => { const b = irCtl.value(); if (byChain && x?.status === 'submitted') delete b.status; return b; };
  // 📝 a draft is saved with its title only, and filled in bit by bit; submitting it (or moving it past draft, or the IR
  // pack) needs every required answer: says what's missing, and goes to the step that asks it
  const ready = (what = 'submitted') => { const m = irCtl.missing(); if (!m.length) return true; toast(`Before it's ${what}, answer: ${m.map((y) => y.label).join(', ')}`, 'error'); irCtl.go(m[0].step); return false; };
  const titled = () => { if (String(irCtl.value().title || '').trim()) return true; toast('Give it a title first: that\'s all a draft needs', 'error'); irCtl.go('basics'); irCtl.focus(); return false; };
  const todo = () => { const box = $('#cx-todo'); if (!box) return; const m = irCtl.missing().filter((y) => y.k !== 'title'); box.hidden = !m.length;
    box.innerHTML = m.length ? `Saved as a draft for now: <b>${m.length}</b> still to answer before it's submitted (${m.map((y) => `<button type="button" class="link" data-cx-todo="${esc(y.step)}">${esc(y.label)}</button>`).join(', ')}).` : ''; };
  $('#cx-form').addEventListener('input', () => setTimeout(todo, 0)); $('#cx-form').addEventListener('change', () => setTimeout(todo, 0));
  $('#cx-form').addEventListener('click', (e) => { const t = e.target.closest('[data-cx-todo]'); if (t) { e.preventDefault(); irCtl.go(t.dataset.cxTodo); } });
  setTimeout(todo, 0);
  $('#cx-form').onsubmit = async (e) => {
    e.preventDefault();
    // (any status past draft, as the server says: every required answer; a draft: its title)
    const addSubmit = isNew && e.submitter?.hasAttribute('data-cx-addsubmit'); const st = bodyOf().status || 'draft';
    if (addSubmit ? !ready() : st !== 'draft' ? !ready((d.statuses?.[st] || st).toLowerCase()) : !titled()) return;
    if (isNew && e.submitter?.hasAttribute('data-cx-addsubmit')) { try { const r = await api.post('/capex', { ...bodyOf(), status: 'submitted' }); closeModal(); toast(r.status === 'approved' ? 'Added and approved: you\'re at the top of the management tree' : `Added and sent to ${r.approval?.current?.approver || 'an admin'} for approval`); renderCapex(); } catch (err) { toast(err.message, 'error'); } return; }
    try { if (isNew) await api.post('/capex', bodyOf()); else await api.patch(`/capex/${x.id}`, bodyOf()); closeModal(); toast(isNew ? 'Investment added' : 'Saved'); renderCapex(); } catch (err) { toast(err.message, 'error'); }
  };
  // ⬇ IR pack: saved first, so the files are as the window shows
  $$('[data-cx-dl]').forEach((a) => { a.onclick = async (e) => {
    e.preventDefault();
    if (!ready('made into an IR pack')) return;
    try { await api.patch(`/capex/${x.id}`, bodyOf()); modalFormDirty = false; } catch (err) { toast(err.message, 'error'); return; }
    toast('Filling in the template…');
    try {
      const r = await fetch(a.href, { headers: { 'X-Requested-With': 'TaskManager' } });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `Couldn't make it (${r.status})`); }
      const name = decodeURIComponent((r.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)/)?.[1] || 'IR pack');
      const url = URL.createObjectURL(await r.blob()); const link = document.createElement('a'); link.href = url; link.download = name; document.body.append(link); link.click(); setTimeout(() => { link.parentNode?.removeChild(link); URL.revokeObjectURL(url); }, 30000);
    } catch (err) { toast(err.message, 'error'); }
  }; });
  const del = $('#cx-del'); if (del) del.onclick = async () => { if (!confirm(`Delete ${x.ref} “${x.title}”? (The activity log keeps a record.)`)) return; try { await api.del(`/capex/${x.id}`); closeModal(); renderCapex(); } catch (err) { toast(err.message, 'error'); } };
  // ✅ the approval panel: submit (saved first), withdraw, or the approver's decision
  $$('[data-cx-ap]').forEach((b) => { b.onclick = async () => {
    const act = b.dataset.cxAp; const comment = $('#cx-ap-comment')?.value.trim() || '';
    if ((act === 'return' || act === 'reject') && !comment) { toast(act === 'return' ? 'Say what needs changing' : 'Say why it\'s rejected', 'error'); $('#cx-ap-comment')?.focus(); return; }
    if (act === 'reject' && !confirm(`Reject ${x.ref} “${x.title}”? It stops here; ${x.owner} is told why.`)) return;
    try {
      if (act === 'submit') { if (!ready()) return; await api.patch(`/capex/${x.id}`, bodyOf()); }
      const r = act === 'submit' ? await api.post(`/capex/${x.id}/submit`, {}) : act === 'withdraw' ? await api.post(`/capex/${x.id}/withdraw`, {}) : await api.post(`/capex/${x.id}/decide`, { decision: act, comment });
      closeModal();
      toast(act === 'submit' ? (r.status === 'approved' ? 'Approved: you\'re at the top of the management tree' : `Sent to ${r.approval.current?.approver || 'an admin'} for approval`) : act === 'withdraw' ? 'Withdrawn: back to draft' : act === 'approve' ? (r.status === 'approved' ? 'Approved — the last approval' : `Approved — on to ${r.approval.current?.approver || 'an admin'}`) : act === 'return' ? 'Sent back to the requester' : 'Rejected');
      renderCapex(); if (typeof mailPoll === 'function') mailPoll();
    } catch (err) { toast(err.message, 'error'); }
  }; });
  if (isNew) irCtl.focus();
}

// ✅ an investment's approval: the chain (this round), each decision and comment, earlier rounds, and what you can do
function cxApprovalHtml(x) {
  const a = x.approval || {}; const when = (iso) => (iso ? fmtDateTime(iso) : '');
  const ICON = { approved: ['✓', 'Approved'], pending: ['⏳', 'Deciding now'], waiting: ['·', 'Next'], rejected: ['✕', 'Rejected'], returned: ['↩', 'Sent back'], withdrawn: ['–', 'Withdrawn'] };
  const stepRow = (s) => `<li class="cx-step cx-step-${s.decision}"><span class="cx-step-ic" title="${ICON[s.decision][1]}">${ICON[s.decision][0]}</span>
    <span><b>${esc(s.approver || 'An admin')}</b> <span class="small muted">${ICON[s.decision][1]}${s.decided_at ? ` · ${esc(when(s.decided_at))}` : ''}${s.decided_by && s.approver && !sameName(s.decided_by, s.approver) ? ` · by ${esc(s.decided_by)} for them` : ''}</span>
    ${s.comment ? `<div class="small cx-step-c">“${esc(s.comment)}”</div>` : ''}</span></li>`;
  const chainLine = (names) => names.map((n) => `<b>${esc(n || 'an admin')}</b>`).join(' → ');
  const rounds = [...new Set((a.earlier || []).map((s) => s.round))];
  let act = '';
  if (['draft', 'rejected', 'on_hold'].includes(x.status) && !a.chain) act = `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="primary" data-cx-ap="submit">Submit for approval</button><span class="small muted">Who approves it follows from <b>Requested by</b>, once it's filled in.</span></div>`;
  else if (['draft', 'rejected', 'on_hold'].includes(x.status) && a.chain) act = `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><button type="button" class="primary" data-cx-ap="submit">Submit for approval</button><span class="small muted">${a.top ? (sameName(a.chain[0], (typeof ACCT !== 'undefined' && ACCT.account?.person) || '') ? 'You\'re at the top of the management tree: it\'s approved as you submit it.' : `${chainLine(a.chain)} is at the top of the management tree: it goes to them to approve.`) : `It goes to ${chainLine(a.chain)}, each in turn${a.chain.length === 1 && !a.chain[0] ? ' (the requester isn\'t in the management tree)' : ''}.`}</span></div>`;
  else if (x.status === 'submitted' && a.my_turn) act = `<div class="cx-decide"><textarea id="cx-ap-comment" rows="2" placeholder="A comment (needed to send it back or reject it)"></textarea>
    <div class="row" style="gap:8px"><button type="button" class="primary" data-cx-ap="approve">✓ Approve${a.current.step < a.steps.length ? ` — on to ${esc(a.steps[a.current.step].approver || 'an admin')}` : ''}</button><button type="button" data-cx-ap="return">↩ Send back</button><button type="button" class="danger" data-cx-ap="reject">✕ Reject</button></div></div>`;
  else if (x.status === 'submitted') act = `<div class="row" style="gap:8px;align-items:center"><span class="small muted">Waiting for ${esc(a.current?.approver || 'an admin')}.</span><span class="spacer"></span>${a.can_withdraw ? '<button type="button" class="small" data-cx-ap="withdraw" title="Take it back to draft before it\'s decided (the requester or an admin)">Withdraw</button>' : ''}</div>`;
  return `<div class="cx-approval ${a.my_turn ? 'mine' : ''}"><div class="cx-sec" style="margin-top:0">Approval ${a.round > 1 ? `<span class="small muted">— round ${a.round}</span>` : ''}</div>
    ${a.steps?.length ? `<ol class="cx-steps">${a.steps.map(stepRow).join('')}</ol>` : x.status === 'approved' || ['ordered', 'installed', 'closed'].includes(x.status) ? `<p class="small muted">${x.approved_by ? `Approved by ${esc(x.approved_by)}${x.approved_on ? ` on ${esc(fmtDate(x.approved_on))}` : ''}.` : 'Approved before approvals went through the management tree.'}</p>` : ''}
    ${act}
    ${rounds.length ? `<details class="small"><summary>Earlier round${rounds.length > 1 ? 's' : ''}</summary>${rounds.map((r) => `<ol class="cx-steps">${a.earlier.filter((s) => s.round === r).map(stepRow).join('')}</ol>`).join('')}</details>` : ''}</div>`;
}
