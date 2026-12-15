'use strict';
// 📊 Production › Perso, Matching, Dispatch › Dashboard: the production manager's view of a line — what's in progress,
// what's coming, the work due by each cut-off today (D+0) and tomorrow (D+1) and how much of it is already done, today's
// output hour by hour (with what the plan has for the rest of the day) and the scrap from the KPIs. The open jobs are
// the plan's (planning.js passes them in); what's done, the output and the scrap come from /plan/dashboard
// (src/proddash.js). The full list of jobs is the Jobs tab.

const PD_CUSTKIND = {}; // the Pending by customer filter (All, Daily, Renewal) per line, kept across refreshes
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
      running: d.stage === 'ready', stage: d.stage, status: d.status || '', shipper: d.shipper || '', prio: d.prio || '', finish_at: d.ready_at || null, late_minutes: null, what: { perso: 'Waiting on perso', matching: 'Waiting on Matching', ready: 'Ready to dispatch' }[d.stage] || d.status || '' }));
  }
  const one = (j, running) => ({ status: j.status || '', prio: j.prio || '', shipper: j.shipper || '', key: j.key, wo: half === 'otto' ? j.name : `${j.wo} / ${j.per}`, customer: j.customer, qty: j.qty || 0, due: j.due, deadline: j.deadline || null, running,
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
  const allTimes = [...new Set([...jobs, ...d.done.today, ...d.done.tomorrow].map((j) => (j.deadline ? String(j.deadline).slice(11, 16) : null)).filter(Boolean))].sort();
  const dueTable = (() => {
    const at = { today: new Map(cutoffs(today, d.done.today).map((s) => [s.time, s])), tomorrow: new Map(cutoffs(tomorrow, d.done.tomorrow).map((s) => [s.time, s])) };
    const times = [...new Set([...allTimes, ...at.today.keys(), ...at.tomorrow.keys()])].sort((a, b) => (a === '—') - (b === '—') || a.localeCompare(b));
    if (!times.length) return `<p class="small muted">No ${unit} due today or tomorrow.</p>`;
    const cells = (s, day) => {
      if (!s || (!s.open.length && !s.done.length)) return `<td class="num pd-g1 muted">–</td><td class="num muted">–</td><td class="muted"></td>${projected ? '<td></td>' : ''}`;
      const o = sum(s.open); const dn = sum(s.done); const pct = o + dn ? Math.round((dn / (o + dn)) * 100) : 0; const late = lateOf(s.open);
      const passed = s.time !== '—' && day === today && pdAt(`${day}T${s.time}`) < now && o > 0;
      return `<td class="num pd-g1 ${passed ? 'pd-missed' : ''}" title="${s.open.length} job${s.open.length === 1 ? '' : 's'} open${passed ? ' — the cut-off has passed' : ''}"><b>${pdN(o)}</b>${s.open.length ? ` <span class="small muted">(${s.open.length})</span>` : ''}</td><td class="num ${passed ? 'pd-missed' : ''}">${pdN(dn)}</td>
        <td class="pd-progc ${passed ? 'pd-missed' : ''}"><div class="pd-prog" title="${pct}% done"><i style="width:${pct}%"></i></div><span class="small muted">${pct}%</span></td>
        ${projected ? `<td class="nowrap ${passed ? 'pd-missed' : ''}">${!o ? '<span class="pl-ok small">done</span>' : passed ? '<span class="pl-late small">passed</span>' : late.length ? `<span class="pl-late small" title="${late.length} job${late.length === 1 ? '' : 's'}, ${pdN(sum(late))} ${unit}, projected late">${late.length} late</span>` : '<span class="pl-ok small">on time</span>'}</td>` : ''}`;
    };
    const tot = (m) => { const v = [...m.values()]; const o = sum(v.flatMap((s) => s.open)); const dn = sum(v.flatMap((s) => s.done)); const pct = o + dn ? Math.round((dn / (o + dn)) * 100) : 0;
      return `<td class="num pd-g1"><b>${pdN(o)}</b></td><td class="num"><b>${pdN(dn)}</b></td><td class="pd-progc"><div class="pd-prog"><i style="width:${pct}%"></i></div><span class="small muted">${pct}%</span></td>${projected ? `<td class="small">${lateOf(v.flatMap((s) => s.open)).length ? `<span class="pl-late">${lateOf(v.flatMap((s) => s.open)).length} late</span>` : ''}</td>` : ''}`; };
    const grp = (label, day) => `<th colspan="${projected ? 4 : 3}" class="pd-g1 pd-gh"><b>${label}</b> <span class="muted">${esc(dayLabel ? dayLabel(day) : day)}</span></th>`;
    const sub = `<th class="num pd-g1">Open</th><th class="num">Done</th><th>Progress</th>${projected ? '<th></th>' : ''}`;
    return `<div class="kdb-scroll"><table class="log pd-slots pd-dt"><thead><tr><th rowspan="2">Cut-off</th>${grp('D+0', today)}${grp('D+1', tomorrow)}</tr><tr>${sub}${sub}</tr></thead><tbody>
      ${times.map((t) => `<tr><td><b>${esc(t)}</b></td>${cells(at.today.get(t), today)}${cells(at.tomorrow.get(t), tomorrow)}</tr>`).join('')}
      </tbody><tfoot><tr><td><b>Total</b></td>${tot(at.today)}${tot(at.tomorrow)}</tr></tfoot></table></div>`;
  })();
  // ---- pending by customer: a bar each, split by status (as the Power BI visual), the biggest first. Status colours in
  // a fixed order (In Progress, Remake To Be Done, Ready To Be Started, then any others by size); past six, "Other"
  const ORDER = ['in progress', 'remake to be done', 'ready to be started'];
  const stTot = new Map(); for (const j of jobs) { const k = j.status || 'No status'; stTot.set(k, (stTot.get(k) || 0) + j.qty); }
  let statuses = [...stTot.keys()].sort((a, b) => { const ia = ORDER.indexOf(a.toLowerCase()); const ib = ORDER.indexOf(b.toLowerCase()); return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib) || stTot.get(b) - stTot.get(a); });
  // the three known statuses keep slots 1–3; up to three others (the biggest) take 4–6; any more fold into "Other"
  const others = statuses.filter((st) => !ORDER.includes(st.toLowerCase()));
  const other = new Set(others.slice(3)); if (other.size) statuses = [...statuses.filter((st) => !other.has(st)), 'Other'];
  const stOf = (j) => { const k = j.status || 'No status'; return other.has(k) ? 'Other' : k; };
  // each status keeps its colour whatever else is pending: the known ones their own slot, the others the slots after
  const extra = statuses.filter((st) => st !== 'Other' && !ORDER.includes(st.toLowerCase()));
  const slot = (st) => (st === 'Other' ? 'o' : ORDER.includes(st.toLowerCase()) ? ORDER.indexOf(st.toLowerCase()) + 1 : ORDER.length + extra.indexOf(st) + 1);
  // the chart for all the pending work, the daily work or the renewals (the statuses and their colours stay those of all of it)
  const custChart = (kf) => { const js = kf ? jobs.filter((j) => pdKind(j.prio) === kf) : jobs;
  const custs = new Map(); for (const j of js) { const c = j.customer || '—'; const e = custs.get(c) || { name: c, total: 0, by: new Map() }; e.total += j.qty; e.by.set(stOf(j), (e.by.get(stOf(j)) || 0) + j.qty); custs.set(c, e); }
  const custRows = [...custs.values()].sort((a, b) => b.total - a.total);
  const kfmt = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('en-GB', { maximumFractionDigits: 1 })}K` : pdN(v));
  const cMax = Math.max(1, ...custRows.map((c) => c.total));
  const cNice = (() => { const p = 10 ** Math.floor(Math.log10(cMax)); const m = cMax / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; })();
  const byCust = custRows.length ? `<div class="pd-legend small pd-stleg"><b>Status</b>${statuses.filter((st) => custRows.some((c) => c.by.get(st))).map((st) => `<span><i class="pd-key pd-st${slot(st)}"></i>${esc(st)}</span>`).join('')}</div>
    <div class="pd-hbars">${custRows.map((c) => `<div class="pd-hrow" data-pd-cust="${esc(c.name)}" title=""${esc(`${c.name}: ${pdN(c.total)} ${unit} pending\n${statuses.filter((st) => c.by.get(st)).map((st) => `${st}: ${pdN(c.by.get(st))}`).join('\n')}\n\nClick for the jobs`)}">
        <span class="pd-hlab">${esc(c.name)}</span><span class="pd-htrack">${statuses.filter((st) => c.by.get(st)).map((st) => { const v = c.by.get(st); const w = (v / cNice) * 100;
          return `<i class="pd-seg pd-st${slot(st)}" data-pd-st="${esc(st)}" style="width:${w}%">${w >= 9 && c.by.size > 1 ? `<em>${kfmt(v)}</em>` : ''}</i>`; }).join('')}<b class="pd-htot">${kfmt(c.total)}</b></span></div>`).join('')}
      <div class="pd-hrow pd-haxis"><span class="pd-hlab"></span><span class="pd-htrack"><span class="pd-hax">${[0, 0.25, 0.5, 0.75, 1].map((f) => `<span style="left:${f * 100}%">${kfmt(cNice * f)}</span>`).join('')}</span></span></div></div>`
    : `<div class="pd-chart-none small muted" style="height:80px">Nothing ${kf ? `${kf.toLowerCase()} ` : ''}pending.</div>`;
  return { html: byCust, total: sum(js) }; };
  const KINDS = ['', 'Daily', 'Renewal']; let custKind = KINDS.includes(PD_CUSTKIND[half]) ? PD_CUSTKIND[half] : '';
  const custHead = () => `${pdN(custChart(custKind).total)} ${custKind ? `${custKind.toLowerCase()} ` : ''}${unit}, by status`;
  // ---- the work in progress, and what's next
  const wipRows = running.slice(0, 8);
  const wip = half === 'disp'
    ? (() => { const st = (k) => jobs.filter((j) => j.stage === k); const all = Math.max(1, sum(jobs));
      return `<div class="pd-stages">${[['perso', 'Waiting on perso', 'bad'], ['matching', 'Waiting on Matching', 'warn'], ['ready', 'Ready to dispatch', 'ok']].map(([k, l, c]) => `<div class="pd-stage pd-${c}">
        <div class="row"><b>${l}</b><span class="spacer"></span><b>${pdN(sum(st(k)))}</b><span class="small muted">&nbsp;${unit} · ${st(k).length} job${st(k).length === 1 ? '' : 's'}</span></div>
        <div class="pd-prog"><i style="width:${Math.round((sum(st(k)) / all) * 100)}%"></i></div></div>`).join('')}</div>`; })()
    : wipRows.length ? `<table class="log pd-list pd-wip"><thead><tr><th>Job</th><th class="num">${unit[0].toUpperCase()}${unit.slice(1)}</th><th>Due${projected ? ' · finish' : ''}</th></tr></thead><tbody>
        ${wipRows.map((j) => `<tr data-pd-job="${esc(j.key)}"><td><b>${esc(j.wo)}</b><div class="small muted">${esc([j.customer, j.what].filter(Boolean).join(' · ') || '—')}</div></td><td class="num">${pdN(j.qty)}</td>
          <td class="small"><span class="${j.deadline && pdAt(j.deadline) < now ? 'pl-late' : ''}">${esc(j.due ? (dayLabel ? dayLabel(j.due) : j.due) : '—')} ${esc(j.deadline ? j.deadline.slice(11, 16) : '')}</span>
            ${projected && j.finish_at ? `<div class="${j.late_minutes > 0 ? 'pl-late' : 'muted'}">finishes ${esc(pdTime(new Date(j.finish_at)))}${j.late_minutes > 0 ? ` · ${pdSpan(j.late_minutes)} late` : ''}</div>` : ''}</td></tr>`).join('')}
        </tbody></table>${running.length > wipRows.length ? `<p class="small muted">and ${running.length - wipRows.length} more running</p>` : ''}` : '<p class="small muted">Nothing running.</p>';
  // ---- coming up: the pending work by due date, status and daily / renewal, summed (as the Power BI table)
  const pend = new Map();
  for (const j of jobs) { const k = `${j.due || '9999'}|${j.status || '—'}|${pdKind(j.prio)}`;
    const g = pend.get(k) || { due: j.due, status: j.status || '—', kind: pdKind(j.prio), qty: 0, jobs: 0, prios: new Set() }; g.qty += j.qty; g.jobs += 1; if (j.prio) g.prios.add(j.prio); pend.set(k, g); }
  const pendRows = [...pend.values()].sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.status.localeCompare(b.status) || a.kind.localeCompare(b.kind));
  const pendDay = (iso) => (iso ? new Date(`${iso}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : 'No due date');
  const comingUp = pendRows.length ? `<div class="kdb-scroll pd-pend"><table class="log pd-pendt"><thead><tr><th>Due date</th><th class="num">${unit[0].toUpperCase()}${unit.slice(1)}</th><th>Status</th><th>Priority</th></tr></thead><tbody>
      ${pendRows.map((g, i) => { const over = g.due && g.due < today; const first = i === 0 || pendRows[i - 1].due !== g.due;
        return `<tr class="pd-duerow ${first && i ? 'pd-daystart' : ''} ${over ? 'pd-over' : g.due === today ? 'pd-today' : ''}" data-pd-due="${esc(g.due || '')}" data-pd-dst="${esc(g.status)}" data-pd-dkind="${g.kind}" title="${esc(`The jobs behind these ${pdN(g.qty)} ${unit}`)}"><td>${first ? `<button type="button" class="link pd-duebtn" data-pd-dueall title="${esc(`Everything due ${pendDay(g.due)}: customers and work orders`)}"><b>${esc(pendDay(g.due))}</b></button>${over ? ' <span class="small pl-late">overdue</span>' : g.due === today ? ' <span class="small muted">today</span>' : ''}` : ''}</td>
          <td class="num" title="${g.jobs} job${g.jobs === 1 ? '' : 's'}"><b>${pdN(g.qty)}</b></td><td>${esc(g.status)}</td><td><span class="pd-kind pd-${g.kind.toLowerCase()}" title="${esc(g.prios.size ? `Priority in the export: ${[...g.prios].join(', ')}` : '')}">${g.kind}</span></td></tr>`; }).join('')}
    </tbody><tfoot><tr><td><b>Total</b></td><td class="num"><b>${pdN(sum(jobs))}</b></td><td colspan="2" class="small muted">${jobs.length} job${jobs.length === 1 ? '' : 's'} · daily ${pdN(sum(jobs.filter((j) => pdKind(j.prio) === 'Daily')))} · renewal ${pdN(sum(jobs.filter((j) => pdKind(j.prio) === 'Renewal')))}</td></tr></tfoot></table></div>`
    : `<p class="small muted">Nothing pending.</p>`;
  // ---- scrap (the KPI wastage)
  const sc = d.scrap; const pct = (x) => (x === null || x === undefined ? '—' : `${(x * 100).toLocaleString('en-GB', { maximumFractionDigits: 2 })}%`);
  const scrapView = half === 'disp' ? '' : `<div class="pd-scrap"><p class="small muted" style="margin:0 0 10px">The KPI wastage${sc?.from ? `, from ${sc.from === 'consumption' ? 'goods consumption' : 'remakes'}` : ''}, as on Operations.</p>
    ${!sc ? '<p class="small muted">The KPI scrap source isn\'t linked (Reporting › KPIs › Sources), so there\'s nothing to show yet.</p>' : `
      <div class="pd-figs"><div><div class="pd-fig-l">${esc(sc.label)}</div><div class="pd-fig-v">${pdN(sc.month)}</div><div class="small muted">cards scrapped</div></div>
        <div><div class="pd-fig-l">Scrap rate</div><div class="pd-fig-v">${pct(sc.rate)}</div><div class="small ${sc.rate !== null && sc.rate_prev !== null ? (sc.rate > sc.rate_prev ? 'pl-late' : 'pl-ok') : 'muted'}">${sc.rate_prev !== null && sc.rate_prev !== undefined ? `last month ${pct(sc.rate_prev)}` : 'of the cards persoed'}</div></div>
        <div><div class="pd-fig-l">Latest data</div><div class="pd-fig-v pd-fig-s">${sc.latest ? esc(new Date(`${sc.latest}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })) : '—'}</div><div class="small muted">${sc.source?.modified ? `file of ${esc(fmtDateTime(sc.source.modified))}` : 'as last read'}</div></div></div>
      <div class="pd-sub small muted">Scrap a day, last 14 days</div>
      ${pdBars(sc.days.map((x) => ({ label: String(new Date(`${x.day}T12:00`).getDate()), value: x.scrap, tip: `${new Date(`${x.day}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}: ${pdN(x.scrap)} scrapped${x.persoed ? ` of ${pdN(x.persoed)} persoed (${pct(x.scrap / x.persoed)})` : ''}` })), { height: 120, unit: 'scrapped' })}
      <div class="pd-two">${[['Customers this month', sc.customers], ['Causes this month', sc.causes]].map(([t, l]) => `<div><div class="pd-sub small muted">${t}</div>${l.length ? `<table class="log small"><tbody>${l.map((x) => `<tr><td>${esc(x.name)}</td><td class="num"><b>${pdN(x.qty)}</b></td></tr>`).join('')}</tbody></table>` : '<p class="small muted">None.</p>'}</div>`).join('')}</div>`}</div>`;
  // the scrap tile: the latest day's scrap (the KPI data runs a day or so behind), its share, and the month
  const lastDay = sc ? [...sc.days].reverse().find((x) => x.scrap > 0) || null : null;
  const dShort = (iso) => new Date(`${iso}T12:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const scrapTile = half === 'disp' ? '' : `<button type="button" class="kdb-tile pl-tile-click pd-scraptile" data-pd-scrap title="Open the scrap: the month, 14 days, customers and causes">
      <div class="kdb-tile-l">Scrap${lastDay ? ` · ${esc(dShort(lastDay.day))}` : ''}</div><div class="kdb-tile-v">${lastDay ? pdN(lastDay.scrap) : '—'}</div>
      <div class="kdb-tile-s">${!sc ? 'source not linked' : `${lastDay && lastDay.persoed ? `${pct(lastDay.scrap / lastDay.persoed)} · ` : ''}month ${pdN(sc.month)} (${pct(sc.rate)})`}</div></button>`;
  const tile = (l, v, s, cls = '') => `<div class="kdb-tile"><div class="kdb-tile-l">${l}</div><div class="kdb-tile-v ${cls}">${v}</div><div class="kdb-tile-s">${s}</div></div>`;
  const d0 = jobs.filter((j) => j.due === today); const d1 = jobs.filter((j) => j.due === tomorrow);

  // ✨ the new layout (trial): the same figures, laid out as the brief's Production › Now — six tiles, the cut-offs
  // still open in one table, capacity by product type, and Running now, Machine load today and the pace beside them;
  // Pending by customer and Coming up below. The handlers further down find the same data-pd-* hooks.
  const pdNowNl = () => {
    const warnSym = '<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4M12 17v.5"/></svg>';
    const okSym = '<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg>';
    const tileNl = (l, v, sub, { warn = false, ok = false, attrs = '', tag = 'div' } = {}) => `<${tag} class="nl-kpi ${warn ? 'warn' : ''} ${ok ? 'ok' : ''}" ${attrs}><span class="nl-kpi-l">${l}</span><span class="nl-kpi-v">${warn ? warnSym : ''}${v}</span><span class="nl-kpi-s">${sub}</span></${tag}>`;
    const d0l = lateOf(d0); const d1l = lateOf(d1);
    const tiles = [
      tileNl(half === 'disp' ? 'Ready to dispatch' : 'In progress', pdN(sum(running)), `${unit} · ${running.length} job${running.length === 1 ? '' : 's'} ${half === 'disp' ? 'ready' : 'running'}`),
      tileNl('Due today', pdN(sum(d0)), `open · ${projected && d0l.length ? `${d0l.length} projected late` : `${pdN(sum(d.done.today))} done`}`, { warn: projected && d0l.length > 0 }),
      tileNl('Due tomorrow', pdN(sum(d1)), `open · ${projected && d1l.length ? `${d1l.length} projected late` : `${pdN(sum(d.done.tomorrow))} done ahead`}`, { warn: projected && d1l.length > 0 }),
      tileNl('Overdue', pdN(sum(overdue)), overdue.length ? `${unit} · ${overdue.length} job${overdue.length === 1 ? '' : 's'}` : 'nothing past its deadline', { warn: overdue.length > 0, ok: !overdue.length }),
      tileNl('Done today', pdN(d.output.today), `${unit} · ${d.output.jobs_today} job${d.output.jobs_today === 1 ? '' : 's'}`),
      ...(half === 'disp' ? [tileNl('Scrap', '—', 'not counted for dispatch')] : [tileNl(`Scrap${lastDay ? ` · ${esc(dShort(lastDay.day))}` : ''}`, lastDay ? pdN(lastDay.scrap) : '—', !sc ? 'source not linked' : `${lastDay && lastDay.persoed ? `${pct(lastDay.scrap / lastDay.persoed)} · ` : ''}month ${pct(sc.rate)}`,
        { tag: 'button', attrs: 'type="button" data-pd-scrap title="Open the scrap: the month, 14 days, customers and causes"' })]),
    ];
    // the cut-offs, today then tomorrow, in one table; finished ones folded away
    const rows = [];
    for (const [day, done, word] of [[today, d.done.today, 'Today'], [tomorrow, d.done.tomorrow, 'Tomorrow']]) {
      for (const s of cutoffs(day, done)) {
        const o = sum(s.open); const dn = sum(s.done); if (!o && !dn) continue;
        const pc = o + dn ? Math.round((dn / (o + dn)) * 100) : 0; const late = lateOf(s.open);
        const passed = s.time !== '—' && day === today && pdAt(`${day}T${s.time}`) < now && o > 0;
        const ships = [...new Set([...s.open, ...s.done].map((j) => j.shipper).filter(Boolean))];
        rows.push({ label: `${word} ${s.time === '—' ? '(no cut-off)' : s.time}`, o, jobs: s.open.length, dn, pc, late, passed, ships, complete: !o });
      }
    }
    const completed = rows.filter((r) => r.complete).length;
    const state = (r) => (r.complete ? `<span class="nl-good">${okSym}done</span>` : r.passed ? `<span class="nl-amber">${warnSym}passed</span>`
      : !projected ? '' : r.late.length ? `<span class="nl-amber">${warnSym}${r.late.length} late</span>` : `<span class="nl-good">${okSym}on time</span>`);
    const cutTable = rows.length ? `<div class="nl-table-wrap"><table class="nl-table nl-cut"><thead><tr><th>Cut-off</th><th class="num">Open</th><th class="num">Done</th><th style="width:22%">Progress</th><th>Shippers</th>${projected ? '<th>Projected</th>' : ''}</tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.complete ? 'nl-cut-done' : ''} ${!r.complete && (r.passed || r.late.length) ? 'warn' : ''}"><td><b>${esc(r.label)}</b></td>
        <td class="num">${pdN(r.o)} <span class="muted small">· ${r.jobs} job${r.jobs === 1 ? '' : 's'}</span></td><td class="num">${pdN(r.dn)}</td>
        <td><span class="nl-bar ${r.late.length || r.passed ? 'amber' : 'good'}" role="img" aria-label="${r.pc}% done"><span style="width:${r.pc}%"></span></span> ${r.pc}%</td>
        <td class="small">${esc(r.ships.join(', ') || '—')}</td>${projected ? `<td class="nowrap">${state(r)}</td>` : ''}</tr>`).join('')}
      </tbody></table></div>` : `<p class="nl-empty">No ${unit} due today or tomorrow.</p>`;
    // capacity by product type (shown once, here)
    const ms = (src.machines || []).filter((m) => m.active);
    const capRows = (src.capacity_by_type || []).length && (ms.length || src.projected) ? src.capacity_by_type : [];
    const capTable = capRows.length ? `<div class="nl-table-wrap"><table class="nl-table"><thead><tr><th>Type</th><th>Machines</th><th class="num">Speed</th><th class="num">Max a day</th><th class="num">Open</th><th class="num">Days of work</th></tr></thead><tbody>
      ${capRows.map((t) => `<tr><td><b>${esc(t.type)}</b></td><td>${t.machines.length ? esc(t.machines.join(', ')) : `<span class="nl-amber">${warnSym}none runs it</span>`}</td><td class="num">${t.speed ? `${pdN(t.speed)}/h` : '—'}</td>
        <td class="num">${t.max_per_day ? pdN(t.max_per_day) : '—'}</td><td class="num">${pdN(t.cards)}</td><td class="num ${t.days_of_work > 2 ? 'nl-amber' : ''}">${t.days_of_work ?? '—'}</td></tr>`).join('')}</tbody></table></div>` : `<p class="nl-empty">${half === 'disp' ? 'Dispatch has no product types to plan.' : 'No product types with machines for this line yet.'}</p>`;
    // running now
    const runNl = half === 'disp' ? wip : wipRows.length ? `<div class="nl-runs">${wipRows.map((j) => `<button type="button" class="nl-run" data-pd-job="${esc(j.key)}">
        <span class="nl-run-l"><b>${esc(j.wo)}</b><span class="small muted">${esc([j.customer, j.what, `${pdN(j.qty)} ${unit}`].filter(Boolean).join(' · '))}</span></span>
        <span class="nl-run-r small">${projected && j.finish_at ? `<span class="${j.late_minutes > 0 ? 'nl-amber' : ''}">${j.late_minutes > 0 ? warnSym : ''}finishes ${esc(pdTime(new Date(j.finish_at)))}${j.late_minutes > 0 ? ` · ${pdSpan(j.late_minutes)} late` : ''}</span>` : ''}
          <span class="muted">due ${esc(j.due ? (dayLabel ? dayLabel(j.due) : j.due) : '—')} ${esc(j.deadline ? j.deadline.slice(11, 16) : '')}</span></span></button>`).join('')}</div>
        ${running.length > wipRows.length ? `<p class="small muted">and ${running.length - wipRows.length} more running</p>` : ''}` : '<p class="nl-empty">Nothing running.</p>';
    // machine load today: today's booked share of each machine's working time, and how far ahead it's booked
    const loads = new Map((src.machine_load || []).map((l) => [l.id, l]));
    const day0 = Object.keys(src.available || {}).filter((x) => src.available[x] > 0).sort()[0];
    const mload = half !== 'perso' || !ms.length || !day0 ? `<section class="nl-card nl-fx nl-fx-load"><div class="nl-card-h"><h2>Machine load today</h2></div><div class="nl-fx-b"><p class="nl-empty">${half === 'perso' ? 'No machines or working time set up yet.' : 'Planned per machine for Perso only.'}</p></div></section>`
      : `<section class="nl-card nl-fx nl-fx-load"><div class="nl-card-h"><h2>Machine load ${day0 === today ? 'today' : esc(dayLabel ? dayLabel(day0) : day0)}</h2><div class="nl-card-r"><a href="#" data-nl-pl-sched>Open schedule</a></div></div>
      <div class="nl-fx-b nl-mload">${ms.map((m) => { const l = loads.get(m.id) || { days: {} }; const p0 = src.available[day0] ? Math.round(((l.days?.[day0]?.minutes || 0) / src.available[day0]) * 100) : 0; const lvl = p0 >= 95 ? 'full' : p0 >= 70 ? 'tight' : 'room';
        return `<div class="nl-ml-row" title="${esc(`${m.name}: ${p0}% of today's working time booked (${lvl === 'full' ? 'full' : lvl === 'tight' ? 'tight' : 'room'})`)}"><span class="nl-ml-n"><b>${esc(m.name)}</b> <span class="muted small">${esc(m.types || m.match || '')}</span></span>
          <span class="nl-bar ${lvl}" role="img" aria-label="${p0}% booked, ${lvl}"><span style="width:${Math.min(100, p0)}%"></span></span><span class="num">${p0}%</span>
          <span class="small muted">${l.until ? `to ${esc(new Date(l.until).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}` : 'free'}</span></div>`; }).join('')}</div></section>`;
    // the pace, last working days (the backlog's catch-up figures)
    const cu = src.backlog?.catch_up; const net = cu?.basis_days ? (cu.rate || 0) - (cu.demand || 0) : null;
    const pace = `<button type="button" class="nl-card nl-pace-card nl-fx nl-fx-pace" data-nl-history title="Done per day, on time, lead time and the latest finished">
      <span class="nl-card-h"><span class="nl-h2">${cu?.basis_days ? `Pace, last ${cu.basis_days} working day${cu.basis_days === 1 ? '' : 's'}` : 'Done and on time'}</span><span class="nl-card-r nl-link-t">Done per day ›</span></span>
      ${cu?.basis_days ? `<span class="nl-pace"><b>${pdN(cu.rate)}</b> <span class="muted">${unit} done a day</span></span>
      <span>${pdN(cu.demand)} due a day · <b class="${net >= 0 ? 'nl-good' : 'nl-amber'}">${net >= 0 ? `${pdN(net)} ahead` : `${warnSym}${pdN(-net)} behind`}</b></span>` : `<span class="muted">${unit[0].toUpperCase()}${unit.slice(1)} done per day, on time and the latest finished</span>`}</button>`;
    return `<div class="nl-now nl-fix">
      <div class="nl-kpis" style="--n:${tiles.length}">${tiles.join('')}</div>
      <div class="nl-fix-top">
        <section class="nl-card nl-fx nl-fx-cut"><div class="nl-card-h"><h2>Cut-offs still open</h2>${completed ? `<div class="nl-card-r"><button type="button" class="nl-link" data-nl-cut-done aria-pressed="false">Show ${completed} completed cut-off${completed === 1 ? '' : 's'}</button></div>` : ''}</div>
          <div class="nl-fx-b">${cutTable}</div></section>
        <section class="nl-card nl-fx nl-fx-run"><div class="nl-card-h"><h2>${half === 'disp' ? 'Where the work is' : 'Running now'}</h2><div class="nl-card-r small muted">${half === 'disp' ? `${pdN(sum(jobs))} ${unit} open` : `${pdN(sum(queued))} queued · ${queued.length} job${queued.length === 1 ? '' : 's'}`}</div></div><div class="nl-fx-b">${runNl}</div></section>
        ${pace}
      </div>
      <div class="nl-fix-bottom">
        <section class="nl-card nl-fx nl-fx-cust"><div class="nl-card-h"><h2>Pending by customer</h2><div class="nl-card-r"><span class="small muted" data-pd-custsub>${custHead()}</span>
          <span class="pd-kfilter" role="group" aria-label="Daily or renewal">${KINDS.map((k) => `<button type="button" class="pd-chip ${custKind === k ? 'on' : ''}" data-pd-kind="${k}">${k || 'All'}</button>`).join('')}</span></div></div>
          <div class="nl-fx-b" data-pd-custbody>${custChart(custKind).html}</div></section>
        <section class="nl-card nl-fx nl-fx-due"><div class="nl-card-h"><h2>Coming up</h2><div class="nl-card-r"><a href="#" data-pd-jobs>Open the queue</a></div></div><div class="nl-fx-b">${comingUp}</div></section>
      </div>
      <div class="nl-fix-low">
        <section class="nl-card nl-fx nl-fx-cap"><div class="nl-card-h"><h2>Capacity by product type</h2></div><div class="nl-fx-b">${capTable}</div></section>
        ${mload}
      </div></div>`;
  };
  const nlNow = typeof nlOn === 'function' && nlOn();
  el.innerHTML = nlNow ? pdNowNl() : `<div class="kdb-tiles pl-tiles pd-tiles">
      ${tile(half === 'disp' ? 'Ready to dispatch' : 'In progress', pdN(sum(running)), `${unit} · ${running.length} job${running.length === 1 ? '' : 's'} ${half === 'disp' ? 'ready' : 'running'}`)}
      ${tile(half === 'disp' ? 'Waiting' : 'Queued', pdN(sum(queued)), `${unit} · ${queued.length} job${queued.length === 1 ? '' : 's'}`)}
      ${tile('Due today (D+0)', pdN(sum(d0)), `${unit} open · ${pdN(sum(d.done.today))} done${projected && lateOf(d0).length ? ` · <span class="pl-late">${lateOf(d0).length} projected late</span>` : ''}`, d0.length ? 'kdb-warn' : 'kdb-ok')}
      ${tile('Due tomorrow (D+1)', pdN(sum(d1)), `${unit} open · ${pdN(sum(d.done.tomorrow))} done ahead${projected && lateOf(d1).length ? ` · <span class="pl-late">${lateOf(d1).length} projected late</span>` : ''}`)}
      ${tile('Overdue', pdN(sum(overdue)), `${unit} · ${overdue.length} job${overdue.length === 1 ? '' : 's'}`, overdue.length ? 'kdb-bad' : 'kdb-ok')}
      ${tile('Done today', pdN(d.output.today), `${unit} · ${d.output.jobs_today} job${d.output.jobs_today === 1 ? '' : 's'}`)}
      ${scrapTile}
    </div>
    <div class="pd-grid pd-top">
      <div class="card pd-card"><h3 class="pl-h">Due by cut-off <span class="muted small">— today and tomorrow at each cut-off: still open, and already done</span></h3>
        ${dueTable}</div>
      <div class="card pd-card"><h3 class="pl-h">${half === 'disp' ? 'Where the work is' : 'In progress'} <span class="muted small">— ${half === 'disp' ? `${pdN(sum(jobs))} ${unit} open` : `${pdN(sum(running))} ${unit}`}</span></h3>${wip}</div>
    </div>
    <div class="pd-grid">
      <div class="card pd-card"><h3 class="pl-h pd-custh">Pending by customer <span class="muted small" data-pd-custsub>— ${custHead()}</span>
        <span class="pd-kfilter" role="group" aria-label="Daily or renewal">${KINDS.map((k) => `<button type="button" class="pd-chip ${custKind === k ? 'on' : ''}" data-pd-kind="${k}">${k || 'All'}</button>`).join('')}</span></h3>
        <div data-pd-custbody>${custChart(custKind).html}</div></div>
      <div class="card pd-card"><h3 class="pl-h">Coming up <span class="muted small">— pending ${unit} by due date, status and daily or renewal</span></h3>${comingUp}</div>
    </div>
    <p class="small muted">The full list of jobs, with pinning and each job's detail, is in <a href="#" data-pd-jobs>Jobs</a>.</p>`;
  el.querySelectorAll('[data-pd-job]').forEach((r) => { r.onclick = () => onJob?.(r.dataset.pdJob); });
  // the jobs behind a figure, in a pop-up: chips by status (and, for a day, by customer), each job opening its work order
  const jobsPop = (title, sub, mine, { only = '', byCust = false } = {}) => {
    let sel = only || ''; let csel = '';
    const draw = () => {
      const inC = mine.filter((j) => !csel || (j.customer || '—') === csel);
      const list = inC.filter((j) => !sel || stOf(j) === sel).sort((a, b) => String(a.deadline || a.due || '9').localeCompare(String(b.deadline || b.due || '9')));
      const chip = (st, n) => `<button type="button" class="pd-chip ${sel === st ? 'on' : ''}" data-pd-sel="${esc(st)}">${st ? `<i class="pd-key pd-st${slot(st)}"></i>` : ''}${esc(st || 'All')} <b>${pdN(n)}</b></button>`;
      const custs = byCust ? [...mine.reduce((m, j) => m.set(j.customer || '—', (m.get(j.customer || '—') || 0) + j.qty), new Map())].sort((a, b) => b[1] - a[1]) : [];
      const cchip = (c, n) => `<button type="button" class="pd-chip ${csel === c ? 'on' : ''}" data-pd-csel="${esc(c)}">${esc(c || 'All customers')} <b>${pdN(n)}</b></button>`;
      $('#pd-cj').innerHTML = `${custs.length > 1 ? `<div class="pd-chips pd-cchips">${cchip('', sum(mine))}${custs.map(([c, n]) => cchip(c, n)).join('')}</div>` : ''}
        <div class="pd-chips">${chip('', sum(inC))}${statuses.filter((st) => inC.some((j) => stOf(j) === st)).map((st) => chip(st, sum(inC.filter((j) => stOf(j) === st)))).join('')}</div>
        <div class="kdb-scroll pd-cjs"><table class="log pd-list"><thead><tr><th>Job</th>${byCust ? '<th>Customer</th>' : ''}<th class="num">${unit[0].toUpperCase()}${unit.slice(1)}</th><th>Status</th><th>Due</th><th>Priority</th>${projected ? '<th>Finishes</th>' : ''}</tr></thead><tbody>
          ${list.map((j) => { const over = j.deadline ? pdAt(j.deadline) < now : j.due && j.due < today;
            return `<tr data-pd-open="${esc(j.key)}" title="Open the work order"><td><b>${esc(j.wo)}</b>${j.what ? `<div class="small muted">${esc(j.what)}</div>` : ''}</td>${byCust ? `<td>${esc(j.customer || '—')}</td>` : ''}<td class="num">${pdN(j.qty)}</td>
              <td><i class="pd-key pd-st${slot(stOf(j))}"></i>${esc(j.status || 'No status')}</td><td class="small ${over ? 'pl-late' : ''}">${esc(j.due ? (dayLabel ? dayLabel(j.due) : j.due) : '—')} ${esc(j.deadline ? j.deadline.slice(11, 16) : '')}</td>
              <td><span class="pd-kind pd-${pdKind(j.prio).toLowerCase()}">${pdKind(j.prio)}</span></td>
              ${projected ? `<td class="small ${j.late_minutes > 0 ? 'pl-late' : ''}">${j.finish_at ? `${esc(pdTime(new Date(j.finish_at)))}${j.late_minutes > 0 ? ` · ${pdSpan(j.late_minutes)} late` : ''}` : j.unplanned ? 'not planned' : '—'}</td>` : ''}</tr>`; }).join('')}
        </tbody><tfoot><tr><td><b>Total</b></td>${byCust ? '<td></td>' : ''}<td class="num"><b>${pdN(sum(list))}</b></td><td colspan="${projected ? 4 : 3}" class="small muted">${list.length} job${list.length === 1 ? '' : 's'}</td></tr></tfoot></table></div>`;
      $$('#pd-cj [data-pd-sel]').forEach((b) => { b.onclick = () => { sel = b.dataset.pdSel; draw(); }; });
      $$('#pd-cj [data-pd-csel]').forEach((b) => { b.onclick = () => { csel = b.dataset.pdCsel; draw(); }; });
      $$('#pd-cj [data-pd-open]').forEach((r) => { r.onclick = () => { closeModal(); onJob?.(r.dataset.pdOpen); }; });
    };
    openModal(`<div class="modal-head"><h2 style="margin:0">${title} <span class="muted small" style="font-weight:400">— ${sub}</span></h2><button class="icon" data-action="close-modal">✕</button></div><div id="pd-cj"></div>`, { wide: true });
    draw();
  };
  const custJobs = (cust, only) => {
    const mine = jobs.filter((j) => (j.customer || '—') === cust && (!custKind || pdKind(j.prio) === custKind));
    jobsPop(esc(cust), `${pdN(sum(mine))} ${unit} pending, ${mine.length} job${mine.length === 1 ? '' : 's'}`, mine, { only });
  };
  // Coming up: a day (its date), or one of its rows (a status, daily or renewal), with the customers and work orders in it
  const dueJobs = (due, status, kind) => {
    const day = jobs.filter((j) => (j.due || '') === due); const mine = kind ? day.filter((j) => pdKind(j.prio) === kind) : day;
    const custN = new Set(mine.map((j) => j.customer || '—')).size;
    jobsPop(`${esc(pendDay(due || null))}${due && due < today ? ' <span class="small pl-late">overdue</span>' : due === today ? ' <span class="small muted">today</span>' : ''}`,
      `${kind ? `${kind.toLowerCase()}, ` : ''}${pdN(sum(mine))} ${unit} due, ${mine.length} job${mine.length === 1 ? '' : 's'} for ${custN} customer${custN === 1 ? '' : 's'}`, mine, { only: status ? (stOf(mine.find((j) => (j.status || '—') === status) || {}) || '') : '', byCust: true });
  };
  el.querySelectorAll('[data-pd-due]').forEach((r) => { r.onclick = (e) => { const all = !!e.target.closest('[data-pd-dueall]'); dueJobs(r.dataset.pdDue, all ? '' : r.dataset.pdDst, all ? '' : r.dataset.pdDkind); }; });
  const bindCust = () => el.querySelectorAll('[data-pd-cust]').forEach((r) => { r.onclick = (e) => custJobs(r.dataset.pdCust, e.target.closest('[data-pd-st]')?.dataset.pdSt); });
  bindCust();
  // All / Daily / Renewal: redraws the chart only, and is remembered for this line while the page is open
  el.querySelectorAll('[data-pd-kind]').forEach((b) => { b.onclick = () => { custKind = b.dataset.pdKind; PD_CUSTKIND[half] = custKind;
    el.querySelectorAll('[data-pd-kind]').forEach((x) => x.classList.toggle('on', x === b));
    el.querySelector('[data-pd-custbody]').innerHTML = custChart(custKind).html; el.querySelector('[data-pd-custsub]').textContent = nlNow ? custHead() : `— ${custHead()}`; bindCust(); }; });
  el.querySelector('[data-pd-scrap]')?.addEventListener('click', () => openModal(`<div class="modal-head"><h2 style="margin:0">Scrap</h2><button class="icon" data-action="close-modal">✕</button></div>${scrapView}`, { wide: true }));
  el.querySelector('[data-pd-jobs]')?.addEventListener('click', (e) => { e.preventDefault(); document.querySelector('.pl-views [data-pl-view="list"]')?.click(); });
  if (nlNow) {
    el.querySelector('[data-nl-cut-done]')?.addEventListener('click', (e) => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', String(on));
      el.querySelector('.nl-cut')?.classList.toggle('show-done', on); const n = el.querySelectorAll('.nl-cut-done').length; e.currentTarget.textContent = on ? `Hide ${n} completed cut-off${n === 1 ? '' : 's'}` : `Show ${n} completed cut-off${n === 1 ? '' : 's'}`; });
    el.querySelector('[data-nl-pl-sched]')?.addEventListener('click', (e) => { e.preventDefault(); if (typeof nlPlGo === 'function') nlPlGo({ tab: 'schedule', sub: 'plan', view: 'gantt' }); });
    el.querySelector('[data-nl-history]')?.addEventListener('click', () => { if (typeof nlPlHistoryPop === 'function') nlPlHistoryPop(half); });
  }
}
