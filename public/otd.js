'use strict';
// OTD: Reporting's tab for logging late deliveries (the Despatch module, src/otdentry.js). Logistics types a
// work order (or a customer) and picks it from what the planner knows; the customer, cards, due out and so the
// reporting week fill themselves in. They say internal or external, and why. The week's delays are listed beside.
// Loaded after quality.js; uses app.js's helpers and kpi.js's kpiTabsHtml.

// wo: the work order being changed (editing); wos: the work orders a new delay is logged for (one or several)
let otdState = { wo: null, wos: [], editing: null, type: null };
const otdFresh = () => ({ wo: null, wos: [], editing: null, type: null });
// the one work order the form is about: the one being changed, or the only one picked
const otdOne = () => (otdState.editing ? otdState.wo : otdState.wos.length === 1 ? otdState.wos[0] : null);
const OTDN = (v) => Number(v || 0).toLocaleString('en-GB');
const otdDue = (dl) => (dl ? `${fmtShortDate(dl.slice(0, 10))}${dl.length > 10 && !dl.endsWith('T23:59') ? ` ${dl.slice(11, 16)}` : ''}` : '—');
// the pickup a work order can go with: the next one while it's open, the one after it was finished otherwise
const otdPickup = (x, { long = false } = {}) => {
  if (!x?.pickup) return `<span class="muted">${x?.cutoff === null && x?.shipper !== undefined ? 'no shipping time on the planner' : '—'}</span>`;
  const day = new Date(`${x.pickup.slice(0, 10)}T00:00:00`); const t = x.pickup.slice(11, 16);
  const today = new Date(); today.setHours(0, 0, 0, 0); const diff = Math.round((day - today) / 86400000);
  const when = diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `<span class="otd-pick ${x.pickup_kind === 'next' ? 'next' : ''}" title="${esc(x.pickup_kind === 'next' ? 'The next pickup from now: the shipper\'s cut-off on the next working day' : 'The first pickup after it was finished')}">${x.pickup_kind === 'went' ? (long ? 'went with ' : 'went ') : ''}${esc(when)} ${esc(t)}</span>${x.shipper ? `<div class="small muted">${esc(x.shipper)}</div>` : ''}`;
};
const otdDay = (s) => new Date(`${String(s).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const otdStamp = (s) => { const d = new Date(s); return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const otdTypePill = (t) => `<span class="otd-pill ${t === 'Internal' ? 'int' : 'ext'}">${t === 'Internal' ? 'Internal' : 'External'}</span>`;

async function renderOtdTab() {
  let d;
  try { d = await api.get(`/kpi/otd${store.get('otdWeek', '') ? `?week=${encodeURIComponent(store.get('otdWeek', ''))}` : ''}`); } catch (err) { main().innerHTML = `<div class="card">${esc(err.message)}</div>`; return; }
  otdState = otdFresh();
  otdWeekMonths = new Map(d.weeks.map((w) => [w.week, w.month]));
  // where the week's delays come from: the OTD report (read onto this tab) and those logged here; a week with any
  // logged here counts those only
  const rep = d.report; const nRep = d.entries.filter((e) => e.origin === 'report').length; const nLog = d.entries.length - nRep;
  const note = d.week_logged && nRep ? `<div class="kpi-action notice"><span>This week has delays logged here, so they're what's counted: the ${nRep} row${nRep === 1 ? '' : 's'} from the OTD report for it ${nRep === 1 ? 'is' : 'are'} shown, not counted.</span></div>` : '';
  main().innerHTML = `
    <div class="kanban-tools kpi-tools"><h1 style="margin:0">Reporting</h1>
      <select id="otd-week" class="kpi-pick" title="The reporting week to show (how many delays are logged in it)">${d.weeks.map((w) => `<option value="${w.week}" ${w.week === d.week ? 'selected' : ''}>${esc(w.week)} · ${esc(w.month)}${w.n ? ` (${w.n})` : ''}</option>`).join('')}</select>
      ${kpiTabsHtml('otd')}
      <div class="spacer"></div>${KPI_REFRESH_BTN}
      <span class="small muted" title="${esc(rep?.file ? `The OTD report: ${rep.file}${rep.read_at ? `, read ${fmtDateTime(rep.read_at)}` : ''}` : 'The OTD report isn\'t linked: only the delays logged here')}">Every report counts OTD from this tab${rep?.read_at ? ` · OTD report read ${esc(fmtDateTime(rep.read_at))}` : ''}</span>
    </div>
    ${note}
    <div class="otd-grid">
      <div class="card otd-form" id="otd-form">${otdFormHtml(d)}</div>
      <div class="card otd-week">${otdWeekHtml(d)}</div>
    </div>`;
  $('#otd-week').addEventListener('change', (e) => { store.set('otdWeek', e.target.value); renderOtdTab(); });
  wireOtd(d);
}

function otdFormHtml(d) {
  const e = otdState.editing; const one = otdOne(); const n = otdState.wos.length; const any = e ? !!otdState.wo : n > 0;
  return `<h2 style="margin-top:0">${e ? `Change the delay on ${esc(e.wo)}` : n > 1 ? `Log ${n} late deliveries` : 'Log a late delivery'}</h2>
    <div class="otd-l"><span class="row" style="gap:8px;align-items:baseline"><label for="otd-wo">${n ? 'Add another work order' : 'Work order'}</label>${e ? '' : '<span class="spacer"></span><button type="button" class="link small" id="otd-paste-open" title="Paste a list of work orders, e.g. a column copied from Excel, to log them with the same delay">Paste a list…</button>'}</span>
      <div class="otd-search"><input id="otd-wo" type="text" autocomplete="off" spellcheck="false" placeholder="${n ? 'Scan or type another to log it with the same delay' : 'Scan a work order, or type one or a customer, e.g. CADXS…'}" value="${esc(e ? otdState.wo?.wo || '' : '')}">
        <div class="otd-sugg" id="otd-sugg" hidden></div></div></div>
    <div class="otd-paste" id="otd-paste" hidden><textarea id="otd-paste-text" rows="4" spellcheck="false" placeholder="One work order per line (or with spaces or commas between), e.g. pasted from Excel"></textarea>
      <div class="row" style="gap:8px;margin-top:6px"><button type="button" class="primary" id="otd-paste-add">Add these</button><button type="button" id="otd-paste-cancel">Cancel</button></div></div>
    <div id="otd-wo-card">${one ? otdWoCard(one) : n > 1 ? otdWosTable() : ''}</div>
    <div class="otd-fields" ${any ? '' : 'hidden'}>
      <div class="otd-l">Whose delay?
        <div class="otd-type">
          <button type="button" data-otd-type="Internal" class="${otdState.type === 'Internal' ? 'on' : ''}"><b>Internal</b><span>the Service Center's own (counts against OTD SC)</span></button>
          <button type="button" data-otd-type="External" class="${otdState.type === 'External' ? 'on' : ''}"><b>External</b><span>the customer's (counts against OTD C)</span></button>
        </div>${n > 1 && !e ? `<span class="small">for all ${n} work orders</span>` : ''}</div>
      <div class="otd-row" ${one ? '' : 'hidden'}>
        <label class="otd-l">Cards delayed <input id="otd-qty" type="number" min="1" step="1" value="${esc(e ? e.qty : one?.qty_typed ?? one?.qty ?? '')}"><span class="small muted" id="otd-qty-of">${one ? `of ${OTDN(one.qty)} on the work order` : ''}</span></label>
        <label class="otd-l">Reporting week <input id="otd-wk" type="text" value="${esc(e ? e.week : one?.week_typed ?? one?.week ?? '')}" title="The week it was due out; change it if it belongs to another week (e.g. W2644, or W2644_1 for a split week)"></label>
      </div>
      <label class="otd-l">Reason <input id="otd-reason" type="text" list="otd-reasons" maxlength="200" value="${esc(e?.reason || '')}" placeholder="Pick one used before or type a new one">
        <datalist id="otd-reasons">${d.reasons.map((r) => `<option value="${esc(r)}">`).join('')}</datalist></label>
      ${d.reasons.length ? `<div class="otd-chips">${d.reasons.slice(0, 8).map((r) => `<button type="button" class="otd-chip" data-otd-reason="${esc(r)}">${esc(r)}</button>`).join('')}</div>` : ''}
      <label class="otd-l"><span>Note <span class="small">(optional)</span></span><input id="otd-note" type="text" maxlength="500" value="${esc(e?.note || '')}"></label>
      <div class="row" style="gap:8px;margin-top:10px">
        <button class="primary" id="otd-save">${e ? '💾 Save changes' : n > 1 ? `Log these ${n} delays` : '✔ Log this delay'}</button>
        ${e ? '<button id="otd-cancel">Cancel</button>' : '<button id="otd-clear">Clear</button>'}
      </div>
    </div>
    ${any ? '' : `<p class="small muted" style="margin:10px 0 0">Only work orders the planner knows can be picked: open ones, and those finished in the last 4 weeks. The customer, cards, due out and reporting week are filled in from the planner. Pick several (or paste a list) to log them with the same delay and reason.</p>`}`;
}

function otdWoCard(w) {
  if (!w) return '';
  const status = w.open ? '<span class="otd-st open">open on the planner</span>' : !w.done_at ? '<span class="otd-st">no longer on the planner</span>'
    : `<span class="otd-st done">finished ${esc(fmtShortDate(String(w.done_at).slice(0, 10)))}${w.late_minutes > 0 ? ` · ${Math.round(w.late_minutes / 60)} h late` : ''}</span>`;
  return `<div class="otd-wo">
    <div class="otd-wo-h"><b>${esc(w.wo)}</b>${status}${otdState.editing ? '' : `<button type="button" class="icon otd-x" data-otd-drop="${esc(w.wo)}" title="Take it off">✕</button>`}${w.renewal ? '<span class="otd-st">renewal</span>' : '<span class="otd-st">daily</span>'}</div>
    <div class="otd-facts">
      <div><span>Customer</span><b>${esc(w.customer || '—')}</b>${w.name ? `<i>${esc(w.name)}</i>` : ''}</div>
      <div><span>Cards</span><b>${OTDN(w.qty)}</b>${w.lines?.length > 1 ? `<i>${w.lines.length} lines</i>` : ''}</div>
      <div><span>Due out</span><b>${esc(otdDue(w.deadline))}</b></div>
      <div><span>Week</span><b>${esc(w.week || '—')}</b>${w.week ? `<i>${esc(otdMonthOf(w.week))}</i>` : ''}</div>
    </div>
    <div class="otd-pickline"><span>${w.pickup_kind === 'went' ? 'Pickup after it was finished' : 'Next possible pickup'}</span>${otdPickup(w)}</div>
    ${w.logged ? `<div class="small" style="color:var(--warn);margin-top:6px">⚠ Already logged ${w.logged.n}× (${OTDN(w.logged.q)} cards): check it isn't a second entry for the same delay.</div>` : ''}
  </div>`;
}
// several work orders picked: one row each, with its own cards and week (filled in from the planner, changeable)
function otdWosTable() {
  const ws = otdState.wos;
  const total = ws.reduce((t, w) => t + (Number(w.qty_typed ?? w.qty) || 0), 0);
  return `<div class="otd-many"><div class="kdb-scroll"><table class="log otd-many-t"><thead><tr><th>Work order</th><th class="num">Cards</th><th>Week</th><th></th></tr></thead><tbody>
    ${ws.map((w) => `<tr><td><b class="otd-mono">${esc(w.wo)}</b>${w.logged ? ` <span class="otd-st warn" title="${esc(`Already logged ${w.logged.n}× (${OTDN(w.logged.q)} cards): check it isn't a second entry for the same delay`)}">logged</span>` : ''}
        <div class="small muted">${esc(w.customer || '')}${w.name ? ` · ${esc(w.name)}` : ''} · due ${esc(otdDue(w.deadline))}</div></td>
      <td class="num"><input type="number" min="1" step="1" data-otd-mqty="${esc(w.wo)}" value="${esc(w.qty_typed ?? w.qty ?? '')}" title="${esc(`Cards delayed, of ${OTDN(w.qty)} on the work order`)}"></td>
      <td><input type="text" data-otd-mwk="${esc(w.wo)}" value="${esc(w.week_typed ?? w.week ?? '')}" title="The week it was due out; change it if it belongs to another week"></td>
      <td><button type="button" class="icon" data-otd-drop="${esc(w.wo)}" title="Take it off">✕</button></td></tr>`).join('')}</tbody></table></div>
    <div class="row small muted" style="gap:8px;margin-top:4px"><span>${ws.length} work orders · ${OTDN(total)} cards</span><span class="spacer"></span><button type="button" class="link small" id="otd-drop-all">Clear the list</button></div></div>`;
}
// a scanned or typed whole work order: letters and digits, at least 8, its job name's PER part taken off
function otdWhole(t) {
  const v = String(t || '').trim().toUpperCase().replace(/[\s/_-]*PER\d+$/, '');
  return /^[A-Z0-9]{8,}$/.test(v) && /\d{4}/.test(v) ? v : null;
}
let otdWeekMonths = new Map();
const otdMonthOf = (wk) => otdWeekMonths.get(wk) || '';

const nRepOf = (d) => d.entries.filter((e) => e.origin === 'report').length;
const nLogOf = (d) => d.entries.length - nRepOf(d);
function otdWeekHtml(d) {
  const pct = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
  return `<div class="row" style="align-items:baseline;gap:8px;flex-wrap:wrap"><h2 style="margin:0">${esc(d.week)} <span class="muted small">${esc(d.month || '')}</span></h2><div class="spacer"></div>
      <span class="small muted">${nLogOf(d)} logged here${nRepOf(d) ? ` · ${nRepOf(d)} from the OTD report` : ''}</span></div>
    <div class="otd-sum">
      <div class="q-tile"><div class="q-tile-l">Internal</div><div class="q-tile-v">${OTDN(d.internal)}</div><div class="q-tile-s">cards late, the Service Center's</div></div>
      <div class="q-tile"><div class="q-tile-l">External</div><div class="q-tile-v">${OTDN(d.external)}</div><div class="q-tile-s">cards late, the customer's</div></div>
      <div class="q-tile"><div class="q-tile-l">OTD SC this week</div><div class="q-tile-v">${pct(d.otd_sc)}</div><div class="q-tile-s">${d.shipped ? `of ${OTDN(d.shipped)} cards and PIN mailers shipped · OTD C ${pct(d.otd_c)}` : 'cards shipped not read yet'}</div></div>
    </div>
    ${d.entries.length ? `<div class="kdb-scroll"><table class="log otd-table"><thead><tr><th>Work order</th><th title="Daily, or renewal (the planner's Low priority)">Kind</th><th>Customer</th><th class="num">Cards</th><th>Due out</th><th title="The shipper's next cut-off on a working day (or, once finished, the one it went with)">Next pickup</th><th>Delay</th><th>Reason</th><th>Logged</th><th></th></tr></thead><tbody>
      ${d.entries.map((e) => `<tr class="${e.counted ? '' : 'otd-uncounted'}" ${e.counted ? '' : 'title="Not counted: this week has delays logged here"'}><td>${e.wo ? `<b>${esc(e.wo)}</b>` : '<span class="otd-src">OTD report</span>'}${e.counted ? '' : '<div class="small muted">not counted</div>'}</td><td>${e.renewal === null || e.renewal === undefined ? '<span class="muted" title="The planner doesn\'t know this work order any more">—</span>' : `<span class="chip${e.renewal ? ' ops-renewal' : ''}" title="${esc(`Priority: ${e.prio || 'not given'}`)}">${e.renewal ? 'Renewal' : 'Daily'}</span>`}</td><td>${esc(e.customer || '')}${e.name ? `<div class="small muted">${esc(e.name)}</div>` : ''}</td>
        <td class="num">${OTDN(e.qty)}${e.wo_qty && e.wo_qty !== e.qty ? `<div class="small muted">of ${OTDN(e.wo_qty)}</div>` : ''}</td><td class="nowrap">${e.due ? esc(otdDay(e.due)) : '—'}</td><td>${otdPickup(e)}</td>
        <td>${otdTypePill(e.type)}</td><td>${esc(e.reason)}${e.note ? `<div class="small muted">${esc(e.note)}</div>` : ''}</td>
        <td class="small muted nowrap" title="${esc(`Logged ${fmtDateTime(e.created_at)}${e.updated_by ? ` · changed ${fmtDateTime(e.updated_at)} by ${e.updated_by}` : ''}`)}">${esc(otdStamp(e.created_at))}${e.created_by ? `<div>${esc(e.created_by)}</div>` : ''}</td>
        <td class="nowrap">${e.origin === 'report' ? '<span class="small muted" title="Read from the OTD report: change it there">From the report</span>' : `<button class="icon" data-otd-edit="${e.id}" title="Change">✎</button><button class="icon" data-otd-del="${e.id}" title="Remove">🗑</button>`}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty small" style="margin-top:12px">No late deliveries logged for this week.</div>'}
    ${otdDaysHtml(d)}`;
}

// 📅 day by day: OTD SC and C from cards shipped and the delays logged against that due-out day; beside it,
// the planner's work orders due that day and how many cards were finished by their deadline
function otdDaysHtml(d) {
  const days = (d.days || []).filter((x) => !x.weekend || x.shipped || x.due || x.internal || x.external);
  if (!days.length) return '';
  const pct = (v) => (v === null || v === undefined ? '<span class="muted">—</span>' : `<span class="ops-pct ${v >= 0.98 ? 'good' : v >= 0.9 ? 'warn' : 'bad'}">${(v * 100).toFixed(1)}%</span>`);
  const dayName = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  return `<h3 class="otd-days-h">Day by day</h3>
    <div class="kdb-scroll"><table class="log otd-days"><thead><tr><th>Day</th><th class="num" title="Cards and PIN mailers shipped">Shipped</th><th class="num">Internal</th><th class="num">External</th><th class="num">OTD SC</th><th class="num">OTD C</th>
      <th class="num" title="From the planner: of the cards on work orders due out that day and finished, the share finished by their deadline">Planner on time</th></tr></thead><tbody>
      ${days.map((x) => `<tr class="${x.future ? 'muted' : ''}"><td class="nowrap"><b>${esc(dayName(x.day))}</b></td>
        <td class="num">${x.shipped ? OTDN(x.shipped) : '<span class="muted">—</span>'}</td><td class="num">${x.internal ? OTDN(x.internal) : ''}</td><td class="num">${x.external ? OTDN(x.external) : ''}</td>
        <td class="num">${x.shipped ? pct(x.otd_sc) : '<span class="muted">—</span>'}</td><td class="num">${x.shipped ? pct(x.otd_c) : '<span class="muted">—</span>'}</td>
        <td class="num" title="${esc(`${OTDN(x.due)} cards due: ${OTDN(x.on_time)} on time, ${OTDN(x.late)} late, ${OTDN(x.open)} not finished`)}">${pct(x.planner_pct)}${x.due ? `<span class="small muted"> of ${OTDN(x.due)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="small muted" style="margin:6px 0 0">OTD per day = 1 − cards logged late (by due-out day) ÷ cards and PIN mailers shipped that day: as complete as what's logged. <i>Planner on time</i> needs no logging (hover a day for its cards).</div>`;
}

function wireOtd(d) {
  const form = $('#otd-form');
  const redraw = () => { form.innerHTML = otdFormHtml(d); wireOtdForm(d); };
  wireOtdForm(d);
  $('.otd-week').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-otd-edit]'); const del = e.target.closest('[data-otd-del]');
    if (ed) {
      const entry = d.entries.find((x) => x.id === Number(ed.dataset.otdEdit)); if (!entry) return;
      try { otdState.wo = await api.get(`/kpi/otd/wo/${encodeURIComponent(entry.wo)}`); } catch { otdState.wo = { wo: entry.wo, customer: entry.customer, qty: entry.wo_qty || entry.qty, deadline: entry.due, week: entry.week, open: false }; }
      otdState.editing = entry; otdState.type = entry.type; redraw(); form.scrollIntoView({ block: 'nearest' });
    }
    if (del) {
      const entry = d.entries.find((x) => x.id === Number(del.dataset.otdDel)); if (!entry) return;
      if (!confirm(`Remove the delay on ${entry.wo} (${OTDN(entry.qty)} cards, ${entry.type.toLowerCase()})?`)) return;
      try { await api.del(`/kpi/otd/${entry.id}`); toast('Delay removed'); renderOtdTab(); } catch (err) { toast(err.message, 'error'); }
    }
  });
  form.addEventListener('otd-redraw', redraw);
  // a scan made while nothing is being typed in goes into the work order box
  if (!otdKeysOn) {
    otdKeysOn = true;
    document.addEventListener('keydown', function otdKeys(e) {
      const box = $('#otd-wo');
      if (!box) { document.removeEventListener('keydown', otdKeys); otdKeysOn = false; return; }
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[A-Za-z0-9]/.test(e.key)) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      box.focus();
    }, true);
  }
}
let otdKeysOn = false;

function wireOtdForm(d) {
  const form = $('#otd-form'); const inp = $('#otd-wo'); const box = $('#otd-sugg');
  let list = []; let sel = -1; let timer = null; let seq = 0; let moved = false; // moved: a suggestion chosen with the arrows
  const show = () => {
    box.hidden = !list.length && !inp.value.trim();
    box.innerHTML = list.length ? list.map((w, i) => `<button type="button" class="otd-s${i === sel ? ' on' : ''}" data-i="${i}">
        <span class="otd-s-wo"><b>${esc(w.wo)}</b> ${w.open ? '<span class="otd-st open">open</span>' : `<span class="otd-st done">finished ${esc(fmtShortDate(String(w.done_at).slice(0, 10)))}</span>`}${w.logged ? ' <span class="otd-st warn">logged</span>' : ''}</span>
        <span class="otd-s-sub">${esc(w.customer || '')}${w.name ? ` · ${esc(w.name)}` : ''} · ${OTDN(w.qty)} cards · due ${esc(otdDue(w.deadline))}</span></button>`).join('')
      : inp.value.trim().length >= 2 ? '<div class="otd-s none small muted">No work order like that on the planner (open, or finished in the last 4 weeks)</div>' : '';
  };
  const redraw = () => form.dispatchEvent(new Event('otd-redraw'));
  const pick = (w, { scan = false } = {}) => {
    const fill = (full) => { const x = otdState.editing ? otdState.wo : otdState.wos.find((y) => y.wo === w.wo); if (x) Object.assign(x, full, { logged: x.logged }); redraw(); };
    if (otdState.editing) otdState.wo = { ...w, week: w.week || null };
    else if (otdState.wos.some((x) => x.wo === w.wo)) { toast(`${w.wo} is already in the list`, 'error'); }
    else { otdState.wos.push({ ...w, week: w.week || null }); if (scan) toast(`${w.wo} added (${otdState.wos.length} in the list)`); }
    if (!w.week) api.get(`/kpi/otd/wo/${encodeURIComponent(w.wo)}`).then(fill).catch(() => {});
    redraw();
    // after a scan the box stays ready for the next one
    setTimeout(() => (!scan && (otdState.editing || otdState.wos.length === 1) ? $('[data-otd-type]') : $('#otd-wo'))?.focus(), 0);
  };
  inp.addEventListener('input', () => {
    if (otdState.editing && otdState.wo && inp.value.trim().toUpperCase() !== otdState.wo.wo) { otdState.wo = null; $('#otd-wo-card').innerHTML = ''; $('.otd-fields').hidden = true; }
    clearTimeout(timer); moved = false; const q = inp.value.trim();
    if (q.length < 2) { list = []; sel = -1; show(); return; }
    timer = setTimeout(async () => { const n = ++seq; try { const r = await api.get(`/kpi/otd/wo?q=${encodeURIComponent(q)}`); if (n !== seq) return; list = r; sel = r.length ? 0 : -1; show(); } catch { /* typing on */ } }, 160);
  });
  // 🔫 a scanner types the whole work order (or its job name, WO + PER…) and Enter, faster than the suggestions
  // come: Enter on a whole work order adds it straight away, without waiting for them
  inp.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      const typed = inp.value.trim();
      const whole = otdWhole(typed);
      if (whole && !moved) {
        e.preventDefault(); clearTimeout(timer); seq++; inp.value = ''; list = []; sel = -1; box.hidden = true;
        try {
          const r = await api.post('/kpi/otd/lookup', { text: whole });
          if (r.found[0]) pick(r.found[0], { scan: true });
          else toast(`${whole} isn't known to the planner (open, or finished in the last 4 weeks)`, 'error');
        } catch (err) { toast(err.message, 'error'); }
        return;
      }
    }
    if (box.hidden || !list.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moved = true;
    if (e.key === 'ArrowDown') { sel = (sel + 1) % list.length; show(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = (sel - 1 + list.length) % list.length; show(); e.preventDefault(); }
    else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); pick(list[sel]); }
    else if (e.key === 'Escape') { box.hidden = true; }
  });
  inp.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 150));
  inp.addEventListener('focus', () => { if (list.length) show(); });
  box.addEventListener('mousedown', (e) => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); pick(list[Number(b.dataset.i)]); } });
  if (!otdState.editing && !otdState.wos.length) setTimeout(() => inp.focus(), 0);
  // taking one off; several: each row's own cards and week, kept as typed
  form.querySelectorAll('[data-otd-drop]').forEach((b) => b.addEventListener('click', () => { otdState.wos = otdState.wos.filter((w) => w.wo !== b.dataset.otdDrop); redraw(); }));
  $('#otd-drop-all')?.addEventListener('click', () => { otdState.wos = []; redraw(); });
  form.querySelectorAll('[data-otd-mqty]').forEach((i) => i.addEventListener('input', () => { const w = otdState.wos.find((x) => x.wo === i.dataset.otdMqty); if (w) w.qty_typed = i.value; }));
  form.querySelectorAll('[data-otd-mwk]').forEach((i) => i.addEventListener('input', () => { const w = otdState.wos.find((x) => x.wo === i.dataset.otdMwk); if (w) w.week_typed = i.value; }));
  // one work order: its cards and week in the shared boxes, kept if another is added
  $('#otd-qty')?.addEventListener('input', (ev) => { const w = !otdState.editing && otdOne(); if (w) w.qty_typed = ev.target.value; });
  $('#otd-wk')?.addEventListener('input', (ev) => { const w = !otdState.editing && otdOne(); if (w) w.week_typed = ev.target.value; });
  // a pasted list: those the planner knows are added, the rest named
  $('#otd-paste-open')?.addEventListener('click', () => { const p = $('#otd-paste'); p.hidden = !p.hidden; if (!p.hidden) $('#otd-paste-text').focus(); });
  $('#otd-paste-cancel')?.addEventListener('click', () => { $('#otd-paste').hidden = true; });
  $('#otd-paste-add')?.addEventListener('click', async () => {
    const text = $('#otd-paste-text').value; if (!text.trim()) return;
    try {
      const r = await api.post('/kpi/otd/lookup', { text });
      let added = 0; for (const w of r.found) if (!otdState.wos.some((x) => x.wo === w.wo)) { otdState.wos.push(w); added++; }
      redraw();
      toast(`${added} work order${added === 1 ? '' : 's'} added${r.missing.length ? ` · not known to the planner: ${r.missing.slice(0, 8).join(', ')}${r.missing.length > 8 ? ` and ${r.missing.length - 8} more` : ''}` : ''}`, r.missing.length ? 'error' : undefined);
    } catch (err) { toast(err.message, 'error'); }
  });

  form.querySelectorAll('[data-otd-type]').forEach((b) => b.addEventListener('click', () => {
    otdState.type = b.dataset.otdType; form.querySelectorAll('[data-otd-type]').forEach((x) => x.classList.toggle('on', x === b)); $('#otd-reason')?.focus();
  }));
  form.querySelectorAll('[data-otd-reason]').forEach((b) => b.addEventListener('click', () => { $('#otd-reason').value = b.dataset.otdReason; }));
  $('#otd-clear')?.addEventListener('click', () => { otdState = otdFresh(); redraw(); });
  $('#otd-cancel')?.addEventListener('click', () => { otdState = otdFresh(); redraw(); });
  $('#otd-save')?.addEventListener('click', async () => {
    const one = otdOne();
    if (!one && !otdState.wos.length) return toast('Pick a work order from the list first', 'error');
    if (!otdState.type) return toast('Pick internal or external', 'error');
    const shared = { type: otdState.type, reason: $('#otd-reason').value.trim(), note: $('#otd-note').value.trim() };
    if (!shared.reason) { $('#otd-reason').focus(); return toast('Give a reason for the delay', 'error'); }
    if (!one) { // several: logged together, or none
      const items = otdState.wos.map((w) => ({ wo: w.wo, qty: w.qty_typed ?? w.qty, week: String(w.week_typed ?? w.week ?? '').trim() }));
      try {
        const saved = await api.post('/kpi/otd/many', { ...shared, items });
        const weeks = [...new Set(saved.map((x) => x.week))];
        toast(`Logged ${saved.length} delays, ${OTDN(saved.reduce((t, x) => t + x.qty, 0))} cards ${shared.type.toLowerCase()}, in ${weeks.join(', ')}`);
        store.set('otdWeek', weeks[0]); renderOtdTab();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const body = { wo: one.wo, ...shared, qty: $('#otd-qty').value, week: $('#otd-wk').value.trim() };
    try {
      const saved = otdState.editing ? await api.patch(`/kpi/otd/${otdState.editing.id}`, body) : await api.post('/kpi/otd', body);
      toast(`${otdState.editing ? 'Saved' : 'Logged'}: ${saved.wo}, ${OTDN(saved.qty)} cards ${saved.type.toLowerCase()}, in ${saved.week}`);
      store.set('otdWeek', saved.week); renderOtdTab();
    } catch (err) { toast(err.message, 'error'); }
  });
}
