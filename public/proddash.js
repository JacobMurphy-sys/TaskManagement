'use strict';
// 📊 Production › Perso, Matching, Dispatch › Dashboard: the production manager's view of a line — what's in progress,
// what's coming, the work due by each cut-off today (D+0) and tomorrow (D+1) and how much of it is already done, today's
// output hour by hour (with what the plan has for the rest of the day) and the scrap from the KPIs. The open jobs are
// the plan's (planning.js passes them in); what's done, the output and the scrap come from /plan/dashboard
// (src/proddash.js). The full list of jobs is the Jobs tab.

const PD_UNIT = { perso: 'cards', otto: 'items', disp: 'pieces' };
const pdN = (v) => Number(v || 0).toLocaleString('en-GB');
const pdYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const pdAt = (s) => (s ? new Date(String(s).length === 16 ? `${s}:00` : s) : null); // a plan time (local, to the minute)
const pdTime = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const pdSpan = (min) => (min >= 1440 ? `${Math.round(min / 144) / 10} d` : min >= 60 ? `${Math.floor(min / 60)} h ${String(Math.round(min % 60)).padStart(2, '0')}` : `${Math.round(min)} min`);

// daily work or a renewal: as the export says it, else by priority (renewals are the Low priority work, as CPM counts them)
const pdKind = (prio) => { const p = String(prio || '').trim(); return /renew/i.test(p) ? 'Renewal' : /daily/i.test(p) ? 'Daily' : /^low$/i.test(p) ? 'Renewal' : 'Daily'; };
// the page's open jobs, the same shape for each tab
function pdJobs(half, src) {
  if (half === 'disp') {
    return (src.jobs || []).map((d) => ({ key: d.key, wo: d.name, customer: d.customer, qty: d.qty || 0, due: d.due, deadline: d.deadline || null,
      running: d.stage === 'ready', stage: d.stage, status: d.status || '', prio: d.prio || '', finish_at: d.ready_at || null, late_minutes: null, what: { perso: 'Waiting on perso', matching: 'Waiting on Matching', ready: 'Ready to dispatch' }[d.stage] || d.status || '' }));
  }
  const one = (j, running) => ({ status: j.status || '', prio: j.prio || '', key: j.key, wo: half === 'otto' ? j.name : `${j.wo} / ${j.per}`, customer: j.customer, qty: j.qty || 0, due: j.due, deadline: j.deadline || null, running,
    finish_at: j.finish_at || null, start_at: j.start_at || null, late_minutes: j.late_minutes || 0, unplanned: !!j.unplanned,
    what: half === 'otto' ? [j.status, j.machine].filter(Boolean).join(' · ') : (j.machines || []).join(', '),
    segs: (j.articles || []).filter((a) => a.start_at && a.finish_at).map((a) => ({ s: new Date(a.start_at), e: new Date(a.finish_at), qty: a.qty || 0 })) });
  return [...(src.running || []).map((j) => one(j, true)), ...(src.queue || []).map((j) => one(j, false))];
}

// a bar chart of one series, in plain boxes (it stretches with the card): { label, value, cls, tip } per bar; cls 'plan'
// draws the lighter, planned state; the label of `mark` (the hour now) in bold
function pdBars(bars, { height = 150, unit = '', mark = null, none = 'Nothing yet.' } = {}) {
  if (!bars.some((b) => b.value)) return `<div class="pd-chart-none small muted" style="height:${Math.round(height / 2)}px">${esc(none)}</div>`;
  const max = Math.max(1, ...bars.map((b) => b.value || 0));
  const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; })();
  const every = bars.length > 16 ? 2 : 1;
  return `<div class="pd-chart" style="--h:${height}px" role="img" aria-label="${esc(bars.map((b) => `${b.label}: ${pdN(b.value)} ${unit}`).join(', '))}">
    <div class="pd-plot">${[0.5, 1].map((f) => `<div class="pd-gl" style="bottom:${f * 100}%"><span>${pdN(nice * f)}</span></div>`).join('')}
      ${bars.map((b) => `<div class="pd-col ${b.cls || ''}" title="${esc(b.tip || `${b.label}: ${pdN(b.value)} ${unit}`)}"><i style="height:${((b.value || 0) / nice) * 100}%"></i></div>`).join('')}</div>
    <div class="pd-xl">${bars.map((b, i) => `<span class="${b.label === mark ? 'pd-now' : ''}">${i % every ? '' : esc(b.label)}</span>`).join('')}</div></div>`;
}

async function renderProdDash(half, src, { dayLabel, onJob } = {}) {
  const el = document.getElementById('pl-dash'); if (!el) return;
  let d; try { d = await api.get(`/plan/dashboard?half=${half}`); } catch (err) { el.innerHTML = `<div class="card">${esc(err.message)}</div>`; return; }
  if (!el.isConnected) return;
  const unit = PD_UNIT[half]; const now = new Date(); const today = d.today; const tomorrow = d.tomorrow;
  const jobs = pdJobs(half, src); const sum = (l) => l.reduce((t, j) => t + (j.qty || 0), 0);
  const running = jobs.filter((j) => j.running); const queued = jobs.filter((j) => !j.running);
  const overdue = jobs.filter((j) => (j.deadline ? pdAt(j.deadline) < now : j.due && j.due < today));
  const lateOf = (l) => l.filter((j) => j.late_minutes > 0);
  const projected = half !== 'disp' && !!src.projected;
  // ---- D+0 / D+1: each cut-off, its open work, what's already done for it, and what's projected late
  const cutoffs = (day, done) => {
    const open = jobs.filter((j) => j.due === day); const at = new Map();
    const slot = (t) => { if (!at.has(t)) at.set(t, { time: t, open: [], done: [] }); return at.get(t); };
    for (const j of open) slot(j.deadline ? j.deadline.slice(11, 16) : '—').open.push(j);
    for (const j of done) slot(j.deadline ? String(j.deadline).slice(11, 16) : '—').done.push(j);
    return [...at.values()].sort((a, b) => a.time.localeCompare(b.time));
  };
  const dueCard = (label, day, done) => {
    const slots = cutoffs(day, done); const openAll = slots.flatMap((s) => s.open); const doneAll = slots.flatMap((s) => s.done);
    const tot = sum(openAll) + sum(doneAll);
    return `<div class="pd-due"><div class="pd-due-h"><b>${label}</b> <span class="muted small">${esc(dayLabel ? dayLabel(day) : day)}</span><span class="spacer"></span>
        <span class="small">${tot ? `<b>${pdN(sum(doneAll))}</b> of ${pdN(tot)} ${unit} done` : 'nothing due'}</span></div>
      ${slots.length ? `<table class="log pd-slots"><thead><tr><th>Cut-off</th><th class="num">Open</th><th class="num">Done</th><th style="width:34%">Progress</th>${projected ? '<th>Projected</th>' : ''}</tr></thead><tbody>
        ${slots.map((s) => { const o = sum(s.open); const dn = sum(s.done); const pct = o + dn ? Math.round((dn / (o + dn)) * 100) : 0;
          const passed = s.time !== '—' && day === today && pdAt(`${day}T${s.time}`) < now; const late = lateOf(s.open);
          return `<tr class="${passed && o ? 'pd-missed' : ''}"><td><b>${esc(s.time)}</b>${passed && o ? ' <span class="pl-late small">passed</span>' : ''}</td>
            <td class="num"><b>${pdN(o)}</b><div class="small muted">${s.open.length} job${s.open.length === 1 ? '' : 's'}</div></td><td class="num">${pdN(dn)}</td>
            <td><div class="pd-prog" title="${pct}% done"><i style="width:${pct}%"></i></div><span class="small muted">${pct}%</span></td>
            ${projected ? `<td>${!o ? '<span class="pl-ok small">done</span>' : late.length ? `<span class="pl-late small">${late.length} late · ${pdN(sum(late))}</span>` : '<span class="pl-ok small">on time</span>'}</td>` : ''}</tr>`; }).join('')}
      </tbody></table>` : `<p class="small muted" style="margin:6px 0 0">No ${unit} due ${label === 'D+0' ? 'today' : 'tomorrow'}.</p>`}</div>`;
  };
  // ---- output today by the hour: done so far, and what the plan has for the hours left
  const planned = Array(24).fill(0);
  if (half !== 'disp') for (const j of jobs) {
    const segs = j.segs?.length ? j.segs : j.start_at && j.finish_at ? [{ s: new Date(j.start_at), e: new Date(j.finish_at), qty: j.qty }] : [];
    for (const g of segs) { const len = g.e - g.s; if (!(len > 0)) continue;
      for (let h = 0; h < 24; h++) { const hs = new Date(`${today}T${String(h).padStart(2, '0')}:00:00`); const he = new Date(hs.getTime() + 3600000);
        const a = Math.max(g.s, hs, now); const b = Math.min(g.e, he); if (b > a) planned[h] += g.qty * ((b - a) / len); } }
  }
  const hours = d.output.hours.map((x) => x.done); const nowH = now.getHours();
  const active = hours.map((v, h) => v || planned[h]).map((v, h) => (v ? h : null)).filter((h) => h !== null);
  const from = Math.min(6, ...active, nowH); const to = Math.max(Math.min(23, nowH + 1), ...active);
  const bars = []; for (let h = from; h <= to; h++) {
    const past = h <= nowH; const v = past ? hours[h] : Math.round(planned[h]);
    bars.push({ label: String(h).padStart(2, '0'), value: v, cls: past ? '' : 'plan', tip: `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00 · ${past ? `${pdN(v)} ${unit} done${h === nowH ? ' so far' : ''}` : `${pdN(v)} ${unit} planned`}` });
  }
  const plannedLeft = Math.round(planned.reduce((t, v, h) => t + (h >= nowH ? v : 0), 0));
  const outFrom = d.output.from === 'runs' ? `from the ${half === 'otto' ? 'Matching' : 'perso'} timing report` : 'from the export (a job counts when it leaves it)';
  // ---- the work in progress, and what's next
  const wipRows = running.slice(0, 8);
  const wip = half === 'disp'
    ? (() => { const st = (k) => jobs.filter((j) => j.stage === k); const all = Math.max(1, sum(jobs));
      return `<div class="pd-stages">${[['perso', 'Waiting on perso', 'bad'], ['matching', 'Waiting on Matching', 'warn'], ['ready', 'Ready to dispatch', 'ok']].map(([k, l, c]) => `<div class="pd-stage pd-${c}">
        <div class="row"><b>${l}</b><span class="spacer"></span><b>${pdN(sum(st(k)))}</b><span class="small muted">&nbsp;${unit} · ${st(k).length} job${st(k).length === 1 ? '' : 's'}</span></div>
        <div class="pd-prog"><i style="width:${Math.round((sum(st(k)) / all) * 100)}%"></i></div></div>`).join('')}</div>`; })()
    : wipRows.length ? `<table class="log pd-list"><thead><tr><th>Job</th><th>Customer</th><th class="num">${unit[0].toUpperCase()}${unit.slice(1)}</th><th>On</th><th>Due</th>${projected ? '<th>Finishes</th>' : ''}</tr></thead><tbody>
        ${wipRows.map((j) => `<tr data-pd-job="${esc(j.key)}"><td><b>${esc(j.wo)}</b></td><td>${esc(j.customer || '—')}</td><td class="num">${pdN(j.qty)}</td><td class="small">${esc(j.what || '—')}</td>
          <td class="small ${j.deadline && pdAt(j.deadline) < now ? 'pl-late' : ''}">${esc(j.due ? (dayLabel ? dayLabel(j.due) : j.due) : '—')} ${esc(j.deadline ? j.deadline.slice(11, 16) : '')}</td>
          ${projected ? `<td class="small ${j.late_minutes > 0 ? 'pl-late' : ''}">${j.finish_at ? `${esc(pdTime(new Date(j.finish_at)))}${j.late_minutes > 0 ? ` · ${pdSpan(j.late_minutes)} late` : ''}` : '—'}</td>` : ''}</tr>`).join('')}
        </tbody></table>${running.length > wipRows.length ? `<p class="small muted">and ${running.length - wipRows.length} more running</p>` : ''}` : '<p class="small muted">Nothing running.</p>';
  // ---- coming up: the pending work by due date, status and daily / renewal, summed (as the Power BI table)
  const pend = new Map();
  for (const j of jobs) { const k = `${j.due || '9999'}|${j.status || '—'}|${pdKind(j.prio)}`;
    const g = pend.get(k) || { due: j.due, status: j.status || '—', kind: pdKind(j.prio), qty: 0, jobs: 0, prios: new Set() }; g.qty += j.qty; g.jobs += 1; if (j.prio) g.prios.add(j.prio); pend.set(k, g); }
  const pendRows = [...pend.values()].sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.status.localeCompare(b.status) || a.kind.localeCompare(b.kind));
  const pendDay = (iso) => (iso ? new Date(`${iso}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'No due date');
  const comingUp = pendRows.length ? `<div class="kdb-scroll pd-pend"><table class="log pd-pendt"><thead><tr><th>Due date</th><th class="num">${unit[0].toUpperCase()}${unit.slice(1)}</th><th>Status</th><th>Priority</th></tr></thead><tbody>
      ${pendRows.map((g, i) => { const over = g.due && g.due < today; const first = i === 0 || pendRows[i - 1].due !== g.due;
        return `<tr class="${first && i ? 'pd-daystart' : ''} ${over ? 'pd-over' : g.due === today ? 'pd-today' : ''}"><td>${first ? `<b>${esc(pendDay(g.due))}</b>${over ? ' <span class="small pl-late">overdue</span>' : g.due === today ? ' <span class="small muted">today</span>' : ''}` : ''}</td>
          <td class="num" title="${g.jobs} job${g.jobs === 1 ? '' : 's'}"><b>${pdN(g.qty)}</b></td><td>${esc(g.status)}</td><td><span class="pd-kind pd-${g.kind.toLowerCase()}" title="${esc(g.prios.size ? `Priority in the export: ${[...g.prios].join(', ')}` : '')}">${g.kind}</span></td></tr>`; }).join('')}
    </tbody><tfoot><tr><td><b>Total</b></td><td class="num"><b>${pdN(sum(jobs))}</b></td><td colspan="2" class="small muted">${jobs.length} job${jobs.length === 1 ? '' : 's'} · daily ${pdN(sum(jobs.filter((j) => pdKind(j.prio) === 'Daily')))} · renewal ${pdN(sum(jobs.filter((j) => pdKind(j.prio) === 'Renewal')))}</td></tr></tfoot></table></div>`
    : `<p class="small muted">Nothing pending.</p>`;
  // ---- scrap (the KPI wastage)
  const sc = d.scrap; const pct = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toLocaleString('en-GB', { maximumFractionDigits: 2 })}%`);
  const scrapCard = half === 'disp' ? '' : `<div class="card pd-card pd-scrap"><h3 class="pl-h">Scrap <span class="muted small">— the KPI wastage${sc?.from ? `, from ${sc.from === 'consumption' ? 'goods consumption' : 'remakes'}` : ''}</span></h3>
    ${!sc ? '<p class="small muted">The KPI scrap source isn\'t linked (Reporting › KPIs › Sources), so there\'s nothing to show yet.</p>' : `
      <div class="pd-figs"><div><div class="pd-fig-l">${esc(sc.label)}</div><div class="pd-fig-v">${pdN(sc.month)}</div><div class="small muted">cards scrapped</div></div>
        <div><div class="pd-fig-l">Scrap rate</div><div class="pd-fig-v">${pct(sc.rate)}</div><div class="small ${sc.rate !== null && sc.rate_prev !== null ? (sc.rate > sc.rate_prev ? 'pl-late' : 'pl-ok') : 'muted'}">${sc.rate_prev !== null && sc.rate_prev !== undefined ? `last month ${pct(sc.rate_prev)}` : 'of the cards persoed'}</div></div>
        <div><div class="pd-fig-l">Latest data</div><div class="pd-fig-v pd-fig-s">${sc.latest ? esc(new Date(`${sc.latest}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })) : '—'}</div><div class="small muted">${sc.source?.modified ? `file of ${esc(fmtDateTime(sc.source.modified))}` : 'as last read'}</div></div></div>
      <div class="pd-sub small muted">Scrap a day, last 14 days</div>
      ${pdBars(sc.days.map((x) => ({ label: String(new Date(`${x.day}T12:00`).getDate()), value: x.scrap, tip: `${new Date(`${x.day}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}: ${pdN(x.scrap)} scrapped${x.persoed ? ` of ${pdN(x.persoed)} persoed (${pct(x.scrap / x.persoed)})` : ''}` })), { height: 120, unit: 'scrapped' })}
      <div class="pd-two">${[['Customers this month', sc.customers], ['Causes this month', sc.causes]].map(([t, l]) => `<div><div class="pd-sub small muted">${t}</div>${l.length ? `<table class="log small"><tbody>${l.map((x) => `<tr><td>${esc(x.name)}</td><td class="num"><b>${pdN(x.qty)}</b></td></tr>`).join('')}</tbody></table>` : '<p class="small muted">None.</p>'}</div>`).join('')}</div>`}</div>`;
  const tile = (l, v, s, cls = '') => `<div class="kdb-tile"><div class="kdb-tile-l">${l}</div><div class="kdb-tile-v ${cls}">${v}</div><div class="kdb-tile-s">${s}</div></div>`;
  const d0 = jobs.filter((j) => j.due === today); const d1 = jobs.filter((j) => j.due === tomorrow);
  el.innerHTML = `<div class="kdb-tiles pl-tiles pd-tiles">
      ${tile(half === 'disp' ? 'Ready to dispatch' : 'In progress', pdN(sum(running)), `${unit} · ${running.length} job${running.length === 1 ? '' : 's'} ${half === 'disp' ? 'ready' : 'running'}`)}
      ${tile(half === 'disp' ? 'Waiting' : 'Queued', pdN(sum(queued)), `${unit} · ${queued.length} job${queued.length === 1 ? '' : 's'}`)}
      ${tile('Due today (D+0)', pdN(sum(d0)), `${unit} open · ${pdN(sum(d.done.today))} done${projected && lateOf(d0).length ? ` · <span class="pl-late">${lateOf(d0).length} projected late</span>` : ''}`, d0.length ? 'kdb-warn' : 'kdb-ok')}
      ${tile('Due tomorrow (D+1)', pdN(sum(d1)), `${unit} open · ${pdN(sum(d.done.tomorrow))} done ahead${projected && lateOf(d1).length ? ` · <span class="pl-late">${lateOf(d1).length} projected late</span>` : ''}`)}
      ${tile('Overdue', pdN(sum(overdue)), `${unit} · ${overdue.length} job${overdue.length === 1 ? '' : 's'}`, overdue.length ? 'kdb-bad' : 'kdb-ok')}
      ${tile('Done today', pdN(d.output.today), `${unit} · ${d.output.jobs_today} job${d.output.jobs_today === 1 ? '' : 's'}`)}
    </div>
    <div class="pd-grid">
      <div class="card pd-card pd-wide"><h3 class="pl-h">Due by cut-off <span class="muted small">— the ${unit} due today and tomorrow, at each cut-off: still open, and already done</span></h3>
        <div class="pd-two">${dueCard('D+0', today, d.done.today)}${dueCard('D+1', tomorrow, d.done.tomorrow)}</div></div>
      <div class="card pd-card"><h3 class="pl-h">Output today <span class="muted small">— ${pdN(d.output.today)} ${unit} so far${half !== 'disp' && plannedLeft ? `, ${pdN(plannedLeft)} more planned` : ''}</span></h3>
        ${pdBars(bars, { unit, mark: String(nowH).padStart(2, '0'), none: `No ${unit} done yet today${half === 'disp' ? '' : ', and nothing planned for the rest of it'}.` })}
        <div class="pd-legend small"><span><i class="pd-key"></i>Done</span>${half !== 'disp' ? '<span><i class="pd-key plan"></i>Planned for the rest of the day</span>' : ''}<span class="muted">${esc(outFrom)}</span></div></div>
      <div class="card pd-card"><h3 class="pl-h">${half === 'disp' ? 'Where the work is' : 'In progress'} <span class="muted small">— ${half === 'disp' ? `${pdN(sum(jobs))} ${unit} open` : `${pdN(sum(running))} ${unit}`}</span></h3>${wip}</div>
      <div class="card pd-card"><h3 class="pl-h">Coming up <span class="muted small">— pending ${unit} by due date, status and daily or renewal</span></h3>${comingUp}</div>
      ${scrapCard}
    </div>
    <p class="small muted">The full list of jobs, with pinning and each job's detail, is in <a href="#" data-pd-jobs>Jobs</a>.</p>`;
  el.querySelectorAll('[data-pd-job]').forEach((r) => { r.onclick = () => onJob?.(r.dataset.pdJob); });
  el.querySelector('[data-pd-jobs]')?.addEventListener('click', (e) => { e.preventDefault(); document.querySelector('.pl-views [data-pl-view="list"]')?.click(); });
}
