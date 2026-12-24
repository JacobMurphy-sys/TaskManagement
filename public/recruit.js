'use strict';
// 👷 Production › Personnel › Recruitment: the positions open (opened with + Recruitment), and the candidates for them
// on a board by stage (applied, screening, interview, offer, hired), each with their own window: contact, where they
// came from, when they're free, a rating, notes and their interviews. Hire puts them on the Teams board (src/recruit.js).

const REC = { data: null, drag: null };
const recStageLabel = (s) => REC.data?.stage_label?.[s] || s;
const recPipe = ['applied', 'screening', 'interview', 'offer', 'hired'];
const recWhen = (s) => { if (!s) return ''; const d = new Date(s.length > 10 ? s : `${s}T00:00:00`); return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + (s.length > 10 ? ` ${s.slice(11, 16)}` : ''); };
const recDays = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const recStars = (n) => (n ? `<span class="rec-stars" title="Rated ${n} of 5">${'★'.repeat(n)}<span>${'★'.repeat(5 - n)}</span></span>` : '');

// the hub: drawn into Personnel's page under its head (personnel.js calls it when Recruitment is chosen)
async function recRender(box) {
  let d; try { d = await api.get('/prod/personnel/recruit'); } catch (err) { box.innerHTML = `<div class="card">${esc(err.message)}</div>`; return; }
  REC.data = d;
  const pick = Number(store.get('recPos', 0)) || 0; const showClosed = store.get('recClosed', false); const showOut = store.get('recOut', false);
  const q = String(store.get('prsFind', '') || '').trim().toLowerCase();
  const open = d.vacancies.filter((v) => ['open', 'on_hold'].includes(v.status)); const closed = d.vacancies.filter((v) => !['open', 'on_hold'].includes(v.status));
  const vac = (id) => d.vacancies.find((v) => v.id === id);
  const cands = d.candidates.filter((c) => (!pick || c.vacancy_id === pick) && (!q || `${c.name} ${c.source || ''} ${vac(c.vacancy_id)?.title || ''}`.toLowerCase().includes(q)));
  const today = new Date().toISOString().slice(0, 10); const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const soon = d.candidates.flatMap((c) => c.interviews.filter((i) => i.held_at && i.held_at.slice(0, 10) >= today && i.held_at.slice(0, 10) <= in7).map((i) => ({ ...i, c })));
  const tile = (label, v, sub = '') => `<div class="prs-tile"><span>${label}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const posCard = (v) => {
    const late = v.status === 'open' && v.wanted_by && v.wanted_by < today;
    const st = v.by_stage;
    return `<article class="rec-pos ${pick === v.id ? 'on' : ''} rec-${v.status}" data-rec-pos="${v.id}" tabindex="0" title="${pick === v.id ? 'Show every position\'s candidates' : 'Show only this position\'s candidates'}">
      <div class="rec-pos-h"><b>${esc(v.title)}</b>${v.openings > 1 ? `<span class="rec-n">× ${v.openings}</span>` : ''}<span class="spacer"></span>
        ${v.status !== 'open' ? `<span class="pill rec-st-${v.status}">${esc(d.status[v.status])}</span>` : ''}<button type="button" class="icon" data-rec-pos-edit="${v.id}" title="The position's details">✎</button></div>
      <div class="small muted rec-pos-meta">${[v.team ? esc(v.team.name) : 'No team yet', v.reason ? esc(d.reasons[v.reason]) + (v.reason === 'replace' && v.replacing ? `: ${esc(v.replacing)}` : '') : '', v.employment === 'agency' ? 'Agency' : v.employment === 'perm' ? 'Permanent' : '', v.dept_code ? `Dept ${esc(v.dept_code)}` : ''].filter(Boolean).join(' · ')}</div>
      <div class="rec-pos-f"><span class="${late ? 'rec-late' : ''}">${v.wanted_by ? `${late ? 'Was wanted' : 'Wanted'} by ${esc(fmtDate(v.wanted_by))}` : 'No date'}</span>
        <span class="rec-fill" title="Hired of the places">${v.hired}/${v.openings} hired</span></div>
      <div class="rec-mini">${recPipe.slice(0, 4).map((s) => `<span title="${esc(recStageLabel(s))}">${st[s] ? `<b>${st[s]}</b>` : '0'} ${esc(recStageLabel(s).toLowerCase())}</span>`).join('')}</div>
      ${['open', 'on_hold'].includes(v.status) ? `<button type="button" class="link small" data-rec-add-cand="${v.id}">+ Add a candidate</button>` : ''}</article>`;
  };
  const card = (c) => {
    const v = vac(c.vacancy_id);
    return `<div class="rec-card" draggable="${c.stage !== 'hired'}" data-rec-cand="${c.id}" tabindex="0" title="Open ${esc(c.name)}${c.stage !== 'hired' ? ' · drag to another stage' : ''}">
      <div class="rec-card-h">${personDot(c.name)}<b>${esc(c.name)}</b></div>
      <div class="small muted">${[!pick && v ? esc(v.title) : '', c.source ? esc(c.source) : ''].filter(Boolean).join(' · ') || '&nbsp;'}</div>
      <div class="rec-card-f">${c.next_interview ? `<span class="rec-chip iv" title="${esc(c.next_interview.kind || 'Interview')}">${esc(recWhen(c.next_interview.held_at))}</span>` : ''}
        ${c.stage === 'hired' ? `<span class="rec-chip ok">On the board${c.person && c.person !== c.name ? ` as ${esc(c.person)}` : ''}</span>` : `<span class="small muted" title="How long at this stage">${recDays(c.stage_at) ? `${recDays(c.stage_at)} day${recDays(c.stage_at) === 1 ? '' : 's'} here` : 'today'}</span>`}${recStars(c.rating)}
        ${c.available_from && c.stage !== 'hired' ? `<span class="small muted">free ${esc(fmtDate(c.available_from))}</span>` : ''}</div></div>`;
  };
  const out = cands.filter((c) => ['rejected', 'withdrawn'].includes(c.stage));
  box.innerHTML = `
    <div class="prs-tiles rec-tiles">${tile('Open positions', open.filter((v) => v.status === 'open').length)}${tile('Places to fill', open.filter((v) => v.status === 'open').reduce((a, v) => a + Math.max(0, v.openings - v.hired), 0))}
      ${tile('Candidates', d.candidates.filter((c) => !['hired', 'rejected', 'withdrawn'].includes(c.stage)).length, 'still in play')}${tile('Interviews', soon.length, 'in the next 7 days')}
      ${soon.length ? `<div class="rec-soon small">${soon.sort((a, b) => a.held_at.localeCompare(b.held_at)).slice(0, 4).map((i) => `<button type="button" class="link" data-rec-cand-open="${i.c.id}">${esc(recWhen(i.held_at))} · ${esc(i.c.name)}${i.kind ? ` (${esc(i.kind)})` : ''}</button>`).join('')}</div>` : ''}</div>
    <div class="rec-hub">
      <aside class="rec-side"><div class="rec-side-h"><b>Positions</b><span class="spacer"></span><button type="button" class="small" data-rec-new-pos>+ Position</button></div>
        ${open.length ? open.map(posCard).join('') : '<div class="empty small">No position open. <b>+ Recruitment</b> opens one.</div>'}
        ${closed.length ? `<button type="button" class="link small" data-rec-closed>${showClosed ? 'Hide' : 'Show'} filled and cancelled (${closed.length})</button>${showClosed ? closed.map(posCard).join('') : ''}` : ''}</aside>
      <section class="rec-main"><div class="rec-main-h">${pick && vac(pick) ? `<b>${esc(vac(pick).title)}</b>${vac(pick).team ? ` <span class="muted">· ${esc(vac(pick).team.name)}</span>` : ''} <button type="button" class="link small" data-rec-all>Every position</button>` : '<b>Every position</b>'}
          <span class="spacer"></span><button type="button" class="small primary" data-rec-add-cand="${pick || ''}">+ Candidate</button></div>
        <div class="rec-board">${recPipe.map((s) => { const cs = cands.filter((c) => c.stage === s);
          return `<div class="rec-col" data-rec-stage="${s}"><h3><span>${esc(recStageLabel(s))}</span><span class="muted">${cs.length}</span></h3>${cs.map(card).join('') || `<div class="prs-empty small muted">${s === 'hired' ? 'Hire from a candidate\'s window' : 'None'}</div>`}</div>`; }).join('')}</div>
        ${out.length ? `<button type="button" class="link small" data-rec-out>${showOut ? 'Hide' : 'Show'} rejected and withdrawn (${out.length})</button>${showOut ? `<div class="rec-out">${out.map((c) => `<button type="button" class="rec-outrow" data-rec-cand-open="${c.id}"><b>${esc(c.name)}</b> <span class="muted small">${esc(recStageLabel(c.stage))}${c.closed_reason ? `: ${esc(c.closed_reason)}` : ''} · ${esc(vac(c.vacancy_id)?.title || 'no position')}</span></button>`).join('')}</div>` : ''}` : ''}</section></div>`;
  recWire(box);
}

function recWire(box) {
  const again = () => (typeof renderPersonnel === 'function' ? renderPersonnel() : null);
  box.onclick = (e) => {
    const ed = e.target.closest('[data-rec-pos-edit]'); if (ed) { e.stopPropagation(); recPosition(Number(ed.dataset.recPosEdit)); return; }
    const ac = e.target.closest('[data-rec-add-cand]'); if (ac) { e.stopPropagation(); recCandidate(null, ac.dataset.recAddCand ? Number(ac.dataset.recAddCand) : null); return; }
    if (e.target.closest('[data-rec-new-pos]')) { recPosition(null); return; }
    if (e.target.closest('[data-rec-all]')) { store.set('recPos', 0); again(); return; }
    if (e.target.closest('[data-rec-closed]')) { store.set('recClosed', !store.get('recClosed', false)); again(); return; }
    if (e.target.closest('[data-rec-out]')) { store.set('recOut', !store.get('recOut', false)); again(); return; }
    const co = e.target.closest('[data-rec-cand-open], [data-rec-cand]'); if (co) { recCandidate(Number(co.dataset.recCandOpen || co.dataset.recCand)); return; }
    const pos = e.target.closest('[data-rec-pos]'); if (pos) { const id = Number(pos.dataset.recPos); store.set('recPos', Number(store.get('recPos', 0)) === id ? 0 : id); again(); }
  };
  box.onkeydown = (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const t = e.target.closest?.('[data-rec-cand], [data-rec-pos]'); if (t && e.target === t) { e.preventDefault(); t.click(); } };
  // drag a candidate to another stage (to Hired: the hire window)
  box.ondragstart = (e) => { const c = e.target.closest?.('[data-rec-cand]'); if (!c) return; REC.drag = Number(c.dataset.recCand); c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(REC.drag)); } catch { /* */ } };
  box.ondragend = () => { REC.drag = null; $$('.rec-card.dragging, .rec-col.over', box).forEach((x) => x.classList.remove('dragging', 'over')); };
  box.ondragover = (e) => { const col = e.target.closest?.('[data-rec-stage]'); if (!col || !REC.drag) return; e.preventDefault(); $$('.rec-col.over', box).forEach((x) => x !== col && x.classList.remove('over')); col.classList.add('over'); };
  box.ondrop = async (e) => {
    const col = e.target.closest?.('[data-rec-stage]'); if (!col || !REC.drag) return; e.preventDefault();
    const id = REC.drag; REC.drag = null; col.classList.remove('over'); const stage = col.dataset.recStage;
    const c = REC.data.candidates.find((x) => x.id === id); if (!c || c.stage === stage) return;
    if (stage === 'hired') { recHire(c); return; }
    try { await api.patch(`/prod/personnel/recruit/candidates/${id}`, { stage }); again(); } catch (err) { toast(err.message, 'error'); }
  };
}

// 📌 a position: opened with + Recruitment (or + Position), or its details changed
async function recPosition(id = null) {
  if (!REC.data) { try { REC.data = await api.get('/prod/personnel/recruit'); } catch (err) { toast(err.message, 'error'); return; } }
  const P = PRS.data || {}; const v = id ? REC.data.vacancies.find((x) => x.id === id) : null; const d = REC.data;
  const people = (P.people || []).filter((x) => !x.left_on || x.left_on > new Date().toISOString().slice(0, 10)).map((x) => x.person);
  openModal(`<div class="modal-head"><h2 style="margin:0">${v ? esc(v.title) : 'Recruitment: a position to fill'}</h2><button class="icon" data-action="close-modal">✕</button></div>
    ${v ? '' : '<p class="small muted">The position goes into Personnel › Recruitment, where its candidates are added and followed through their interviews.</p>'}
    <form id="rec-pos-form" class="prs-form">
      <label class="f">Position<input name="title" required maxlength="80" list="rec-roles" value="${esc(v?.title || 'Operator')}" autocomplete="off" placeholder="e.g. Operator, OTL, Technician"><datalist id="rec-roles">${(P.roles || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">How many<input type="number" name="openings" min="1" max="99" step="1" value="${v?.openings || 1}"></label>
      <label class="f">For the team<select name="team_id"><option value="">Not decided yet</option>${(P.teams || []).map((t) => `<option value="${t.id}" ${v?.team_id === t.id ? 'selected' : ''}>${esc(t.name)}${t.shift ? ` · ${esc(t.shift)}` : ''}</option>`).join('')}</select></label>
      <label class="f">Employed as<select name="employment"><option value="perm" ${!v || v.employment === 'perm' ? 'selected' : ''}>Permanent</option><option value="agency" ${v?.employment === 'agency' ? 'selected' : ''}>Agency / temporary</option><option value="" ${v && !v.employment ? 'selected' : ''}>Not set</option></select></label>
      <label class="f">Why it's open<select name="reason"><option value="">—</option>${Object.entries(d.reasons).map(([k, l]) => `<option value="${k}" ${v?.reason === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="f rec-replacing" ${v?.reason === 'replace' ? '' : 'hidden'}>Replacing<input name="replacing" list="rec-people" maxlength="80" value="${esc(v?.replacing || '')}" autocomplete="off" placeholder="Who's leaving"><datalist id="rec-people">${people.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Speciality<input name="speciality" list="rec-specs" maxlength="60" value="${esc(v?.speciality || '')}" autocomplete="off" placeholder="e.g. DOD, Laser"><datalist id="rec-specs">${(P.specialities || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f" title="Their department's code, for reporting outside SITHUB: given to whoever's hired">Dept code<input name="dept_code" list="rec-codes" maxlength="30" value="${esc(v?.dept_code || '')}" autocomplete="off"><datalist id="rec-codes">${(P.dept_codes || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Wanted by<input type="date" name="wanted_by" value="${esc(v?.wanted_by || '')}"></label>
      ${v ? `<label class="f">Status<select name="status">${Object.entries(d.status).map(([k, l]) => `<option value="${k}" ${v.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>` : ''}
      <label class="f prs-wide">Notes<textarea name="notes" rows="3" maxlength="4000" placeholder="Hours, skills wanted, the agency asked, the advert…">${esc(v?.notes || '')}</textarea></label>
      <div class="row prs-wide prs-actions">${v ? '<button type="button" class="danger" data-rec-pos-del>Remove</button>' : ''}<span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">${v ? 'Save' : 'Open the position'}</button></div>
    </form>`, { wide: true });
  const f = $('#rec-pos-form'); if (!v) f.title.select();
  f.reason.addEventListener('change', () => { $('.rec-replacing', f).hidden = f.reason.value !== 'replace'; });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { title: f.title.value, openings: Number(f.openings.value) || 1, team_id: f.team_id.value ? Number(f.team_id.value) : null, employment: f.employment.value || null, reason: f.reason.value || null,
      replacing: f.reason.value === 'replace' ? f.replacing.value : null, speciality: f.speciality.value, dept_code: f.dept_code.value, wanted_by: f.wanted_by.value || null, notes: f.notes.value, ...(v ? { status: f.status.value } : {}) };
    try {
      const r = v ? await api.patch(`/prod/personnel/recruit/positions/${v.id}`, body) : await api.post('/prod/personnel/recruit/positions', body);
      closeModal(); toast(v ? 'Saved' : `${r.title} open: add its candidates`);
      if (!v) { store.set('prsView', 'recruit'); store.set('recPos', r.id); }
      renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-rec-pos-del]', f)?.addEventListener('click', async () => {
    if (!confirm(`Remove the position “${v.title}”? Its candidates stay, with no position.`)) return;
    try { await api.del(`/prod/personnel/recruit/positions/${v.id}`); if (Number(store.get('recPos', 0)) === v.id) store.set('recPos', 0); closeModal(); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
}

// 🙋 a candidate's window: their details, stage and notes, and their interviews (each with how it went)
async function recCandidate(id = null, vacancyId = null) {
  const d = REC.data; const c = id ? d.candidates.find((x) => x.id === id) : null; if (id && !c) return;
  const live = d.vacancies.filter((v) => ['open', 'on_hold'].includes(v.status) || v.id === c?.vacancy_id);
  const pos = c ? c.vacancy_id : vacancyId ?? (live.length === 1 ? live[0].id : null);
  const stages = d.stages.filter((s) => s !== 'hired' || c?.stage === 'hired');
  const iv = (i) => `<div class="rec-iv ${i.outcome ? `rec-o-${i.outcome}` : ''}" data-rec-iv="${i.id}">
      <div class="rec-iv-h"><b>${esc(recWhen(i.held_at))}</b> <span>${esc(i.kind || 'Interview')}</span>${i.interviewers ? `<span class="muted small">with ${esc(i.interviewers)}</span>` : ''}<span class="spacer"></span>
        <select data-rec-iv-out="${i.id}" aria-label="How it went"><option value="">How did it go?</option>${Object.entries(d.outcomes).map(([k, l]) => `<option value="${k}" ${i.outcome === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <button type="button" class="icon" data-rec-iv-del="${i.id}" title="Remove this interview">✕</button></div>
      <textarea data-rec-iv-notes="${i.id}" rows="2" maxlength="4000" placeholder="Notes from the interview: saved when you leave the box">${esc(i.notes || '')}</textarea></div>`;
  openModal(`<div class="modal-head"><h2 style="margin:0">${c ? `${personDot(c.name)} ${esc(c.name)}` : 'A candidate'}</h2>
      ${c ? `<span class="pill rec-stage-${c.stage}">${esc(recStageLabel(c.stage))}</span>` : ''}<span class="spacer"></span><button class="icon" data-action="close-modal">✕</button></div>
    ${c?.stage === 'hired' ? `<p class="small rec-hired-note">Hired: on the Teams board as <b>${esc(c.person || c.name)}</b>. Their details there are kept in their own window.</p>` : ''}
    <div class="rec-cwin ${c ? '' : 'rec-cwin-new'}">
    <form id="rec-cand-form" class="prs-form">
      <label class="f">Name<input name="name" required maxlength="80" value="${esc(c?.name || '')}" autocomplete="off" placeholder="First name and LAST NAME"></label>
      <label class="f">For the position<select name="vacancy_id"><option value="">No position</option>${live.map((v) => `<option value="${v.id}" ${pos === v.id ? 'selected' : ''}>${esc(v.title)}${v.team ? ` · ${esc(v.team.name)}` : ''}${v.status !== 'open' ? ` (${esc(d.status[v.status]).toLowerCase()})` : ''}</option>`).join('')}</select></label>
      <label class="f">Phone or e-mail<input name="contact" maxlength="120" value="${esc(c?.contact || '')}" autocomplete="off"></label>
      <label class="f">Came from<input name="source" list="rec-sources" maxlength="40" value="${esc(c?.source || '')}" autocomplete="off" placeholder="Agency, referral, advert…"><datalist id="rec-sources">${d.sources.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Free to start<input type="date" name="available_from" value="${esc(c?.available_from || '')}"></label>
      <label class="f">Rating<select name="rating"><option value="">—</option>${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${c?.rating === n ? 'selected' : ''}>${'★'.repeat(n)}</option>`).join('')}</select></label>
      ${c ? `<label class="f">Stage<select name="stage" ${c.stage === 'hired' ? 'disabled' : ''}>${stages.map((s) => `<option value="${s}" ${c.stage === s ? 'selected' : ''}>${esc(recStageLabel(s))}</option>`).join('')}</select></label>
        <label class="f rec-why" ${['rejected', 'withdrawn'].includes(c.stage) ? '' : 'hidden'}>Why<input name="closed_reason" maxlength="200" value="${esc(c.closed_reason || '')}" autocomplete="off" placeholder="e.g. took another job"></label>` : ''}
      <label class="f prs-wide">Notes<textarea name="notes" rows="${c ? 5 : 3}" maxlength="4000" placeholder="CV, experience, references, what was agreed…">${esc(c?.notes || '')}</textarea></label>
      <div class="row prs-wide prs-actions">${c ? '<button type="button" class="danger" data-rec-cand-del>Remove</button>' : ''}${c && c.stage !== 'hired' ? '<button type="button" data-rec-hire>Hire…</button>' : ''}<span class="spacer"></span><button type="button" data-action="close-modal">Close</button><button type="submit" class="primary">${c ? 'Save' : 'Add'}</button></div>
    </form>
    ${c ? `<section class="rec-ivs"><h3>Interviews <span class="muted small">${c.interviews.length}</span></h3>
      ${c.interviews.map(iv).join('') || '<p class="small muted">None yet.</p>'}
      <form id="rec-iv-form" class="rec-iv-add"><b class="small">+ An interview</b>
        <div class="rec-iv-grid"><label class="f">When<input type="datetime-local" name="held_at" required></label>
          <label class="f">What<input name="kind" list="rec-kinds" maxlength="40" value="${c.interviews.length ? 'Second interview' : 'First interview'}" autocomplete="off"><datalist id="rec-kinds">${d.kinds.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
          <label class="f">With<input name="interviewers" maxlength="200" value="${esc(ACCT?.account?.person || '')}" autocomplete="off" placeholder="Who interviews"></label></div>
        <div class="row"><span class="small muted">Booked at Applied or Screening, the candidate moves to Interview.</span><span class="spacer"></span><button type="submit" class="small">Add the interview</button></div></form></section>` : ''}
    </div>`, { wide: true });
  const f = $('#rec-cand-form'); if (!c) f.name.focus();
  f.stage?.addEventListener('change', () => { $('.rec-why', f).hidden = !['rejected', 'withdrawn'].includes(f.stage.value); });
  const reopen = async () => { REC.data = await api.get('/prod/personnel/recruit'); return recCandidate(c.id); };
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { name: f.name.value, vacancy_id: f.vacancy_id.value ? Number(f.vacancy_id.value) : null, contact: f.contact.value, source: f.source.value, available_from: f.available_from.value || null,
      rating: f.rating.value ? Number(f.rating.value) : null, notes: f.notes.value, ...(c && c.stage !== 'hired' ? { stage: f.stage.value, closed_reason: ['rejected', 'withdrawn'].includes(f.stage.value) ? f.closed_reason.value : null } : {}) };
    try {
      const r = c ? await api.patch(`/prod/personnel/recruit/candidates/${c.id}`, body) : await api.post('/prod/personnel/recruit/candidates', body);
      if (c) { closeModal(); toast('Saved'); } else { toast(`${r.name} added`); REC.data = await api.get('/prod/personnel/recruit'); recCandidate(r.id); }
      renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-rec-cand-del]', f)?.addEventListener('click', async () => {
    if (!confirm(`Remove ${c.name} and their interviews?${c.stage === 'hired' ? ' They stay on the Teams board.' : ''}`)) return;
    try { await api.del(`/prod/personnel/recruit/candidates/${c.id}`); closeModal(); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-rec-hire]', f)?.addEventListener('click', () => recHire(c));
  // interviews: added; how it went and its notes saved as they change
  $('#rec-iv-form')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const g = e.target;
    try { await api.post(`/prod/personnel/recruit/candidates/${c.id}/interviews`, { held_at: g.held_at.value, kind: g.kind.value, interviewers: g.interviewers.value }); toast('Interview added'); await reopen(); renderPersonnel(); } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-rec-iv-out]').forEach((s) => { s.onchange = async () => { try { await api.patch(`/prod/personnel/recruit/interviews/${s.dataset.recIvOut}`, { outcome: s.value || null }); s.closest('.rec-iv').className = `rec-iv ${s.value ? `rec-o-${s.value}` : ''}`; toast('Saved'); } catch (err) { toast(err.message, 'error'); } }; });
  $$('[data-rec-iv-notes]').forEach((t) => { const was = t.value; t.onblur = async () => { if (t.value === was) return; try { await api.patch(`/prod/personnel/recruit/interviews/${t.dataset.recIvNotes}`, { notes: t.value }); toast('Notes saved'); } catch (err) { toast(err.message, 'error'); } }; });
  $$('[data-rec-iv-del]').forEach((b) => { b.onclick = async () => { if (!confirm('Remove this interview?')) return; try { await api.del(`/prod/personnel/recruit/interviews/${b.dataset.recIvDel}`); await reopen(); } catch (err) { toast(err.message, 'error'); } }; });
}

// ✅ hired: their name on the board, the team, role, how they're employed, the day they start and the dept code (from
// the position to start with); they go onto the Teams board and into the contacts, in Production
function recHire(c) {
  const d = REC.data; const P = PRS.data || {}; const v = d.vacancies.find((x) => x.id === c.vacancy_id);
  openModal(`<div class="modal-head"><h2 style="margin:0">Hire ${esc(c.name)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted">They go onto the Teams board and into the contacts (in Production).${v ? ` ${v.openings - v.hired <= 1 ? `This fills the position “${esc(v.title)}”.` : `${v.openings - v.hired - 1} more to hire for “${esc(v.title)}” after this.`}` : ''}</p>
    <form id="rec-hire-form" class="prs-form">
      <label class="f">Name on the board<input name="name" required maxlength="80" value="${esc(c.name)}" autocomplete="off"></label>
      <label class="f">Team<select name="team_id"><option value="">Not in a team</option>${(P.teams || []).map((t) => `<option value="${t.id}" ${v?.team_id === t.id ? 'selected' : ''}>${esc(t.name)}${t.shift ? ` · ${esc(t.shift)}` : ''}</option>`).join('')}</select></label>
      <label class="f">Role<input name="job" list="rec-roles2" maxlength="80" value="${esc(v?.title || 'Operator')}" autocomplete="off"><datalist id="rec-roles2">${(P.roles || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="f">Employed as<select name="employment"><option value="perm" ${v?.employment !== 'agency' ? 'selected' : ''}>Permanent</option><option value="agency" ${v?.employment === 'agency' ? 'selected' : ''}>Agency / temporary</option></select></label>
      <label class="f">Starts on<input type="date" name="joined_on" value="${esc(c.available_from || '')}"></label>
      <label class="f">Dept code<input name="dept_code" list="rec-codes2" maxlength="30" value="${esc(v?.dept_code || '')}" autocomplete="off"><datalist id="rec-codes2">${(P.dept_codes || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <div class="row prs-wide prs-actions"><span class="spacer"></span><button type="button" data-action="close-modal">Cancel</button><button type="submit" class="primary">Hire</button></div>
    </form>`, { wide: true });
  const f = $('#rec-hire-form');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api.post(`/prod/personnel/recruit/candidates/${c.id}/hire`, { name: f.name.value, team_id: f.team_id.value ? Number(f.team_id.value) : null, job: f.job.value, employment: f.employment.value, joined_on: f.joined_on.value || null, dept_code: f.dept_code.value });
      closeModal(); toast(`${r.person.person} hired${r.filled ? ` · ${v?.title || 'the position'} filled` : ''}`); renderPersonnel();
    } catch (err) { toast(err.message, 'error'); }
  });
}
