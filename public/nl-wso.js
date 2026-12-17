'use strict';
// ✨ The new layout (trial), brief 6.15: Production › Insights › What stands out as one screen, in place of the
// dozen sections stacked down today's page (planLearnHtml in planlearn.js, still what the classic layout draws).
//   top:    Plan accuracy (the three ways side by side, the closest marked, the button that uses it) · Runs vs plan ·
//           Set-up a run · Remakes. Runs, cards and days go to the header; the anomalies left out beside the period.
//   left:   every finding as one short line with its type (Plan, Time, Customer, Cards, Machine, Quality), pills to
//           filter by type. The figures that were in brackets show beside the table once the finding is picked.
//   right:  Look closer: Breakdown (Customer, Machine, Shift, Weekday, Job size, Week), Exceptions (four lists) or
//           Tune the plan (speeds, OEE, Matching speeds, with Apply). Picking a finding switches it to the view that
//           explains it and marks the rows behind it. "Open in full" opens the drill panel on the same grouping.
//   below:  Week by week, cards an hour with pace under each week; weeks a finding is about are marked.
// Every figure is the server's (src/planlearn.js learn(); the findings carry labels for this: tag, short, figures,
// look, weeks, anomaly). The buttons that change something are the page's own (data-pll-*), so planLearnClick
// does exactly what it did. Only while the trial is on.

const nwOn = () => typeof nlOn === 'function' && nlOn();
const NW_TAGS = ['Plan', 'Time', 'Customer', 'Cards', 'Machine', 'Quality'];
const NW_BY = [['customer', 'Customer'], ['machine', 'Machine'], ['shift', 'Shift'], ['weekday', 'Weekday'], ['size', 'Job size'], ['week', 'Week']];
const NW_EXC = [['cards', 'Cards unlike their kind'], ['long', 'Jobs that ran long'], ['remakes', 'Remakes'], ['late', 'Late']];
let nw = null; // { L, tag, sel, mode, by, exc, tune }

const nwWeek = (d) => { const dt = new Date(`${d}T12:00`); return `${dt.getDate()}/${dt.getMonth() + 1}`; };
const nwSeg = (items, value, attr, label) => `<div class="nl-seg" role="radiogroup" aria-label="${esc(label)}">${items.map(([k, l]) => `<button type="button" role="radio" aria-checked="${k === value}" ${attr}="${esc(k)}">${l}</button>`).join('')}</div>`;

// ---- the screen ------------------------------------------------------------------------------------------
function nwHtml(L) {
  if (!nw || nw.days !== L.days) nw = { tag: 'all', sel: null, mode: store.get('nwMode', 'breakdown'), by: store.get('nwBy', 'shift'), exc: store.get('nwExc', 'cards'), tune: 'speeds' };
  nw.L = L; nw.days = L.days;
  if (nw.sel !== null && !L.findings[nw.sel]) nw.sel = null;
  // the old row: kept (hidden by the head) for the period buttons and the actions the head puts in ⋯
  const pick = `<div class="seg">${PLL.days.map(([d, l]) => `<button type="button" data-pll-days="${d}" class="${d === L.days ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const views = `<div class="row pl-views">${pick}
    <span class="nw-fresh" hidden>${pllN(L.runs.used)} runs · ${pllN(L.runs.cards)} cards · ${pllN(L.runs.days)} days</span>
    <span class="nw-anom" hidden>${L.runs.anomalies ? `${pllN(L.runs.anomalies)} anomal${L.runs.anomalies === 1 ? 'y' : 'ies'} left out` : ''}</span>
    ${L.runs.anomalies ? '<button type="button" data-anom-export>Export the anomalies to Excel</button>' : ''}
    <button type="button" data-pll-explode='{"by":"customer"}'>Explode: open the runs up</button><button type="button" data-pll="xlsx">Export to Excel</button></div>`;
  if (!L.runs.used) {
    return `${views}<section class="nl-card nw-empty"><h2>Nothing to learn from yet</h2>
      <p>This learns from the runs in the Production timing reports: link the perso report in Config, and the planning setup is compared with what really ran.
      ${L.runs.total ? `There ${L.runs.total === 1 ? 'is 1 run' : `are ${pllN(L.runs.total)} runs`} in this window, all set aside as anomalies.` : 'There are no runs in this window: try a longer one.'}</p></section>`;
  }
  return `${views}<div class="nw">
    ${nwStrip(L)}
    <div class="nw-grid">
      <section class="nl-card nw-finds" aria-labelledby="nw-finds-h">${nwFinds()}</section>
      <div class="nw-right">
        <section class="nl-card nw-look" aria-labelledby="nw-look-h">${nwLook()}</section>
        <section class="nl-card nw-weeks" aria-labelledby="nw-weeks-h">${nwWeeks()}</section>
      </div>
    </div>
    <p class="nw-foot">Learned from the runs between ${esc(fmtDateTime(L.runs.first))} and ${esc(fmtDateTime(L.runs.last))}, anomalies left out. Nothing changes in Config until you apply it; each change is in the activity log and can be set back in Config.</p>
  </div>`;
}

// the top strip: Plan accuracy (the three ways, the closest marked, the button that uses it), then three tiles
function nwStrip(L) {
  const A = L.accuracy;
  const ways = [['now', 'As set up now', A.now], ['learned', 'Learned + OEE', A.learned], ['items', 'Card by card', A.items]].filter(([, , a]) => a);
  const best = ways.reduce((b, w) => (!b || w[2].within > b[2].within ? w : b), null);
  const toApply = L.speeds.filter((s) => s.suggest && s.confidence !== 'low');
  const act = L.learned_on ? `<div class="nw-acc-act"><span class="nw-inuse">${nlSym('ok')}Card by card is in use</span><button type="button" class="nl-btn" data-pll="learned-off">Go back to the speeds and OEE</button></div>`
    : best?.[0] === 'items' ? '<div class="nw-acc-act"><button type="button" class="nl-btn nl-primary-s" data-pll="learned-on">Use card by card</button></div>'
      : best?.[0] === 'learned' && toApply.length ? `<div class="nw-acc-act"><button type="button" class="nl-btn nl-primary-s" data-nw-go="tune">Use the learned speeds</button></div>`
        : '<div class="nw-acc-act"><span class="nw-sub">the setup as it is is the closest</span></div>';
  const bias = A.now?.bias;
  const tile = (label, value, sub, cls = '') => `<div class="nl-card nw-tile"><div class="nw-tl">${label}</div><div class="nw-tv ${cls}">${value}</div><div class="nw-sub">${sub}</div></div>`;
  return `<div class="nw-strip">
    <div class="nl-card nw-acc"><div class="nw-acc-h"><div class="nw-tl"><b>Plan accuracy</b></div><div class="nw-sub">runs planned within 25% of what they took</div></div>
      <div class="nw-ways">${ways.map(([k, l, a]) => `<div class="nw-way ${best && k === best[0] ? 'best' : ''}" title="typical miss ${pllN(a.typical_miss)}%"><span class="nw-tl">${l}</span><b>${pllN(a.within)}%${best && k === best[0] ? `${nlSym('ok')}<span class="nl-sr"> the closest</span>` : ''}</b></div>`).join('')}</div>
      ${act}</div>
    ${tile('Runs vs plan', bias === null || bias === undefined ? '—' : `${bias > 0 ? '+' : ''}${pllN(bias)}%`, 'typical run against its planned time', bias !== null && bias !== undefined && Math.abs(bias) >= 15 ? 'warn' : '')}
    ${tile('Set-up a run', L.setup.all === null ? '—' : `${pllN(L.setup.all)} min`, 'before cards flow')}
    ${tile('Remakes', L.runs.cards ? `${pllN((L.runs.remade / L.runs.cards) * 100, 1)}%` : '—', `${pllN(L.runs.remade)} cards`)}
  </div>`;
}

// the findings: pills by type, then one line each
function nwFinds() {
  const F = nw.L.findings;
  const count = (t) => F.filter((f) => f.tag === t).length;
  const pills = [['all', `All <span>${F.length}</span>`], ...NW_TAGS.filter(count).map((t) => [t, `${t} <span>${count(t)}</span>`])];
  const list = F.map((f, i) => [f, i]).filter(([f]) => nw.tag === 'all' || f.tag === nw.tag);
  return `<div class="nw-fh"><h3 id="nw-finds-h">What stands out <span class="nw-n">${F.length}</span></h3><span class="nw-sub">${F.length ? 'select one to see the figures behind it' : ''}</span></div>
    ${F.length ? `<div class="nw-pills" role="group" aria-label="Show by type">${pills.map(([k, l]) => `<button type="button" class="nw-pill" aria-pressed="${nw.tag === k}" data-nw-tag="${k}">${l}</button>`).join('')}</div>
    <ul class="nw-list">${list.map(([f, i]) => `<li><button type="button" class="nw-f ${f.warn ? 'warn' : ''}" aria-pressed="${nw.sel === i}" data-nw-f="${i}">
      <span class="nw-tag">${f.warn ? `${nlSym('warn')}<span class="nl-sr">needs attention: </span>` : ''}${esc(f.tag || '')}</span>
      <span class="nw-ft">${esc(f.short || f.text)}${f.anomaly ? `<span class="nw-why">${esc(f.anomaly.row)}: ${esc(f.anomaly.why)}, check the source</span>` : ''}</span>
      <span class="nw-chev" aria-hidden="true">›</span></button></li>`).join('')}</ul>`
    : '<p class="nl-empty">Nothing stands out in these days.</p>'}`;
}

// what the picked finding marks: its rows (in the view it names) and its weeks
const nwPicked = () => (nw.sel === null ? null : nw.L.findings[nw.sel]);
const nwMarks = (mode, sub) => { const f = nwPicked(); const l = f?.look; if (!l || l.mode !== mode || (l.by || l.list) !== sub) return new Set(); return new Set((l.rows || []).map(String)); };

// Look closer: Breakdown, Exceptions, Tune the plan
function nwLook() {
  const L = nw.L;
  const waiting = L.speeds.filter((s) => s.suggest && s.confidence !== 'low').length + L.oee.filter((o) => o.suggest && o.confidence !== 'low').length + L.matching.customers.filter((c) => c.suggest && c.confidence !== 'low').length;
  const modes = [['breakdown', 'Breakdown'], ['exceptions', 'Exceptions'], ['tune', `Tune the plan${waiting ? ` <span class="nw-n">${waiting}</span>` : ''}`]];
  const full = nwFull();
  let body = '';
  if (nw.mode === 'breakdown') body = nwBreakdown();
  else if (nw.mode === 'exceptions') body = nwExceptions();
  else body = nwTune();
  const f = nwPicked();
  const note = f ? `<p class="nw-note">${f.look?.rows?.length ? `${nlSym('info')}The ${f.look.rows.length === 1 ? 'row' : `${f.look.rows.length} rows`} behind “${esc(f.short)}” ${f.look.rows.length === 1 ? 'is' : 'are'} marked.` : `${nlSym('info')}Behind “${esc(f.short)}”.`}${f.figures?.length ? ` <span class="nw-figs">${f.figures.map(esc).join(' · ')}</span>` : ''}</p>` : '';
  return `<div class="nw-lh"><h3 id="nw-look-h" class="nl-sr">Look closer</h3>${nwSeg(modes, nw.mode, 'data-nw-mode', 'Look closer')}<span class="nw-sp"></span>
    ${full ? `<button type="button" class="nl-link" data-pll-explode="${esc(JSON.stringify(full))}">Open in full</button>` : ''}</div>${body}${note}`;
}
// "Open in full": the drill panel on the same grouping (or the list's own)
function nwFull() {
  if (nw.mode === 'breakdown') return { by: nw.by };
  if (nw.mode === 'exceptions') return ({ cards: { by: 'card' }, long: { by: 'job' }, remakes: { by: 'customer', share: 'remade' }, late: null })[nw.exc];
  return ({ speeds: { by: 'kind' }, oee: { by: 'customer' }, matching: { by: 'customer', source: 'otto' } })[nw.tune];
}

// Breakdown: the drill panel's table, smaller (the same rows' warnings, the same marks for a figure far from the whole)
function nwBreakdown() {
  const L = nw.L; const T = L.overall; const rows = L.patterns[nw.by] || []; const mark = nwMarks('breakdown', nw.by);
  const label = NW_BY.find(([k]) => k === nw.by)?.[1] || '';
  const maxShare = Math.max(1, ...rows.map((r) => r.cards || 0));
  const name = (r) => (nw.by === 'week' ? `Week of ${nwWeek(r.label)}` : r.label);
  // by machine: each machine's usual set-up (under today's machine table) as a column
  const setups = nw.by === 'machine' ? new Map(L.setup.machines.map((m) => [String(m.machine), m.setup])) : null;
  const setupCell = (r) => (setups ? `<td class="num">${setups.has(String(r.label)) ? `${pllN(setups.get(String(r.label)))} min` : '—'}</td>` : '');
  return `${nwSeg(NW_BY, nw.by, 'data-nw-by', 'Break down by')}
    ${rows.length ? `<div class="nd-tablewrap nw-tw"><table class="nd-t nw-t"><caption class="nl-sr">By ${esc(label.toLowerCase())}</caption>
      <thead><tr><th scope="col">${esc(label)}</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Cards</th><th scope="col" class="nd-sharecol">Share of cards</th><th scope="col" class="num">Hours</th><th scope="col" class="num">Cards/h</th><th scope="col" class="num">Pace</th>${setups ? '<th scope="col" class="num" title="Usual time a run takes before cards flow">Set-up</th>' : ''}</tr></thead>
      <tbody>${rows.map((r) => { const bad = ndBad(r, T); const on = mark.has(String(r.label)); const far = ndFar(r, T, 'pace');
        return `<tr class="${bad ? 'warn' : ''} ${on ? 'nw-mark' : ''}">
          <td class="nd-name">${on ? `<span class="nl-sr">marked: </span>` : ''}<b>${esc(name(r))}</b>${r.name ? ` <span class="nd-nm">${esc(r.name)}</span>` : ''}${bad ? `<div class="nl-why">${nlSym('warn')}${esc(bad)}</div>` : ''}</td>
          <td class="num">${pllN(r.runs)}</td><td class="num"><b>${pllN(r.cards)}</b></td>
          <td class="nd-share"><span class="nd-bar" aria-hidden="true"><span style="width:${((r.cards || 0) / maxShare) * 100}%"></span></span><span class="nd-pct">${T.cards ? `${pllN(((r.cards || 0) / T.cards) * 100, 1)}%` : '—'}</span></td>
          <td class="num">${pllN(r.hours, 1)}</td><td class="num">${pllN(r.per_hour)}</td>
          <td class="num ${far ? 'nd-far' : ''}">${far ? `${nlSym('warn')}<span class="nl-sr">far from the whole: </span>` : ''}${r.pace === null || r.pace === undefined ? '—' : `${pllN(r.pace)}%`}</td>${setupCell(r)}</tr>`; }).join('')}</tbody>
      <tfoot><tr><td><b>All runs</b></td><td class="num"><b>${pllN(T.runs)}</b></td><td class="num"><b>${pllN(T.cards)}</b></td><td></td><td class="num"><b>${pllN(T.hours, 1)}</b></td><td class="num"><b>${pllN(T.per_hour)}</b></td><td class="num"><b>${T.pace === null ? '—' : `${pllN(T.pace)}%`}</b></td>${setups ? `<td class="num">${L.setup.all === null ? '' : `<b>${pllN(L.setup.all)} min</b>`}</td>` : ''}</tr></tfoot>
    </table></div>${({ shift: '<p class="nw-sub">The shifts come from the shift start times in Config. ', size: `<p class="nw-sub">Small runs carry the set-up${L.setup.all ? ` (about ${pllN(L.setup.all)} min)` : ''} on few cards. ` }[nw.by] || '<p class="nw-sub">')}Pace: the time the cards would take at their kind's learned speed ÷ the time they took.</p>` : '<p class="nl-empty">No runs to break down.</p>'}`;
}

// a list in the same table style: [[label, class?], …] heads, rows of cells
const nwTable = (cap, heads, rows, marks = null) => (rows.length ? `<div class="nd-tablewrap nw-tw"><table class="nd-t nw-t"><caption class="nl-sr">${esc(cap)}</caption>
  <thead><tr>${heads.map(([h, c]) => `<th scope="col" class="${c || ''}">${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map(([key, cells]) => `<tr class="${marks?.has(String(key)) ? 'nw-mark' : ''}">${cells.map(([v, c], i) => `<td class="${c || ''}">${i === 0 && marks?.has(String(key)) ? '<span class="nl-sr">marked: </span>' : ''}${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : '<p class="nl-empty">Nothing in this list for these days.</p>');

function nwExceptions() {
  const L = nw.L; const mark = nwMarks('exceptions', nw.exc);
  let t = '';
  if (nw.exc === 'cards') {
    t = nwTable('Cards that run unlike their kind', [['Card (AX)'], ['Customer'], ['Kind'], ['Runs', 'num'], ['Its speed', 'num'], ["Kind's speed", 'num'], ['Relative', 'num']],
      L.cards.map((c) => [c.item, [[`<b>${esc(c.item)}</b>${c.name ? ` <span class="nd-nm">${esc(c.name)}</span>` : ''}`, 'nd-name'], [esc(c.customer || '')], [pllKind(c), 'small'], [pllN(c.runs), 'num'], [`${pllN(c.speed)}/h`, 'num'], [`${pllN(c.kind_speed)}/h`, 'num'], [`<b>${pllN(c.ratio * 100)}%</b>`, `num ${c.ratio < 1 ? 'nw-slow' : 'nw-fast'}`]]]), mark);
    t += '<p class="nw-sub">5 runs or more, a quarter or more off their kind\'s speed. Worth a look: a different material or process than the card database says, or a reason for a tag and a rule.</p>';
  } else if (nw.exc === 'long') {
    t = nwTable('Jobs furthest over their usual time', [['Job'], ['Customer'], ['Started'], ['Runs', 'num'], ['Usual for them', 'num'], ['Took', 'num'], ['Over', 'num']],
      L.overruns.map((o) => [o.job, [[`<b>${esc(o.job)}</b>`, 'nd-name'], [esc(o.customer || '')], [esc(fmtDateTime(o.first)), 'small'], [pllN(o.runs), 'num'], [fmtSpan(o.expected), 'num'], [fmtSpan(o.actual), 'num'], [`<b>${fmtSpan(o.over)}</b>`, 'num nw-slow']]]), mark);
    t += '<p class="nw-sub">All their runs together, against the set-up plus their cards at the customer\'s usual pace: 30 minutes or more over, and under 70% of it.</p>';
  } else if (nw.exc === 'remakes') {
    t = nwTable('Remakes by customer', [['Customer'], ['Cards', 'num'], ['Remade', 'num'], ['Share', 'num']],
      L.remakes.map((r) => [r.customer, [[`<b>${esc(r.customer)}</b>${r.name ? ` <span class="nd-nm">${esc(r.name)}</span>` : ''}`, 'nd-name'], [pllN(r.cards), 'num'], [pllN(r.remade), 'num'], [`${r.pct >= 3 ? `${nlSym('warn')}<span class="nl-sr">high: </span>` : ''}${pllN(r.pct, 1)}%`, `num ${r.pct >= 3 ? 'nd-far' : ''}`]]]), mark);
  } else {
    const rows = [...L.lateness.customer.slice(0, 8).map((x) => ({ ...x, what: 'Customer' })), ...L.lateness.shipper.slice(0, 6).map((x) => ({ ...x, what: 'Shipper' }))];
    t = L.lateness.jobs ? `<p class="nw-sub">${pllN(L.lateness.jobs)} jobs done, ${pllN(L.lateness.late_pct, 1)}% after the cut-off (from the plan history).</p>` : '';
    t += nwTable('Late by customer and shipper', [['Customer or shipper'], ['', ''], ['Jobs', 'num'], ['Late', 'num'], ['Share', 'num'], ['Average late', 'num']],
      rows.map((x) => [x.label, [[`<b>${esc(x.label)}</b>${x.name ? ` <span class="nd-nm">${esc(x.name)}</span>` : ''}`, 'nd-name'], [x.what, 'small nw-sub'], [pllN(x.jobs), 'num'], [pllN(x.late), 'num'], [`${x.late_pct >= 10 ? `${nlSym('warn')}<span class="nl-sr">high: </span>` : ''}${pllN(x.late_pct, 1)}%`, `num ${x.late_pct >= 10 ? 'nd-far' : ''}`], [x.avg_late ? fmtSpan(x.avg_late) : '—', 'num']]]), mark);
  }
  const n = { cards: L.cards.length, long: L.overruns.length, remakes: L.remakes.length, late: L.lateness.customer.length + L.lateness.shipper.length };
  return `${nwSeg(NW_EXC.map(([k, l]) => [k, `${l}${n[k] ? ` <span class="nw-n">${n[k]}</span>` : ''}`]), nw.exc, 'data-nw-exc', 'Which exceptions')}${t}`;
}

function nwTune() {
  const L = nw.L;
  const sp = L.speeds.filter((s) => s.suggest && s.confidence !== 'low'); const oe = L.oee.filter((o) => o.suggest && o.confidence !== 'low'); const mt = L.matching.customers.filter((c) => c.suggest && c.confidence !== 'low');
  const lists = [['speeds', `Speeds by kind of card${sp.length ? ` <span class="nw-n">${sp.length}</span>` : ''}`], ['oee', `OEE by customer${oe.length ? ` <span class="nw-n">${oe.length}</span>` : ''}`], ...(L.matching.runs ? [['matching', `Matching speeds${mt.length ? ` <span class="nw-n">${mt.length}</span>` : ''}`]] : [])];
  if (!lists.some(([k]) => k === nw.tune)) nw.tune = 'speeds';
  const mark = nwMarks('tune', nw.tune);
  const asPlanned = `<span class="nw-ok">${nlSym('ok')}as planned</span>`;
  let t = '';
  if (nw.tune === 'speeds') {
    t = nwTable('Speeds by kind of card', [['Kind of card'], ['Runs', 'num'], ['Learned', 'num'], ['Usual range', 'num'], ['Planned now', 'num'], ['Change', 'num'], ['Confidence'], ['<span class="nl-sr">Apply</span>']],
      L.speeds.map((s) => [s.key, [[pllKind(s), 'nd-name'], [pllN(s.runs), 'num'], [`<b>${pllN(s.speed)}/h</b>`, 'num'], [`${pllN(s.p25)}–${pllN(s.p75)}`, 'num nw-sub'], [s.current ? `${pllN(s.current)}/h` : '—', 'num'], [pllChange(s.change), 'num'], [pllConf(s.confidence)],
        [s.suggest ? `<button type="button" class="nl-btn" data-pll-speed="${esc(JSON.stringify({ type: s.type, material: s.material, sides: s.sides, speed: s.speed }))}">Apply ${pllN(s.speed)}/h</button>` : asPlanned]]]), mark);
    t += `<div class="nw-applyrow">${sp.length ? `<button type="button" class="nl-btn nl-primary-s" data-pll="speeds">Apply the ${sp.length} confident speed${sp.length === 1 ? '' : 's'}</button>` : ''}<span class="nw-sub">Running speed once a run is going. Applying adds or updates the speed rule for that kind of card in Config; low-confidence rows are left for you to judge.</span></div>`;
  } else if (nw.tune === 'oee') {
    t = nwTable('Estimated OEE by customer', [['Customer'], ['Runs', 'num'], ['Measured', 'num'], ['Planned now', 'num'], ['Confidence'], ['<span class="nl-sr">Apply</span>']],
      L.oee.map((o) => [o.customer, [[`<b>${esc(o.customer)}</b>${o.name ? ` <span class="nd-nm">${esc(o.name)}</span>` : ''}${o.over ? '<div class="nw-sub">quicker than the speeds: they may be set low</div>' : ''}`, 'nd-name'], [pllN(o.runs), 'num'], [`<b>${pllN(o.oee, 1)}%</b>`, 'num'], [o.current === null ? '—' : `${pllN(o.current)}%${o.current_from === 'default' ? ' <span class="nw-sub">default</span>' : ''}`, 'num'], [pllConf(o.confidence)],
        [o.suggest ? `<button type="button" class="nl-btn" data-pll-oee="${esc(o.customer)}" data-pct="${o.suggested}">Apply ${o.suggested}%</button>` : asPlanned]]]), mark);
    t += `<div class="nw-applyrow">${oe.length ? `<button type="button" class="nl-btn nl-primary-s" data-pll="oees">Apply the ${oe.length} confident OEE figure${oe.length === 1 ? '' : 's'}</button>` : ''}<span class="nw-sub">${sp.length ? `${nlSym('warn')}Apply the speeds first: OEE is measured against the speeds as they are now.` : 'Measured against the speeds as they are now: the time the runs would take ÷ the time they took.'}</span></div>`;
  } else {
    t = nwTable('Matching speeds by customer', [['Customer'], ['Runs', 'num'], ['Learned', 'num'], ['Planned now', 'num'], ['Change', 'num'], ['Confidence'], ['<span class="nl-sr">Apply</span>']],
      L.matching.customers.map((c) => [c.customer, [[`<b>${esc(c.customer)}</b>${c.name ? ` <span class="nd-nm">${esc(c.name)}</span>` : ''}`, 'nd-name'], [pllN(c.runs), 'num'], [`<b>${pllN(c.speed)}/h</b>`, 'num'], [c.current ? `${pllN(c.current)}/h` : c.machine_avg ? `${pllN(c.machine_avg)}/h <span class="nw-sub">machines</span>` : '—', 'num'], [pllChange(c.change), 'num'], [pllConf(c.confidence)],
        [c.suggest ? `<button type="button" class="nl-btn" data-pll-otto="${esc(c.customer)}" data-speed="${c.speed}">Apply ${pllN(c.speed)}/h</button>` : asPlanned]]]), mark);
    t += mt.length ? `<div class="nw-applyrow"><button type="button" class="nl-btn nl-primary-s" data-pll="ottos">Apply the ${mt.length} confident Matching speed${mt.length === 1 ? '' : 's'}</button></div>` : '';
  }
  return `${nwSeg(lists, nw.tune, 'data-nw-tune', 'What to tune')}${t}`;
}

// Week by week: cards an hour (bars), pace under each; the weeks a finding is about are marked
function nwWeeks() {
  const W = nw.L.patterns.week; const f = nwPicked(); const marked = new Set(f?.weeks || (f?.look?.by === 'week' ? f.look.rows : []) || []);
  // a week far off the others in pace (2× the middle week or half of it: bad rows in it), as the server judges it,
  // or at 3× the middle week's cards an hour (the drill panel's rule); the bars are sized on the other weeks
  const midOf = (k) => [...W.map((w) => w[k] || 0)].sort((a, b) => a - b)[Math.floor(W.length / 2)];
  const mid = midOf('pace'); const midH = midOf('per_hour');
  const odd = (w) => W.length >= 3 && ((mid > 0 && w.pace && (w.pace >= mid * 2 || w.pace <= mid / 2)) || (midH > 0 && (w.per_hour || 0) >= midH * 3));
  const max = Math.max(1, ...W.filter((w) => !odd(w)).map((w) => w.per_hour || 0));
  return `<div class="nw-fh"><h3 id="nw-weeks-h">Week by week</h3><span class="nw-sub">cards an hour, pace underneath${marked.size ? ` · ${marked.size} week${marked.size === 1 ? '' : 's'} marked` : ''}</span></div>
    ${W.length > 1 ? `<ol class="nw-bars">${W.map((w) => { const on = marked.has(w.label);
      return `<li class="${on ? 'nw-mark' : ''} ${odd(w) ? 'nw-odd' : ''}" title="${odd(w) ? 'Far off the other weeks: something in it looks like bad data. ' : ''}Week of ${esc(nwWeek(w.label))}: ${pllN(w.runs)} runs, ${pllN(w.cards)} cards, ${pllN(w.per_hour)} cards an hour, pace ${pllN(w.pace)}%">
        <b>${pllN(w.per_hour)}</b><span class="nw-bar" style="height:${Math.min(100, Math.round(((w.per_hour || 0) / max) * 100))}%" aria-hidden="true"></span>
        <span class="nw-wk">${on ? '<span class="nl-sr">marked: </span>' : ''}${esc(nwWeek(w.label))}</span><span class="nw-wp">${odd(w) ? `${nlSym('warn')}<span class="nl-sr">looks like bad data: </span>` : ''}${w.pace === null ? '—' : `${pllN(w.pace)}%`}</span></li>`; }).join('')}</ol>`
    : '<p class="nl-empty">Fewer than two weeks of runs.</p>'}`;
}

// ---- picking: a finding switches Look closer to what explains it ---------------------------------------
function nwPick(i) {
  if (nw.sel === i) { nw.sel = null; nwRedraw(); return; }
  nw.sel = i; const l = nw.L.findings[i]?.look;
  if (l?.mode) {
    nw.mode = l.mode;
    if (l.mode === 'breakdown' && l.by) nw.by = l.by;
    if (l.mode === 'exceptions' && l.list) nw.exc = l.list;
    if (l.mode === 'tune' && l.list) nw.tune = l.list;
  }
  nwRedraw();
  // one column (narrow window): bring the panel into view
  const look = $('.nw-look'); if (look && window.matchMedia('(max-width: 1100px)').matches) look.scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function nwRedraw(which = ['finds', 'look', 'weeks']) {
  const a = document.activeElement; const keep = a?.closest('.nw') ? [...a.attributes].filter((x) => x.name.startsWith('data-nw-')).map((x) => `[${x.name}="${CSS.escape(x.value)}"]`).join('') : '';
  if (which.includes('finds')) { const el = $('.nw-finds'); if (el) el.innerHTML = nwFinds(); }
  if (which.includes('look')) { const el = $('.nw-look'); if (el) el.innerHTML = nwLook(); }
  if (which.includes('weeks')) { const el = $('.nw-weeks'); if (el) el.innerHTML = nwWeeks(); }
  if (keep) $(`.nw ${keep}`)?.focus({ preventScroll: true }); // the control used keeps the focus after the redraw
}
document.addEventListener('click', (e) => {
  if (!nw || !nwOn() || !e.target.closest('.nw')) return;
  const t = e.target.closest('[data-nw-tag], [data-nw-f], [data-nw-mode], [data-nw-by], [data-nw-exc], [data-nw-tune], [data-nw-go]'); if (!t) return;
  const d = t.dataset;
  if (d.nwTag) { nw.tag = d.nwTag; nwRedraw(['finds']); return; }
  if (d.nwF !== undefined) { nwPick(Number(d.nwF)); return; }
  if (d.nwMode) { nw.mode = d.nwMode; store.set('nwMode', nw.mode); nwRedraw(['look']); return; }
  if (d.nwBy) { nw.by = d.nwBy; store.set('nwBy', nw.by); nwRedraw(['look']); return; }
  if (d.nwExc) { nw.exc = d.nwExc; store.set('nwExc', nw.exc); nwRedraw(['look']); return; }
  if (d.nwTune) { nw.tune = d.nwTune; nwRedraw(['look']); return; }
  if (d.nwGo === 'tune') { nw.mode = 'tune'; nw.tune = 'speeds'; nwRedraw(['look']); $('.nw-look')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
});

// the page's own renderer, in the trial: this screen instead
if (typeof planLearnHtml === 'function') {
  const pllHtml = planLearnHtml;
  // eslint-disable-next-line no-global-assign
  planLearnHtml = function nlPlanLearnHtml(L) { return nwOn() ? nwHtml(L) : pllHtml(L); };
}
