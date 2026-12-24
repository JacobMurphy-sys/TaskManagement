'use strict';
// 👷 Production › Personnel: the production manager's teams (shifts) as bins, everyone from the contacts in the chosen
// departments (Production and Maintenance to start with) dragged between them; a person's window keeps their
// speciality, permanent or agency, when they joined and left, long-term sick and notes. The counts on top are the
// headcount (src/personnel.js), for Reporting and Capacity to take later.

const PRS = { data: null, drag: null };
// 🔒 Personnel is for an account with both Prod Management and Management (the server checks the same)
const prsOk = () => typeof modOk !== 'function' || (modOk('planning') && modOk('projects'));
const prsToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const prsLeft = (p) => !!p.left_on && p.left_on <= prsToday();
const prsSoon = (p) => !!p.joined_on && p.joined_on > prsToday();

async function renderPersonnel() {
  store.set('planHalf', 'personnel');
  { const bar = $('#pf-bar'); if (bar) bar.hidden = true; } // (the work order finder: not for people)
  const d = await api.get('/prod/personnel'); PRS.data = d;
  const q = String(store.get('prsFind', '') || '').trim().toLowerCase();
  const leavers = store.get('prsLeavers', false);
  const hc = d.headcount; const n = (v) => `<b>${v}</b>`;
  const match = (p) => !q || `${p.person} ${p.speciality || ''} ${p.department || ''} ${p.dept_code || ''}`.toLowerCase().includes(q);
  const view = store.get('prsView', 'team') === 'recruit' ? 'recruit' : 'team'; const R = d.recruit || { open: 0, places: 0, candidates: 0 };
  const shown = d.people.filter((p) => (leavers || !prsLeft(p)) && match(p));
  const leftN = d.people.filter(prsLeft).length;
  const card = (p) => `<div class="prs-card ${prsLeft(p) ? 'is-left' : ''} ${p.sick ? 'is-sick' : ''}" draggable="true" data-prs-person="${esc(p.person)}" tabindex="0" title="Open ${esc(p.person)}'s details · drag to another team">
      <div class="prs-name">${personDot(p.person)}<span>${esc(p.person)}</span>${p.sick || (p.team_id && p.role) ? `<span class="prs-badges">${p.team_id && p.role ? `<span class="prs-role ${p.role}" title="${p.role === 'otl' ? 'OTL: the shift leader' : 'A-Operator'}">${p.role === 'otl' ? 'OTL' : 'A-Op'}</span>` : ''}${p.sick ? `<span class="prs-role sick" title="Long-term sick${p.sick_from ? ` since ${esc(fmtDate(p.sick_from))}` : ''}">LT sick</span>` : ''}</span>` : ''}</div>
      <div class="prs-tags">${p.speciality ? `<span class="prs-tag">${esc(p.speciality)}</span>` : ''}${p.employment === 'agency' ? '<span class="prs-tag agency">Agency</span>' : ''}${prsLeft(p) ? `<span class="prs-tag left">Left ${esc(fmtDate(p.left_on))}</span>` : ''}${prsSoon(p) ? `<span class="prs-tag soon">Starts ${esc(fmtDate(p.joined_on))}</span>` : ''}${!p.in_contacts ? '<span class="prs-tag muted" title="Added here, not in the contacts">Added here</span>' : ''}</div></div>`;
  const bin = (t) => {
    // the order in a bin: the OTL, the A-Operator, the rest as placed, and anyone long-term sick last (a sick leader too)
    const lead = (p) => (p.sick ? 3 : !t ? 2 : p.role === 'otl' ? 0 : p.role === 'aop' ? 1 : 2);
    const ppl = shown.filter((p) => (p.team_id ?? null) === (t ? t.id : null)).sort((a, b) => lead(a) - lead(b));
    const members = d.people.filter((p) => t && p.team_id === t.id && !prsLeft(p));
    const pick = (role, label) => { const on = members.find((p) => p.role === role);
      return `<label class="prs-lead"><span>${label}</span><select data-prs-lead="${role}" data-team="${t.id}" data-was="${esc(on?.person || '')}" aria-label="${label} of ${esc(t.name)}"><option value="">${members.length ? '— pick —' : '— none yet —'}</option>${members.map((p) => `<option value="${esc(p.person)}" ${on && on.person === p.person ? 'selected' : ''}>${esc(p.person)}</option>`).join('')}</select></label>`; };
    const onBooks = d.people.filter((p) => (p.team_id ?? null) === (t ? t.id : null) && !prsLeft(p) && !prsSoon(p));
    const sick = onBooks.filter((p) => p.sick).length;
    const counted = t ? t.counted !== false : d.none_counted !== false;
    const countBox = `<label class="prs-counted small" title="${counted ? 'Counted in the headcount above, and in what it feeds to Reporting and Capacity: untick to leave this team out' : 'Left out of the headcount and of what it feeds: tick to count it'}"><input type="checkbox" data-prs-counted="${t ? t.id : 'none'}" ${counted ? 'checked' : ''}> Counted</label>`;
    // Not in a team with no one in it: out of the way, back while someone's being dragged (to take them out of a team)
    return `<section class="prs-bin ${t ? '' : `prs-none${ppl.length ? '' : ' prs-none-empty'}`} ${counted ? '' : 'prs-uncounted'}" data-prs-bin="${t ? t.id : ''}">
      <header class="prs-bin-h">${t ? `<span class="prs-bin-name" data-prs-team="rename" data-id="${t.id}" title="Rename">${esc(t.name)}</span>` : '<span class="prs-bin-name">Not in a team</span>'}
        <span class="prs-bin-n" title="On the books${sick ? `, ${sick} long-term sick` : ''}">${onBooks.length}${sick ? ` <span class="prs-sickn">−${sick}</span>` : ''}</span>
        ${t ? `<span class="prs-bin-tools"><button type="button" class="icon" data-prs-team="left" data-id="${t.id}" title="Move it left">‹</button><button type="button" class="icon" data-prs-team="right" data-id="${t.id}" title="Move it right">›</button><button type="button" class="icon" data-prs-team="delete" data-id="${t.id}" title="Remove the team (its people go to Not in a team)">✕</button></span>` : ''}</header>
      ${t ? `<div class="prs-bin-sub"><button type="button" class="prs-shift link small" data-prs-team="shift" data-id="${t.id}" title="The shift: e.g. Early 06:00–14:00">${t.shift ? esc(t.shift) : '+ its shift'}</button>${countBox}</div>
        <div class="prs-leads">${pick('otl', 'OTL')}${pick('aop', 'A-Operator')}</div>` : `<div class="prs-bin-sub"><span class="prs-shift small muted">Drag people into a team</span>${countBox}</div>`}
      <div class="prs-drop">${ppl.map(card).join('') || '<div class="prs-empty small muted">Drop someone here</div>'}</div>
      <button type="button" class="link small prs-addhere" data-prs-addto="${t ? t.id : ''}">+ Add ${t ? 'to this team' : 'someone'}</button></section>`;
  };
  const tile = (label, v, sub = '') => `<div class="prs-tile"><span>${label}</span>${n(v)}${sub ? `<small>${sub}</small>` : ''}</div>`;
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Production</h1>${plHalvesHtml('personnel')}
      <div class="prs-tools"><input type="search" id="prs-find" placeholder="${view === 'recruit' ? 'Find a candidate…' : 'Find a person…'}" title="${view === 'recruit' ? 'Find by name, where they came from or the position' : 'Find by name, speciality, department or dept code'}" value="${esc(store.get('prsFind', '') || '')}" autocomplete="off" aria-label="Find">
      ${view === 'team' ? `<label class="small muted row nowrap" title="Show the people who have left (${leftN})"><input type="checkbox" data-prs-leavers ${leavers ? 'checked' : ''}> Leavers${leftN ? ` (${leftN})` : ''}</label>` : ''}
      <button type="button" data-prs-recruit title="A position to fill: which one, for which team, how many and why; its candidates are followed in Recruitment">+ Recruitment</button>
      <button type="button" class="primary" data-prs-addto="" title="Someone new on the floor: their name, their team and role (they go into the contacts, in Production)">+ Add a person</button>
      ${ddMenu('⋯', `<button type="button" data-prs-depts>Departments shown…</button><hr><button type="button" data-prs-feed>${d.feed || d.feed_cpm ? '✓ ' : ''}Feed Reporting and Capacity…</button>`, { title: 'The departments shown, and feeding Reporting and Capacity', cls: 'prs-more' })}</div></div>
    <div class="seg prs-views" role="tablist" aria-label="Personnel"><button type="button" role="tab" data-prs-view="team" class="${view === 'team' ? 'on' : ''}" aria-selected="${view === 'team'}">Teams</button><button type="button" role="tab" data-prs-view="recruit" class="${view === 'recruit' ? 'on' : ''}" aria-selected="${view === 'recruit'}">Recruitment${R.open ? ` <span class="prs-views-n">${R.open}</span>` : ''}</button></div>
    ${view === 'recruit' ? '<div id="rec-box"></div>' : `<div class="prs-tiles">${tile('On the books', hc.total)}${tile('Permanent', hc.perm)}${tile('Agency', hc.agency)}${tile('Long-term sick', hc.sick)}${tile('At work', hc.at_work, 'on the books, less long-term sick')}${R.open ? `<button type="button" class="prs-tile prs-tile-rec" data-prs-view="recruit" title="Recruitment: the positions open and their candidates"><span>Recruiting</span><b>${R.places}</b><small>place${R.places === 1 ? '' : 's'} in ${R.open} position${R.open === 1 ? '' : 's'} · ${R.candidates} candidate${R.candidates === 1 ? '' : 's'}</small></button>` : ''}
      <p class="small muted prs-src">From the contacts in ${d.departments.chosen.length ? d.departments.chosen.map(esc).join(' and ') : '<b>no department yet</b>'}${hc.no_employment ? ` · ${hc.no_employment} not marked permanent or agency (counted as permanent)` : ''}${hc.not_counted ? ` · <b>${hc.not_counted}</b> in ${[...d.teams.filter((t) => !t.counted).map((t) => esc(t.name)), ...(d.none_counted === false ? ['Not in a team'] : [])].join(', ')} not counted` : ''}${d.feed || d.feed_cpm ? ` · <button type="button" class="link" data-prs-feed>feeds ${[d.feed ? `Reporting's headcount from ${esc(fmtDate(d.feed.from))}` : '', d.feed_cpm ? `Capacity's people from ${esc(prsMonth(d.feed_cpm.from))}` : ''].filter(Boolean).join(' and ')}</button>` : ''}</p></div>
    <div class="prs-board">${bin(null)}${d.teams.map(bin).join('')}
      <section class="prs-bin prs-new"><input type="text" id="prs-newteam" placeholder="+ New team (name, Enter)" maxlength="60" autocomplete="off" aria-label="New team"></section></div>`}`;
  prsWire();
  if (view === 'recruit' && typeof recRender === 'function') await recRender($('#rec-box'));
}

function prsWire() {
  const m = main();
  m.onclick = async (e) => {
    const hf = e.target.closest('[data-pl-half]'); if (hf) { store.set('planHalf', hf.dataset.plHalf); renderPlanning(); return; }
    const vw = e.target.closest('[data-prs-view]'); if (vw) { store.set('prsView', vw.dataset.prsView); store.set('prsFind', ''); renderPersonnel(); return; }
    if (e.target.closest('[data-prs-recruit]')) { if (typeof recPosition === 'function') recPosition(null); return; }
    const ad = e.target.closest('[data-prs-addto]'); if (ad) { prsAdd(ad.dataset.prsAddto ? Number(ad.dataset.prsAddto) : null); return; }
    if (e.target.closest('[data-prs-feed]')) { e.target.closest('details')?.removeAttribute('open'); prsFeed(); return; }
    if (e.target.closest('[data-prs-depts]')) { e.target.closest('details')?.removeAttribute('open'); prsDepts(); return; }
    const tb = e.target.closest('[data-prs-team]');
    if (tb) {
      const id = Number(tb.dataset.id); const t = PRS.data.teams.find((x) => x.id === id); const act = tb.dataset.prsTeam;
      try {
        if (act === 'rename') { const name = prompt('The team\'s name', t.name); if (!name || !name.trim() || name.trim() === t.name) return; await api.patch(`/prod/personnel/teams/${id}`, { name: name.trim() }); }
        else if (act === 'shift') { const shift = prompt('Its shift (e.g. Early 06:00–14:00); empty for none', t.shift || ''); if (shift === null) return; await api.patch(`/prod/personnel/teams/${id}`, { shift }); }
        else if (act === 'left' || act === 'right') await api.patch(`/prod/personnel/teams/${id}`, { move: act === 'left' ? -1 : 1 });
        else if (act === 'delete') { if (!confirm(`Remove the team “${t.name}”? Its people go to Not in a team.`)) return; await api.del(`/prod/personnel/teams/${id}`); }
        await renderPersonnel();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const c = e.target.closest('[data-prs-person]'); if (c) prsOpen(c.dataset.prsPerson);
  };
  m.onkeydown = (e) => { const c = e.target.closest?.('[data-prs-person]'); if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); prsOpen(c.dataset.prsPerson); } };
  $('[data-prs-leavers]', m)?.addEventListener('change', (e) => { store.set('prsLeavers', e.target.checked); renderPersonnel(); });
  // ☑ a team counted in the figures (the headcount, and what it feeds to Reporting and Capacity), or left out
  $$('[data-prs-counted]', m).forEach((cb) => { cb.onchange = async () => {
    try { await api.patch(`/prod/personnel/teams/${cb.dataset.prsCounted}`, { counted: cb.checked }); await renderPersonnel(); } catch (err) { toast(err.message, 'error'); renderPersonnel(); }
  }; });
  // 👑 a team's OTL or A-Operator picked: theirs (whoever had it goes back to an operator); — pick —: no one
  $$('[data-prs-lead]', m).forEach((sel) => { sel.onchange = async () => {
    const role = sel.dataset.prsLead; const was = sel.dataset.was;
    try { if (sel.value) await api.put('/prod/personnel/person', { person: sel.value, team_id: Number(sel.dataset.team), role }); else if (was) await api.put('/prod/personnel/person', { person: was, role: null }); await renderPersonnel(); } catch (err) { toast(err.message, 'error'); renderPersonnel(); }
  }; });
  let ft = null; $('#prs-find', m)?.addEventListener('input', (e) => { clearTimeout(ft); ft = setTimeout(async () => { store.set('prsFind', e.target.value); await renderPersonnel(); const f = $('#prs-find'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } }, 250); });
  $('#prs-newteam', m)?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || !e.target.value.trim()) return;
    try { await api.post('/prod/personnel/teams', { name: e.target.value.trim() }); await renderPersonnel(); $('#prs-newteam')?.focus(); } catch (err) { toast(err.message, 'error'); }
  });
  // drag a person into another team (dropped on someone: before them)
  m.ondragstart = (e) => { const c = e.target.closest?.('[data-prs-person]'); if (!c) return; PRS.drag = c.dataset.prsPerson; c.classList.add('dragging'); setTimeout(() => $('.prs-none-empty', m)?.classList.add('prs-drop-show'), 0); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', PRS.drag); } catch { /* */ } };
  m.ondragend = () => { PRS.drag = null; $$('.prs-card.dragging, .prs-bin.over', m).forEach((x) => x.classList.remove('dragging', 'over')); $('.prs-none-empty', m)?.classList.remove('prs-drop-show'); };
  m.ondragover = (e) => { const b = e.target.closest?.('[data-prs-bin]'); if (!b || !PRS.drag) return; e.preventDefault(); $$('.prs-bin.over', m).forEach((x) => x !== b && x.classList.remove('over')); b.classList.add('over'); };
  m.ondrop = async (e) => {
    const b = e.target.closest?.('[data-prs-bin]'); if (!b || !PRS.drag) return; e.preventDefault();
    const who = PRS.drag; PRS.drag = null; b.classList.remove('over');
    const before = e.target.closest('[data-prs-person]')?.dataset.prsPerson;
    const names = [...b.querySelectorAll('[data-prs-person]')].map((x) => x.dataset.prsPerson).filter((x) => x !== who);
    const at = before && before !== who ? names.indexOf(before) : -1;
    names.splice(at < 0 ? names.length : at, 0, who);
    try { await api.put('/prod/personnel/place', { team_id: b.dataset.prsBin ? Number(b.dataset.prsBin) : null, people: names }); await renderPersonnel(); } catch (err) { toast(err.message, 'error'); renderPersonnel(); }
  };
}

// one person's window: their team, speciality, permanent or agency, joined / left, long-term sick, notes
function prsOpen(name) {
  const d = PRS.data; const p = d.people.find((x) => x.person.toLowerCase() === String(name).toLowerCase()); if (!p) return;
  const active = !prsLeft(p) && p.active !== false;
  const today = prsToday();
  openModal(`<div class="modal-head"><h2 style="margin:0">${personDot(p.person)} ${esc(p.person)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted prs-from">${p.in_contacts ? `${esc(p.department || '')}${p.detail ? ` · ${esc(p.detail)}` : ''} · from the contacts` : 'Added here (not in the contacts)'}</p>
    <form id="prs-form" class="prs-form">
      <div class="prs-active prs-wide"><label class="row"><input type="checkbox" name="active" ${active ? 'checked' : ''}> <b>Active</b></label>
        <span class="small muted">${p.in_contacts ? 'As the tick in Settings › People &amp; departments. Unticked, they need the day they left, and drop off the board (Leavers shows them).' : 'Unticked, they need the day they left, and drop off the board (Leavers shows them).'}</span></div>
      <label class="f">Team<select name="team_id"><option value="">Not in a team</option>${d.teams.map((t) => `<option value="${t.id}" ${p.team_id === t.id ? 'selected' : ''}>${esc(t.name)}${t.shift ? ` · ${esc(t.shift)}` : ''}</option>`).join('')}</select></label>
      <label class="f">Leads the team as<select name="role"><option value="">No (an operator)</option><option value="otl" ${p.role === 'otl' ? 'selected' : ''}>OTL (shift leader)</option><option value="aop" ${p.role === 'aop' ? 'selected' : ''}>A-Operator</option></select></label>
      <label class="f">Role<input name="detail" list="prs-roles" maxlength="80" value="${esc(p.detail || '')}" autocomplete="off" placeholder="e.g. Operator, Technician" ${p.in_contacts ? '' : 'disabled title="Only for someone in the contacts"'}><datalist id="prs-roles">${(d.roles || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Speciality<input name="speciality" list="prs-specs" value="${esc(p.speciality || '')}" maxlength="60" placeholder="e.g. DOD, Laser, Matching, Dispatch" autocomplete="off"><datalist id="prs-specs">${d.specialities.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f" title="Their department's code, for reporting outside SITHUB (payroll, HR)">Dept code<input name="dept_code" list="prs-codes" maxlength="30" value="${esc(p.dept_code || '')}" autocomplete="off" placeholder="For external reporting"><datalist id="prs-codes">${(d.dept_codes || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Employed as<select name="employment"><option value="">Not set</option><option value="perm" ${p.employment === 'perm' ? 'selected' : ''}>Permanent</option><option value="agency" ${p.employment === 'agency' ? 'selected' : ''}>Agency / temporary</option></select></label>
      <label class="f">Joined the company<input type="date" name="joined_on" value="${esc(p.joined_on || '')}"></label>
      <label class="f prs-leftf">Left the company<input type="date" name="left_on" value="${esc(p.left_on || '')}"></label>
      <div class="prs-sickrow prs-wide"><label class="row"><input type="checkbox" name="sick" ${p.sick ? 'checked' : ''}> Long-term sick</label>
        <label class="f prs-sickfrom" ${p.sick ? '' : 'hidden'}>Since<input type="date" name="sick_from" value="${esc(p.sick_from || '')}"></label></div>
      <label class="f prs-wide">Notes<textarea name="notes" rows="6" maxlength="4000" placeholder="Training, restrictions, anything to remember">${esc(p.notes || '')}</textarea></label>
      <div class="row prs-wide prs-actions">${p.id && !p.in_contacts ? '<button type="button" class="danger" data-prs-remove>Remove from the list</button>' : ''}<span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">Save</button></div>
    </form>`, { wide: true });
  const f = $('#prs-form');
  const roleOk = () => { f.role.disabled = !f.team_id.value; if (!f.team_id.value) f.role.value = ''; };
  f.team_id.addEventListener('change', roleOk); roleOk();
  f.sick.addEventListener('change', () => { $('.prs-sickfrom', f).hidden = !f.sick.checked; });
  // unticked: the leaving date is needed (today to start with); ticked again: they haven't left
  const leftNeeded = () => { const off = !f.active.checked; f.left_on.required = off; $('.prs-leftf', f).classList.toggle('prs-need', off); };
  f.active.addEventListener('change', () => {
    if (!f.active.checked) { if (!f.left_on.value) f.left_on.value = today; f.left_on.focus(); } else if (f.left_on.value && f.left_on.value <= today) f.left_on.value = '';
    leftNeeded();
  });
  leftNeeded();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!f.active.checked && !f.left_on.value) { toast('Give the day they left', 'error'); f.left_on.focus(); return; }
    const body = { person: p.person, ...(p.in_contacts ? { detail: f.detail.value } : {}), active: f.active.checked, team_id: f.team_id.value ? Number(f.team_id.value) : null, role: f.team_id.value ? f.role.value || null : null, speciality: f.speciality.value, dept_code: f.dept_code.value, employment: f.employment.value || null,
      joined_on: f.joined_on.value || null, left_on: f.left_on.value || null, sick: f.sick.checked, sick_from: f.sick.checked ? f.sick_from.value || null : null, notes: f.notes.value };
    try { await api.put('/prod/personnel/person', body); closeModal(); toast('Saved'); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-prs-remove]', f)?.addEventListener('click', async () => {
    if (!confirm(`Take ${p.person} off the list? Their details here go too.`)) return;
    try { await api.del(`/prod/personnel/person?person=${encodeURIComponent(p.person)}`); closeModal(); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
}

// ➕ someone new: their name, the department (Production, fixed), their role and team, how they're employed; they go into
// the contacts (the People list, in Production) and onto the board
function prsAdd(teamId = null) {
  const d = PRS.data; const dept = d.departments.chosen.find((x) => /production/i.test(x)) || 'Production';
  openModal(`<div class="modal-head"><h2 style="margin:0">Add a person</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted">They go into the contacts (Settings › People &amp; departments) in ${esc(dept)}, and onto this board.</p>
    <form id="prs-add-form" class="prs-form">
      <label class="f prs-wide">Name<input name="name" required maxlength="80" autocomplete="off" placeholder="First name and LAST NAME"></label>
      <label class="f">Department<input value="${esc(dept)}" disabled title="People added here are in ${esc(dept)}"></label>
      <label class="f">Employed as<select name="employment"><option value="perm">Permanent</option><option value="agency">Agency / temporary</option><option value="">Not set</option></select></label>
      <label class="f">Team<select name="team_id"><option value="">Not in a team</option>${d.teams.map((t) => `<option value="${t.id}" ${teamId === t.id ? 'selected' : ''}>${esc(t.name)}${t.shift ? ` · ${esc(t.shift)}` : ''}</option>`).join('')}</select></label>
      <label class="f">Role<input name="job" list="prs-roles" maxlength="80" value="Operator" autocomplete="off" placeholder="e.g. Operator, OTL, A-Operator, Technician"><datalist id="prs-roles">${(d.roles || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <span class="small muted">Typed as it is; OTL or A-Operator with a team: they lead it that way.</span></label>
      <label class="f">Joined the company <span class="muted small">(optional)</span><input type="date" name="joined_on"></label>
      <label class="f" title="Their department's code, for reporting outside SITHUB (payroll, HR)">Dept code <span class="muted small">(optional)</span><input name="dept_code" list="prs-codes" maxlength="30" autocomplete="off"><datalist id="prs-codes">${(d.dept_codes || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="row prs-wide prs-actions"><span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">Add</button></div>
    </form>`, { wide: true });
  const f = $('#prs-add-form'); f.name.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { name: f.name.value, team_id: f.team_id.value ? Number(f.team_id.value) : null, job: f.job.value, employment: f.employment.value || null, joined_on: f.joined_on.value || null, dept_code: f.dept_code.value };
    try { const r = await api.post('/prod/personnel/people', body); closeModal(); toast(`${r.person} added`); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
}

// the departments whose people are shown (from the contacts)
function prsDepts() {
  const { all, chosen } = PRS.data.departments;
  const on = (x) => chosen.some((c) => c.toLowerCase() === x.toLowerCase());
  openModal(`<div class="modal-head"><h2 style="margin:0">Departments shown</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted">Everyone in the contacts with one of these departments is on the Personnel board. Departments are given to people in Settings › People &amp; departments.</p>
    <div class="prs-deptlist">${all.length ? all.map((x) => `<label class="row"><input type="checkbox" value="${esc(x)}" ${on(x) ? 'checked' : ''}> ${esc(x)}</label>`).join('') : '<p class="muted">No departments yet.</p>'}</div>
    <div class="row" style="margin-top:10px"><span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="button" class="primary" data-prs-depts-save>Save</button></div>`);
  $('[data-prs-depts-save]').onclick = async () => {
    const list = $$('#modal-body .prs-deptlist input:checked').map((x) => x.value);
    try { await api.put('/prod/personnel/departments', { departments: list }); closeModal(); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  };
}

// 📊 Reporting's weekly headcount and 📐 Capacity's people per month from here, each switched on from a week or month;
// what's typed in there keeps what's typed. Reporting: Contract = permanent, Temps = agency, on the week's last weekday,
// long-term sick included (still employed). Capacity: permanent, agency and long-term sick (taken off), for each month.
function prsFeed() {
  const f = PRS.data.feed; const fc = PRS.data.feed_cpm; const t = new Date(); t.setDate(t.getDate() - t.getDay()); // this week's Sunday (the site's weeks run Sunday to Saturday)
  const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const sunday = ymd(t); const thisMonth = ymd(new Date()).slice(0, 7);
  openModal(`<div class="modal-head"><h2 style="margin:0">Feed Reporting and Capacity</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="prs-feed-form" class="stack">
      <fieldset class="kw-set"><legend>Reporting's weekly headcount</legend>
        <p class="small">Each week's <b>Contract</b> (the permanent people) and <b>Temps</b> (the agency ones) in Reporting › Database, counted on the week's last weekday (today, for this week), long-term sick included: they're still employed. A week where Contract or Temps is typed in keeps what's typed.</p>
        <label class="row"><input type="checkbox" name="on" ${f ? 'checked' : ''}> Feed Reporting's headcount</label>
        <label class="f prs-feed-from" ${f ? '' : 'hidden'}>From the week of<input type="date" name="from" value="${esc(f?.from || sunday)}"></label></fieldset>
      <fieldset class="kw-set"><legend>Capacity's people per month</legend>
        <p class="small">Capacity › Headcount's <b>Permanent</b>, <b>Agency / temporary</b> and <b>Long-term sick</b> for each month: the people on the books at the end of a month gone, today for this month, and on the first of a month to come (joiners and leavers by their dates). A month typed in there keeps what's typed.</p>
        <label class="row"><input type="checkbox" name="con" ${fc ? 'checked' : ''}> Feed Capacity's people per month</label>
        <label class="f prs-feed-cfrom" ${fc ? '' : 'hidden'}>From the month of<input type="month" name="cfrom" value="${esc(fc?.from || thisMonth)}"></label></fieldset>
      <p class="small muted">Earlier weeks and months keep what was typed in. Joining and leaving dates count, so an earlier start is only as good as those dates.</p>
      <div class="row"><span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">Save</button></div></form>`);
  const form = $('#prs-feed-form');
  form.on.addEventListener('change', () => { $('.prs-feed-from', form).hidden = !form.on.checked; });
  form.con.addEventListener('change', () => { $('.prs-feed-cfrom', form).hidden = !form.con.checked; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api.put('/prod/personnel/feed', { from: form.on.checked ? form.from.value : null, capacity: form.con.checked ? form.cfrom.value : null });
      const fed = [r.feed ? 'Reporting' : '', r.feed_cpm ? 'Capacity' : ''].filter(Boolean).join(' and ');
      closeModal(); toast(fed ? `Feeding ${fed} from here` : 'Not feeding Reporting or Capacity'); renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
}

// '2026-03' as 'Mar 2026'
const prsMonth = (m) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
