'use strict';
// ✨ The new layout (trial), phase 3: Production in the page pattern. Production's own code still draws every
// figure, table and chart exactly as before (planning.js, proddash.js, dplus.js, production.js, planlearn.js,
// optimise.js); this file only reorganises how you get around it:
//   header: Production · Perso | Matching | Dispatch · data saved · Insights · Refresh · Generate plan · ⚙ (Config)
//           · ⋯ (the plan order, every secondary action and export)
//   tabs:   Now (the dashboard; the Pace card opens what was finished per day) · Schedule (Plan | Actual ×
//           Timeline | Load | Queue | Runs) · Delays (Dispatch)
//   Insights (What stands out | Notice given | Merge suggestions) is about the whole floor, so it sits apart: a
//           button at the right of the header; the line switch stays there, the way back to a line
//           with the work order / card scan field on the right (the floating finder, moved there)
//   toolbar: the view's switches and one period control
// The old controls stay on the page, hidden, and the new ones press them (or set the same settings and draw the
// page again, as the old ones do), so every action does exactly what it did. Only while the trial is on.

// a barcode: bars of different widths
const NL_BARCODE = '<svg viewBox="0 0 26 18" width="26" height="18" aria-hidden="true">' + [[0, 2], [3, 1], [5, 3], [9, 1], [11, 2], [14, 1], [16, 3], [20, 1], [22, 2], [25, 1]].map(([x, w]) => `<rect x="${x}" y="0" width="${w}" height="18" rx=".3"/>`).join('') + '</svg>';
const NL_PL_VIEWKEY = (half) => (half === 'perso' ? 'planView' : `planView_${half}`);
const nlPlStreams = [['perso', 'Perso'], ['otto', 'Matching'], ['disp', 'Dispatch']];
const nlPlHid = (el) => el?.classList.add('nl-hid');
// what the page is showing now, read from Production's own (hidden) controls
function nlPlWhere() {
  const m = main();
  const half = $('.pl-half.on [data-pl-half]', m)?.dataset.plHalf || store.get('planHalf', 'perso');
  if (half === 'config') return { cfg: true, stream: store.get('nlProdStream', 'perso') };
  if (half === 'personnel') return { personnel: true, stream: store.get('nlProdStream', 'perso') }; // 👷 the teams (personnel.js)
  const ins = $('[data-pl-insight].on', m)?.dataset.plInsight;
  if (ins === 'timing') {
    const pv = $('[data-prod-view].on', m)?.dataset.prodView || store.get('prodView', 'gantt');
    const src = $('[data-prod-source].on', m)?.dataset.prodSource || store.get('prodSource', 'perso');
    return { tab: 'schedule', sub: 'actual', view: pv, stream: src, timing: true };
  }
  if (ins) return { tab: 'insights', sub: ins, stream: ins === 'dplus' ? ($('[data-dpl-source].on', m)?.dataset.dplSource || 'perso') : null };
  const v = $('[data-pl-view].on', m)?.dataset.plView || 'dash';
  const tab = { dash: 'now', list: 'schedule', gantt: 'schedule', load: 'schedule', history: 'now', delays: 'delays' }[v] || 'now';
  return { tab, sub: tab === 'schedule' ? 'plan' : null, view: v, stream: half, half };
}
// go somewhere: the same settings the old buttons set, then the page drawn again by its own code
function nlPlGo({ tab, sub, view, stream }) {
  const w = nlPlWhere();
  stream ||= w.stream && w.stream !== 'both' ? w.stream : store.get('nlProdStream', 'perso');
  if (['perso', 'otto', 'disp'].includes(stream)) store.set('nlProdStream', stream);
  const timing = (pv) => { store.set('planHalf', 'insights'); store.set('planInsight', 'timing'); store.set('prodView', pv); if (stream === 'perso' || stream === 'otto') store.set('prodSource', stream); };
  if (tab === 'now') { store.set('planHalf', stream); store.set(NL_PL_VIEWKEY(stream), 'dash'); }
  else if (tab === 'schedule') {
    store.set('nlProdWant', 'schedule'); // (Production shows the dashboard instead when the line has no machines to plan: said once drawn)
    const planView = view === 'list' ? 'list' : view === 'load' && stream === 'disp' ? 'load' : view === 'gantt' ? 'gantt' : null;
    if (sub !== 'actual' && planView) store.set('nlProdPlanView', planView === 'list' ? 'list' : 'chart');
    const planPick = planView || (store.get('nlProdPlanView', 'chart') === 'list' ? 'list' : stream === 'disp' ? 'load' : 'gantt');
    const v = sub === 'actual' && stream !== 'disp' ? (view || store.get('nlProdSchedView', 'gantt')) : planPick; if (sub === 'actual' && view) store.set('nlProdSchedView', view);
    if (sub === 'actual' && stream !== 'disp') timing(v); else { store.set('planHalf', stream); store.set(NL_PL_VIEWKEY(stream), v); }
  } else if (tab === 'insights') { store.set('planHalf', 'insights'); store.set('planInsight', sub || store.get('nlProdIns', 'learn')); store.set('nlProdIns', sub || store.get('nlProdIns', 'learn')); }
  else if (tab === 'delays') { store.set('planHalf', 'disp'); store.set(NL_PL_VIEWKEY('disp'), 'delays'); }
  renderPlanning();
}
// a control's words without its leading emoji or arrow
const nlPlLabel = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim();
const nlPlPress = (el) => { const inp = el.matches('label') ? $('input[type=file]', el) : null; (inp || el).click(); };

function nlProdDecorate() {
  if (!nlOn() || state.view !== 'planning') { nlProdClear(); return; }
  const m = main(); const w = nlPlWhere(); const k = nlParts();
  if (w.view === 'history') { store.set(NL_PL_VIEWKEY(w.stream), 'dash'); renderPlanning().then(() => nlPlHistoryPop(w.stream)); return; }
  if (store.get('nlProdWant', null) && $('[data-pl-view]', m)) {
    const wanted = store.get('nlProdWant'); store.set('nlProdWant', null);
    if (wanted === 'schedule' && w.tab === 'now' && $('[data-pl-view="list"]', m)) { store.set(NL_PL_VIEWKEY(w.stream), 'list'); store.set('nlProdPlanView', 'list'); renderPlanning(); return; }
  }
  // the old header and tab rows: kept (their handlers, their state), hidden
  const oldHead = $(':scope > .kanban-tools', m); const oldViews = $(':scope > .row.pl-views', m) || $('.row.pl-views', m);
  nlPlHid(oldHead); nlPlHid(oldViews);
  // Personnel: its own row stays (find, leavers) without its title, tabs and ⋯ (that goes to the head's ⋯, below)
  // Personnel: its tools (find, Leavers, + Add a person) on the figures' row, top right, not a row of their own; its ⋯
  // goes to the head's ⋯ (below)
  if (w.personnel && oldHead) {
    $$('details.dd', oldHead).forEach(nlPlHid);
    const tools = $('.prs-tools', oldHead); const tiles = $('.prs-tiles', m); const views = $('.prs-views', m);
    // Teams | Recruitment: the tools at the right end of that row (the figures' row is full with Recruiting)
    if (tools && views) { $$('details.dd', tools).forEach((x) => oldHead.append(x)); const f = $('#prs-find', tools); const typing = f && document.activeElement === f;
      const row = document.createElement('div'); row.className = 'nl-prs-switchrow'; views.before(row); row.append(views, tools); if (typing) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } }
    else if (tools && tiles) { $$('details.dd', tools).forEach((x) => oldHead.append(x)); const f = $('#prs-find', tools); const typing = f && document.activeElement === f; tiles.insertBefore(tools, $('.prs-src', tiles)); if (typing) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } } // (the ⋯ stays in the old row, hidden: its items are gathered from there) else { oldHead.classList.remove('nl-hid'); oldHead.classList.add('nl-prs-row'); $$(':scope > h1, :scope > .pl-halves', oldHead).forEach(nlPlHid); }
  }
  // the reports' own period pickers and source switches: the toolbar's period control and the stream switch instead
  $$('[data-prod-day], #prod-from, #prod-span', m).forEach(nlPlHid); $$('.seg', m).filter((s) => s.querySelector('[data-prod-view], [data-prod-source], [data-dpl-source], [data-pll-days]')).forEach(nlPlHid);
  $$('#dpl-from, #dpl-to, #dpl-quick', m).forEach((i) => nlPlHid(i.closest('label')));

  // ⋯: the old header's menu, the Insights row's actions (Read now, Anomalies to Excel, Load reports…), the
  // volume extensions, and the page's export buttons, each pressing the original
  if (w.tab === 'schedule' && !w.timing) $$('.pl-tiles-row', m).forEach(nlPlHid); // the figures are on Now
  if (w.view === 'list') {
    $$('.card', m).filter((c) => /^Capacity\b/.test($('h3', c)?.textContent.trim() || '')).forEach(nlPlHid);
    $$('h3.pl-h', m).forEach((h) => { const t = h.firstChild; if (t?.nodeType === 3 && /Mitigation:/.test(t.textContent)) t.textContent = t.textContent.replace('Mitigation:', 'Recovery:'); });
  }
  const more = [];
  const add = (el, label) => { if (!el || el.disabled) return; const l = label || nlPlLabel(el); if (l && !more.some((x) => x.label === l)) more.push({ label: l, run: () => nlPlPress(el) }); };
  $$('details.dd .dd-panel > button, details.dd .dd-panel > label, details.dd .dd-panel > a', oldHead || document.createElement('div')).forEach((el) => { if (!el.closest('.admin-only') || !document.body.classList.contains('not-admin')) add(el); });
  if (oldViews) $$(':scope > button, :scope > label.button, :scope > a', oldViews).filter((el) => !el.matches('[data-pl-ins-refresh]')).forEach((el) => { add(el); nlPlHid(el); });
  // (What stands out keeps its own row: its actions go to ⋯ the same way, and the row goes)
  const wsoRow = $('.pll-view > .row.pl-views', m);
  if (wsoRow && wsoRow !== oldViews) { $$(':scope > button', wsoRow).forEach((el) => add(el)); nlPlHid(wsoRow); }
  const vx = $('[data-vx="open"]', oldHead || m); if (vx) add(vx, `Volume extensions${$('b', vx) ? ` (${$('b', vx).textContent} to confirm)` : ''}`);
  if (!w.cfg) $$('a[download], button[data-export], button[data-anom-export]', m).filter((el) => !el.closest('.nl-hid, .pl-setup, details.dd')).forEach((el) => { if (/excel|export|csv|download|xlsx/i.test(nlPlLabel(el) + (el.getAttribute('href') || ''))) { add(el, nlPlLabel(el).replace(/^to excel$/i, 'Export this view to Excel')); nlPlHid(el); } });

  // freshness: "Data saved …", the file's name as its tooltip
  const srcTxt = $('.pl-src', oldHead || m)?.textContent.trim() || '';
  const mm = srcTxt.match(/^(.*?)\s·\s(saved|read)\s(.*)$/);
  // (What stands out: its runs, cards and days, nl-wso.js)
  const wsoFresh = w.tab === 'insights' && w.sub === 'learn' ? $('.nw-fresh', m)?.textContent.trim() : '';
  const fresh = wsoFresh ? { text: wsoFresh } : mm ? { text: `Data saved ${mm[3]}`, tip: mm[1] } : srcTxt ? { text: srcTxt, warn: /can't|not linked|isn't/i.test(srcTxt) } : null;
  const refresh = $('[data-pl="refresh"], [data-pl-ins-refresh]', oldHead || m);
  const gen = $('.pl-generate', oldHead || m);
  const cfgBtn = $('[data-pl-half="config"]', oldHead || m);
  const gearOk = cfgBtn && !document.body.classList.contains('not-admin');
  // the order (FIFO, BAU, Score, Mitigation): a copy beside the stream switch that sets the original
  const mode = $('#pl-mode', m);
  // the plan order: in ⋯, BAU or Recovery (Production's Mitigation order); FIFO or Score shown only while in use
  const NL_ORDERS = [['bau', 'BAU', 'by due day, then priority, then cut-off'], ['mitigation', 'Recovery', 'what can still be on time first']];
  const setMode = (v) => { const o = $('#pl-mode', main()); if (o) { o.value = v; o.dispatchEvent(new Event('change', { bubbles: true })); } };
  const orderItems = mode && w.stream === 'perso' && !w.cfg && !w.timing && w.tab !== 'insights' ? [{ heading: 'Plan order' },
    ...NL_ORDERS.map(([v, l, sub]) => ({ label: l, sub, checked: mode.value === v, run: () => setMode(v) })),
    ...(NL_ORDERS.some(([v]) => v === mode.value) ? [] : [{ label: [...mode.options].find((o) => o.selected)?.text || mode.value, sub: 'in use now', checked: true, run: () => {} }]), 'sep'] : [];
  more.unshift(...orderItems);

  // the stream switch: what this view supports (Timing: Perso and Matching; D+ due out: also All)
  // on Insights the line switch stays, none picked, as the way straight back to a line (Notice given: its own filter, with All)
  const insWay = (w.tab === 'insights' && w.sub !== 'dplus') || !!w.personnel;
  const streams = w.tab === 'insights' ? (w.sub === 'dplus' ? [...nlPlStreams, ['both', 'All']] : nlPlStreams) : w.timing ? nlPlStreams.slice(0, 2) : nlPlStreams;
  const onStream = (s) => {
    if (insWay) return nlPlGo({ tab: 'now', sub: 'dash', stream: s });
    if (w.tab === 'insights' && w.sub === 'dplus') { const b = $(`[data-dpl-source="${s}"]`, m); if (s !== 'both') store.set('nlProdStream', s); if (b) b.click(); return; }
    if (w.timing) { store.set('nlProdStream', s); $(`[data-prod-source="${s}"]`, m)?.click(); return; }
    if (w.tab === 'delays' && s !== 'disp') return nlPlGo({ tab: 'now', sub: 'dash', stream: s });
    const want = w.tab === 'schedule' ? (s === 'disp' ? 'load' : w.view) : w.view;
    nlPlGo({ tab: w.tab || 'now', sub: w.tab === 'now' ? w.view : w.sub, view: want, stream: s });
  };

  // Insights is about the whole floor, not one line's view: it sits apart, as a button at the right of the header
  // (on Insights the tabs are its own three reports: Now and Schedule belong to a line, which the switch above goes back to)
  const insTabs = w.tab === 'insights' && !w.cfg;
  const tabs = insTabs ? [['learn', 'What stands out'], ['dplus', 'Notice given'], ['optimise', 'Merge suggestions']]
    : [['now', 'Now'], ['schedule', 'Schedule'], ...(w.stream === 'disp' || w.tab === 'delays' ? [['delays', 'Delays']] : [])];
  // the toolbar: the view's switch on the left, the period on the right
  let left = ''; let right = '';
  if (w.tab === 'schedule') {
    const noGantt = $('[data-pl-view="gantt"]', m)?.disabled || w.stream === 'disp';
    const planOrActual = w.stream === 'disp' ? '' : k.seg({ items: [['plan', 'Plan'], ['actual', 'Actual']], value: w.sub, onChange: (v) => nlPlGo({ tab: 'schedule', sub: v, view: v === 'plan' ? 'gantt' : w.view }), label: 'Plan or what ran' });
    if (w.timing) left = `${planOrActual}${k.seg({ items: [['gantt', 'Timeline'], ['load', 'Load'], ['runs', 'Runs, planned vs actual']], value: ['load', 'runs'].includes(w.view) ? w.view : 'gantt', onChange: (v) => $(`[data-prod-view="${v}"]`, m)?.click(), label: 'What ran' })}`;
    else {
      // the plan: the timeline (with the load under it; Dispatch: the load) or the queue, in plan order
      const loadBtn = $('[data-pl-view="load"]', m);
      const chart = noGantt ? (loadBtn && !loadBtn.disabled ? 'load' : null) : 'gantt';
      const showing = w.view === 'list' ? 'list' : chart || 'list';
      const pick = k.seg({ items: [...(chart ? [[chart, chart === 'load' ? 'Load' : 'Timeline']] : []), ['list', 'Queue']], value: showing, onChange: (v) => nlPlGo({ tab: 'schedule', sub: 'plan', view: v }), label: 'Timeline or queue' });
      const span = Number(store.get('planSpan', 3)) || 3;
      left = `${planOrActual}${pick}${showing === 'gantt' ? `${k.seg({ items: [[1, '1 day'], [3, '3 days'], [4, '4 days'], [7, '1 week']], value: span, onChange: (v) => { store.set('planSpan', Number(v)); renderPlanning(); }, label: 'Range' })}
        <span class="nl-legend" aria-label="Key"><span><i class="nl-key ok"></i>✓ on time</span><span><i class="nl-key tight"></i>◆ within 2 h of cut-off</span><span><i class="nl-key late"></i>▲ late</span><span><i class="nl-key high"></i>high priority</span></span>` : ''}`;
    }
  }
  // one period control, driving each report's own setting
  if (w.timing && $('#prod-from', m)) {
    const from = $('#prod-from', m).value; const span = Number($('#prod-span', m)?.value || 1); const t = nlIso(new Date());
    const set = ({ from: f, to }) => { const days = Math.round((nlDay(to) - nlDay(f)) / 86400000) + 1; store.set('prodFrom', f); store.set('prodSpan', [1, 3, 7, 14, 31].find((x) => x >= days) || 31); renderPlanInsights(); };
    right = k.period({ value: { from, to: nlAddDays(from, span - 1) }, onChange: set, step: (v, dir) => ({ from: nlAddDays(v.from, dir * span), to: nlAddDays(v.to, dir * span) }),
      presets: [{ label: 'Today', from: t, to: t }, { label: 'Yesterday', from: nlAddDays(t, -1), to: nlAddDays(t, -1) }, { label: 'Last 3 days', from: nlAddDays(t, -2), to: t }, { label: 'Last 7 days', from: nlAddDays(t, -6), to: t }, { label: 'Last 14 days', from: nlAddDays(t, -13), to: t }, { label: 'Last 31 days', from: nlAddDays(t, -30), to: t }] });
  }
  if (w.tab === 'insights' && w.sub === 'dplus' && typeof dplState !== 'undefined' && dplState.from) {
    right = k.period({ value: { from: dplState.from, to: dplState.to }, onChange: ({ from, to }) => { dplState.from = from; dplState.to = to; renderPlanDplus(); },
      presets: DPL.quick.filter(([q]) => q !== 'all').map(([q, l]) => { const [f, t] = dplRange(q); return { label: l, from: f, to: t }; }) });
  }
  if (w.tab === 'insights' && w.sub === 'learn' && typeof PLL !== 'undefined') {
    const t = nlIso(new Date()); const days = Number(store.get('planLearnDays', 90));
    right = k.period({ value: { from: nlAddDays(t, -days + 1), to: t }, label: `Last ${PLL.days.find(([d]) => d === days)?.[1] || `${days} days`}`, arrows: false, custom: false,
      onChange: ({ from }) => { const d = Math.round((nlDay(t) - nlDay(from)) / 86400000) + 1; $(`[data-pll-days="${d}"]`, m)?.click(); },
      presets: PLL.days.map(([d, l]) => ({ label: `Last ${l}`, from: nlAddDays(t, -d + 1), to: t })) });
    const anom = $('.nw-anom', m)?.textContent.trim(); if (anom) right = `<span class="nl-fresh">${esc(anom)}</span>${right}`;
  }

  const head = nlPageHead();
  const bar = $('#pf-bar'); if (bar && head.contains(bar)) document.body.append(bar); // out of the way while the head is drawn again
  head.dataset.owner = 'prod';
  head.innerHTML = `${k.header({ title: 'Production', stream: streams ? { items: streams, value: insWay ? '' : w.stream === 'both' ? 'both' : w.stream, onChange: onStream, label: insWay ? 'Back to a line' : 'Stream' } : null,
      fresh: w.cfg ? null : fresh,
      context: typeof prsOk === 'function' && !prsOk() ? '' : `<button type="button" class="nl-btn nl-side-btn nl-prs-btn" data-nl-prs aria-pressed="${!!w.personnel}" title="${w.personnel ? 'Back to the line' : 'The teams and shifts, and each person\'s details'}">Personnel</button>`,
      side: w.personnel ? [] : [{ label: 'Insights', pressed: w.tab === 'insights' && !w.cfg, title: w.tab === 'insights' ? 'Back to the line' : 'What stands out, notice given, merge suggestions', run: () => (w.tab === 'insights' && !w.cfg ? nlPlGo({ tab: 'now', sub: 'dash' }) : nlPlGo({ tab: 'insights', sub: 'learn' })) }],
      refresh: refresh ? { run: () => refresh.click(), label: 'Refresh' } : null, primary: gen && !w.cfg ? { label: 'Generate plan', run: () => gen.click() } : null,
      gear: gearOk ? { run: () => (w.cfg ? nlPlGo({ tab: 'now', sub: 'dash' }) : cfgBtn.click()), title: w.cfg ? 'Back from Production settings' : 'Production settings (Config)' } : null, more })}
    ${w.personnel ? '' : k.tabs({ items: tabs, value: insTabs ? w.sub : w.cfg || w.tab === 'insights' ? '' : w.tab, onChange: (t) => (insTabs ? nlPlGo({ tab: 'insights', sub: t }) : nlPlGo({ tab: t, sub: t === 'schedule' ? 'plan' : t === 'now' ? 'dash' : undefined })), right: '<div class="nl-scan-slot"></div>', label: insTabs ? 'Insights reports' : 'Production views' })}
    ${w.cfg ? '<p class="nl-cfg-note">Production settings</p>' : left || right ? k.toolbar({ left, right }) : ''}`;
  k.wire(head);
  { const pb = $('[data-nl-prs]', head); if (pb) pb.onclick = () => (w.personnel ? nlPlGo({ tab: 'now', sub: 'dash' }) : (store.set('planHalf', 'personnel'), renderPlanning())); }
  if (gearOk && w.cfg) $('.nl-head-r .nl-icon[aria-label^="Back from"]', head)?.setAttribute('aria-pressed', 'true');
  // the scan field: the work order finder itself, in the tabs row (F still jumps to it; scans anywhere still work)
  if (bar && w.personnel) { document.body.append(bar); bar.hidden = true; } // (Personnel: no work order finder)
  else if (bar) {
    $('.nl-scan-slot', head).append(bar); bar.hidden = false; $('input', bar)?.setAttribute('placeholder', 'Scan or type a work order or card');
    const ico = $('.pf-box > span:first-child', bar);
    if (ico && !ico.dataset.nlWas) { ico.dataset.nlWas = ico.textContent; ico.classList.add('nl-barcode'); ico.setAttribute('aria-hidden', 'true'); ico.innerHTML = NL_BARCODE; }
  }
  head.hidden = false;
}

// the page's head (header, tabs, toolbar) sits above the scrolling page, so it stays while the page is drawn again
function nlPageHead() {
  let h = $('#nl-pagehead');
  if (!h) { h = document.createElement('div'); h.id = 'nl-pagehead'; h.className = 'nl-pagehead'; $('#main').before(h); }
  return h;
}
// a new page: the head cleared unless it's that page's own (Production: planning; Tasks: tasks and team)
const NL_HEAD_OF = { planning: 'prod', tasks: 'tasks', team: 'tasks', dashboard: 'home', notebook: 'notebook', cpm: 'cpm', kpi: 'kpi', capex: 'capex' };
// (a plain page drawn again, Ideas' List to Quick wins say, keeps its head until the new one is lifted: clearing it
// first left a frame with no head while the page fetched, and the page jumped up and back)
function nlHeadReset(view) { const h = $('#nl-pagehead'); if (h && h.dataset.owner && h.dataset.owner !== NL_HEAD_OF[view] && !(h.dataset.owner === 'page' && h.dataset.view === view)) nlHeadClear(); }
function nlHeadClear() {
  const h = $('#nl-pagehead'); if (!h) return;
  const bar = $('#pf-bar', h); if (bar) { $('input', bar)?.setAttribute('placeholder', 'Find a work order or card (AX)…'); document.body.append(bar); bar.hidden = state.view !== 'planning'; }
  h.innerHTML = ''; h.hidden = true; delete h.dataset.owner; delete h.dataset.view;
}
function nlProdClear() {
  const h = $('#nl-pagehead'); if (!h || (h.dataset.owner && h.dataset.owner !== 'prod')) return;
  const bar = $('#pf-bar', h); if (bar) { $('input', bar)?.setAttribute('placeholder', 'Find a work order or card (AX)…');
    const ico = $('.pf-box > span.nl-barcode', bar); if (ico) { ico.textContent = ico.dataset.nlWas || ''; delete ico.dataset.nlWas; ico.classList.remove('nl-barcode'); ico.removeAttribute('aria-hidden'); } document.body.append(bar); bar.hidden = state.view !== 'planning'; }
  h.innerHTML = ''; h.hidden = true;
}

// drawn again whenever Production draws its page (a tab, a refresh, a report's own button), and on every route
if (window.MutationObserver) {
  let t = 0;
  new MutationObserver(() => { if (!nlOn() || state.view !== 'planning') return; cancelAnimationFrame(t); t = requestAnimationFrame(nlProdDecorate); }).observe($('#main'), { childList: true });
}
{
  const orig = planFindBar;
  planFindBar = function nlPlanFindBar(show) { const r = orig(show); if (nlOn() && (show || state.view === 'planning')) nlProdDecorate(); else nlProdClear(); return r; }; // eslint-disable-line no-func-assign
}

// a job picked on the timeline opens its details beside it: the timeline is drawn again to fit the narrower room
// (Production draws it to its box's width, and does so again on a resize)
// (caught on the way down: Production redraws the timeline on the click, so the clicked bar is gone by the time it bubbles up)
document.addEventListener('click', (e) => { if (!nlOn() || !e.target.closest('#pl-gantt, #pl-gantt-info')) return; requestAnimationFrame(() => requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))); }, true);

// Done and on time (what History showed): the figures, done per day, the latest finished and the comparison with
// Power BI, drawn by Production's own History code, in a pop-up from Now's Pace card
async function nlPlHistoryPop(half) {
  const H = typeof plHistoryHtml !== 'undefined' ? plHistoryHtml : null;
  if (!H || H.half !== half) { toast('Open Production first'); return; }
  let h; try { h = await api.get(`/plan/history?days=14&half=${half}`); } catch (err) { toast(err.message, 'error'); return; }
  const name = { perso: 'Perso', otto: 'Matching', disp: 'Dispatch' }[half] || '';
  openModal(`<div class="modal-head"><h2 style="margin:0">Done and on time${name ? ` · ${esc(name)}` : ''}</h2><button class="icon" data-action="close-modal" aria-label="Close">✕</button></div><div class="nl-hist-pop">${H.html(h)}</div>`, { wide: true });
  const box = $('#modal'); plPdataBind(box);
  // a work order in Latest finished: everything about it, as on the page
  box.addEventListener('click', (e) => { const wo = e.target.closest('#modal .nl-hist-pop [data-pf-wo-open]'); if (wo) { e.preventDefault(); pfBack.length = 0; pfOpen('wo', wo.dataset.pfWoOpen); } });
  // its link to the setup: the page's own (closing the pop-up first)
  $$('[data-pl="setup-pdata"]', box).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); closeModal(); const t = document.createElement('button'); t.type = 'button'; t.dataset.pl = 'setup-pdata'; t.hidden = true; main().append(t); t.click(); t.remove(); }));
}
