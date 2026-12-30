'use strict';

// ======================================================================
// Helpers
// ======================================================================

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 🎨 which SITHUB this is (edition.js, from the server): SITHUB on the shared server, SITHUB Offline on a computer's own
// copy, SITHUB with a Dev tag on a dev copy — named so, and in its own colours (styles.css, [data-edition])
const EDITION = window.SITHUB_EDITION || { id: 'server', name: 'SITHUB', tag: null };
const appName = () => (EDITION.tag ? `${EDITION.name} ${EDITION.tag}` : EDITION.name);
const brandName = () => `${esc(EDITION.name).replace(/ (\S+)$/, ' <span class="edition-word">$1</span>')}${EDITION.tag ? ` <span class="edition-tag">${esc(EDITION.tag)}</span>` : ''}`;
document.addEventListener('DOMContentLoaded', () => { for (const el of document.querySelectorAll('.brand-name')) el.innerHTML = brandName(); document.title = appName(); const tb = document.querySelector('.top-brand'); if (tb) tb.title = `${appName()} — Home`; });


const PRIORITY = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Critical' };
const STATUS = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', on_hold: 'On hold', done: 'Done' };
const PSTATUS = { active: 'Active', on_hold: 'On hold', completed: 'Completed', archived: 'Archived' };

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

// This browser's id and the name its user gave (for the shared planner: who's here, who changed what).
const me = (() => {
  let id = null; let name = '';
  try { id = localStorage.getItem('clientId'); name = localStorage.getItem('myName') || ''; } catch { /* storage unavailable */ }
  if (!id) { id = Math.random().toString(36).slice(2, 12); try { localStorage.setItem('clientId', id); } catch { /* fine */ } }
  return { id, name, setName(n) { this.name = n; try { localStorage.setItem('myName', n); } catch { /* fine */ } } };
})();
// No silent overwrites: a text box remembers what it held when you started editing it, and a save
// of it sends that along (_base). If someone else has changed it since, the server refuses (409)
// and both versions are shown to choose from (collabConflict in collab.js).
const editBase = (() => {
  let pending = null;
  const textish = (el) => el?.matches?.('textarea, input:not([type]), input[type=text], input[type=search]');
  document.addEventListener('focusin', (e) => { if (textish(e.target) && !('base' in e.target.dataset)) e.target.dataset.base = e.target.value; }, true);
  document.addEventListener('change', (e) => { if (textish(e.target) && 'base' in e.target.dataset) pending = { el: e.target, base: e.target.dataset.base, at: Date.now() }; }, true);
  return {
    // the field of this save that's the box just edited, with its starting value (or null)
    take(body) {
      const p = pending; pending = null;
      if (!p || Date.now() - p.at > 3000 || !body || typeof body !== 'object') return null;
      const field = p.el.name && p.el.name in body ? p.el.name : 'text' in body ? 'text' : null;
      if (!field || typeof body[field] !== 'string' || body[field].trim() !== p.el.value.trim() || body[field] === p.base) return null;
      return { el: p.el, field, base: p.base, saved(v) { p.el.dataset.base = v; } };
    },
  };
})();
// (every address the browser code asks for is relative to the page — api/…, not /api/… — so SITHUB works as well
// at the root of its own address as published under a reverse proxy's sub-path, e.g. https://server/sithub/)
async function request(method, url, body) {
  const edit = (method === 'PATCH' || method === 'PUT') ? editBase.take(body) : null;
  const sent = edit ? { ...body, _base: { [edit.field]: edit.base } } : body;
  const res = await fetch(`api${url}`, {
    method,
    headers: { 'X-Requested-With': 'TaskManager', 'X-Client-Id': me.id, ...(me.name ? { 'X-User-Name': encodeURIComponent(me.name) } : {}), ...(sent ? { 'Content-Type': 'application/json' } : {}) },
    body: sent ? JSON.stringify(sent) : undefined,
  });
  if (res.status === 204) { edit?.saved(body[edit.field]); return null; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.conflict && edit) {
    // both versions: the one chosen (theirs, or yours as you leave it) is saved without the check
    const chosen = await collabConflict(data.conflict, body[edit.field]);
    edit.el.value = chosen; edit.el.dataset.base = chosen;
    return request(method, url, { ...body, [edit.field]: chosen });
  }
  // signed out (the sign-in ended, or the account was turned off): back to the sign-in page
  if (res.status === 401 && data.signin && typeof renderSignIn === 'function') { renderSignIn('Please sign in again.'); throw new Error(data.error); }
  // access stopped by a manager: the blocked screen, over everything
  if (res.status === 423 && data.blocked && typeof acctBlocked === 'function') { acctBlocked(data.blocked); throw new Error(data.error); }
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  edit?.saved(body[edit.field]);
  return data;
}
const api = {
  get: (u) => request('GET', u),
  post: (u, b) => request('POST', u, b || {}),
  patch: (u, b) => request('PATCH', u, b),
  put: (u, b) => request('PUT', u, b),
  del: (u) => request('DELETE', u),
};

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  if (type === 'error') { // errors stay a little longer, can be closed, and are kept under ⚠ in the top bar
    el.insertAdjacentHTML('afterbegin', '<span class="toast-ico">⚠</span>');
    const x = document.createElement('button'); x.className = 'toast-x'; x.textContent = '✕'; x.title = 'Close'; x.onclick = () => el.remove(); el.append(x);
    noticeErrors.unshift({ msg: String(msg), at: new Date() }); noticeErrors.length = Math.min(noticeErrors.length, 8); collectNotices();
  }
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'error' ? 8000 : 2500);
}

// ---- a dropdown menu: a button that opens a small panel of actions (the buttons inside keep their own
// ids and data-action, so they work as before); closes on a click outside or on one of its items
function ddMenu(label, items, { title = '', cls = '', right = true } = {}) {
  return `<details class="dd ${cls}"><summary class="button" title="${esc(title)}">${label}</summary><div class="dd-panel ${right ? 'right' : ''}">${items}</div></details>`;
}
document.addEventListener('click', (e) => {
  for (const d of document.querySelectorAll('details.dd[open]')) {
    if (!d.contains(e.target)) d.open = false;
    else if (e.target.closest('.dd-panel') && e.target.closest('button, a') && !e.target.closest('[data-dd-keep]')) setTimeout(() => { d.open = false; }, 0);
  }
}, true);

// ---- notices: the page's warnings and tips (anything marked .notice) and recent errors, gathered under one
// ⚠ chip in the top bar instead of boxes across the page; a button in a notice works from the list
const noticeErrors = [];
function collectNotices() {
  const wrap = $('#notices'); if (!wrap) return;
  const found = $$('#main .notice');
  let k = 0;
  const items = found.map((n) => { n.classList.add('notice-src'); n.dataset.nid = n.dataset.nid || `n${Date.now().toString(36)}${k++}`;
    n.querySelectorAll('button, a, input, select').forEach((b, i) => { b.dataset.nref = i; });
    return { id: n.dataset.nid, html: n.innerHTML, kind: n.classList.contains('notice-info') ? 'info' : 'warn' }; });
  const warn = items.filter((x) => x.kind === 'warn'); const info = items.filter((x) => x.kind === 'info');
  const n = warn.length + noticeErrors.length;
  wrap.hidden = !items.length && !noticeErrors.length;
  $('#notices-btn').className = noticeErrors.length ? 'has-err' : warn.length ? 'has-warn' : 'has-info';
  $('#notices-btn').innerHTML = `${noticeErrors.length || warn.length ? '⚠' : 'ℹ'}<span class="ncount">${n || info.length}</span>`;
  $('#notices-btn').title = `${warn.length ? `${warn.length} warning${warn.length === 1 ? '' : 's'} on this page` : ''}${noticeErrors.length ? `${warn.length ? ' · ' : ''}${noticeErrors.length} recent error${noticeErrors.length === 1 ? '' : 's'}` : ''}${info.length ? `${warn.length || noticeErrors.length ? ' · ' : ''}${info.length} tip${info.length === 1 ? '' : 's'}` : ''}`;
  const sec = (title, list) => (list.length ? `<div class="nt-h">${title}</div>${list.map((x) => `<div class="nt-item" data-nfor="${x.id}">${x.html}</div>`).join('')}` : '');
  $('#notices-panel').innerHTML = sec('On this page', warn) + sec('Recent errors', noticeErrors.map((e) => ({ id: '', html: `<span class="nt-err">${esc(e.msg)}</span> <span class="muted small">${e.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>` })))
    + sec('Tips', info) + (noticeErrors.length ? '<div class="nt-foot"><button class="link small" id="notices-clear">Clear the errors</button></div>' : '');
  const clr = $('#notices-clear'); if (clr) clr.onclick = (e) => { e.stopPropagation(); noticeErrors.length = 0; collectNotices(); };
}
// a click on a button or link in the list: the same one on the page
document.addEventListener('click', (e) => {
  const it = e.target.closest('#notices-panel .nt-item'); const ctl = e.target.closest('#notices-panel [data-nref]');
  if (it && ctl) { e.preventDefault(); e.stopPropagation(); const src = $(`#main [data-nid="${it.dataset.nfor}"]`); const orig = src && src.querySelector(`[data-nref="${ctl.dataset.nref}"]`); $('#notices-panel').hidden = true; if (orig) orig.click(); return; }
  if (e.target.closest('#notices-btn')) { $('#notices-panel').hidden = !$('#notices-panel').hidden; return; }
  if (!e.target.closest('#notices')) { const p = $('#notices-panel'); if (p) p.hidden = true; }
}, true);
// a section heading's long explanation behind a small ⓘ (opens on a click), short ones stay as they are
function compactHints() {
  for (const sp of $$('#main h2 > span.muted.small:not(.hint-done), #main h3 > span.muted.small:not(.hint-done), #main h3 > span.small.muted:not(.hint-done)')) {
    sp.classList.add('hint-done'); const txt = sp.textContent.replace(/^\s*[—–-]\s*/, '').trim();
    if (txt.length <= 70 || sp.querySelector('input, select, button')) continue;
    const d = document.createElement('details'); d.className = 'hint'; d.innerHTML = `<summary title="${esc(txt.slice(0, 300))}">ⓘ</summary><div class="hint-pop">${sp.innerHTML.replace(/^\s*[—–-]\s*/, '')}</div>`;
    sp.replaceWith(d);
  }
}
document.addEventListener('click', (e) => { for (const d of $$('details.hint[open]')) if (!d.contains(e.target)) d.open = false; }, true);
// Settings, one group at a time: tabs over its cards, grouped by what they're about
// (a card whose contents the new layout moved elsewhere has no heading left: it's in no group of its own)
function settingsTabs() {
  const GROUPS = [['general', 'General', /^(areas|general)\b/i], ['accounts', 'Accounts & server', /account|server|sign|update/i], ['lists', 'Lists & team pack', /team pack|categor|policy/i], ['charter', 'Charter template', /charter/i]];
  const cards = $$('#main .card').filter((c) => c.querySelector(':scope > h2') && !c.parentElement.closest('.card'));
  const groupOf = (c) => { const t = c.querySelector(':scope > h2')?.textContent || ''; return (GROUPS.find(([, , re]) => re.test(t)) || ['other', 'Other'])[0]; };
  const used = GROUPS.filter(([k]) => cards.some((c) => groupOf(c) === k)).concat(cards.some((c) => groupOf(c) === 'other') ? [['other', 'Other']] : []);
  // a tab in the address (#/settings/accounts, e.g. from a ✉ message) wins over the last one used
  const asked = location.hash.split('/')[2];
  let tab = used.some(([k]) => k === asked) ? asked : store.get('settingsTab', 'general'); if (!used.some(([k]) => k === tab)) tab = used[0]?.[0];
  const show = () => { for (const c of cards) c.hidden = groupOf(c) !== tab; $$('[data-set-tab]').forEach((b) => b.classList.toggle('on', b.dataset.setTab === tab)); };
  $$('#main .settings-tabs').forEach((x) => x.remove());
  $('#main h1').insertAdjacentHTML('afterend', `<div class="seg settings-tabs">${used.map(([k, l]) => `<button type="button" data-set-tab="${k}">${l}</button>`).join('')}</div>`);
  $$('[data-set-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.setTab; store.set('settingsTab', tab); show(); }; });
  show();
  // Go to: something on another tab is shown by switching to its tab
  settingsTabs.reveal = (el) => { const c = cards.find((x) => x.contains(el)); if (!c) return false; tab = groupOf(c); store.set('settingsTab', tab); show(); return true; };
}
// a label's text and its hint kept together above its box (so boxes side by side line up)
function joinLabels(root = document) {
  for (const l of root.querySelectorAll('#main label.f:not(.lj), #modal label.f:not(.lj)')) {
    l.classList.add('lj'); const box = l.querySelector(':scope > input, :scope > select, :scope > textarea, :scope > .owner-picker'); if (!box) continue;
    const before = []; for (let n = l.firstChild; n && n !== box; n = n.nextSibling) before.push(n);
    if (!before.some((n) => n.nodeType === 1 && n.matches('.muted, .small, small')) || before.some((n) => n.nodeType === 1 && n.matches('.f-l, input, select, textarea'))) continue;
    const span = document.createElement('span'); span.className = 'f-l'; for (const n of before) span.append(n); l.prepend(span);
  }
}
// a long help paragraph: its first sentence, the rest behind “more…”
function compactHelp() {
  joinLabels();
  for (const el of $$('#main p.small.muted:not(.help-done), #main p.muted:not(.help-done), #main div.small.muted:not(.help-done)')) {
    el.classList.add('help-done');
    if (el.closest('table, .dd-panel, .hint-pop, .notice, details.help, .kdb-tile, .ps-tile, form, .focus-card, label') || el.querySelector('input, select, textarea, button, table')) continue;
    const txt = el.textContent.replace(/\s+/g, ' ').trim(); if (txt.length < 200) continue;
    // the first sentence (at a full stop, a colon or a dash) stays, up to ~140 characters of it
    const m = txt.match(/^(.{40,140}?[.:;!?])\s/) || txt.match(/^(.{40,120}?)\s[—–-]\s/); const first = m ? m[1] : `${txt.slice(0, 110).replace(/\s\S*$/, '')}…`;
    const d = document.createElement('details'); d.className = `help ${el.className.replace('help-done', '')}`; d.style.cssText = el.style.cssText;
    d.innerHTML = `<summary><span class="help-first">${esc(first)}</span> <span class="help-more">more…</span></summary><div class="help-body">${el.innerHTML}</div>`;
    el.replaceWith(d);
  }
}
// a container's sections, each under its h3: folding, remembered (key → which are open)
function foldSections(root, key, { open = [] } = {}) {
  if (!root || root.dataset.sectioned) return; root.dataset.sectioned = '1';
  const saved = store.get(`sec_${key}`, null); const isOpen = (k) => (saved ? !!saved[k] : open.includes(k));
  const heads = [...root.children].filter((c) => c.matches('h3.sec, h3.pl-h, h2.sec'));
  heads.forEach((h, i) => {
    const k = h.dataset.sec || h.textContent.replace(/\s+/g, ' ').trim().slice(0, 40);
    const d = document.createElement('details'); d.className = 'fold-sec'; d.open = isOpen(k);
    const sum = document.createElement('summary'); sum.innerHTML = h.innerHTML; d.append(sum);
    h.before(d); let n = h.nextSibling; h.remove();
    while (n && !(n.nodeType === 1 && heads.includes(n))) { const next = n.nextSibling; d.append(n); n = next; }
    d.addEventListener('toggle', () => { const o = store.get(`sec_${key}`, null) || Object.fromEntries(heads.map((x, j) => [x.dataset.sec || x.textContent.replace(/\s+/g, ' ').trim().slice(0, 40), j === i ? d.open : isOpen(x.dataset.sec || x.textContent.replace(/\s+/g, ' ').trim().slice(0, 40))])); o[k] = d.open; store.set(`sec_${key}`, o); });
  });
}
// The long help and headings are shortened at once, in the observer's own turn, before the page is painted: done
// 60 ms later (with the notices), each redraw showed the full text first and the page jumped when it was shortened.
// Both mark what they've done, so the changes they make themselves find nothing more to do.
new MutationObserver(() => {
  compactHints(); compactHelp();
  clearTimeout(collectNotices.t); collectNotices.t = setTimeout(collectNotices, 60);
}).observe(document.getElementById('main'), { childList: true, subtree: true });

// ---- dates -----------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

// made once each: building a date format for every call is slow on long lists
const DATE_FMT = { wk: new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }),
  plain: new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) };
function fmtDateTime(iso, opts = {}) {
  if (!iso) return '';
  const d = new Date(iso);
  const date = (opts.weekday === false ? DATE_FMT.plain : DATE_FMT.wk).format(d);
  return `${date}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtRelative(iso) {
  const diff = new Date(iso) - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  let s;
  if (m < 1) s = 'now';
  else if (m < 60) s = `${m}m`;
  else if (m < 60 * 24) s = `${Math.round(m / 60)}h`;
  else s = `${Math.round(m / 1440)}d`;
  if (s === 'now') return 'now';
  return diff < 0 ? `${s} ago` : `in ${s}`;
}
// Local calendar date as YYYY-MM-DD (the value format of <input type="date">).
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toDateInput = (iso) => (iso ? dateKey(new Date(iso)) : '');
const fmtShortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
// Whole local days from today to the due date (negative = overdue).
function dayDiff(iso) {
  const due = new Date(iso);
  const now = new Date();
  return Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate())
    - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}
function dueLabel(iso) {
  const n = dayDiff(iso);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  return n < 0 ? `${-n}d overdue` : `in ${n}d`;
}

// <input type="datetime-local"> <-> ISO (used for reminder times)
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);

function at(daysFromToday, hour, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  d.setHours(hour, minute, 0, 0);
  return d;
}
function nextWorkdayAt9() {
  const d = at(1, 9);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

// Quick-add syntax:  "Call supplier !high @tomorrow *weekly"
//   priority: !low !med !high !crit (or !1..!4)
//   due date: @today @tomorrow @mon..@sun @2026-10-03
//   repeats:  *daily *weekdays *weekly *fortnightly *monthly *quarterly *yearly
function parseQuick(text) {
  let priority; let due; let recurrence;
  const repeatMap = { daily: 'daily', weekdays: 'weekdays', weekly: 'weekly', fortnightly: 'fortnightly', biweekly: 'fortnightly',
    monthly: 'monthly', quarterly: 'quarterly', yearly: 'yearly', annually: 'yearly' };
  const prioMap = { low: 1, l: 1, 1: 1, med: 2, medium: 2, m: 2, 2: 2, high: 3, h: 3, 3: 3, crit: 4, critical: 4, c: 4, 4: 4 };
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const title = text.replace(/(^|\s)!(\w+)/g, (m, sp, w) => {
    const p = prioMap[w.toLowerCase()];
    if (!p) return m;
    priority = p; return sp;
  }).replace(/(^|\s)\*(\w+)/g, (m, sp, w) => {
    const r = repeatMap[w.toLowerCase()];
    if (!r) return m;
    recurrence = r; return sp;
  }).replace(/(^|\s)@([\w:-]+)/g, (m, sp, w) => {
    const lw = w.toLowerCase();
    let d;
    if (lw === 'today') d = at(0, 12);
    else if (lw === 'tomorrow' || lw === 'tmr') d = at(1, 12);
    else if (days.includes(lw.slice(0, 3)) && /^[a-z]+$/.test(lw)) {
      const target = days.indexOf(lw.slice(0, 3));
      let add = (target - new Date().getDay() + 7) % 7;
      if (add === 0) add = 7;
      d = at(add, 12);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(lw)) {
      d = new Date(`${w}T12:00`);
    }
    if (!d || Number.isNaN(d.getTime())) return m;
    due = dateKey(d); return sp;
  }).replace(/\s+/g, ' ').trim();
  return { title, priority, due_at: due, recurrence };
}

// ---- small renderers ---------------------------------------------------

const prioPill = (p) => `<span class="pill prio-${p}" title="Priority">${PRIORITY[p]}</span>`;

function dueChip(t) {
  if (!t.due_at) return '';
  const n = dayDiff(t.due_at);
  let cls = '';
  if (t.status !== 'done') {
    if (n < 0) cls = 'overdue';
    else if (n <= 1) cls = 'soon';
  }
  return `<span class="chip ${cls}" title="Due ${esc(fmtDate(t.due_at))}${t.moved ? ` — moved ${t.moved}× (see the task)` : ''}">${esc(fmtShortDate(t.due_at))}${cls ? ` (${dueLabel(t.due_at)})` : ''}${t.moved ? ` <span class="moved">↻${t.moved}</span>` : ''}</span>`;
}
function statusChip(s) {
  return s === 'in_progress' || s === 'blocked' || s === 'on_hold' ? `<span class="pill status-${s}">${STATUS[s]}</span>` : '';
}
const options = (map, selected) => Object.entries(map)
  .map(([v, l]) => `<option value="${v}" ${String(v) === String(selected ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('');

const REPEAT = { '': 'Never', daily: 'Daily', weekdays: 'Every weekday', weekly: 'Weekly', fortnightly: 'Every 2 weeks',
  monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' };
const daysSince = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 86400000));
function waitingChip(t) {
  if (!t.waiting_on) return '';
  const d = t.waiting_since ? daysSince(t.waiting_since) : null;
  return `<span class="chip waiting" title="Waiting on ${esc(t.waiting_on)}${t.waiting_since ? ` since ${esc(fmtDate(t.waiting_since))}` : ''}">⏳ ${esc(t.waiting_on)}${d !== null ? ` · ${d}d` : ''}</span>`;
}
// 🎨 each person a colour of their own: set by hand on People, else picked from their name (the same
// name always gets the same colour), shown as a small coloured badge with their initials
const PERSON_COLS = ['#430099', '#7382e6', '#0e7490', '#b45309', '#be185d', '#15803d', '#6d28d9', '#0369a1', '#c2410c', '#4d7c0f', '#a21caf', '#9f1239', '#0f766e', '#7c2d12'];
function personColour(name) {
  const k = String(name || '').trim().toLowerCase(); if (!k) return '#8a8a9a';
  const set = state.personColours?.get(k); if (set) return set;
  let h = 0; for (const ch of k) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return PERSON_COLS[h % PERSON_COLS.length];
}
const initials = (name) => { const w = String(name || '').trim().split(/\s+/).filter((x) => /^[\p{L}\p{N}]/u.test(x)); return ((w[0]?.[0] || '') + (w.length > 1 ? w[w.length - 1][0] : w[0]?.[1] || '')).toUpperCase(); };
const personDot = (name) => `<i class="pdot" style="--pc:${personColour(name)}" title="${esc(name)}">${esc(initials(name))}</i>`;
const personChip = (name, cls = '') => `<span class="pchip ${cls}" style="--pc:${personColour(name)}">${personDot(name)}<span>${esc(name)}</span></span>`;
// ▶ a next action: the one typed, else the automatic one (the most pressing open item), marked as such
const autoWhen = (a) => (a?.due_at ? `${a.overdue ? 'overdue' : 'due'} ${fmtShortDate(a.due_at)}` : '');
const autoText = (a) => (a ? `${a.parent_title ? `${a.parent_title} › ` : ''}${a.title}` : '');
function nextLine(typed, auto, cls = 'small') {
  if (typed) return `<div class="next-action ${cls}" title="Next action">▶ ${esc(typed)}</div>`;
  if (!auto) return '';
  return `<div class="next-action auto ${cls}" title="Automatic: the most pressing open ${auto.kind === 'capex' ? 'investment' : 'task'} — type a next action to replace it">▶ ${esc(autoText(auto))} <span class="na-auto ${auto.overdue ? 'bad' : ''}">auto${auto.due_at ? ` · ${esc(autoWhen(auto))}` : ''}</span></div>`;
}
const autoPlaceholder = (auto, fallback) => (auto ? `auto: ${autoText(auto)}${auto.due_at ? ` · ${autoWhen(auto)}` : ''}` : fallback);
const peopleChips = (v) => splitOwners(v).map((n) => personChip(n)).join(' ');
async function loadPersonColours() { try { state.personColours = new Map((await api.get('/people/colours')).map((x) => [x.name.toLowerCase(), x.colour])); } catch { state.personColours = new Map(); } }
const ownerChip = (t) => (t.owner ? `<span class="owners" title="Owner${t.owner.includes(',') ? 's' : ''}">${peopleChips(t.owner)}</span>` : '');
const repeatChip = (t) => (t.recurrence ? `<span class="small muted" title="Repeats: ${REPEAT[t.recurrence]}">🔁</span>` : '');
const SHORTCUTS_HELP = 'Shortcuts: <code>!high</code> <code>!crit</code> · <code>@today</code> <code>@fri</code> <code>@2026-10-31</code> · <code>*weekly</code> <code>*monthly</code>';

// Web links and Windows paths in text become clickable. Paths (C:\… or \\server\…;
// wrap in "quotes" if they contain spaces) open in File Explorer via the server.
const LINK_RE = /(\[\[[^\]\n]+\]\]|https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]]|mailto:[^\s<>"']+|onenote:[^\s<>"']+|"(?:[A-Za-z]:\\|\\\\)[^"\r\n]+"|(?:[A-Za-z]:\\|\\\\)[^\s<>"']+)/g;
function linkHtml(raw) {
  if (raw.startsWith('[[')) { // [[Procedure name]] -> the note in the Library
    const [target, alias] = raw.slice(2, -2).split('|');
    return `<a class="wikilink" href="#/library/find/${encodeURIComponent(target.trim())}" title="Open in the library">${esc((alias || target).trim())}</a>`;
  }
  if (/^(https?|mailto|onenote):/i.test(raw)) {
    return `<a href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${esc(raw)}</a>`;
  }
  const p = raw.replace(/^"|"$/g, '');
  return `<a href="#" class="path-link" data-action="open-path" data-path="${esc(p)}" title="Show in File Explorer">📁 ${esc(p)}</a>`;
}
function linkify(text) {
  const str = String(text ?? '');
  let out = '';
  let last = 0;
  for (const m of str.matchAll(LINK_RE)) {
    out += esc(str.slice(last, m.index)) + linkHtml(m[0]);
    last = m.index + m[0].length;
  }
  return out + esc(str.slice(last));
}
// Links found in an editable description, shown under the text box.
function linkList(text) {
  const found = [...String(text ?? '').matchAll(LINK_RE)].map((m) => linkHtml(m[0]));
  return found.length ? `<div class="link-list small">${found.join(' · ')}</div>` : '';
}

// ======================================================================
// State, routing & sidebar
// ======================================================================

const state = { projects: [], view: null, project: null, settings: { currency: '€' }, areas: [] };
const main = () => $('#main');

async function loadProjects() {
  state.projects = await api.get(`/projects${$('#show-archived').checked ? '?all=1' : ''}`);
  renderSidebar();
}

function renderSidebar() {
  // 🗂 without Management, the sidebar lists the projects the account is on (none: it isn't shown)
  document.body.classList.toggle('no-own-projects', !state.projects.length && !$('#show-archived')?.checked);
  const current = state.view === 'project' ? String(state.projectId) : null;
  $('#project-list').innerHTML = state.projects.map((p) => {
    const pct = p.task_count ? Math.round((p.done_count / p.task_count) * 100) : 0;
    return `<li><a href="#/project/${p.id}" class="${String(p.id) === current ? 'active' : ''}">
      <div class="pname"><span>${esc(p.name)}</span>
        ${p.overdue_count ? `<span class="chip overdue" title="Overdue tasks">⚠ ${p.overdue_count}</span>` : ''}
        ${p.status !== 'active' ? `<span class="small muted">${PSTATUS[p.status]}</span>` : ''}
      </div>
      <div class="progress" title="${p.done_count}/${p.task_count} tasks done"><div style="width:${pct}%"></div></div>
    </a></li>`;
  }).join('') || '<li class="empty small">No projects yet</li>';
  const nav = state.view === 'idea' ? 'ideas' : state.view;
  navCountUse(nav);
  $$('#topnav a, #top-menu a').forEach((a) => a.classList.toggle('active', a.dataset.nav === nav));
  $('#menu-btn').classList.toggle('active', !!$('#top-menu a.active'));
  toggleMenu(false);
}

// A page with edits not saved yet sets leaveGuard (→ true when it may be left); the router asks it first and, if
// told no, puts the address back and stays. lastHash: where the page was.
let leaveGuard = null; let lastHash = location.hash;
async function route() {
  if (leaveGuard && location.hash !== lastHash && !leaveGuard()) { history.replaceState(null, '', lastHash || '#/'); return; }
  // 💾 changes waiting on the Save bar: asked before they're dropped
  if (location.hash !== lastHash && saveBar.any()) {
    const n = saveBar.count(); if (!confirm(`${n} change${n === 1 ? '' : 's'} not saved yet — leave and drop ${n === 1 ? 'it' : 'them'}?`)) { history.replaceState(null, '', lastHash || '#/'); return; }
  }
  if (location.hash !== lastHash) saveBar.reset();
  leaveGuard = null; lastHash = location.hash;
  document.body.classList.remove('sidebar-open');
  main().classList.remove('cockpit-main', 'kpi-dash', 'nl-fit', 'nl-kpi', 'nl-cpm', 'nl-nb'); // Home (and Reporting's Quality and EHS) fit the screen; every other page scrolls
  let [view = 'dashboard', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  // the planner on its own: Planning, the activity log and backups only
  if (state.mode === 'planner' && !['planning', 'log', 'backups'].includes(view)) { view = 'planning'; rest = []; }
  // 🧩 a page the account's modules don't include: the dashboard instead
  if (view === 'backups' && !acctRight('backups')) {
    toast('That\'s part of the setup — only an admin can open it', 'error'); location.replace('#/dashboard'); view = 'dashboard'; rest = [];
  }
  // Reporting: each tab has its own module; a tab the account doesn't have goes to one it does
  if (view === 'kpi' && rest[0] !== 'production' && !kpiTabOk(kpiTabOf(rest))) {
    const first = KPI_TABS.find(([k]) => kpiTabOk(k));
    if (!first) { toast(`Your account doesn't include Reporting — ask an admin`, 'error'); location.replace('#/dashboard'); view = 'dashboard'; rest = []; }
    else { location.replace(first[3]); rest = first[3].split('/').slice(2); }
  }
  // Timing moved from Reporting to Production › Insights: old links go there
  if (view === 'kpi' && rest[0] === 'production') { store.set('planHalf', 'insights'); store.set('planInsight', 'timing'); location.replace('#/planning'); view = 'planning'; rest = []; }
  // 🔧 a maintenance issue (#/maint/12, e.g. from a ✉ message): Production › Maintenance, with it open
  if (view === 'maint') { location.replace(`#/maintenance/tickets${rest[0] ? `/${rest[0]}` : ''}`); return; } // (the old address)
  const mod = MOD_OF_VIEW[view];
  // (a project's own page: anyone on the project, Management or not; the server says no to the others)
  if (mod && !modOk(mod) && view !== 'project') { toast(`Your account doesn't include ${ACCT.modules.find((m) => (m.areas || []).includes(mod))?.label || mod} — ask an admin`, 'error'); location.replace('#/dashboard'); view = 'dashboard'; rest = []; }
  // 📊 Production opens on each tab's Dashboard when you come to it from another page (the view you pick is kept while
  // you stay: switching tabs, a refresh after a change)
  if (view === 'planning' && state.view !== 'planning') for (const k of ['planView', 'planView_otto', 'planView_disp']) store.set(k, 'dash');
  state.view = view;
  state.projectId = view === 'project' ? rest[0] : null;
  if (typeof nlHeadReset === 'function') nlHeadReset(view); // ✨ the new layout's page head: cleared unless it's this page's
  renderSidebar();
  try {
    if (view === 'project') await renderProject(rest[0], rest[1]);
    else if (view === 'maintenance') await renderMaintModule(rest[0], rest[1]);
    else if (view === 'tasks') await (typeof nlTasksOn === 'function' && nlTasksOn() ? nlRenderTasks() : renderTasks()); // ✨ the trial's Tasks page (nl-tasks.js)
    else if (view === 'kanban') await renderKanban();
    else if (view === 'team') { await renderTeam(); if (typeof nlTeamHead === 'function') nlTeamHead(); }
    else if (view === 'capex') await renderCapex(rest[0]);
    else if (view === 'tickets') await renderTickets();
    else if (view === 'ideas') await renderIdeas();
    else if (view === 'idea') await renderIdea(rest[0]);
    else if (view === 'settings') await renderSettings();
    else if (view === 'report') await renderReport(rest[0]);
    else if (view === 'kpi') await renderKpi(rest[0], rest[1]);
    else if (view === 'planning') { await renderPlanning(); if (rest[0] === 'wo' && rest[1]) { pfBack.length = 0; pfCurrent = null; pfOpen('wo', decodeURIComponent(rest[1])); } } // #/planning/wo/<work order>: Production, with it open
    else if (view === 'cpm') await renderCpm(rest[0]);
    else if (view === 'sim') await renderSim(rest[0]);
    else if (view === 'forecast') await renderForecast();
    else if (view === 'cards') await renderCards();
    else if (view === 'log') await renderLog();
    else if (view === 'backups') await renderBackups();
    else if (view === 'contacts') await renderContacts();
    else if (view === 'mine') await renderMine();
    else if (view === 'calendar') await renderCalendar();
    else if (view === 'notebook') await renderNotebook(rest[0], rest[1]);
    else if (view === 'library') await renderLibrary(rest[0], rest.slice(1).join('/'));
    else if (view === 'search') await renderSearch(decodeURIComponent(rest.join('/')));
    else if (view === 'runs' && typeof nlDrillPage === 'function') await nlDrillPage(rest.join('/')); // Production runs as a page (the drill panel's Open as a page)
    else if (view === 'nl-kit' && typeof nlKitPage === 'function' && document.body.classList.contains('nl')) await nlKitPage(); // ✨ the new layout's pieces, previewed (nl-kit.js)
    else if (view === 'panels') { state.view = 'dashboard'; renderSidebar(); await renderPanels(); } // the panel Home (being tried out)
    else { state.view = 'dashboard'; renderSidebar(); if (typeof nlHomeOn === 'function' && nlHomeOn()) await nlRenderHome(); else if (view === 'dashboard' && rest[0] !== 'classic' && (await panelsLoad()).home) await renderPanels(); else await renderDashboard(); } // ✨ the trial's Home (nl-home.js)
  } catch (err) {
    main().innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="pre">${esc(err.message)}</p></div>`;
  }
  reschedHydrate(main());
  planFindBar(state.view === 'planning' && store.get('planHalf') !== 'personnel'); // (not on Production › Personnel)
  if (typeof nlPageAfter === 'function') nlPageAfter(state.view); // ✨ the new layout's head for the other pages (nl-pages.js)
}

// Re-renders the current view (keeping scroll) and the sidebar.
async function refresh() {
  const scroll = main().scrollTop;
  await Promise.all([loadProjects(), route()]);
  main().scrollTop = scroll;
  pollAlerts();
}

// ======================================================================
// Dashboard
// ======================================================================

// "Phase 2/3: Roll-out · ends 12 Dec" for projects split into phases.
function phaseLine(p) {
  if (!p.phase_count) return '';
  if (!p.current_phase) return `All ${p.phase_count} phases complete`;
  const ph = p.current_phase;
  const late = ph.due_at && p.status !== 'completed' && dayDiff(ph.due_at) < 0;
  return `Phase ${ph.position}/${p.phase_count}: ${esc(ph.name)}${ph.due_at
    ? ` · <span class="${late ? 'status-blocked' : ''}">${late ? 'was due' : 'ends'} ${esc(fmtShortDate(ph.due_at))}</span>` : ''}`;
}

function miniTask(t) {
  // 🌳 a report's task, on People: what it is and where it stands, nothing more (it's theirs: it doesn't open)
  if (t.team_view) {
    return `<li class="team-view ${t.parent_id ? 'is-sub' : ''}" title="${esc(t.owner || 'Their')} task, shown here as you're their manager — its details are theirs">
      <span class="team-st st-${t.status}" title="${esc(STATUS[t.status] || t.status)}">${STATUS_ICON[t.status] || ''}</span>
      <span class="t">${esc(t.title)}</span>
      ${t.project_name ? `<span class="small muted">${esc(t.project_name)}</span>` : ''}
      ${prioPill(t.priority)} ${dueChip(t)} ${ownerChip(t)} ${waitingChip(t)} ${pctBar(t).replace(/<button[^>]*>/, '<span class="tl-pct-btn static">').replace('</button>', '</span>')}
    </li>`;
  }
  return `<li class="${t.status === 'done' ? 'done' : ''} ${t.parent_id ? 'is-sub' : ''}">
    <input type="checkbox" data-action="toggle-task" data-id="${t.id}" data-subs="${t.subtask_count - t.subtask_done}" ${t.status === 'done' ? 'checked' : ''}>
    <span class="t" data-action="open-task" data-id="${t.id}">${t.parent_id ? `<span class="sub-mark" title="Subtask of ${esc(t.parent_title || '')}">↳ ${esc(t.parent_title || 'subtask')} ›</span> ` : ''}${esc(t.title)}</span>
    ${t.project_id ? `<a class="small" href="#/project/${t.project_id}">${esc(t.project_name)}</a>` : '<a class="small muted" href="#/tasks">Tasks</a>'}
    ${prioPill(t.priority)} ${dueChip(t)} ${ownerChip(t)} ${waitingChip(t)} ${repeatChip(t)}
  </li>`;
}

// Health of an ongoing project, always shown as icon + word (never colour alone).
function projectHealth(p) {
  if (p.status === 'on_hold') return { key: 'hold', icon: '⏸', label: 'On hold', why: 'Project is on hold' };
  const risk = [];
  if (p.overdue_count) risk.push(`${p.overdue_count} overdue task${p.overdue_count === 1 ? '' : 's'}`);
  if (p.due_at && dayDiff(p.due_at) < 0) risk.push('project is past its due date');
  if (risk.length) return { key: 'risk', icon: '⚠', label: 'At risk', why: risk.join(', ') };
  const watch = [];
  if (p.blocked_count) watch.push(`${p.blocked_count} blocked task${p.blocked_count === 1 ? '' : 's'}`);
  if (p.due_at && dayDiff(p.due_at) <= 7) watch.push(`project due ${dueLabel(p.due_at)}`);
  if (watch.length) return { key: 'watch', icon: '◐', label: 'Watch', why: watch.join(', ') };
  return { key: 'ok', icon: '✓', label: 'On track', why: 'Nothing overdue or blocked' };
}
const HEALTH_ORDER = { risk: 0, watch: 1, ok: 2, hold: 3 };

// ---- long lists: the first few shown, the rest behind "Show more" -------------------------------
// Items past the first n are drawn hidden (data-more); the button under them shows `step` more at a
// time. A list's scope is the nearest .more-scope (or the button's parent).
const DASH_SHOWN = 6; // dashboard boxes
const DONE_SHOWN = 12; // completed tasks
const hideItem = (html) => html.replace(/<(li|div|tr)\b/, '<$1 data-more hidden');
const moreButton = (rest, step, word = '') => (rest > 0 ? `<button type="button" class="link small show-more" data-show-more="${step}" data-word="${esc(word)}">Show ${Math.min(step, rest)} more${word ? ` ${esc(word)}` : ''} <span class="muted">(${rest} hidden)</span></button>` : '');
function cappedList(items, n, { cls = 'mini', word = '' } = {}) {
  return `<div class="more-scope"><ul class="${cls}">${items.map((h, i) => (i < n ? h : hideItem(h))).join('')}</ul>${moreButton(items.length - n, n, word)}</div>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-show-more]');
  if (!b) return;
  const scope = b.closest('.more-scope') || b.parentElement;
  const step = Number(b.dataset.showMore) || 6;
  const hidden = $$('[data-more][hidden]', scope);
  hidden.slice(0, step).forEach((el) => { el.hidden = false; });
  const rest = hidden.length - step;
  if (rest <= 0) b.remove();
  else b.innerHTML = `Show ${Math.min(step, rest)} more${b.dataset.word ? ` ${esc(b.dataset.word)}` : ''} <span class="muted">(${rest} hidden)</span>`;
});
// A task list with only the latest completed tasks shown (the rest behind "Show more").
function taskListHtml(list, p, hideDone, o = {}) {
  const done = list.filter((t) => t.status === 'done').sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || '')));
  const hide = new Set(done.slice(DONE_SHOWN).map((t) => t.id));
  const tracks = (t) => (t.progress !== null && t.progress !== undefined) || (t._all || t.children || []).some(tracks);
  const row = (t) => taskRow(t, p, hideDone, { ...o, crumb: o.crumb, ctx: t._ctx, pctCol: list.some(tracks) });
  return `<div class="more-scope"><ul class="tasks tl-list ${o.project ? 'with-proj' : ''}">${list.map((t) => (hide.has(t.id) ? hideItem(row(t)) : row(t))).join('')}</ul>${moreButton(hide.size, DONE_SHOWN, 'completed')}</div>`;
}

// 🎯 the day and week Home's focus shows (null: today, this week); back to them when the page is opened afresh
const HOME_FX = { day: null, week: null };
// one line per task, as on Home (and in the Tasks panel): priority edge, tick, title (↳ its task), project, people, when
const homeDueBit = (t) => { if (!t.due_at) return ''; const n = dayDiff(t.due_at); return `<span class="ck-due ${n < 0 ? 'bad' : n <= 1 ? 'soon' : ''}" title="Due ${esc(fmtDate(t.due_at))}">${n < 0 ? `${-n}d late` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : esc(fmtShortDate(t.due_at))}</span>`; };
const homeTaskRow = (t, extra = '') => `<li class="ck-row p${t.priority || 2} st-${t.status || 'todo'}">
      <input type="checkbox" data-action="toggle-task" data-id="${t.id}" data-subs="${(t.subtask_count || 0) - (t.subtask_done || 0)}" title="Mark done">
      ${t.status === 'blocked' ? '<span class="ck-st" title="Blocked">⛔</span>' : t.status === 'on_hold' ? '<span class="ck-st" title="On hold">⏸</span>' : t.status === 'in_progress' ? '<span class="ck-st go" title="In progress">▶</span>' : ''}
      <span class="ck-t" data-action="open-task" data-id="${t.id}" title="${esc(t.parent_title ? `${t.parent_title} › ${t.title}` : t.title)}">${t.parent_title ? `<span class="ck-par">↳ ${esc(t.parent_title)} ›</span> ` : ''}${esc(t.title)}</span>
      ${extra}
      ${t.project_id ? `<a class="ck-proj" href="#/project/${t.project_id}" title="${esc(t.project_name)}">${esc(t.project_name)}</a>` : ''}
      ${t.waiting_on ? `<span class="ck-wait" title="Waiting on ${esc(t.waiting_on)}">⏳ ${esc(t.waiting_on)}</span>` : ''}
      <span class="ck-who">${splitOwners(t.owner).slice(0, 2).map(personDot).join('')}</span>
      ${homeDueBit(t)}</li>`;
async function renderDashboard() {
  const who = store.get('homePerson', '') || '';
  const qs = new URLSearchParams(Object.entries({ focus_person: who, fx_day: HOME_FX.day || '', fx_week: HOME_FX.week || '' }).filter(([, v]) => v)).toString();
  const [d0] = await Promise.all([api.get(`/dashboard${qs ? `?${qs}` : ''}`), loadProjects()]);
  // 👤 one person's view: the tasks they own, the projects they're on
  const mineT = (t) => !who || splitOwners(t.owner).some((o) => sameName(o, who));
  const onProj = (p) => !who || [p.leader, p.sponsor, p.team_names, p.task_owners].some((v) => splitOwners(v).some((o) => sameName(o, who)));
  const d = { ...d0, ...Object.fromEntries(['overdue', 'today', 'week', 'blocked', 'waiting', 'high_priority'].map((k) => [k, d0[k].filter(mineT)])) };
  const everyone = [...new Set([...state.projects.filter((p) => ['active', 'on_hold'].includes(p.status)).flatMap((p) => [p.leader, p.sponsor, p.team_names, p.task_owners].flatMap(splitOwners)),
    ...['overdue', 'today', 'week', 'blocked', 'waiting', 'high_priority'].flatMap((k) => d0[k].flatMap((t) => splitOwners(t.owner)))].map((n) => n.trim()))]
    .filter((n, i, a) => a.findIndex((x) => sameName(x, n)) === i).sort((a, b) => a.localeCompare(b));
  const ongoing = state.projects
    .filter((p) => (p.status === 'active' || p.status === 'on_hold') && onProj(p))
    .map((p) => ({ ...p, health: projectHealth(p) }))
    .sort((a, b) => HEALTH_ORDER[a.health.key] - HEALTH_ORDER[b.health.key] || b.priority - a.priority
      || String(a.due_at || '9').localeCompare(String(b.due_at || '9')));
  const active = ongoing.filter((p) => p.status === 'active');
  const onHold = ongoing.length - active.length;
  const atRisk = ongoing.filter((p) => p.health.key === 'risk').length;
  const monthAgo = new Date(Date.now() - 30 * 86400000).toISOString();
  const recentlyDone = state.projects.filter((p) => p.status === 'completed' && p.completed_at > monthAgo).length;

  // ---- Home in one view: everything on one screen, each panel scrolling on its own if it's long ----
  const TABS = [['overdue', '⚠', 'Overdue', d.overdue, 'Nothing overdue 🎉'], ['today', '📅', 'Today', d.today, 'Nothing else due today'],
    ['week', '🗓', '7 days', d.week, 'Nothing due in the next 7 days'], ['blocked', '⛔', 'Blocked', d.blocked, 'Nothing blocked'],
    ['waiting', '⏳', 'Waiting', d.waiting, 'Not waiting on anyone'], ['high', '🔥', 'High', d.high_priority, 'No open high-priority tasks']];
  let tab = store.get('homeTaskTab', '');
  if (!TABS.some(([k]) => k === tab)) tab = (TABS.find(([, , , l]) => l.length) || TABS[0])[0];
  const chip = (tone, ico, n, label, jump, title) => `<button type="button" class="ck-kpi ${tone} ${n ? '' : 'zero'}" data-ck-jump="${jump}" title="${esc(title || label)}">${ico} <b>${n.toLocaleString()}</b> ${label}</button>`;
  const panel = (id, title, body, { count = null, tools = '', cls = '' } = {}) => `<section class="ck-panel ${cls}" id="${id}"><header class="ck-ph"><h3>${title}${count !== null ? ` <span class="ck-n">${count}</span>` : ''}</h3>${tools}</header><div class="ck-pb">${body}</div></section>`;
  const empty = (t) => `<div class="ck-empty">${t}</div>`;
  // one line per task: priority edge, tick, title (↳ its task), project, people, when
  const dueBit = homeDueBit; const row = homeTaskRow;
  // 🎯 focus: why each one is there, as small chips
  const why = (x) => `<span class="ck-why">${x.reasons.slice(0, 2).map((r) => `<span class="why ${/overdue|past its|was due|blocked/.test(r) ? 'bad' : /today|tomorrow|chase|critical/.test(r) ? 'warn' : ''}">${esc(r)}</span>`).join('')}</span>`;
  const focusRow = (x) => (x.kind === 'project'
    ? `<li class="ck-row ck-projrow"><span class="ck-st">🗂</span><a class="ck-t" href="#/project/${x.id}" title="A project to talk about">${esc(x.title)}</a>${why(x)}</li>`
    : row({ ...x, status: x.status || 'todo' }, why(x)));
  // Focus, full height: Today and This week, each with what's been set out to do (＋ adds to it; not done carries
  // on), the suggestions worked out from the tasks and projects (＋ takes one in), and the meetings planned
  const fi = d.focus_items || { day: [], week: [] };
  const todayKey = fi.today || new Date().toISOString().slice(0, 10);
  const isoWeek = (iso) => { const t = new Date(`${iso}T12:00:00`); t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7)); const w1 = new Date(t.getFullYear(), 0, 4); return 1 + Math.round(((t - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7); };
  // the day and week shown (picked, or today and this week)
  const dayP = fi.day_period || todayKey; const weekP = fi.week_period || fi.monday || todayKey;
  const isToday = dayP === todayKey; const isThisWeek = weekP === fi.monday;
  const mon = new Date(`${weekP}T12:00:00`); const sun = new Date(mon); sun.setDate(sun.getDate() + 6);
  const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const isoYear = (iso) => { const t = new Date(`${iso}T12:00:00`); t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7)); return t.getFullYear(); };
  const weekVal = (iso) => `${isoYear(iso)}-W${String(isoWeek(iso)).padStart(2, '0')}`;
  const dShort = (x) => x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const localDayOf = (iso) => { const x = new Date(iso); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const fxItem = (f) => `<li class="fx-item ${f.done_at ? 'done' : ''}" data-fx-id="${f.id}">
      <input type="checkbox" data-fx-done="${f.id}" ${f.done_at ? 'checked' : ''} title="${f.done_at ? 'Not done after all' : 'Done'}">
      <span class="fx-text" ${f.task_id ? `data-action="open-task" data-id="${f.task_id}" title="Open the task"` : f.project_id ? `data-action="open-project" data-id="${f.project_id}" title="Open the project"` : 'title="Double-click to change"'}>${esc(f.text)}</span>
      ${f.carried ? `<span class="fx-carry" title="Set for ${esc(f.scope === 'week' ? `the week of ${fmtShortDate(f.period)}` : fmtDate(f.period))}, not done yet">↻ ${esc(f.scope === 'week' ? `W${isoWeek(f.period)}` : fmtShortDate(f.period))}</span>` : ''}
      ${f.project_name && !f.task_id ? '' : f.project_name ? `<span class="ck-proj">${esc(f.project_name)}</span>` : ''}
      ${f.task_status && f.task_status !== 'done' && f.task_status !== 'todo' ? `<span class="ck-st" title="${esc(STATUS[f.task_status] || f.task_status)}">${STATUS_ICON[f.task_status] || ''}</span>` : ''}
      <button type="button" class="icon fx-edit" data-fx-edit="${f.id}" title="Change">✎</button><button type="button" class="icon fx-del" data-fx-del="${f.id}" title="Remove from the focus">✕</button></li>`;
  const picked = new Set([...fi.day, ...fi.week].filter((f) => !f.done_at).map((f) => (f.task_id ? `t${f.task_id}` : f.project_id ? `p${f.project_id}` : '')));
  const sugg = (k, items) => { const left = (items || []).filter((x) => !picked.has(`${x.kind === 'project' ? 'p' : 't'}${x.id}`));
    return left.length ? `<details class="fx-sugg" ${store.get(`fxSugg:${k}`, false) ? 'open' : ''} data-fx-sugg="${k}"><summary>Suggested <b>${left.length}</b> <span class="muted small">— worked out from due dates, blockers and projects</span></summary><ul class="fx-slist">${left.map((x) => `<li class="fx-srow">
        <button type="button" class="icon fx-pick" data-fx-pick="${k}" data-kind="${x.kind === 'project' ? 'project' : 'task'}" data-id="${x.id}" title="Add to the focus">＋</button>
        <span class="fx-stitle" data-action="${x.kind === 'project' ? 'open-project' : 'open-task'}" data-id="${x.id}">${x.kind === 'project' ? '' : ''}${esc(x.title)}</span>${why(x)}</li>`).join('')}</ul></details>` : ''; };
  const meetRow = homeMeetRow; // SITHUB's meetings and Outlook's (calendar.js)
  // the meetings of the day shown under the day; the rest of the week shown's under the week
  const mToday = outlookMerge(d.meetings_day, d.outlook_day);
  const shownIds = new Set(mToday.map((m) => m.id));
  const mRest = outlookMerge(d.meetings_week, d.outlook_week).filter((m) => !shownIds.has(m.id));
  // ◀ ▶, a calendar to pick a day (or a week) and the way back to today (this week)
  const weekInput = (() => { const i = document.createElement('input'); i.type = 'week'; return i.type === 'week'; })();
  const fxNav = (k) => (k === 'day'
    ? `<div class="fx-nav"><button type="button" class="icon" data-fx-step="day" data-n="-1" title="The day before">◀</button><input type="date" data-fx-pickdate="day" value="${dayP}" title="Pick a day to set its focus"><button type="button" class="icon" data-fx-step="day" data-n="1" title="The day after">▶</button>${isToday ? '' : '<button type="button" class="small" data-fx-now="day">Today</button>'}</div>`
    : `<div class="fx-nav"><button type="button" class="icon" data-fx-step="week" data-n="-7" title="The week before">◀</button>${weekInput ? `<input type="week" data-fx-pickdate="week" value="${weekVal(weekP)}" title="Pick a week to set its focus">` : `<input type="date" data-fx-pickdate="week" value="${weekP}" title="Pick a day in the week to set its focus">`}<button type="button" class="icon" data-fx-step="week" data-n="7" title="The week after">▶</button>${isThisWeek ? '' : '<button type="button" class="small" data-fx-now="week">This week</button>'}</div>`);
  const fxSec = (k, kicker, title, items, suggItems, meetTitle, meets, withDay, emptyMsg, addFor) => `<div class="fx-sec fx-${k}">
      <header class="fx-head"><div><div class="fx-kicker">${kicker}</div><h3>${title}${who ? ` <span class="ck-sub">${esc(who)}</span>` : ''}</h3>${fxNav(k)}</div>
        <button type="button" class="fx-add" data-fx-add="${k}" title="Add to the focus of ${esc(addFor)}">＋</button></header>
      <div class="fx-body">
        <form class="fx-new" data-fx-new="${k}" data-period="${k === 'day' ? dayP : weekP}" hidden><input type="text" maxlength="300" placeholder="What ${k === 'day' ? `needs doing ${isToday ? 'today' : 'that day'}` : `matters ${isThisWeek ? 'this week' : 'that week'}`}? (Enter · Esc)" autocomplete="off"></form>
        <ul class="fx-list">${items.length ? items.map(fxItem).join('') : `<li class="fx-none">${emptyMsg}</li>`}</ul>
        ${sugg(k, suggItems)}
        <details class="fx-meet" data-fx-meet="${k}" ${store.get(`fxMeet:${k}`, true) ? 'open' : ''}><summary title="Show or hide the meetings (remembered)"><h4>${meetTitle} <span class="ck-n">${meets.length}</span></h4></summary>${meets.length ? `<ul class="fx-mlist">${meets.map((m) => meetRow(m, withDay)).join('')}</ul>` : '<div class="ck-empty">No meetings planned.</div>'}</details>
      </div></div>`;
  const focusPanel = `<section class="ck-panel ck-focus2" id="ck-focus">
      ${(() => { const dl = new Date(`${dayP}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }); const dd = dayDiff(dayP);
    return fxSec('day', `${isToday ? 'Make today count' : dd === 1 ? 'Tomorrow' : dd === -1 ? 'Yesterday' : dd > 0 ? `In ${dd} days` : `${-dd} days ago`} · ${esc(dl)}`, isToday ? 'Today’s focus' : `Focus for ${esc(new Date(`${dayP}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }))}`,
      fi.day, isToday ? d.focus?.day : null, isToday ? 'Meetings today' : 'Meetings that day', mToday, false, isToday ? 'Nothing set yet — ＋ adds what today is for.' : 'Nothing set for that day — ＋ adds to it.', isToday ? 'today' : dl); })()}
      ${fxSec('week', `${isoYear(weekP)}-W${String(isoWeek(weekP)).padStart(2, '0')} · ${dShort(mon)} – ${dShort(sun)}`, isThisWeek ? 'This week’s focus' : weekP > (fi.monday || '') && (new Date(`${weekP}T12:00:00`) - new Date(`${fi.monday}T12:00:00`)) / 86400000 < 8 ? 'Next week’s focus' : `Focus for week ${isoWeek(weekP)}`,
        fi.week, isThisWeek ? d.focus?.week : null, isThisWeek ? 'Meetings this week' : 'Meetings that week', mRest, true, isThisWeek ? 'Nothing set yet — ＋ adds what this week is for.' : 'Nothing set for that week — ＋ adds to it.', isThisWeek ? 'this week' : `week ${isoWeek(weekP)}`)}
    </section>`;
  const tasksPanel = panel('ck-tasks', 'Tasks', TABS.map(([k, , , l, msg]) => `<ul class="ck-list" data-ck-list="${k}" ${tab === k ? '' : 'hidden'}>${l.length ? l.map((t) => row(t)).join('') : `<li>${empty(msg)}</li>`}</ul>`).join(''),
    { tools: `<div class="ck-tabs" role="tablist">${TABS.map(([k, , label, l]) => `<button type="button" role="tab" data-ck-tab="${k}" class="${tab === k ? 'on' : ''} ${l.length ? '' : 'zero'} ${k === 'overdue' || k === 'blocked' ? 'bad' : ''}" aria-selected="${tab === k}">${label} <b>${l.length}</b></button>`).join('')}</div>`, cls: 'ck-tasks' });
  // 🗂 projects: two lines each — health, name, leader, progress, issues, due; then the next action
  const projRow = (p) => {
    const pct = p.task_count ? Math.round((p.done_count / p.task_count) * 100) : 0;
    return `<li class="ck-prow" data-action="open-project" data-id="${p.id}" title="${esc(p.health.why)}">
      <div class="ck-pl1"><span class="health health-${p.health.key}" title="${esc(p.health.label)}: ${esc(p.health.why)}">${p.health.icon}</span><b class="ck-pn" title="${esc(p.name)}">${esc(p.name)}</b>
        ${p.overdue_count ? `<span class="ck-iss bad" title="Overdue tasks">⚠ ${p.overdue_count}</span>` : ''}${p.blocked_count ? `<span class="ck-iss bad" title="Blocked tasks">⛔ ${p.blocked_count}</span>` : ''}
        <span class="ck-who">${splitOwners(p.leader).slice(0, 1).map(personDot).join('')}</span></div>
      <div class="ck-pl2"><span class="ck-meter" title="${p.done_count} of ${p.task_count} tasks done"><i style="width:${pct}%"></i></span><span class="ck-pct">${p.done_count}/${p.task_count}</span>
        ${p.due_at ? `<span class="ck-due ${p.health.key === 'risk' && dayDiff(p.due_at) < 0 ? 'bad' : ''}" title="Project due ${esc(fmtDate(p.due_at))}">${esc(fmtShortDate(p.due_at))}</span>` : ''}
        <span class="ck-next" title="${esc(p.next_action || autoText(p.next_auto) || '')}">${phaseLine(p) ? `<span class="ck-phase">${phaseLine(p)}</span> · ` : ''}${p.next_action ? `▶ ${esc(p.next_action)}` : p.next_auto ? `<span class="muted">▶ ${esc(autoText(p.next_auto))} <i>auto</i></span>` : '<span class="muted">No next action</span>'}</span></div></li>`;
  };
  const projPanel = !projOk() ? '' : panel('ck-projects', `Projects${who ? ` <span class="ck-sub">${esc(who)}</span>` : ''}`,
    ongoing.length ? `<ul class="ck-plist">${ongoing.map(projRow).join('')}</ul>` : empty('No ongoing projects. <button class="link" data-action="new-project">Create one</button>'),
    { count: ongoing.length, tools: modOk('projects') ? '<a class="small" href="#/kanban" title="Health: ⚠ at risk (overdue tasks or past its due date) · ◐ watch (blocked, or due within 7 days) · ✓ on track">Board →</a>' : '', cls: 'ck-projects' });
  const qn = d.quick_notes || [];
  const qnPanel = panel('dash-quick-notes', 'Quick notes', qn.length ? `<ul class="ck-list ck-qn">${qn.map((n) => `<li class="ck-qrow">
      <div class="ck-qtext"><b title="Written ${esc(fmtDateTime(n.created_at))}">${esc(n.title || 'Quick note')}</b><span>${esc(n.body)}</span></div>
      <button class="small primary" data-action="qn-assign" data-id="${n.id}" title="Put it on a task, a new task or a project">→ Assign</button>
      ${ddMenu('⋯', `<button data-action="qn-edit" data-id="${n.id}">✎ Edit</button><button class="danger" data-action="qn-delete" data-id="${n.id}">🗑 Delete</button>`, { right: true })}</li>`).join('')}</ul>` : empty('Nothing to sort. 📝 in the top bar (or N) writes one.'),
    { count: qn.length, tools: '<button class="link small" data-action="quick-note">+ New</button>', cls: qn.length ? 'has-qn' : 'no-qn' });
  const remPanel = panel('ck-reminders', 'Reminders', d.reminders.length ? `<ul class="ck-list">${d.reminders.map((r) => `<li class="ck-row">
      <span class="ck-when">${esc(fmtDateTime(r.remind_at, { weekday: false }))}</span>
      <span class="ck-t" ${r.task_id ? `data-action="open-task" data-id="${r.task_id}"` : ''}>${esc(r.message || r.task_title || 'Reminder')}</span>
      <button class="icon" data-action="delete-reminder" data-id="${r.id}" title="Delete reminder">✕</button></li>`).join('')}</ul>` : empty('No reminders set'),
    { count: d.reminders.length, cls: d.reminders.length ? '' : 'ck-small' });
  const notesPanel = panel('ck-notes', 'Latest notes', d.recent_notes.length ? `<ul class="ck-list">${d.recent_notes.map((n) => `<li class="ck-note">
      <div class="ck-nmeta">${esc(fmtRelative(n.created_at))} · ${n.project_id ? `<a href="#/project/${n.project_id}">${esc(n.project_name)}</a>` : '<a href="#/tasks">Tasks</a>'}${n.task_title ? ` · <a href="javascript:void 0" data-action="open-task" data-id="${n.task_id}">${esc(n.task_title)}</a>` : ''}</div>
      <div class="ck-nbody">${linkify(n.body)}</div></li>`).join('')}</ul>` : empty('No notes yet'), { count: d.recent_notes.length });

  main().classList.add('cockpit-main');
  main().innerHTML = `<div class="cockpit ${projOk() ? '' : 'no-projects'}">
    <div class="ck-head">
      <h1>Home</h1><a class="small pn-try" href="#/panels" title="A Home of boxes you fill yourself: your lists, shortcuts to modules and tabs, links, notes (being tried out)">Panels <span class="pn-beta">trial</span></a>
      <label class="person-pick" title="One person's tasks, projects and focus — for a 1:1 or a review">${who ? personDot(who) : '👤'}<select id="home-person"><option value="">Everyone</option>${ACCT.account?.person ? `<option value="${esc(ACCT.account.person)}" ${sameName(who, ACCT.account.person) ? 'selected' : ''}>Me (${esc(ACCT.account.person)})</option>` : ''}${everyone.filter((n) => !ACCT.account?.person || !sameName(n, ACCT.account.person)).map((n) => `<option ${sameName(n, who) ? 'selected' : ''}>${esc(n)}</option>`).join('')}${who && !everyone.some((n) => sameName(n, who)) ? `<option selected>${esc(who)}</option>` : ''}</select></label>
      <div class="ck-kpis">
        ${projOk() ? chip('', '🗂', active.length, `active${onHold ? ` · ${onHold} on hold` : ''}`, 'projects', [onHold && `${onHold} on hold`, recentlyDone && `${recentlyDone} completed this month`].filter(Boolean).join(' · ') || 'Active projects') : ''}
        ${projOk() ? chip(atRisk ? 'bad' : '', '⚠', atRisk, 'at risk', 'projects', 'Projects with overdue work or past their due date') : ''}
        ${chip(d.overdue.length ? 'bad' : '', '⏰', d.overdue.length, 'overdue', 'overdue', 'Overdue tasks')}
        ${chip(d.today.length ? 'warn' : '', '📅', d.today.length + d.week.length, `due 7d${d.today.length ? ` · ${d.today.length} today` : ''}`, d.today.length ? 'today' : 'week', 'Due in the next 7 days')}
        ${chip(d.blocked.length ? 'bad' : '', '⛔', d.blocked.length, 'blocked', 'blocked', 'Blocked tasks')}
        ${chip('', '⏳', d.waiting.length, 'waiting', 'waiting', d.waiting.length ? `Waiting on others — oldest ${Math.max(...d.waiting.map((t) => daysSince(t.waiting_since || t.updated_at)))}d` : 'Waiting on others')}
        ${modOk('ideas') ? chip('', '💡', d.ideas.open, 'ideas', 'ideas', d.ideas.cost ? `Open ideas — ${money(d.ideas.cost)} total cost` : 'Open ideas') : ''}
      </div>
      <span class="ck-date">${esc(fmtDate(new Date()))}</span>
      ${modOk('report') || modOk('projects') ? ddMenu('⋯', `${modOk('report') ? '<a href="#/report">Status report</a>' : ''}${modOk('projects') ? '<a href="api/export.xlsx">⬇ Everything as an Excel workbook</a>' : ''}`, { title: 'Status report, Excel export', right: true }) : ''}
    </div>
    <div class="ck-grid">
      <div class="ck-col ck-col1">${focusPanel}</div>
      <div class="ck-col ck-col2">${projPanel}${tasksPanel}</div>
      <div class="ck-col ck-col3">${qnPanel}${remPanel}${notesPanel}</div>
    </div></div>`;
  $('#home-person').onchange = (e) => { store.set('homePerson', e.target.value); route(); };
  // 🎯 the focus: ＋ opens the box (Enter adds, Esc closes), tick, ✎ or double-click to change, ✕ to remove, ＋ on a suggestion
  const fxPerson = who || undefined;
  const fxDo = async (fn) => { try { await fn(); route(); } catch (err) { toast(err.message, 'error'); } };
  $$('[data-fx-add]').forEach((b) => { b.onclick = () => { const f = $(`[data-fx-new="${b.dataset.fxAdd}"]`); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); }; });
  $$('[data-fx-new]').forEach((f) => {
    const inp = f.querySelector('input');
    f.onsubmit = (e) => { e.preventDefault(); const text = inp.value.trim(); if (!text) return; fxDo(() => api.post('/focus-items', { scope: f.dataset.fxNew, period: f.dataset.period, text, person: fxPerson })); };
    inp.onkeydown = (e) => { if (e.key === 'Escape') { inp.value = ''; f.hidden = true; } };
  });
  $$('[data-fx-done]').forEach((c) => { c.onchange = () => fxDo(() => api.patch(`/focus-items/${c.dataset.fxDone}`, { done: c.checked })); });
  const fxEdit = (id) => { const el = $(`[data-fx-id="${id}"] .fx-text`); const text = prompt('Focus on', el?.textContent || ''); if (text && text.trim()) fxDo(() => api.patch(`/focus-items/${id}`, { text: text.trim() })); };
  $$('[data-fx-edit]').forEach((b) => { b.onclick = () => fxEdit(b.dataset.fxEdit); });
  $$('.fx-item .fx-text:not([data-action])').forEach((t) => { t.ondblclick = () => fxEdit(t.closest('[data-fx-id]').dataset.fxId); });
  $$('[data-fx-del]').forEach((b) => { b.onclick = () => fxDo(() => api.del(`/focus-items/${b.dataset.fxDel}`)); });
  $$('[data-fx-pick]').forEach((b) => { b.onclick = () => fxDo(() => api.post('/focus-items', { scope: b.dataset.fxPick, [b.dataset.kind === 'project' ? 'project_id' : 'task_id']: Number(b.dataset.id), person: fxPerson })); });
  $$('[data-fx-sugg]').forEach((x) => { x.ontoggle = () => store.set(`fxSugg:${x.dataset.fxSugg}`, x.open); });
  // the meetings under each (today, this week) fold away, each remembered
  $$('[data-fx-meet]').forEach((x) => { x.ontoggle = () => store.set(`fxMeet:${x.dataset.fxMeet}`, x.open); });
  // another day or week: ◀ ▶, the calendar, or back to today (this week)
  const fxGo = (k, iso) => { HOME_FX[k] = iso && iso !== (k === 'day' ? todayKey : fi.monday) ? iso : null; route(); };
  const weekToMonday = (v) => { const m = String(v).match(/^(\d{4})-W(\d{2})$/); if (!m) return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
    const jan4 = new Date(Number(m[1]), 0, 4, 12); jan4.setDate(jan4.getDate() - ((jan4.getDay() + 6) % 7) + (Number(m[2]) - 1) * 7); return ymd(jan4); };
  $$('[data-fx-step]').forEach((b) => { b.onclick = () => { const k = b.dataset.fxStep; const x = new Date(`${k === 'day' ? dayP : weekP}T12:00:00`); x.setDate(x.getDate() + Number(b.dataset.n)); fxGo(k, ymd(x)); }; });
  $$('[data-fx-pickdate]').forEach((i) => { i.onchange = () => { const k = i.dataset.fxPickdate; const v = k === 'week' ? weekToMonday(i.value) : i.value; if (v) fxGo(k, v); }; });
  $$('[data-fx-now]').forEach((b) => { b.onclick = () => fxGo(b.dataset.fxNow, null); });
  const showTab = (k) => { store.set('homeTaskTab', k); $$('[data-ck-tab]').forEach((x) => { x.classList.toggle('on', x.dataset.ckTab === k); x.setAttribute('aria-selected', String(x.dataset.ckTab === k)); }); $$('[data-ck-list]').forEach((l) => { l.hidden = l.dataset.ckList !== k; }); };
  $$('[data-ck-tab]').forEach((b) => { b.onclick = () => showTab(b.dataset.ckTab); });
  $$('[data-ck-jump]').forEach((b) => { b.onclick = () => {
    const k = b.dataset.ckJump;
    if (k === 'ideas') { location.hash = '#/ideas'; return; }
    const el = k === 'projects' ? $('#ck-projects') : (showTab(k), $('#ck-tasks'));
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); el?.classList.add('ck-flash'); setTimeout(() => el?.classList.remove('ck-flash'), 900);
  }; });
}

const quickNoteById = async (id) => (await api.get('/notes/inbox')).find((n) => n.id === Number(id));

// ======================================================================
// Project view
// ======================================================================

function buildTree(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, { ...t, children: [] }]));
  const roots = [];
  for (const t of byId.values()) {
    if (t.parent_id && byId.has(t.parent_id)) byId.get(t.parent_id).children.push(t);
    else roots.push(t);
  }
  const sort = (list) => {
    list.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
    list.forEach((t) => sort(t.children));
    return list;
  };
  return sort(roots);
}

// ---- ✅ task lists: one row per task, its subtasks under it on a tree line --------------------
// Visual management: the priority is the coloured edge (and its pill), the status a coloured button,
// overdue and blocked rows are tinted, a task with subtasks shows a bar of how many are done and can be
// folded (▾). Status and priority change in place from their buttons. Columns line up between tasks and
// subtasks: only the title moves in for a subtask.
const STATUS_ICON = { todo: '○', in_progress: '▶', blocked: '⛔', on_hold: '⏸', done: '✓' };
const folded = () => new Set(store.get('taskFolded', []));
const statusBtn = (t, open = 0) => `<button type="button" class="tl-status st-${t.status}" data-task-status="${t.id}" data-subs="${open}" title="Status: ${STATUS[t.status]} — click to change">${STATUS_ICON[t.status]} <span>${STATUS[t.status]}</span></button>`;
const prioBtn = (t) => `<button type="button" class="tl-prio pill prio-${t.priority}" data-task-prio="${t.id}" title="Priority: ${PRIORITY[t.priority]} — click to change">${PRIORITY[t.priority]}</button>`;
// % done set by hand (opted into in the task's window): its own bar, in the accent colour
function pctBar(t, words = '') {
  if (t.progress === null || t.progress === undefined) return '';
  const v = t.status === 'done' ? 100 : t.progress;
  return `<button type="button" class="tl-pct-btn" data-task-pct="${t.id}" data-pct="${t.progress}" title="${v}% done${t.status === 'done' && t.progress < 100 ? ' (it\'s done)' : ''} — click to change"><span class="tl-prog tl-pct"><i style="width:${v}%"></i></span><span class="tl-prog-n">${v}%${words}</span></button>`;
}
function subProgress(t) {
  const all = t._all || t.children || []; const n = all.length; if (!n) return '';
  const doneN = all.filter((c) => c.status === 'done').length;
  return `<span class="tl-prog" title="${doneN} of ${n} subtasks done"><i style="width:${Math.round((doneN / n) * 100)}%"></i></span><span class="tl-prog-n">${doneN}/${n}</span>`;
}
// o: { depth, drag (reorder handle, default on), project (show the project), crumb (a subtask shown without its parent), ctx (shown only for its matching subtasks) }
function taskRow(t, p, hideDone, o = {}) {
  const depth = o.depth || 0;
  const done = t.status === 'done';
  const added = p.baseline_set_at && !t.is_baseline;
  const children = t.children || [];
  const kids = hideDone ? children.filter((c) => c.status !== 'done') : children;
  const open = (t._all || children).filter((c) => c.status !== 'done').length;
  const overdue = !done && t.due_at && dayDiff(t.due_at) < 0;
  const isFolded = kids.length && folded().has(t.id);
  const cls = ['task', `prio-row-${t.priority}`, `st-${t.status}`, depth ? 'is-sub' : 'is-root', (t._all || children).length ? 'has-kids' : '', done ? 'done' : '', overdue ? 'is-overdue' : '', isFolded ? 'folded' : '', o.ctx ? 'is-ctx' : ''].filter(Boolean).join(' ');
  return `<li class="${cls}" data-id="${t.id}" style="--depth:${depth}">
    <div class="task-line">
      ${o.drag === false ? '<span class="drag-gap"></span>' : dragHandle()}
      <div class="tl-main">
        ${kids.length ? `<button type="button" class="tl-fold" data-fold="${t.id}" aria-expanded="${!isFolded}" title="${isFolded ? 'Show' : 'Fold away'} its subtasks">▾</button>` : '<span class="tl-fold"></span>'}
        <input type="checkbox" data-action="toggle-task" data-id="${t.id}" data-subs="${open}" ${done ? 'checked' : ''} title="${done ? `Completed ${esc(fmtDateTime(t.completed_at))}` : 'Mark done'}">
        ${o.crumb && t.parent_title ? `<span class="sub-mark" title="A subtask of ${esc(t.parent_title)}">↳ ${esc(t.parent_title)} ›</span>` : ''}
        <span class="task-title" data-action="open-task" data-id="${t.id}" data-rename title="Click to open · double-click to rename">${esc(t.title)}</span>
        ${subProgress(t)}
        ${added ? `<span class="badge added" title="Added ${esc(fmtDateTime(t.created_at))}, after the baseline">+ added</span>` : ''}
        ${repeatChip(t)}
        ${t.next_reminder ? `<span class="small" title="Reminder ${esc(fmtDateTime(t.next_reminder))}">🔔</span>` : ''}
        ${t.note_count ? `<span class="small muted" title="Notes">📝 ${t.note_count}</span>` : ''}
        ${t.attachment_count ? `<span class="small muted" title="Attachments">📎 ${t.attachment_count}</span>` : ''}
        ${waitingChip(t)}
        <span class="row-actions">
          <button class="icon" data-action="rename-task" title="Rename (or double-click the title)">✎</button>
          <button class="icon" data-action="add-subtask" data-id="${t.id}" title="Add a subtask">＋ sub</button>
          <button class="icon" data-action="remind-task" data-id="${t.id}" title="Set a reminder">🔔</button>
          ${!o.pctCol && (t.progress === null || t.progress === undefined) ? `<button class="icon" data-task-pct="${t.id}" data-pct="" title="Track % done with a bar, filled in by hand">％</button>` : ''}
        </span>
      </div>
      <div class="tl-meta">
        ${o.project ? `<span class="tl-proj">${depth ? '' : t.project_id ? `<a href="#/project/${t.project_id}" title="${esc(t.project_name)}">${esc(t.project_name)}</a>` : '<span class="muted">Standalone</span>'}</span>` : ''}
        ${o.pctCol ? `<span class="tl-pctcell">${pctBar(t) || `<button type="button" class="tl-cell tl-pct-add" data-task-pct="${t.id}" data-pct="" title="Track % done with a bar, filled in by hand"><span class="tl-add">+ % done</span></button>`}</span>` : ''}
        <button type="button" class="tl-due tl-cell" data-task-due="${t.id}" data-due="${t.due_at ? toDateInput(t.due_at) : ''}" title="Due date — click to set or change">${dueChip(t) || '<span class="tl-add">+ due date</span>'}</button>
        <button type="button" class="tl-owner tl-cell" data-task-owner="${t.id}" data-owner="${esc(t.owner || '')}" data-proj="${t.project_id || ''}" title="Owner — click to set or change">${ownerChip(t) || '<span class="tl-add">+ owner</span>'}</button>
        ${statusBtn(t, open)}
        ${prioBtn(t)}
      </div>
    </div>
    <div class="add-sub-slot" data-slot="${t.id}"></div>
    ${kids.length ? `<ul class="subtasks">${kids.map((c) => taskRow(c, p, hideDone, { ...o, depth: depth + 1, crumb: false, ctx: c._ctx })).join('')}</ul>` : ''}
  </li>`;
}

// ---- the strip of counts over a task list: what needs attention, at a glance; a click filters -----
const TASK_FOCUS = {
  overdue: ['⚠', 'Overdue', (t) => t.status !== 'done' && t.due_at && dayDiff(t.due_at) < 0, 'bad'],
  blocked: ['⛔', 'Blocked', (t) => t.status === 'blocked', 'bad'],
  on_hold: ['⏸', 'On hold', (t) => t.status === 'on_hold', 'hold'],
  in_progress: ['▶', 'In progress', (t) => t.status === 'in_progress', 'go'],
  todo: ['○', 'To do', (t) => t.status === 'todo', ''],
  done: ['✓', 'Done', (t) => t.status === 'done', 'ok'],
  p4: ['', 'Critical', (t) => t.priority === 4 && t.status !== 'done', 'p4'],
  p3: ['', 'High', (t) => t.priority === 3 && t.status !== 'done', 'p3'],
};
// board cards are one line until opened (▸); the opened ones are remembered
function setCardsOpen(cards, open) {
  const set = new Set(store.get('boardOpen', []));
  for (const c of cards) {
    const id = Number(c.dataset.id);
    if (open) set.add(id); else set.delete(id);
    c.classList.toggle('open', open); c.classList.toggle('shut', !open);
    c.querySelector('[data-card-expand]')?.setAttribute('aria-expanded', String(open));
  }
  store.set('boardOpen', [...set].slice(-400));
}
document.addEventListener('click', (e) => {
  const x = e.target.closest('[data-card-expand]');
  if (x) { e.stopPropagation(); const card = x.closest('.tcard'); setCardsOpen([card], !card.classList.contains('open')); return; }
  const all = e.target.closest('[data-board-open]');
  if (all) setCardsOpen($$('.tcard'), all.dataset.boardOpen === 'all');
});
const subCardsToggle = () => `<span class="tb-open"><button type="button" class="link small" data-board-open="all" title="Open every card out, with its details and subtasks">▾ Open all</button> · <button type="button" class="link small" data-board-open="none" title="Every card back to one line">▸ Fold all</button></span><label class="small muted row" title="Give each subtask a card of its own in its status column (marked ↳ with its task), to move it on its own"><input type="checkbox" data-action="board-subcards" ${store.get('boardSubCards', false) ? 'checked' : ''}> ↳ Subtasks as cards</label>`;
function taskStripHtml(flat, focus, { done = true } = {}) {
  const subs = flat.filter((t) => t.parent_id).length;
  const tile = (k) => { const [ic, label, test, tone] = TASK_FOCUS[k]; const n = flat.filter(test).length;
    if (!n && focus !== k && (k === 'done' || k === 'on_hold' || k.startsWith('p'))) return '';
    return `<button type="button" class="ts-tile ts-${tone || 'plain'} ${focus === k ? 'on' : ''} ${n ? '' : 'zero'}" data-task-focus="${k}" title="${focus === k ? 'Show them all again' : `Only the ${label.toLowerCase()} ones`}">${ic ? `<span class="ts-ic">${ic}</span>` : '<i class="ts-dot"></i>'}<b>${n}</b><span>${label}</span></button>`; };
  return `<div class="task-strip" role="group" aria-label="Filter the tasks">
    ${['overdue', 'blocked', 'on_hold', 'in_progress', 'todo', ...(done ? ['done'] : [])].map(tile).join('')}
    <span class="ts-sep"></span>${['p4', 'p3'].map(tile).join('')}
    <span class="spacer"></span>
    <span class="ts-info small muted">${flat.length - subs} task${flat.length - subs === 1 ? '' : 's'} · ${subs} subtask${subs === 1 ? '' : 's'}</span>
    ${focus ? `<button type="button" class="link small" data-task-focus="">✕ Show all</button>` : ''}
  </div>`;
}
// Only the tasks matching the focus, each with the parent it belongs to (shown faded, for context).
function focusTree(roots, focus) {
  const test = TASK_FOCUS[focus]?.[2]; if (!test) return roots;
  const walk = (list) => list.flatMap((t) => {
    const kids = walk(t.children || []); const hit = test(t);
    return hit || kids.length ? [{ ...t, children: kids, _all: t.children || [], _ctx: !hit }] : [];
  });
  return walk(roots);
}
document.addEventListener('click', (e) => {
  const f = e.target.closest('[data-task-focus]');
  if (f) { const k = f.dataset.taskFocus; store.set('taskFocus', store.get('taskFocus', '') === k ? '' : k); route(); return; }
  const fold = e.target.closest('[data-fold]');
  if (fold) {
    const id = Number(fold.dataset.fold); const set = folded(); const li = fold.closest('li[data-id]');
    if (set.has(id)) set.delete(id); else set.add(id);
    store.set('taskFolded', [...set].slice(-300));
    li.classList.toggle('folded', set.has(id)); fold.setAttribute('aria-expanded', String(!set.has(id)));
    fold.title = `${set.has(id) ? 'Show' : 'Fold away'} its subtasks`;
    return;
  }
  const pc = e.target.closest('[data-task-pct]'); if (pc) { taskPctMenu(pc); return; }
  const db = e.target.closest('[data-task-due]'); if (db) { taskDueMenu(db); return; }
  const ob = e.target.closest('[data-task-owner]'); if (ob) { taskOwnerMenu(ob); return; }
  const sb = e.target.closest('[data-task-status]'); if (sb) { taskPickMenu(sb, 'status'); return; }
  const pb = e.target.closest('[data-task-prio]'); if (pb) { taskPickMenu(pb, 'priority'); }
});
// The little menu under a status or priority button
function taskPickMenu(btn, kind) {
  const id = Number(btn.dataset.taskStatus || btn.dataset.taskPrio);
  const items = kind === 'status'
    ? Object.entries(STATUS).map(([k, l]) => `<button type="button" class="tl-status st-${k}" data-pick="${k}">${STATUS_ICON[k]} ${l}</button>`)
    : [4, 3, 2, 1].map((k) => `<button type="button" class="pill prio-${k}" data-pick="${k}">${PRIORITY[k]}</button>`);
  pickMenu(btn, items.join(''), kind, async (v) => {
    try {
      if (kind === 'status') await setTaskStatus(id, v, Number(btn.dataset.subs) || 0);
      else {
        await api.patch(`/tasks/${id}`, { priority: Number(v) });
        // in the task window, it's drawn again; on a page, the page is
        if (modal().open && $('#task-form')) { state.modalDirty = true; await taskModal($('#task-form').dataset.id); } else await refresh();
      }
    } catch (err) { toast(err.message, 'error'); }
  });
}
// ％ the % done from a task list (or a board card): a slider and quick picks, or stop tracking; none yet: starts it
function taskPctMenu(btn) {
  const id = Number(btn.dataset.taskPct); const cur = btn.dataset.pct === '' ? null : Number(btn.dataset.pct); const start = cur ?? 0;
  pickMenu(btn, `<div class="tl-pct-menu"><div class="row" style="gap:8px;align-items:center"><input type="range" min="0" max="100" step="5" value="${start}" class="tl-pct-in" aria-label="% done"><b class="tl-pct-n">${start}%</b></div>
    <div class="tl-pct-quick">${[0, 25, 50, 75, 100].map((v) => `<button type="button" data-pick="${v}" class="${v === cur ? 'on' : ''}">${v}%</button>`).join('')}</div>
    ${cur === null ? '<span class="small muted">Starts a % done bar for this task.</span>' : '<button type="button" data-pick="__off" class="tl-due-clear">✕ Stop tracking % done</button>'}<button type="button" data-pick="${start}" class="tl-pct-set" hidden></button></div>`, 'pct', async (v) => {
    const val = v === '__off' ? null : Number(v); if (val === cur) return;
    try { await api.patch(`/tasks/${id}`, { progress: val }); toast(val === null ? 'No % done bar' : `${val}% done`); await afterInline(); } catch (err) { toast(err.message, 'error'); }
  });
  const m = $('#tl-menu'); const r = m?.querySelector('.tl-pct-in'); if (!r) return;
  r.focus();
  r.addEventListener('input', () => { m.querySelector('.tl-pct-n').textContent = `${r.value}%`; });
  r.addEventListener('change', () => { const s = m.querySelector('.tl-pct-set'); s.dataset.pick = r.value; s.click(); }); // let go: saved
}
// 📅 the due date from a task list: a date, or a quick pick (today, tomorrow, Friday, next Monday, in a week), or none
// ％ the task window's % done: switched on (at 0), dragged, switched off
document.addEventListener('click', async (e) => {
  const on = e.target.closest('[data-tm-pct-on]'); const off = e.target.closest('[data-tm-pct-off]'); if (!on && !off) return;
  const id = $('#task-form')?.dataset.id; if (!id) return;
  try { await api.patch(`/tasks/${id}`, { progress: on ? 0 : null }); await afterInline(); } catch (err) { toast(err.message, 'error'); }
});
document.addEventListener('input', (e) => { const r = e.target.closest('[data-tm-pct]'); if (!r) return; const n = r.parentElement.querySelector('[data-tm-pct-n]'); if (n) n.textContent = `${r.value}%`; });
document.addEventListener('change', async (e) => {
  const r = e.target.closest('[data-tm-pct]'); if (!r) return; const id = $('#task-form')?.dataset.id; if (!id) return;
  try { await api.patch(`/tasks/${id}`, { progress: Number(r.value) }); state.modalDirty = true; const f = $('#saved-flag'); if (f) { f.classList.add('show'); setTimeout(() => f.classList.remove('show'), 1500); } } catch (err) { toast(err.message, 'error'); }
});
async function afterInline() { if (modal().open && $('#task-form')) { state.modalDirty = true; await taskModal($('#task-form').dataset.id); } else await refresh(); }
function taskDueMenu(btn) {
  const id = Number(btn.dataset.taskDue); const cur = btn.dataset.due || '';
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const at = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
  const next = (wd) => { const d = new Date(); let k = (wd - d.getDay() + 7) % 7; if (!k) k = 7; d.setDate(d.getDate() + k); return ymd(d); };
  const quick = [['Today', at(0)], ['Tomorrow', at(1)], ['Friday', next(5)], ['Next Monday', next(1)], ['In a week', at(7)]];
  pickMenu(btn, `<div class="tl-due-menu"><input type="date" class="tl-due-in" value="${cur}" aria-label="Due date">
    <div class="tl-due-quick">${quick.map(([l, v]) => `<button type="button" data-pick="${v}" class="${v === cur ? 'on' : ''}">${l} <span class="muted">${fmtDate(v)}</span></button>`).join('')}</div>
    ${cur ? '<button type="button" data-pick="" class="tl-due-clear">✕ No due date</button>' : ''}<button type="button" data-pick="${cur}" class="tl-due-set" hidden></button></div>`, 'due', async (v) => {
    if (v === cur) return;
    try { await api.patch(`/tasks/${id}`, { due_at: v || null }); toast(v ? `Due ${fmtDate(v)}` : 'No due date'); await afterInline(); } catch (err) { toast(err.message, 'error'); }
  });
  const m = $('#tl-menu'); const inp = m?.querySelector('.tl-due-in');
  if (inp) { inp.focus(); inp.addEventListener('change', () => { const s = m.querySelector('.tl-due-set'); s.dataset.pick = inp.value; s.click(); }); }
}
// 👤 the owners from a task list: the same picker as the task window (contacts, the team), saved with Save
async function taskOwnerMenu(btn) {
  const id = Number(btn.dataset.taskOwner); const cur = btn.dataset.owner || ''; let val = cur || null;
  let groups = []; try { groups = await ownerOptions(btn.dataset.proj ? Number(btn.dataset.proj) : null); } catch { /* none */ }
  pickMenu(btn, `<div class="tl-owner-menu"><div class="tl-owner-pick"></div><div class="row" style="gap:6px;margin-top:6px"><span class="spacer"></span><button type="button" data-pick="__cancel">Cancel</button><button type="button" class="primary" data-pick="__save">Save</button></div></div>`, 'owner', async (v) => {
    if (v !== '__save' || (val || '') === cur) return;
    try { await api.patch(`/tasks/${id}`, { owner: val }); toast(val ? `Owner: ${val}` : 'No owner'); await afterInline(); } catch (err) { toast(err.message, 'error'); }
  });
  const box = $('#tl-menu .tl-owner-pick'); if (!box) return;
  ownerPicker(box, { value: cur, groups, placeholder: "Who's responsible?", onChange: (o) => { val = o; } });
  box.querySelector('.op-input')?.focus();
}
// A small menu under (or above) a button: items are buttons with data-pick; onPick(value) when one is chosen.
function pickMenu(btn, itemsHtml, kind, onPick) {
  $('#tl-menu')?.remove();
  const m = document.createElement('div'); m.id = 'tl-menu'; m.className = `tl-menu card tl-menu-${kind}`; m.setAttribute('role', 'menu');
  m.innerHTML = itemsHtml; (btn.closest('dialog[open]') || document.body).append(m); // in a window: inside it, or it's hidden behind
  const r = btn.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(window.innerWidth - m.offsetWidth - 8, r.left + r.width / 2 - m.offsetWidth / 2))}px`;
  m.style.top = `${r.bottom + 6 + m.offsetHeight > window.innerHeight ? Math.max(8, r.top - m.offsetHeight - 6) : r.bottom + 6}px`;
  (m.querySelector('[data-pick].on') || m.querySelector('[data-pick]'))?.focus();
  const close = () => { m.remove(); document.removeEventListener('mousedown', away, true); document.removeEventListener('keydown', keys, true); };
  const away = (e) => { if (!m.contains(e.target)) close(); };
  const keys = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); btn.focus(); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.target.closest?.('input, .op-menu')) {
      e.preventDefault(); const all = [...m.querySelectorAll('[data-pick]')]; const at = all.indexOf(document.activeElement);
      all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
    }
  };
  setTimeout(() => { document.addEventListener('mousedown', away, true); document.addEventListener('keydown', keys, true); });
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (!b) return; close(); onPick(b.dataset.pick); });
}

function baselineBox(p) {
  if (!p.baseline_set_at) {
    return `<div class="baseline-box"><span>No baseline set. A baseline freezes the original plan so later additions are tracked.</span>
      <button data-action="set-baseline">Set baseline now</button></div>`;
  }
  const snap = p.baseline_snapshot || {};
  const baseIds = new Set((snap.tasks || []).map((t) => t.id));
  const currentIds = new Set(p.tasks.map((t) => t.id));
  const added = p.tasks.filter((t) => !t.is_baseline).length;
  const removed = [...baseIds].filter((id) => !currentIds.has(id)).length;
  let slip = '';
  if (p.baseline_due_at && p.due_at && p.baseline_due_at !== p.due_at) {
    const days = Math.round((new Date(p.due_at) - new Date(p.baseline_due_at)) / 86400000);
    slip = ` <span class="chip ${days > 0 ? 'overdue' : ''}">(${days > 0 ? '+' : ''}${days} day${Math.abs(days) === 1 ? '' : 's'} vs baseline)</span>`;
  }
  return `<div class="baseline-box">
    <span><span class="badge baseline">Baseline</span> set <b>${esc(fmtDateTime(p.baseline_set_at))}</b></span>
    <span>Baseline tasks: <b>${baseIds.size}</b></span>
    <span>Added since: <b>${added}</b></span>
    ${removed ? `<span>Removed since: <b>${removed}</b></span>` : ''}
    <span>Baseline due: <b>${p.baseline_due_at ? esc(fmtDate(p.baseline_due_at)) : '—'}</b>${slip}</span>
    <button class="link" data-action="set-baseline" title="Re-baseline: all current tasks become the new baseline">Re-baseline</button>
  </div>`;
}

// ✎ a note: its tools (edit, delete) and "edited" when it was changed after it was written
const noteTools = (kind, id, del) => `<button class="icon note-edit" data-action="edit-note" data-kind="${kind}" data-id="${id}" title="Edit the note">✎</button><button class="icon" data-action="${del}" data-id="${id}" title="Delete note">✕</button>`;
const noteEdited = (n) => (n.updated_at && n.created_at && Date.parse(n.updated_at) - Date.parse(n.created_at) > 60000 ? ` <span class="small muted note-edited" title="Changed ${esc(fmtDateTime(n.updated_at))}">· edited</span>` : '');
// the note's text becomes a box to change it in: Save (or Ctrl+Enter), Cancel (or Esc)
function noteEditStart(btn) {
  const li = btn.closest('[data-note-id]'); if (!li || li.querySelector('.note-editing')) return;
  const body = li.querySelector('.note-body'); const kind = btn.dataset.kind; const id = btn.dataset.id;
  const was = li.dataset.noteText ?? body.textContent;
  body.hidden = true;
  body.insertAdjacentHTML('afterend', `<div class="note-editing"><textarea rows="${Math.min(12, Math.max(2, was.split('\n').length + 1))}">${esc(was)}</textarea>
    <div class="row" style="gap:6px;justify-content:flex-end"><span class="small muted">Ctrl+Enter saves · Esc cancels</span><button type="button" class="small" data-ne="cancel">Cancel</button><button type="button" class="small primary" data-ne="save">Save</button></div></div>`);
  const box = li.querySelector('.note-editing'); const ta = box.querySelector('textarea');
  ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  const close = () => { box.remove(); body.hidden = false; };
  const save = async () => {
    const v = ta.value.trim(); if (!v) { toast('A note needs some text — use ✕ to delete it', 'error'); return; }
    if (v === was.trim()) { close(); return; }
    try {
      await api.patch(kind === 'idea' ? `/idea-notes/${id}` : `/notes/${id}`, { body: v });
      toast('Note saved');
      if (modal().open && $('#task-form')) { state.modalDirty = true; await taskModal($('#task-form').dataset.id); } else await refresh();
    } catch (err) { toast(err.message, 'error'); }
  };
  box.querySelector('[data-ne="cancel"]').onclick = close; box.querySelector('[data-ne="save"]').onclick = save;
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
}

// 📝 A project's Notes tab: the room the overview doesn't have. The note box across the top; then the notes and
// meetings, newest first under a heading per day, searchable and by task; beside them the change history, a day at
// a time (the latest open).
function projNotesTab(p, timeline) {
  const dayKey = (iso) => String(iso || '').slice(0, 10);
  const dayLabel = (k) => fmtDate(`${k}T12:00`);
  const notes = timeline.filter((i) => i.type === 'note' || i.type === 'meeting');
  const events = timeline.filter((i) => i.type === 'event');
  const byDay = (list, at) => { const m = new Map(); for (const i of list) { const k = dayKey(at(i)); if (!m.has(k)) m.set(k, []); m.get(k).push(i); } return [...m]; };
  const tasksWithNotes = [...new Map(notes.filter((n) => n.task_id).map((n) => [n.task_id, n.task_title])).entries()];
  const noteDays = byDay(notes, (i) => (i.type === 'meeting' ? i.held_at : i.created_at));
  const eventDays = byDay(events, (i) => i.at);
  return `<div class="pn">
    <div class="card pn-compose">
      <textarea id="note-input" placeholder="Write a note… (Enter to save, Shift+Enter for a new line; lines starting [ ] become tasks)"></textarea>
      <div class="pn-compose-side">
        <select id="note-task" title="Attach the note to a task (optional)">
          <option value="">Whole project</option>
          ${p.tasks.filter((t) => t.status !== 'done').map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join('')}
        </select>
        <button class="primary" data-action="save-note">Add note</button>
      </div>
    </div>
    <div class="pn-cols">
      <section class="card pn-notes">
        <div class="list-tools">
          <h2 style="margin:0">Notes &amp; meetings <span class="muted small" id="pn-count">${notes.length}</span></h2>
          <div class="pn-filters">
            <input type="search" id="pn-q" placeholder="Search the notes…">
            <select id="pn-task" title="Notes about one task"><option value="">All notes</option><option value="none">Whole project only</option>${tasksWithNotes.map(([id, t]) => `<option value="${id}">${esc(t)}</option>`).join('')}</select>
          </div>
        </div>
        ${noteDays.length ? noteDays.map(([k, list]) => `<div class="pn-day" data-pn-day><h3 class="pn-dayh">${esc(dayLabel(k))}</h3><ul class="timeline">${list.map((i) => timelineItem(i).replace(/^<li /, `<li data-task="${i.task_id || ''}" `)).join('')}</ul></div>`).join('')
          : '<div class="empty">No notes or meetings yet — write the first one above.</div>'}
        <div class="empty" id="pn-none" hidden>No note matches.</div>
      </section>
      <section class="card pn-history">
        <div class="list-tools"><h2 style="margin:0">Change history <span class="muted small">${events.length}</span></h2></div>
        <p class="small muted" style="margin:0 0 8px">Every change to the project, its tasks, team, phases and costs — a day at a time.</p>
        ${eventDays.length ? eventDays.map(([k, list], n) => `<details class="pn-hday" ${n === 0 ? 'open' : ''}><summary><b>${esc(dayLabel(k))}</b> <span class="muted small">${list.length} change${list.length === 1 ? '' : 's'}</span></summary>
          <ul class="timeline">${list.map((i) => `<li class="event"><span class="pn-time" title="${esc(fmtDateTime(i.at))}">${esc(new Date(i.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }))}</span> ${esc(i.text)}</li>`).join('')}</ul></details>`).join('') : '<div class="empty">No changes recorded yet.</div>'}
      </section>
    </div></div>`;
}
function projNotesWire() {
  $('#note-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveProjectNote(); } });
  const filter = () => {
    const q = $('#pn-q').value.trim().toLowerCase(); const t = $('#pn-task').value; let shown = 0;
    for (const day of $$('[data-pn-day]')) {
      let any = false;
      for (const li of day.querySelectorAll(':scope > .timeline > li')) {
        const ok = (!q || li.textContent.toLowerCase().includes(q)) && (!t || (t === 'none' ? !li.dataset.task : li.dataset.task === t));
        li.hidden = !ok; if (ok) { any = true; shown++; }
      }
      day.hidden = !any;
    }
    $('#pn-count').textContent = shown; const none = $('#pn-none'); if (none) none.hidden = !!shown || !$$('[data-pn-day]').length;
  };
  $('#pn-q').addEventListener('input', filter); $('#pn-task').addEventListener('change', filter);
}

function timelineItem(i) {
  if (i.type === 'meeting') {
    return `<li class="note meeting-item" data-action="open-meeting" data-id="${i.id}" title="Open meeting">
      <div class="when"><span class="when-at">${esc(fmtDateTime(i.held_at))}</span> <b class="when-what" title="${esc(i.title)}">${esc(i.title)}</b>
        ${i.task_title ? `<span class="badge baseline" title="${esc(i.task_title)}">${esc(i.task_title)}</span>` : ''}
        <span class="spacer"></span><span class="small muted">${actionsLabel(i)}</span></div>
      ${i.attendees ? `<div class="small muted">With ${esc(i.attendees)}</div>` : ''}</li>`;
  }
  if (i.type === 'note') {
    return `<li class="note" data-note-id="${i.id}" data-note-kind="note" data-note-text="${esc(i.body)}"><div class="when"><span class="when-at">${esc(fmtDateTime(i.created_at))}</span>${noteEdited(i)}
        ${i.task_title ? `<span class="badge baseline" data-action="open-task" data-id="${i.task_id}" style="cursor:pointer" title="${esc(i.task_title)} — open the task">${esc(i.task_title)}</span>` : ''}
        <span class="spacer"></span>${noteTools('note', i.id, 'delete-note')}</div>
      <div class="note-body pre">${linkify(i.body)}</div></li>`;
  }
  return `<li class="event"><span title="${esc(fmtDateTime(i.at))}">${esc(fmtDateTime(i.at, { weekday: false }))}</span> — ${esc(i.text)}</li>`;
}

// ---- Project team ------------------------------------------------------------------

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const contactLink = (c) => (!c ? '' : /^[^\s@]+@[^\s@]+$/.test(c.trim())
  ? `<a href="mailto:${esc(c.trim())}" onclick="event.stopPropagation()">${esc(c)}</a>` : esc(c));

// Leader and sponsor (from the charter), then the team, each with the open tasks they own.
function teamCard(p) {
  const open = p.tasks.filter((t) => t.status !== 'done');
  const load = (name) => {
    const mine = open.filter((t) => ownsTask(t.owner, name));
    const late = mine.filter((t) => t.due_at && dayDiff(t.due_at) < 0).length;
    if (!mine.length) return '<span class="small muted">no open tasks</span>';
    return `<span class="small" title="${esc(mine.map((t) => t.title).join('\n'))}">☑ ${mine.length} open</span>${late ? ` <span class="chip overdue">⚠ ${late} overdue</span>` : ''}`;
  };
  const team = p.charter.team;
  const known = [p.leader, p.sponsor, ...team.map((m) => m.name)];
  const others = [...new Set(open.flatMap((t) => splitOwners(t.owner)).filter((o) => !known.some((k) => sameName(k, o))))];
  const fixed = (name, role) => (name ? `<li class="team-row"><div><b>${esc(name)}</b> <span class="small muted">${role}</span></div>
    <div>${load(name)}</div></li>` : '');
  return `<div class="card team-card">
    <div class="list-tools"><h2 style="margin:0">Project team <span class="muted small">${team.length + [p.leader, p.sponsor].filter(Boolean).length}</span></h2>
      <button data-action="add-member">＋ Add person</button></div>
    <ul class="team-list">
      ${fixed(p.leader, 'Project leader')}${fixed(p.sponsor, 'Management sponsor')}
      ${team.map((m) => `<li class="team-row clickable" data-action="edit-member" data-id="${m.id}" title="Edit">
        <div><b>${esc(m.name)}</b>${m.role ? ` <span class="small muted">${esc(m.role)}</span>` : ''}
          <div class="small muted">${[m.department && `${esc(m.department)}`, m.capacity && `${esc(m.capacity)}`, contactLink(m.contact)].filter(Boolean).join(' · ')}</div></div>
        <div class="row">${load(m.name)}<button class="icon" data-action="del-member" data-id="${m.id}" title="Remove from the team">✕</button></div>
      </li>`).join('')}
    </ul>
    ${team.length ? '' : '<div class="small muted">Add the people working on this project. Their names are offered as task owners, and appear in the charter.</div>'}
    ${others.length ? `<div class="small muted" style="margin-top:8px">Also own tasks here: ${others.map((o) =>
      `<button class="link small" data-action="add-member" data-name="${esc(o)}" title="Add to the team">＋ ${esc(o)}</button>`).join(' ')}</div>` : ''}
    <div class="small muted" style="margin-top:6px">Leader and sponsor are set in <a href="#/project/${p.id}/charter">Charter</a>.</div>
  </div>`;
}

function memberDialog(p, m, presetName = '') {
  const people = [...new Set([...state.projects.flatMap((x) => [x.sponsor, x.leader]), ...p.tasks.flatMap((t) => splitOwners(t.owner))].filter(Boolean))];
  openModal(`
    <div class="modal-head"><h2 style="margin:0">${m ? 'Team member' : 'Add to the team'} — ${esc(p.name)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="member-form" class="form-grid">
      <label class="f">Name<span class="row" style="flex-wrap:nowrap;gap:4px"><input type="text" name="name" required list="member-people" autocomplete="off" value="${esc(m?.name || presetName)}" style="flex:1">
        <button type="button" id="member-book" title="Choose from the contacts book">📇</button></span></label>
      <label class="f">Role<input type="text" name="role" value="${esc(m?.role || '')}" placeholder="e.g. Quality engineer"></label>
      <label class="f">Capacity<input type="text" name="capacity" value="${esc(m?.capacity || '')}" placeholder="e.g. 20% / 1 day a week"></label>
      <label class="f">Contact<input type="text" name="contact" value="${esc(m?.contact || '')}" placeholder="email, phone or extension"></label>
      <datalist id="member-people">${people.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      ${m ? `<div class="full small muted">Added ${esc(fmtDateTime(m.created_at))}. Renaming here doesn't change the owner name on existing tasks.</div>` : ''}
      <div class="full row">${m ? '<button type="button" class="danger" data-member-del>Remove from team</button>' : ''}
        <div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">${m ? 'Save' : 'Add'}</button></div>
    </form>`);
  const form = $('#member-form');
  form.querySelector(presetName ? '[name=role]' : '[name=name]').focus();
  $('#member-book').addEventListener('click', async () => {
    const groups = (await ownerOptions(null)).filter((g) => g.label !== 'Project team');
    const pick = await contactsBook({ groups, title: 'Add someone from your contacts', multiple: false });
    if (!pick) return;
    form.querySelector('[name=name]').value = pick[0];
    const detail = groups.map((g) => g.details?.[pick[0]]).find(Boolean);
    if (detail && !form.querySelector('[name=role]').value) form.querySelector('[name=role]').value = detail;
    form.querySelector('[name=role]').focus();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try {
      if (m) await api.patch(`/team/${m.id}`, body); else await api.post(`/projects/${p.id}/team`, body);
      closeModal();
      toast(m ? 'Saved' : `${body.name} added to the team`);
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
  });
  $('[data-member-del]', form)?.addEventListener('click', () => removeMember(m));
}

async function removeMember(m) {
  if (!confirm(`Remove ${m.name} from the team? Tasks they own keep their owner.`)) return;
  await api.del(`/team/${m.id}`);
  closeModal();
  toast(`${m.name} removed from the team`);
  await refresh();
}

// ---- Phases: a project's internal split into milestones ----------------------------

const phaseDates = (ph) => [ph.start_date && fmtShortDate(`${ph.start_date}T12:00`), ph.due_at && fmtShortDate(ph.due_at)]
  .filter(Boolean).join(' → ');

function phaseSlip(ph) {
  if (!ph.baseline_due_at || !ph.due_at || ph.baseline_due_at === ph.due_at) return '';
  const days = Math.round((new Date(ph.due_at) - new Date(ph.baseline_due_at)) / 86400000);
  return days ? ` <span class="chip ${days > 0 ? 'overdue' : ''}" title="Baseline end ${esc(fmtDate(ph.baseline_due_at))}">${days > 0 ? '+' : ''}${days}d vs baseline</span>` : '';
}

function phasesBox(p) {
  const phases = p.charter.phases;
  if (!phases.length) {
    return `<div class="baseline-box"><span>Bigger project? Split it into phases or milestones (e.g. <i>Phase 1: pilot</i>, <i>Phase 2: roll-out</i>)
      and group its tasks under them.</span><button class="link" data-action="add-phase">＋ Add a phase</button></div>`;
  }
  const current = phases.find((ph) => ph.status !== 'done');
  const card = (ph, i) => {
    const pct = ph.task_count ? Math.round((ph.done_count / ph.task_count) * 100) : 0;
    const rag = phaseRag(ph);
    const where = ph.status === 'done' ? `✓ Complete${ph.completed_at ? ` ${esc(fmtShortDate(ph.completed_at))}` : ''}`
      : ph === current ? '▶ Current' : 'Upcoming';
    return `<div class="phase-card ${ph.status === 'done' ? 'done' : ''} ${ph === current ? 'current' : ''}" data-action="edit-phase" data-id="${ph.id}" title="Edit phase">
      <div class="ph-name"><span class="ph-num">${i + 1}</span>${esc(ph.name)}</div>
      <div class="small muted">${phaseDates(ph) || 'No dates yet'}${phaseSlip(ph)}</div>
      <div class="progress" title="${pct}% of its tasks done"><div style="width:${pct}%"></div></div>
      <div class="small">${where} · ${ph.done_count}/${ph.task_count} tasks
        ${ph.status === 'done' ? '' : `<span title="Red: overdue tasks or past its end · Yellow: blocked, or ends within a week without starting">${RAG_ICON[rag]}</span>`}</div>
    </div>`;
  };
  return `<div class="phase-strip">${phases.map(card).join('<span class="ph-arrow">›</span>')}
    <button class="phase-add" data-action="add-phase" title="Add a phase">＋ Phase</button></div>`;
}

// Add (no phase) or edit a phase. New phases can take over existing tasks that have no phase yet.
function phaseDialog(p, phase) {
  const phases = p.charter.phases;
  const idx = phase ? phases.findIndex((x) => x.id === phase.id) : -1;
  const free = p.tasks.filter((t) => !t.parent_id && !t.phase_id);
  openModal(`
    <div class="modal-head"><h2 style="margin:0">${phase ? `Phase ${idx + 1}` : 'New phase'} — ${esc(p.name)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="phase-form" class="form-grid">
      <label class="f full">Name<input type="text" name="name" required value="${esc(phase?.name || '')}" placeholder="e.g. Phase ${phases.length + 1}: roll-out to site B"></label>
      <label class="f">Start<input type="date" name="start_date" value="${esc(phase?.start_date || '')}"></label>
      <label class="f">End / milestone date<input type="date" name="due_at" value="${phase?.due_at ? toDateInput(phase.due_at) : ''}"></label>
      ${phase?.due_at ? `<div class="f full resched-slot" data-resched="phase:${phase.id}"></div>` : ''}
      <label class="f full">What this phase delivers — optional<textarea name="description" rows="2">${esc(phase?.description || '')}</textarea></label>
      ${!phase && free.length ? `<div class="f full"><span>Move these tasks into it <span class="muted small">(tasks without a phase; subtasks come along)</span></span>
        <div class="phase-pick">${free.map((t) => `<label class="row small"><input type="checkbox" name="task_ids" value="${t.id}"> ${esc(t.title)}
          ${t.status === 'done' ? '<span class="muted">✓</span>' : ''}</label>`).join('')}</div></div>` : ''}
      ${phase ? `<div class="full small muted">${phase.done_count}/${phase.task_count} tasks done${phase.baseline_due_at ? ` · baseline end ${esc(fmtDate(phase.baseline_due_at))}` : ''}
        · created ${esc(fmtDateTime(phase.created_at))}${phase.completed_at ? ` · completed ${esc(fmtDateTime(phase.completed_at))}` : ''}</div>` : ''}
      <div class="full row">
        ${phase ? `<button type="button" class="danger" data-phase-act="delete">Delete</button>
          <button type="button" data-phase-act="up" ${idx === 0 ? 'disabled' : ''} title="Move earlier">◀</button>
          <button type="button" data-phase-act="down" ${idx === phases.length - 1 ? 'disabled' : ''} title="Move later">▶</button>
          <button type="button" data-phase-act="toggle">${phase.status === 'done' ? '↺ Reopen phase' : '✓ Mark phase complete'}</button>` : ''}
        <div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">${phase ? 'Save' : 'Add phase'}</button></div>
    </form>`);
  const form = $('#phase-form');
  form.querySelector('[name=name]').focus();
  const done = async (msg) => { closeModal(); if (msg) toast(msg); await refresh(); };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = { name: fd.get('name'), start_date: fd.get('start_date') || null, due_at: fd.get('due_at') || null, description: fd.get('description') || null };
    try {
      if (phase) await api.patch(`/phases/${phase.id}`, body);
      else await api.post(`/projects/${p.id}/phases`, { ...body, task_ids: fd.getAll('task_ids').map(Number) });
      await done(phase ? 'Phase saved' : 'Phase added');
    } catch (err) { toast(err.message, 'error'); }
  });
  $$('[data-phase-act]', form).forEach((b) => b.addEventListener('click', async () => {
    try {
      if (b.dataset.phaseAct === 'delete') {
        if (!confirm(`Delete the phase "${phase.name}"? Its ${phase.task_count} task(s) are kept, just without a phase.`)) return;
        await api.del(`/phases/${phase.id}`);
        return done('Phase deleted');
      }
      if (b.dataset.phaseAct === 'toggle') {
        const open = phase.task_count - phase.done_count;
        if (phase.status !== 'done' && open && !confirm(`${open} task(s) in this phase aren't done yet. Mark the phase complete anyway?`)) return;
        await api.patch(`/phases/${phase.id}`, { status: phase.status === 'done' ? 'open' : 'done' });
        return done(phase.status === 'done' ? 'Phase reopened' : `✓ ${phase.name} complete`);
      }
      const ids = phases.map((x) => x.id);
      const j = idx + (b.dataset.phaseAct === 'up' ? -1 : 1);
      [ids[idx], ids[j]] = [ids[j], ids[idx]];
      await api.post(`/projects/${p.id}/phases/order`, { ids });
      await done();
    } catch (err) { toast(err.message, 'error'); }
  }));
}

// Which phase new tasks go into: the last one picked, else the current (first unfinished) phase.
function phaseSelect(p) {
  const phases = p.charter.phases;
  if (!phases.length) return '';
  const remembered = store.get(`addPhase:${p.id}`);
  const pick = phases.some((ph) => ph.id === remembered) || remembered === null ? remembered : phases.find((ph) => ph.status !== 'done')?.id;
  return `<select id="add-phase" title="Phase for new tasks">${phases.map((ph, i) => `<option value="${ph.id}" ${ph.id === pick ? 'selected' : ''}>${i + 1}. ${esc(ph.name)}</option>`).join('')}
    <option value="" ${pick === null ? 'selected' : ''}>No phase</option></select>`;
}

// The checklist, grouped under each phase (finished phases start collapsed).
function phasedTaskList(p, shown, hideDone) {
  const phases = p.charter.phases;
  const known = new Set(phases.map((ph) => ph.id));
  const groups = phases.map((ph, i) => ({ ph, i, list: shown.filter((t) => t.phase_id === ph.id) }));
  const loose = shown.filter((t) => !known.has(t.phase_id));
  const block = (list, empty) => (list.length ? taskListHtml(list, p, hideDone) : `<div class="empty small">${empty}</div>`);
  return groups.map(({ ph, i, list }) => `<details class="phase-group" ${ph.status === 'done' ? '' : 'open'}>
      <summary><span class="ph-num">${i + 1}</span><b>${esc(ph.name)}</b>
        <span class="small muted">${ph.done_count}/${ph.task_count} done${phaseDates(ph) ? ` · ${phaseDates(ph)}` : ''}</span>
        ${ph.status === 'done' ? '<span class="small" style="color:var(--ok)">✓ Complete</span>' : ''}</summary>
      ${block(list, hideDone && ph.task_count ? 'All done' : 'No tasks in this phase yet')}</details>`).join('')
    + (loose.length ? `<details class="phase-group" open><summary><b>No phase</b> <span class="small muted">${loose.length}</span></summary>${block(loose, '')}</details>` : '');
}

async function renderProject(id, tab) {
  const [p, timeline, meetings] = await Promise.all([api.get(`/projects/${id}`), api.get(`/projects/${id}/timeline`),
    api.get(`/meetings?project_id=${id}`), loadLookups()]);
  state.project = p;
  const nNotes = timeline.filter((i) => i.type === 'note').length;
  const tabs = `<div class="tabs"><a href="#/project/${p.id}" class="${tab === 'charter' || tab === 'notes' ? '' : 'on'}">Overview</a>
    <a href="#/project/${p.id}/notes" class="${tab === 'notes' ? 'on' : ''}">Notes <span class="small muted">${nNotes}</span></a>
    <a href="#/project/${p.id}/charter" class="${tab === 'charter' ? 'on' : ''}">Charter <span class="small muted">${p.charter.completeness.pct}%</span></a></div>`;
  const hideDone = store.get('hideDone', false);
  const view = store.get('projTaskView', 'board'); // ▦ the board first
  const board = view === 'board';
  const gantt = view === 'gantt';
  const tree = buildTree(p.tasks);
  const shown = hideDone ? tree.filter((t) => t.status !== 'done') : tree;
  const done = p.tasks.filter((t) => t.status === 'done').length;

  main().innerHTML = `
    <div class="project-head">
      <div class="title">
        <h1>${esc(p.name)} <span class="muted small">${esc(p.project_code || '')}</span></h1>
        <div class="small muted proj-people" title="Created ${esc(fmtDateTime(p.created_at))} · Updated ${esc(fmtDateTime(p.updated_at))}${p.completed_at ? ` · Completed ${esc(fmtDateTime(p.completed_at))}` : ''}">${[p.leader ? `Leader ${peopleChips(p.leader)}` : '', p.sponsor ? `Sponsor ${peopleChips(p.sponsor)}` : '', p.category ? esc(p.category) : '',
          p.escalated_from ? `<a href="#/idea/${p.escalated_from.id}">💡 from ${esc(p.escalated_from.ref)}</a>` : '', p.completed_at ? `completed ${esc(fmtShortDate(p.completed_at))}` : `updated ${esc(fmtShortDate(p.updated_at))}`].filter(Boolean).join(' · ')}</div>
        ${p.description ? `<div class="pre muted small proj-desc">${linkify(p.description)}</div>` : ''}
      </div>
      <div class="meta">
        <select data-action="project-field" data-field="status" title="Status">${options(PSTATUS, p.status)}</select>
        <select data-action="project-field" data-field="priority" title="Priority">${options(PRIORITY, p.priority)}</select>
        ${p.due_at ? dueChip({ ...p, status: p.status === 'completed' ? 'done' : '' }) : ''}
        ${p.due_at ? `<span class="resched-slot" data-resched="project:${p.id}"></span>` : ''}
        <button data-action="edit-project">✎ Edit</button>
        ${ACCT.enabled ? '<button data-action="project-access" title="Who sees this project: who made it, its leader, sponsor and team, and who\'s invited — and invite someone">🔒 Who sees it</button>' : ''}
        ${ddMenu('⋯', `
          <button data-action="history" data-kind="projects" data-id="${p.id}" data-title="${esc(p.name)}">🕘 History of changes</button>
          <button data-action="remind-project">🔔 Set a reminder</button>
          <hr>
          <button data-action="log-cost">💰 Log a cost</button>
          <button data-action="add-phase">🧭 Add a phase</button>
          <button data-action="set-baseline">📌 ${p.baseline_set_at ? 'Re-baseline' : 'Set the baseline'}</button>
          <hr>
          <a href="#/report/${p.id}">Status report</a>
          <a href="api/projects/${p.id}/charter.xlsx" title="The charter: your standard template filled in (set it up under Settings)">⬇ Charter (Excel)</a><a href="api/export.xlsx?scope=project&id=${p.id}" title="Everything in the project: tasks, notes, costs, phases, team…">⬇ All the project's data (Excel)</a>`, { title: 'More: history, reminder, costs, phases, baseline, report, Excel' })}
      </div>
    </div>
    <label class="na-line" title="The talking point for this project's next review — one line, shown on Home, the board and People. Empty: its most pressing open task, worked out (type to set your own)">▶ <input type="text" id="proj-next" maxlength="300" value="${esc(p.next_action || '')}" placeholder="${esc(autoPlaceholder(p.next_auto, 'Next action — the talking point for the next review'))}"></label>
    ${tabs}
    ${tab === 'charter' ? '<div id="charter-root"></div>' : tab === 'notes' ? projNotesTab(p, timeline) : `
    ${projSummary(p)}
    ${p.charter.phases.length ? phasesBox(p) : ''}
      <div class="card proj-tasks">
        <div class="list-tools">
          <h2 style="margin:0">Tasks <span class="muted small">${done}/${p.tasks.length} done</span></h2>
          <div class="row">
            ${board ? subCardsToggle() : `<label class="small muted row"><input type="checkbox" data-action="toggle-hide-done" ${hideDone ? 'checked' : ''}> Hide completed</label>`}
            <div class="seg" role="group" aria-label="Task view">
              <button data-action="tasks-view" data-view="board" class="${board ? 'on' : ''}" title="A column per status">Board</button>
              <button data-action="tasks-view" data-view="list" class="${view === 'list' ? 'on' : ''}" title="Checklist">List</button>
              <button data-action="tasks-view" data-view="gantt" class="${gantt ? 'on' : ''}" title="Gantt chart">Gantt</button>
            </div>
          </div>
        </div>
        ${gantt ? '<div id="gantt-root"></div>' : board ? `${taskStripHtml(p.tasks, store.get('taskFocus', ''))}${taskBoardHtml(p.tasks, { focus: store.get('taskFocus', ''), subCards: store.get('boardSubCards', false) })}` : `
        ${p.charter.phases.length ? phasedTaskList(p, shown, hideDone)
          : shown.length ? taskListHtml(shown, p, hideDone) : '<div class="empty">No tasks yet — add one below.</div>'}
        <div class="add-task row">
          <input type="text" id="add-task-input" placeholder="Add a task… (Enter)   e.g. Send report !high @fri" autocomplete="off" style="flex:1">
          ${phaseSelect(p)}
        </div>`}
        ${gantt ? '' : `<div class="small muted" style="margin-top:4px">${SHORTCUTS_HELP}</div>`}
      </div>
    <div class="proj-lower">
      ${meetingsCard(p, meetings, { wide: true })}
      <div class="stack proj-side">${teamCard(p)}</div>
    </div>`}`;

  // the next action: saved as it's typed (after a pause) and when leaving the box
  const na = $('#proj-next'); let naT = null; const naSave = async () => { clearTimeout(naT); const v = na.value.trim(); if (v === (state.project.next_action || '')) return; try { await api.patch(`/projects/${p.id}`, { next_action: v }); state.project.next_action = v; na.classList.add('saved'); setTimeout(() => na.classList.remove('saved'), 900); } catch (err) { toast(err.message, 'error'); } };
  na.addEventListener('input', () => { clearTimeout(naT); naT = setTimeout(naSave, 1200); }); na.addEventListener('change', naSave); na.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); na.blur(); } });
  if (tab === 'charter') { renderCharterTab($('#charter-root'), p); return; }
  if (tab === 'notes') { projNotesWire(); return; }
  $('#note-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveProjectNote(); }
  });
  for (const id of ['#add-task-input', '#board-add']) {
    $(id)?.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      const q = parseQuick(e.target.value);
      if (!q.title) return;
      // The list view has a phase picker; the board adds to the current phase.
      const phaseId = $('#add-phase') ? Number($('#add-phase').value) || null
        : p.charter.phases.find((ph) => ph.status !== 'done')?.id ?? null;
      if ($('#add-phase')) store.set(`addPhase:${p.id}`, phaseId);
      const t = await api.post('/tasks', { project_id: p.id, ...q, phase_id: phaseId });
      await refresh();
      taskModal(t.id); // the new task open, to fill in the rest
    });
  }
  if (gantt) renderProjectGantt($('#gantt-root'), p, hideDone);
  if (board) {
    wireDrag(main(), async (id, status) => {
      const t = p.tasks.find((x) => String(x.id) === id);
      if (!t || t.status === status) return;
      await setTaskStatus(t.id, status, t.subtask_count - t.subtask_done);
    });
  }
}

const noteToast = (note) => (note.created_tasks?.length
  ? `Note added · ${note.created_tasks.length} task${note.created_tasks.length === 1 ? '' : 's'} created from [ ] lines`
  : 'Note added');

// the project at a glance, one row of small tiles: its charter, its baseline and its budget (with the costs
// listed below when shown)
function projSummary(p) {
  const c = p.charter.completeness; const cur = projCur(p);
  const charter = `<a class="ps-tile ${c.pct < 100 ? 'ps-warn' : ''}" href="#/project/${p.id}/charter" title="${c.missing_required.length ? `Missing: ${esc(c.missing_required.join(', '))}` : 'Open the charter'}">
    <span class="ps-l">Charter</span><span class="ps-v">${c.pct}%</span>${charterMeter(c)}</a>`;
  let baseline;
  if (!p.baseline_set_at) baseline = `<div class="ps-tile"><span class="ps-l">Baseline</span><span class="ps-v muted">none</span><button class="link small" data-action="set-baseline">Set it</button></div>`;
  else { const snap = p.baseline_snapshot || {}; const baseIds = new Set((snap.tasks || []).map((t) => t.id)); const added = p.tasks.filter((t) => !t.is_baseline).length;
    const days = p.baseline_due_at && p.due_at && p.baseline_due_at !== p.due_at ? Math.round((new Date(p.due_at) - new Date(p.baseline_due_at)) / 86400000) : 0;
    baseline = `<div class="ps-tile" title="Baseline set ${esc(fmtDateTime(p.baseline_set_at))} · due then ${p.baseline_due_at ? esc(fmtDate(p.baseline_due_at)) : '—'}"><span class="ps-l">Baseline</span>
      <span class="ps-v">${baseIds.size} task${baseIds.size === 1 ? '' : 's'}${added ? ` <span class="small muted">+${added} since</span>` : ''}</span>
      <span class="small ${days > 0 ? 'chip overdue' : 'muted'}">${days ? `${days > 0 ? '+' : ''}${days} day${Math.abs(days) === 1 ? '' : 's'} vs plan` : `due ${p.baseline_due_at ? esc(fmtShortDate(p.baseline_due_at)) : '—'}`}</span></div>`; }
  const spent = p.spent || 0; const budget = p.budget; const has = budget !== null && budget !== undefined; const pct = has && budget ? Math.round((spent / budget) * 100) : null; const over = has && spent > budget;
  const money_ = `<div class="ps-tile ps-budget ${over ? 'ps-bad' : ''}"><span class="ps-l">Budget</span>
    <span class="ps-v">${money(spent, cur)}${has ? ` <span class="small muted">of ${money(budget, cur)}</span>` : ''}</span>
    ${has ? `<span class="meter wide ${over ? 'over' : pct >= 90 ? 'near' : ''}" title="${pct}% spent"><span style="width:${Math.min(pct, 100)}%"></span></span>` : '<button class="link small" data-action="edit-project">Set a budget</button>'}
    ${(p.unconverted || []).length ? `<span class="chip overdue" title="Costs in another currency with no amount in ${esc(cur)} — set it on each cost">⚠ ${p.unconverted.map((u) => money(u.amount, u.currency)).join(' + ')} not counted</span>` : ''}
    <span class="ps-acts"><button class="link small" data-action="log-cost" title="Log a cost">＋</button>${p.costs.length ? `<button class="link small" data-action="toggle-costs">${store.get('showCosts', false) ? 'hide' : `${p.costs.length} cost${p.costs.length === 1 ? '' : 's'}`}</button>` : ''}</span></div>`;
  return `<div class="proj-summary">${charter}${baseline}${money_}</div>${p.costs.length && store.get('showCosts', false) ? budgetBox(p, true) : ''}`;
}
function budgetBox(p, costsOnly = false) {
  const spent = p.spent || 0;
  const budget = p.budget;
  const pct = budget ? Math.round((spent / budget) * 100) : null;
  const over = budget !== null && budget !== undefined && spent > budget;
  const level = over ? 'over' : pct !== null && pct >= 90 ? 'near' : '';
  const showCosts = costsOnly || store.get('showCosts', false); const cur = projCur(p);
  return `${costsOnly ? '' : `<div class="baseline-box budget-box">
    <span>Budget: <b>${budget !== null && budget !== undefined ? money(budget, cur) : '—'}</b></span>
    <span>Spent: <b>${money(spent, cur)}</b>${pct !== null ? ` <span class="muted">(${pct}%)</span>` : ''}</span>
    ${budget !== null && budget !== undefined ? `
      <span class="meter wide ${level}" title="${pct}% of the budget spent"><span style="width:${Math.min(pct, 100)}%"></span></span>
      <span>${over ? `<span class="chip overdue">⚠ Over budget by ${money(spent - budget, cur)}</span>` : `Remaining: <b>${money(budget - spent, cur)}</b>`}</span>`
      : '<button class="link" data-action="edit-project">Set a budget</button>'}
    ${(p.unconverted || []).length ? `<span class="chip overdue" title="Costs in another currency with no amount in the project's — set it on each cost (Show costs), or add the rate in Settings before logging">⚠ Not counted: ${p.unconverted.map((u) => money(u.amount, u.currency)).join(' + ')}</span>` : ''}
    <button class="link" data-action="log-cost">＋ Log a cost</button>
    ${p.costs.length ? `<button class="link" data-action="toggle-costs">${showCosts ? 'Hide' : 'Show'} ${p.costs.length} cost${p.costs.length === 1 ? '' : 's'}</button>` : ''}
  </div>`}
  ${p.costs.length && showCosts ? `<div class="card costs-card"><table class="log">
    <thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th><th></th></tr></thead>
    <tbody>${p.costs.map((c) => `<tr><td class="nowrap">${esc(c.spent_on ? fmtShortDate(`${c.spent_on}T12:00`) : '')}</td>
      <td>${linkify(c.description)}</td><td class="num nowrap">${money(c.amount, c.currency || cur)}${c.currency ? `<div class="small ${c.amount_project === null ? '' : 'muted'}">${c.amount_project === null ? `<button class="link small" data-action="convert-cost" data-id="${c.id}" data-cur="${esc(c.currency)}" data-amount="${c.amount}" title="Not counted against the budget until it's in the project's currency">⚠ not counted — set in ${esc(cur)}</button>` : `= ${money(c.amount_project, cur)}`}</div>` : ''}</td>
      <td><button class="icon" data-action="delete-cost" data-id="${c.id}" title="Delete">✕</button></td></tr>`).join('')}</tbody>
    <tfoot><tr><th colspan="2">Total</th><th class="num">${money(spent, cur)}</th><th></th></tr></tfoot></table></div>` : ''}`;
}

function costDialog(p) {
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Log a cost — ${esc(p.name)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="cost-form" class="form-grid">
      <label class="f full">Description<input type="text" name="description" required placeholder="e.g. Movers deposit, PO 4411"></label>
      <label class="f">Amount<input type="number" name="amount" min="0" step="0.01" required></label>
      <label class="f" title="The currency it was paid in — blank: the project's (${esc(projCur(p))})">Currency<input type="text" name="currency" maxlength="5" list="cost-curs" value="${esc(projCur(p).trim())}" style="max-width:140px">${curList('cost-curs')}</label>
      <label class="f">Date<input type="date" name="spent_on" value="${dateKey(new Date())}"></label>
      <label class="f full" id="cost-conv" hidden><span class="f-l">In the project's currency (${esc(projCur(p))}) — counted against its budget; <span id="cost-rate"></span></span><input type="number" name="amount_project" min="0" step="0.01" style="max-width:200px"></label>
      <div class="full row"><div class="spacer"></div><button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">Add cost</button></div>
    </form>`);
  $('#cost-form [name=description]').focus();
  // another currency: what it is in the project's, worked out at the rates in Settings until typed over
  const pc = projCur(p).trim(); let typed = false; const F = (n) => $(`#cost-form [name=${n}]`);
  const conv = () => { const cur = F('currency').value.trim() || pc; const other = cur !== pc; $('#cost-conv').hidden = !other; if (!other) return;
    const v = fxConvert(F('amount').value || 0, cur, pc); $('#cost-rate').textContent = v === null ? `no rate for ${cur} in ⚙ Settings — type it, or leave it blank (then it isn't counted)` : `worked out at the rate in Settings (1 ${cur} = ${fxConvert(1, cur, pc)} ${pc}) — change it if it was different`;
    if (!typed) F('amount_project').value = v === null || !F('amount').value ? '' : v; };
  F('currency').addEventListener('input', conv); F('amount').addEventListener('input', conv); F('amount_project').addEventListener('input', () => { typed = true; });
  $('#cost-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)); if ($('#cost-conv').hidden || f.amount_project === '') delete f.amount_project;
    try {
      await api.post(`/projects/${p.id}/costs`, f);
      closeModal();
      toast('Cost logged');
      store.set('showCosts', true);
      await refresh();
    } catch (err) { toast(err.message, 'error'); }
  });
}

async function saveProjectNote() {
  const input = $('#note-input');
  const body = input.value.trim();
  if (!body) return;
  const note = await api.post('/notes', { project_id: state.project.id, task_id: $('#note-task').value || null, body });
  input.value = '';
  toast(noteToast(note));
  await refresh();
  $('#note-input')?.focus();
}

// ======================================================================
// Kanban
// ======================================================================

const PROJECT_COLUMNS = { active: 'Active', on_hold: 'On hold', completed: 'Completed' };

// Makes the cards in `root` draggable between its columns; onDrop(id, newStatus).
// ---- Grab and move a wide board: press on its background (not on a card, a button or a box to type in) and drag,
// sideways for the board and up or down for the page, instead of reaching for the scrollbar at the bottom.
// Mouse only: a finger already swipes. Every board (.tboard, .kanban, Production › Personnel's teams) gets it, the Tasks
// page's My lists first of all.
const PAN_BOARDS = '.tboard, .kanban, .prs-board';
const PAN_SKIP = '.kcard, .tcard, button, a, input, select, textarea, label, summary, details, [contenteditable], [draggable="true"]';
const panScroller = (el) => { for (let n = el; n; n = n.parentElement) { const oy = getComputedStyle(n).overflowY; if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n; } return document.scrollingElement; };
let boardPan = null;
document.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse' || e.button !== 0) return;
  const board = e.target.closest?.(PAN_BOARDS); if (!board || e.target.closest(PAN_SKIP)) return;
  const page = panScroller(board);
  if (board.scrollWidth <= board.clientWidth && page.scrollHeight <= page.clientHeight) return; // nothing to move
  boardPan = { board, page, x: e.clientX, y: e.clientY, left: board.scrollLeft, top: page.scrollTop, moved: false, id: e.pointerId };
  e.preventDefault(); // no text selected while moving
});
document.addEventListener('pointermove', (e) => {
  const p = boardPan; if (!p || e.pointerId !== p.id) return;
  const dx = e.clientX - p.x; const dy = e.clientY - p.y;
  if (!p.moved && Math.hypot(dx, dy) < 4) return;
  if (!p.moved) { p.moved = true; p.board.classList.add('panning'); try { p.board.setPointerCapture(e.pointerId); } catch { /* fine without */ } }
  p.board.scrollLeft = p.left - dx; p.page.scrollTop = p.top - dy;
});
const endPan = (e) => {
  const p = boardPan; if (!p || (e && e.pointerId !== p.id)) return;
  boardPan = null; p.board.classList.remove('panning');
  if (!p.moved) return; // the release isn't a click (a click that comes at all comes straight away)
  const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
  document.addEventListener('click', eat, { capture: true, once: true });
  setTimeout(() => document.removeEventListener('click', eat, { capture: true }), 50);
};
document.addEventListener('pointerup', endPan); document.addEventListener('pointercancel', endPan);
// the grab hand only where there's something to move
document.addEventListener('mouseover', (e) => {
  const board = e.target.closest?.(PAN_BOARDS); if (!board) return;
  board.classList.toggle('pannable', board.scrollWidth > board.clientWidth + 1);
});

// ---- A board fills the screen: one board on the page (My lists, the Tasks board, Projects) reaches down to the
// bottom of the window, so its sideways scrollbar is always along the bottom edge, every bit of empty space above it is
// the board's (grab and drag works anywhere there), and columns taller than the window scroll up and down inside it.
// The line of help under a board goes above it. Boards in lanes (a lane per person) stay as they are and the page
// scrolls. Wider than a phone only: a finger swipes the board as it is. Fitted again on every redraw and resize.
let boardFitQueued = false;
function boardFit() {
  boardFitQueued = false;
  const m = document.getElementById('main'); if (!m) return;
  const all = window.innerWidth > 700 ? $$(PAN_BOARDS, m).filter((x) => x.offsetParent !== null && !x.closest('dialog') && !x.parentElement.closest(PAN_BOARDS)) : [];
  const bd = all.length === 1 ? all[0] : null;
  for (const b of $$('.board-fit', m)) if (b !== bd) { b.classList.remove('board-fit'); b.style.height = ''; }
  m.classList.toggle('has-board-fit', !!bd);
  if (!bd) return;
  const wrap = bd.closest('.task-board-wrap') || bd;
  for (const el of [...wrap.parentElement.children].filter((e) => e !== wrap && (wrap.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) && e.matches('p.small.muted, .nl-board-foot, details.help, div.small.muted'))) wrap.before(el);
  if (wrap !== bd) for (const el of $$(':scope > .nl-board-foot, :scope > p.small.muted, :scope > div.small.muted, :scope > details.help', wrap)) wrap.before(el);
  bd.classList.add('board-fit');
  const mr = m.getBoundingClientRect(); const br = bd.getBoundingClientRect();
  const below = Math.max(0, ...[...m.children].map((c) => c.getBoundingClientRect().bottom)) - br.bottom;
  const pad = parseFloat(getComputedStyle(m).paddingBottom) || 0;
  const top = br.top - mr.top + m.scrollTop;
  const h = Math.max(240, Math.floor(m.clientHeight - pad - Math.max(0, below) - top));
  if (bd.style.height !== `${h}px`) bd.style.height = `${h}px`;
}
const boardFitSoon = () => { if (!boardFitQueued) { boardFitQueued = true; requestAnimationFrame(boardFit); } };
if (document.getElementById('main') && window.MutationObserver) {
  new MutationObserver(boardFitSoon).observe(document.getElementById('main'), { childList: true, subtree: true });
  window.addEventListener('resize', boardFitSoon);
}

function wireDrag(root, onDrop) {
  $$('.kcard[draggable]', root).forEach((c) => {
    c.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', c.dataset.id); c.classList.add('dragging'); });
    c.addEventListener('dragend', () => c.classList.remove('dragging'));
  });
  $$('.column', root).forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drag-over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drag-over'); });
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      col.classList.remove('drag-over');
      try { await onDrop(e.dataTransfer.getData('text/plain'), col.dataset.status); } catch (err) { toast(err.message, 'error'); }
    });
  });
}

// Main Kanban: every ongoing project as a card, by project status.
async function renderKanban() {
  await loadProjects();
  const timeline = store.get('projectsView', 'board') === 'timeline';
  const doneLimit = 20;
  // 👤 one person's projects (leader, sponsor, team, or owning one of its open tasks), and the order
  const who = store.get('boardPerson', '') || ''; const sort = store.get('boardSort', 'priority');
  const onProj = (p) => !who || [p.leader, p.sponsor, p.team_names, p.task_owners].some((v) => splitOwners(v).some((o) => sameName(o, who)));
  const everyone = [...new Set(state.projects.flatMap((p) => [p.leader, p.sponsor, p.team_names, p.task_owners].flatMap(splitOwners)))].filter((n, i, a) => a.findIndex((x) => sameName(x, n)) === i).sort((a, b) => a.localeCompare(b));
  const SORTS = { priority: ['Priority', (a, b) => b.priority - a.priority || String(a.due_at || '9').localeCompare(String(b.due_at || '9'))],
    due: ['Due date', (a, b) => String(a.due_at || '9').localeCompare(String(b.due_at || '9'))],
    overdue: ['Most overdue work', (a, b) => (b.overdue_count || 0) - (a.overdue_count || 0) || b.priority - a.priority],
    activity: ['Least recent activity', (a, b) => String(a.last_activity_at || '').localeCompare(String(b.last_activity_at || ''))],
    leader: ['Leader', (a, b) => String(a.leader || '~').localeCompare(String(b.leader || '~'))], name: ['Name', (a, b) => a.name.localeCompare(b.name)] };
  const shownProjects = state.projects.filter(onProj).sort((SORTS[sort] || SORTS.priority)[1]);
  const byStatus = Object.fromEntries(Object.keys(PROJECT_COLUMNS).map((st) => [st, shownProjects.filter((p) => p.status === st)]));
  byStatus.completed.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));

  const card = (p) => {
    const pct = p.task_count ? Math.round((p.done_count / p.task_count) * 100) : 0;
    const stats = [
      `☑ ${p.done_count}/${p.task_count} tasks`,
      p.in_progress_count && `▶ ${p.in_progress_count} in progress`,
      p.blocked_count && `<span class="status-blocked">⛔ ${p.blocked_count} blocked</span>`,
      p.overdue_count && `<span class="chip overdue">⚠ ${p.overdue_count} overdue</span>`,
    ].filter(Boolean).join(' · ');
    return `<div class="kcard p${p.priority} ${p.status === 'completed' ? 'done' : ''}" draggable="true" data-id="${p.id}"
        data-action="open-project" title="Open project">
      <div class="ktitle"><span>${esc(p.name)}</span>${p.leader ? `<span class="kleads">${splitOwners(p.leader).map(personDot).join('')}</span>` : ''}</div>
      <div class="kmeta">${prioPill(p.priority)} ${p.due_at ? dueChip({ ...p, status: p.status === 'completed' ? 'done' : '' }) : ''}</div>
      ${p.status !== 'completed' ? nextLine(p.next_action, p.next_auto) : ''}
      ${phaseLine(p) ? `<div class="small" style="margin-top:6px">${phaseLine(p)}</div>` : ''}
      <div class="small muted" style="margin-top:6px">${stats}</div>
      ${p.task_count ? `<div class="progress" title="${pct}% done"><div style="width:${pct}%"></div></div>` : ''}
      <div class="small muted" style="margin-top:6px">
        ${p.status === 'completed' && p.completed_at ? `Completed ${esc(fmtShortDate(p.completed_at))}`
          : [p.next_due_at && `Next task due ${esc(fmtShortDate(p.next_due_at))}`,
             p.last_note_at && `last note ${fmtRelative(p.last_note_at)}`].filter(Boolean).join(' · ')}
      </div>
    </div>`;
  };

  main().innerHTML = `
    <div class="kanban-tools">
      <h1 style="margin:0">Projects</h1>
      <label class="person-pick" title="One person's projects: as leader, sponsor, on the team, or owning one of its open tasks">${who ? personDot(who) : '👤'}<select id="board-person"><option value="">Everyone</option>${everyone.map((n) => `<option ${sameName(n, who) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      ${timeline ? '' : `<label class="person-pick" title="The order within each column">↕<select id="board-sort">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`}
      <div class="spacer"></div>
      <div class="seg" role="group" aria-label="Projects view">
        <button data-action="projects-view" data-view="board" class="${timeline ? '' : 'on'}">Board</button>
        <button data-action="projects-view" data-view="timeline" class="${timeline ? 'on' : ''}">Timeline</button>
      </div>
      <button class="primary" data-action="new-project">+ New project</button>
    </div>
    ${timeline ? '<div class="card"><div id="gantt-root"></div></div>' : `<div class="kanban projects">
      ${Object.entries(PROJECT_COLUMNS).map(([st, label]) => {
        const list = st === 'completed' ? byStatus.completed.slice(0, doneLimit) : byStatus[st];
        return `<div class="column" data-status="${st}">
          <h3>${label} <span class="muted small">${byStatus[st].length}</span></h3>
          ${list.map(card).join('') || '<div class="empty small">None</div>'}
          ${st === 'completed' && byStatus.completed.length > doneLimit ? `<div class="small muted">Showing latest ${doneLimit}</div>` : ''}
        </div>`;
      }).join('')}
    </div>`}`;

  $('#board-person').onchange = (e) => { store.set('boardPerson', e.target.value); route(); };
  const bs = $('#board-sort'); if (bs) bs.onchange = (e) => { store.set('boardSort', e.target.value); route(); };
  if (timeline) return renderPortfolioGantt($('#gantt-root'), shownProjects.filter((p) => p.status === 'active' || p.status === 'on_hold'));
  wireDrag(main(), async (id, status) => {
    const p = state.projects.find((x) => String(x.id) === id);
    if (!p || p.status === status) return;
    await api.patch(`/projects/${p.id}`, { status });
    toast(`"${p.name}" → ${PROJECT_COLUMNS[status]}`);
    await refresh();
  });
}

// A project's own mini Kanban of its top-level tasks.
// ---- ▦ The task board: the main way to see tasks ------------------------------------------------
// A column per status; a card per task, its priority the coloured edge, overdue ones tinted. A task's
// subtasks are a checklist on its card (tick, change status, ＋ add), or — with "Subtasks as cards" —
// cards of their own in their own status column, marked ↳ with their task. Drag a card to another
// column to change its status. tasks: the flat list (subtasks included).
// o: { project (show each card's project), subCards, lanes: 'owner' | 'project', focus, cols, sort: (a, b) => …, add (the ＋ Add task box) }
function taskBoardHtml(tasks, o = {}) {
  const cols = o.cols || Object.keys(STATUS);
  const openCards = new Set(store.get('boardOpen', [])); // cards opened out (the rest are one line)
  const ids = new Set(tasks.map((t) => t.id));
  const tree = buildTree(tasks);
  // the cards: each task with its subtasks; or every task its own card
  let cards = o.subCards ? tasks.map((t) => ({ ...t, children: [], _crumb: !!t.parent_id })) : tree.map((t) => ({ ...t, _crumb: !!t.parent_id && !ids.has(t.parent_id) }));
  if (o.focus) {
    const test = TASK_FOCUS[o.focus]?.[2];
    if (test) cards = o.subCards ? cards.filter(test) : focusTree(cards, o.focus);
  }
  if (o.sort) cards.sort(o.sort);
  const card = (t) => {
    const done = t.status === 'done'; const overdue = !done && t.due_at && dayDiff(t.due_at) < 0;
    const all = t._all || t.children || []; const kids = t.children || [];
    const openKids = all.filter((c) => c.status !== 'done');
    const nDone = all.length - openKids.length;
    const subCount = o.subCards ? (t.subtask_count || 0) : all.length; const subDone = o.subCards ? (t.subtask_done || 0) : nDone;
    // the checklist: open subtasks first (in order), then the done ones; 5 shown, the rest behind "more"
    const list = [...kids.filter((c) => c.status !== 'done'), ...kids.filter((c) => c.status === 'done')];
    const sub = (c, i) => `<li class="tc-sub st-${c.status} ${c.status !== 'done' && c.due_at && dayDiff(c.due_at) < 0 ? 'is-overdue' : ''}" ${i >= 5 ? 'data-more hidden' : ''}>
        <input type="checkbox" data-action="toggle-task" data-id="${c.id}" data-subs="${(c.children || []).filter((x) => x.status !== 'done').length}" ${c.status === 'done' ? 'checked' : ''} title="${c.status === 'done' ? 'Done' : 'Mark done'}">
        <span class="tc-sub-t" data-action="open-task" data-id="${c.id}" title="Open the subtask">${esc(c.title)}</span>
        ${c.due_at && c.status !== 'done' ? `<span class="tc-sub-due ${dayDiff(c.due_at) < 0 ? 'bad' : dayDiff(c.due_at) <= 1 ? 'soon' : ''}" title="Due ${esc(fmtDate(c.due_at))}">${esc(fmtShortDate(c.due_at))}</span>` : ''}
        ${splitOwners(c.owner).slice(0, 2).map(personDot).join('')}
        <button type="button" class="tc-sub-st st-${c.status}" data-task-status="${c.id}" data-subs="0" title="${STATUS[c.status]} — click to change">${STATUS_ICON[c.status]}</button></li>`;
    const isOpen = openCards.has(t.id);
    const n = t.due_at && !done ? dayDiff(t.due_at) : null;
    return `<div class="kcard tcard p${t.priority} st-${t.status} ${done ? 'done' : ''} ${overdue ? 'is-overdue' : ''} ${t._ctx ? 'is-ctx' : ''} ${t.parent_id ? 'is-subcard' : ''} ${isOpen ? 'open' : 'shut'}" draggable="true" data-id="${t.id}">
      ${t._crumb && t.parent_title ? `<div class="tc-crumb">↳ <a href="javascript:void 0" class="tc-parlink" data-action="open-task" data-id="${t.parent_id}" title="Open its task: ${esc(t.parent_title)}">${esc(t.parent_title)}</a></div>` : ''}
      <div class="tc-head"><input type="checkbox" data-action="toggle-task" data-id="${t.id}" data-subs="${openKids.length || (o.subCards ? (t.subtask_count || 0) - (t.subtask_done || 0) : 0)}" ${done ? 'checked' : ''} title="${done ? 'Done' : 'Mark done'}">
        <span class="tc-title" data-action="open-task" data-id="${t.id}" title="${esc(t._crumb && t.parent_title ? `${t.parent_title} › ${t.title}` : t.title)} — open the task">${esc(t.title)}</span>
        <span class="tc-mini">${t.progress !== null && t.progress !== undefined ? `<button type="button" class="tc-mini-pct" data-task-pct="${t.id}" data-pct="${t.progress}" title="${t.status === 'done' ? 100 : t.progress}% done — click to change"><i style="width:${t.status === 'done' ? 100 : t.progress}%"></i></button>` : ''}${n !== null ? `<span class="ck-due ${n < 0 ? 'bad' : n <= 1 ? 'soon' : ''}" title="Due ${esc(fmtDate(t.due_at))}">${n < 0 ? `${-n}d late` : n === 0 ? 'today' : n === 1 ? 'tmrw' : esc(fmtShortDate(t.due_at))}</span>` : ''}<span class="ck-who">${splitOwners(t.owner).slice(0, 2).map(personDot).join('')}</span></span>
        <button type="button" class="tc-exp" data-card-expand="${t.id}" aria-expanded="${isOpen}" title="${isOpen ? 'Fold it back to one line' : `Show its details${subCount ? ' and subtasks' : ''}`}">${subCount ? `<span class="tc-exp-n ${subDone === subCount ? 'all' : ''}">${subDone}/${subCount}</span>` : ''}<span class="tc-exp-ic">▸</span></button>
        <button type="button" class="tc-sub-st tc-st st-${t.status}" data-task-status="${t.id}" data-subs="${openKids.length}" title="${STATUS[t.status]} — click to move it (or drag the card)">${STATUS_ICON[t.status]}</button>
        ${prioBtn(t)}</div>
      ${o.project ? `<div class="tc-proj">${t.project_id ? `<a href="#/project/${t.project_id}">${esc(t.project_name)}</a>` : '<span class="muted">Standalone</span>'}</div>` : ''}
      ${t.phase_name ? `<div class="tc-proj muted" title="Phase">${esc(t.phase_name)}</div>` : ''}
      <div class="tc-meta">${dueChip(t)} ${ownerChip(t)} ${waitingChip(t)} ${repeatChip(t)}
        ${t.next_reminder ? '<span class="small" title="Reminder">🔔</span>' : ''}${t.note_count ? `<span class="small muted" title="Notes">📝 ${t.note_count}</span>` : ''}${t.attachment_count ? `<span class="small muted" title="Attachments">📎 ${t.attachment_count}</span>` : ''}</div>
      ${t.progress !== null && t.progress !== undefined ? `<div class="tc-prog">${pctBar(t, ' done')}</div>` : ''}
      ${subCount ? `<div class="tc-prog" title="${subDone} of ${subCount} subtasks done"><span class="tl-prog"><i style="width:${Math.round((subDone / subCount) * 100)}%"></i></span><span class="tl-prog-n">${subDone}/${subCount} subtasks</span></div>` : ''}
      ${list.length ? `<div class="more-scope"><ul class="tc-subs">${list.map(sub).join('')}</ul>${moreButton(list.length - 5, 10, 'subtasks')}</div>` : ''}
      ${o.subCards ? '' : `<div class="tc-add"><button type="button" class="link small" data-action="add-subtask" data-id="${t.id}" title="Add a subtask to this task">＋ subtask</button><div class="add-sub-slot" data-slot="${t.id}"></div></div>`}
    </div>`;
  };
  const columns = (list, laneKey = '') => cols.map((st) => {
    let inCol = list.filter((t) => t.status === st);
    if (st === 'done') inCol = inCol.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)));
    return `<div class="column tcol more-scope st-${st}" data-status="${st}">
      <h3 class="tcol-head"><span>${STATUS[st]}</span><span class="tcol-n">${inCol.length}</span></h3>
      <div class="tcol-cards">${inCol.map((t, i) => (st === 'done' && i >= DONE_SHOWN ? hideItem(card(t)) : card(t))).join('') || '<div class="tcol-empty">Drop a task here</div>'}</div>
      ${st === 'done' ? moreButton(inCol.length - DONE_SHOWN, DONE_SHOWN, 'completed') : ''}
      ${st === 'todo' && o.add !== false && !laneKey ? '<input type="text" id="board-add" class="tcol-add" placeholder="＋ Add a task… (Enter)" autocomplete="off">' : ''}
    </div>`;
  }).join('');
  const board = (list, laneKey) => `<div class="tboard" style="--cols:${cols.length}">${columns(list, laneKey)}</div>`;
  // My lists: columns of the person's own (o.groups: [{ key, title, ids, foot }]) in place of statuses
  if (o.groups) {
    const byId = new Map(cards.map((c) => [c.id, c]));
    return `<div class="tboard tlists${o.extra ? ' has-new' : ''}" style="--cols:${o.groups.length}">${o.groups.map((g) => {
      const inCol = g.ids.map((id) => byId.get(id)).filter(Boolean);
      return `<div class="column tcol more-scope tlist${g.key === 'none' ? ' tlist-none' : ''}" data-list="${g.key}">
        <h3 class="tcol-head">${g.title}<span class="tcol-n">${inCol.length}</span></h3>
        <div class="tcol-cards">${inCol.map(card).join('') || `<div class="tcol-empty">${g.key === 'none' ? 'Nothing left to file' : 'Drop a task here'}</div>`}</div>
        ${o.add !== false ? `<input type="text" class="tcol-add" data-list-add="${g.key}" placeholder="＋ Add a task… (Enter)" autocomplete="off" title="A new task, filed in this list (e.g. Send report !high @fri)">` : ''}${g.foot || ''}</div>`;
    }).join('')}${o.extra || ''}</div>`;
  }
  if (!o.lanes) return board(cards);
  // swimlanes: one row of columns per person or per project
  const keyOf = o.lanes === 'owner' ? (t) => splitOwners(t.owner)[0] || '' : (t) => (t.project_id ? t.project_name : '');
  const lanes = new Map(); for (const t of cards) { const k = keyOf(t); (lanes.get(k) || lanes.set(k, []).get(k)).push(t); }
  const order = [...lanes.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b));
  return order.map((k) => `<section class="tlane"><h3 class="tlane-head">${o.lanes === 'owner' ? (k ? personChip(k) : '<span class="muted">No owner</span>') : esc(k || 'Standalone tasks')} <span class="small muted">${lanes.get(k).length}</span></h3>${board(lanes.get(k), k)}</section>`).join('');
}

// ======================================================================
// Ideation
// ======================================================================

const IDEA_STATUS = { new: 'New', reviewing: 'Under review', approved: 'Approved', rejected: 'Rejected', implemented: 'Implemented', escalated: 'Escalated' };
const OPEN_IDEA_STATUSES = ['new', 'reviewing', 'approved'];
const IMPACT = { '': '—', 1: '1 · minimal', 2: '2 · minor', 3: '3 · moderate', 4: '4 · significant', 5: '5 · major' };
const EFFORT = { '': '—', 1: '1 · trivial', 2: '2 · small', 3: '3 · medium', 4: '4 · large', 5: '5 · huge' };
// Value score 1–25: high impact and low effort score highest.
const ideaScore = (i) => (i.impact && i.effort ? i.impact * (6 - i.effort) : null);
const scoreTitle = (i) => (ideaScore(i) === null ? 'Set impact and effort to score this idea'
  : `Impact ${i.impact} × (6 − effort ${i.effort}) = ${ideaScore(i)}`);
const IDEA_SORTS = { newest: 'Newest first', value: 'Best value first', due: 'Due date', cost: 'Cost (highest first)' };

// cur: a project's own currency (projCur), else the app's
const projCur = (p) => (p && p.currency) || state.settings.currency;
// exchange rates from Settings: what one of each currency is in the app's ({ '€': 0.86 }); the app's own is 1
const fxRates = () => { let o = {}; try { o = JSON.parse(state.settings.fx_rates || '{}') || {}; } catch { /* none */ } o = Object.fromEntries(Object.entries(o).map(([k, v]) => [k.trim(), v])); o[state.settings.currency.trim()] = 1; return o; };
const fxConvert = (amount, from, to) => { const r = fxRates(); from = String(from).trim(); to = String(to).trim(); return r[from] > 0 && r[to] > 0 ? Math.round(((Number(amount) * r[from]) / r[to]) * 100) / 100 : null; };
const CURRENCIES = ['€', '£', '$', 'CHF', 'kr', 'zł', '¥'];
const fxRow = (c, v) => `<div class="row fx-row" style="gap:6px;align-items:center;margin-top:4px">1 <input type="text" class="fx-c" maxlength="5" list="fx-curs" value="${esc(c)}" placeholder="€" style="max-width:80px">${curList('fx-curs')} = <input type="number" class="fx-v" min="0" step="0.0001" value="${esc(String(v))}" style="max-width:120px"> ${esc(state.settings.currency)} <button type="button" class="icon fx-rm" title="Remove">✕</button></div>`;
const curList = (id) => `<datalist id="${id}">${[...new Set([...CURRENCIES, ...Object.keys(fxRates())])].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>`;
const curSym = (c) => { const x = String(c || '').trim(); return /[A-Za-z.]$/.test(x) ? `${x} ` : x; }; // CHF 10.00, €10.00
const money = (v, cur = state.settings.currency) => (v === null || v === undefined || v === '' ? ''
  : `${curSym(cur)}${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const ideaStatusPill = (s) => `<span class="pill istatus-${s}">${IDEA_STATUS[s] || esc(s)}</span>`;
// Colour the due date only while the idea is still open.
const ideaDue = (i) => (i.due_at ? dueChip({ ...i, status: OPEN_IDEA_STATUSES.includes(i.status) ? '' : 'done' }) : '');

async function loadAreas() {
  state.areas = await api.get('/areas');
  return state.areas;
}
function areaOptions(selected) {
  const list = state.areas.filter((a) => a.active || a.id === selected);
  return '<option value="">— none —</option>' + list.map((a) =>
    `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${esc(a.name)}${a.active ? '' : ' (inactive)'}</option>`).join('');
}
// "Submitted by": the same picker as a task's owners (type to search the contacts, 📇 for the
// contacts book), one person, with anyone who has submitted an idea before and isn't in the contacts.
async function submitterPicker(el, value, submitters, onChange) {
  const groups = await ownerOptions(null);
  const known = new Set(groups.flatMap((g) => g.names.map((n) => n.toLowerCase())));
  const earlier = submitters.filter((n) => !known.has(String(n).toLowerCase()));
  ownerPicker(el, { value, groups: [...groups, ...(earlier.length ? [{ label: 'Submitted an idea before', names: earlier }] : [])],
    placeholder: 'Who submitted it?', bookTitle: 'Who submitted it?', single: true, onChange });
}

// Reads an idea form's fields into API values.
function ideaValue(name, value) {
  if (name === 'due_at') return value || null;
  if (name === 'priority') return Number(value);
  if (name === 'area_id') return value ? Number(value) : null;
  if (name === 'cost') return value === '' ? null : value;
  if (name === 'impact' || name === 'effort') return value ? Number(value) : null;
  return value;
}

async function renderIdeas() {
  const f = { status: 'open', area: '', q: '', sort: 'newest', view: 'list', ...store.get('ideaFilter', {}) };
  const qs = new URLSearchParams({ status: f.status });
  if (f.area) qs.set('area_id', f.area);
  if (f.q) qs.set('q', f.q);
  const [ideas] = await Promise.all([api.get(`/ideas?${qs}`), loadAreas()]);
  const sorters = {
    newest: (a, b) => b.id - a.id,
    value: (a, b) => (ideaScore(b) ?? -1) - (ideaScore(a) ?? -1) || b.id - a.id,
    due: (a, b) => String(a.due_at || '9').localeCompare(String(b.due_at || '9')),
    cost: (a, b) => (b.cost ?? -1) - (a.cost ?? -1),
  };
  ideas.sort(sorters[f.sort] || sorters.newest);
  const total = ideas.reduce((sum, i) => sum + (i.cost || 0), 0);
  const filtered = f.status !== 'open' || f.area || f.q;

  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Ideation</h1><div class="spacer"></div>
      <div class="seg" role="group" aria-label="Ideas view">
        <button data-action="ideas-view" data-view="list" class="${f.view === 'matrix' ? '' : 'on'}">List</button>
        <button data-action="ideas-view" data-view="matrix" class="${f.view === 'matrix' ? 'on' : ''}" title="Impact vs effort">Quick wins</button>
      </div>
      <a class="button" href="api/export.xlsx?scope=ideas" title="Download all ideas as an Excel workbook">⬇ Excel</a>
      <button class="primary" data-action="new-idea">+ New idea</button></div>
    <div class="kanban-tools">
      <input type="search" id="idea-q" placeholder="Filter by name, ref or submitter… (Enter)" value="${esc(f.q)}" style="max-width:300px">
      <select id="idea-status">${options({ open: 'Open (new, under review, approved)', all: 'All statuses', ...IDEA_STATUS }, f.status)}</select>
      <select id="idea-sort" title="Sort">${options(IDEA_SORTS, f.sort)}</select>
      <select id="idea-area"><option value="">All areas</option>
        ${state.areas.map((a) => `<option value="${a.id}" ${String(a.id) === String(f.area) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
      <span class="muted small">${ideas.length} idea${ideas.length === 1 ? '' : 's'}${total ? ` · total cost ${money(total)}` : ''}</span>
    </div>
    ${f.view === 'matrix' ? ideaMatrix(ideas) : `<div class="card" style="overflow-x:auto">
      ${ideas.length ? `<table class="log ideas">
        <thead><tr><th>Ref</th><th>Idea</th><th>Area</th><th>Submitted by</th><th>Priority</th><th class="num" title="Impact × (6 − effort), 1–25">Score</th><th>Due</th><th class="num">Cost</th><th>Status</th><th>Raised</th></tr></thead>
        <tbody>${ideas.map((i) => `<tr class="clickable" data-action="open-idea" data-id="${i.id}">
          <td class="nowrap"><b>${esc(i.ref)}</b></td>
          <td>${esc(i.title)}${i.note_count ? ` <span class="small muted" title="Notes">📝 ${i.note_count}</span>` : ''}</td>
          <td>${esc(i.area_name || '')}</td>
          <td>${esc(i.submitted_by || '')}</td>
          <td>${prioPill(i.priority)}</td>
          <td class="num" title="${esc(scoreTitle(i))}">${ideaScore(i) ?? '<span class="muted">—</span>'}</td>
          <td class="nowrap">${ideaDue(i)}</td>
          <td class="num nowrap">${money(i.cost)}</td>
          <td class="nowrap">${ideaStatusPill(i.status)}${i.project_id ? ` <a class="small" href="#/project/${i.project_id}">→ ${esc(i.project_name)}</a>` : ''}</td>
          <td class="nowrap small muted">${esc(fmtDateTime(i.created_at, { weekday: false }))}</td>
        </tr>`).join('')}</tbody></table>`
        : `<div class="empty">${filtered ? 'No ideas match these filters.' : 'No open ideas yet — click “+ New idea” to log one.'}</div>`}
    </div>`}`;

  const save = (patch) => { store.set('ideaFilter', { ...f, ...patch }); renderIdeas(); };
  $('#idea-status').addEventListener('change', (e) => save({ status: e.target.value }));
  $('#idea-area').addEventListener('change', (e) => save({ area: e.target.value }));
  $('#idea-sort').addEventListener('change', (e) => save({ sort: e.target.value }));
  $('#idea-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') save({ q: e.target.value.trim() }); });
  $('#idea-q').addEventListener('search', (e) => { if (!e.target.value && f.q) save({ q: '' }); });
}

// 2×2 impact/effort grid. High = 3 or more on the 1–5 scale.
function ideaMatrix(ideas) {
  const card = (i) => `<div class="icard" data-action="open-idea" data-id="${i.id}" title="${esc(scoreTitle(i))}">
      <b>${esc(i.ref)}</b> ${esc(i.title)}
      <div class="small muted">Impact ${i.impact} · Effort ${i.effort} · score ${ideaScore(i)}${i.cost !== null ? ` · ${money(i.cost)}` : ''}</div></div>`;
  const scored = ideas.filter((i) => ideaScore(i) !== null);
  const quad = (hiImpact, hiEffort) => scored
    .filter((i) => (i.impact >= 3) === hiImpact && (i.effort >= 3) === hiEffort)
    .sort((a, b) => ideaScore(b) - ideaScore(a));
  const box = (title, hint, list, cls) => `<div class="quad ${cls}"><h3>${title} <span class="muted small">${list.length}</span></h3>
    <div class="small muted" style="margin-bottom:6px">${hint}</div>${list.map(card).join('') || '<div class="empty small">None</div>'}</div>`;
  const unscored = ideas.filter((i) => ideaScore(i) === null);
  return `<div class="matrix">
      <div class="axis-y">Impact →</div>
      ${box('Quick wins', 'High impact, low effort: do these first', quad(true, false), 'q-win')}
      ${box('Big projects', 'High impact, high effort: plan and consider escalating', quad(true, true), 'q-big')}
      ${box('Fill-ins', 'Low impact, low effort: when there is spare time', quad(false, false), 'q-fill')}
      ${box('Reconsider', 'Low impact, high effort: probably not worth it', quad(false, true), 'q-no')}
      <div class="axis-x">Effort →</div>
    </div>
    ${unscored.length ? `<div class="card" style="margin-top:14px"><h3>Not scored yet <span class="muted small">${unscored.length}</span></h3>
      <div class="small muted" style="margin-bottom:6px">Open an idea and set its impact and effort to place it on the grid.</div>
      <ul class="mini">${unscored.map((i) => `<li><span class="t" data-action="open-idea" data-id="${i.id}"><b>${esc(i.ref)}</b> ${esc(i.title)}</span> ${ideaStatusPill(i.status)}</li>`).join('')}</ul></div>` : ''}`;
}

async function ideaForm() {
  const [submitters] = await Promise.all([api.get('/ideas/submitters'), loadAreas()]);
  openModal(`
    <div class="modal-head"><h2 style="margin:0">New idea</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="idea-form" class="form-grid">
      <label class="f full">Name<input type="text" name="title" required></label>
      <label class="f full">Description<textarea name="description" rows="3"></textarea></label>
      <label class="f full">Proposed solution<textarea name="proposed_solution" rows="2"></textarea></label>
      <label class="f full">Benefit<textarea name="benefit" rows="2" placeholder="e.g. saves 2 h a week, fewer remakes"></textarea></label>
      <div class="f"><span>Submitted by</span><div id="idea-submitter"></div><input type="hidden" name="submitted_by" value="${esc(store.get('lastSubmitter', ''))}"></div>
      <label class="f">Submitted on<input type="date" name="submitted_at" value="${toDateInput(new Date().toISOString())}" max="${toDateInput(new Date().toISOString())}"></label>
      <label class="f">Area<select name="area_id">${areaOptions(null)}</select></label>
      <label class="f">Priority<select name="priority">${options(PRIORITY, 2)}</select></label>
      <label class="f">Due date<input type="date" name="due_at"></label>
      <label class="f">Cost (${esc(state.settings.currency)})<input type="number" name="cost" min="0" step="0.01" inputmode="decimal"></label>
      <label class="f">Impact<select name="impact">${options(IMPACT, '')}</select></label>
      <label class="f">Effort<select name="effort">${options(EFFORT, '')}</select></label>
      <div class="f" style="justify-content:flex-end"><button type="button" class="link small" data-action="goto-settings">Manage areas…</button></div>
      <div class="full row"><div class="spacer"></div>
        <button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">Create idea</button></div>
    </form>`);
  $('#idea-form [name=title]').focus();
  submitterPicker($('#idea-submitter'), store.get('lastSubmitter', ''), submitters, (v) => { $('#idea-form [name=submitted_by]').value = v || ''; });
  $('#idea-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const [k, v] of new FormData(e.target)) body[k] = ideaValue(k, v);
    try {
      const idea = await api.post('/ideas', body);
      if (body.submitted_by) store.set('lastSubmitter', body.submitted_by);
      closeModal();
      toast(`${idea.ref} created`);
      if (state.view === 'ideas') await renderIdeas(); else location.hash = '#/ideas';
    } catch (err) { toast(err.message, 'error'); }
  });
}

async function renderIdea(id) {
  const [i, submitters] = await Promise.all([api.get(`/ideas/${id}`), api.get('/ideas/submitters'), loadAreas()]);
  state.idea = i;
  const locked = i.status === 'escalated';
  const statusOpts = locked ? { escalated: 'Escalated' }
    : Object.fromEntries(Object.entries(IDEA_STATUS).filter(([k]) => k !== 'escalated'));

  main().innerHTML = `
    <div class="project-head">
      <div class="title">
        <div class="small"><a href="#/ideas">Ideation</a> ›</div>
        <h1><span class="muted">${esc(i.ref)}</span> ${esc(i.title)}</h1>
        <div class="small muted">Raised ${esc(fmtDateTime(i.created_at))}${i.submitted_by ? ` by <b>${esc(i.submitted_by)}</b>` : ''}
          · Updated ${esc(fmtDateTime(i.updated_at))}</div>
      </div>
      <div class="meta">
        ${ideaStatusPill(i.status)}
        ${locked ? '' : '<button class="primary" data-action="escalate-idea">🚀 Escalate to project</button>'}
        <button data-action="history" data-kind="ideas" data-id="${i.id}" data-title="${esc(i.ref)}" title="Every change to this idea, with who made it — and ↩ Put back">🕘 History</button>
        <button class="danger" data-action="delete-idea">Delete</button>
        <a class="button primary" href="#/ideas" title="Changes save as you go — back to the ideas">✓ Done</a>
      </div>
    </div>
    ${locked ? `<div class="baseline-box">Escalated to project
      ${i.project_id ? `<a href="#/project/${i.project_id}"><b>${esc(i.project_name)}</b></a>` : '<i>(project since deleted)</i>'}</div>` : ''}
    <div class="grid two">
      <div class="card">
        <div class="list-tools"><h2 style="margin:0">Details</h2><span class="saved-flag" id="saved-flag">✓ Saved</span></div>
        <div class="form-grid" id="idea-edit">
          <label class="f full">Name<input type="text" name="title" value="${esc(i.title)}"></label>
          <label class="f full">Description<textarea name="description" rows="4">${esc(i.description)}</textarea>${linkList(i.description)}</label>
          <label class="f full">Proposed solution<textarea name="proposed_solution" rows="3">${esc(i.proposed_solution)}</textarea>${linkList(i.proposed_solution)}</label>
          <label class="f full">Resolution<textarea name="resolution" rows="3" placeholder="What was decided or done">${esc(i.resolution)}</textarea>${linkList(i.resolution)}</label>
          <label class="f full">Benefit<textarea name="benefit" rows="2">${esc(i.benefit)}</textarea></label>
          <label class="f">Status<select name="status" ${locked ? 'disabled' : ''}>${options(statusOpts, i.status)}</select></label>
          <label class="f">Priority<select name="priority">${options(PRIORITY, i.priority)}</select></label>
          <label class="f">Area<select name="area_id">${areaOptions(i.area_id)}</select></label>
          <div class="f"><span>Submitted by</span><div id="idea-submitter"></div></div>
          <label class="f">Submitted on<input type="date" name="submitted_at" value="${toDateInput(i.created_at)}" max="${toDateInput(new Date().toISOString())}"></label>
          <label class="f">Due date<input type="date" name="due_at" value="${toDateInput(i.due_at)}"></label>
          ${i.due_at ? `<div class="f resched-slot" data-resched="idea:${i.id}"></div>` : ''}
          <label class="f">Cost (${esc(state.settings.currency)})<input type="number" name="cost" min="0" step="0.01" inputmode="decimal" value="${i.cost ?? ''}"></label>
          <label class="f">Impact<select name="impact">${options(IMPACT, i.impact)}</select></label>
          <label class="f">Effort<select name="effort">${options(EFFORT, i.effort)}</select></label>
          <div class="f"><span>Value score</span><b title="${esc(scoreTitle(i))}">${ideaScore(i) ?? '—'} <span class="small muted">/ 25</span></b></div>
          <div class="f full row" style="justify-content:flex-end"><span class="small muted">Changes save as you go.</span><a class="button primary" href="#/ideas">✓ Done</a></div>
        </div>
      </div>
      <div class="card">
        <h2>Notes <span class="muted small">${i.notes.length}</span></h2>
        <div class="quick-note"><textarea id="idea-note" placeholder="Add a note… (Enter to save, Shift+Enter for a new line)"></textarea>
          <button class="primary" data-action="save-idea-note">Add</button></div>
        ${i.notes.length ? `<ul class="timeline">${i.notes.map((n) => `<li class="note" data-note-id="${n.id}" data-note-kind="idea" data-note-text="${esc(n.body)}">
          <div class="when">🕘 ${esc(fmtDateTime(n.created_at))}${noteEdited(n)}<span class="spacer"></span>
            ${noteTools('idea', n.id, 'delete-idea-note')}</div>
          <div class="note-body pre">${linkify(n.body)}</div></li>`).join('')}</ul>` : '<div class="empty">No notes yet.</div>'}
        <details class="section"><summary class="muted">History (${i.history.length})</summary>
          <ul class="timeline" style="margin-top:8px">${i.history.map((e) => timelineItem({ type: 'event', ...e })).join('')}</ul></details>
      </div>
    </div>`;

  submitterPicker($('#idea-submitter'), i.submitted_by, submitters, async (submitted_by) => {
    try {
      await api.patch(`/ideas/${i.id}`, { submitted_by });
      if (submitted_by) store.set('lastSubmitter', submitted_by);
      renderIdea(i.id);
    } catch (err) { toast(err.message, 'error'); }
  });
  // Auto-save each field as it changes.
  $$('#idea-edit [name]').forEach((el) => el.addEventListener('change', async () => {
    if (el.name === 'title' && !el.value.trim()) { el.value = i.title; return; }
    if (el.name === 'submitted_at' && !el.value) { el.value = toDateInput(i.created_at); return; }
    try {
      await api.patch(`/ideas/${i.id}`, { [el.name]: ideaValue(el.name, el.value) });
      if (el.name === 'submitted_by' && el.value) store.set('lastSubmitter', el.value);
      if (['status', 'title', 'submitted_by', 'impact', 'effort', 'description', 'proposed_solution', 'resolution', 'submitted_at'].includes(el.name)) return renderIdea(i.id);
      const flag = $('#saved-flag');
      flag.classList.add('show');
      setTimeout(() => flag.classList.remove('show'), 1200);
    } catch (err) {
      toast(err.message, 'error');
      renderIdea(i.id);
    }
  }));
  $('#idea-note').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveIdeaNote(); }
  });
}

async function saveIdeaNote() {
  const body = $('#idea-note').value.trim();
  if (!body) return;
  await api.post(`/ideas/${state.idea.id}/notes`, { body });
  toast('Note added');
  await renderIdea(state.idea.id);
  $('#idea-note').focus();
}

async function escalateDialog(i) {
  await loadLookups();
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Escalate ${esc(i.ref)} to a project</h2>
      <button class="icon" data-action="close-modal">✕</button></div>
    <p class="muted">Creates a new project from this idea. The idea is marked <b>Escalated</b> and linked to the project,
      and a summary (submitter, area, cost) is added to the project's timeline.</p>
    <form id="escalate-form" class="form-grid">
      ${charterFieldsHtml({ name: i.title, problem: i.description })}
      <label class="f">Priority<select name="priority">${options(PRIORITY, i.priority)}</select></label>
      <label class="f">Start date<input type="date" name="start_date" value="${new Date().toLocaleDateString('sv')}"></label>
      <label class="f">Due date<input type="date" name="due_at" value="${toDateInput(i.due_at)}"></label>
      <label class="f full">Baseline tasks — one per line (you can add more later)
        <textarea name="baseline_tasks" rows="4"></textarea></label>
      <label class="full row small"><input type="checkbox" name="copy_notes" ${i.notes.length ? 'checked' : 'disabled'}>
        Copy this idea's ${i.notes.length} note${i.notes.length === 1 ? '' : 's'} into the project timeline</label>
      <div class="full row"><div class="spacer"></div>
        <button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">Create project</button></div>
    </form>`, { wide: true });
  enhanceContactFields($('#escalate-form'), null);
  $('#escalate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const project = await api.post(`/ideas/${i.id}/escalate`, {
        ...Object.fromEntries(CHARTER_FORM_KEYS.map((k) => [k, f[k]])),
        name: f.name, priority: Number(f.priority), start_date: f.start_date || null,
        due_at: f.due_at || null, baseline_tasks: f.baseline_tasks.split('\n'), copy_notes: f.copy_notes === 'on',
      });
      closeModal();
      toast(`${i.ref} escalated to a project`);
      await loadProjects();
      location.hash = `#/project/${project.id}`;
    } catch (err) { toast(err.message, 'error'); }
  });
}

// ======================================================================
// Settings
// ======================================================================

// Signed in without admin: only your own settings (appearance, password); the setup is for admins.
async function renderMySettings() {
  main().innerHTML = `<h1>Settings</h1>
    <div class="grid dash">
      <div class="card"><h2>Appearance</h2>
        <label class="f">Light or dark
          <select id="theme-choice" style="max-width:220px">${options({ auto: 'Automatic (follow Windows)', light: 'Light', dark: 'Dark' }, store.get('theme', 'auto'))}</select></label>
        <p class="small muted">Kept with your account, so it's the same on any PC you sign in on. The ⋯ menu's Dark mode switch changes it too.</p>
        ${navSettingsHtml()}</div>
      <div class="card"><h2>Your account</h2>
        <p>Signed in as <b>${esc(ACCT.account.person)}</b> (${esc(ACCT.account.username)}).</p>
        <button data-action="change-password">🔑 Change password</button>
        <p class="small muted">${acctRight('accounts') || acctRight('server') ? 'The rest of the setup' : 'The setup'} — areas, project lists, the charter template, Planning's setup, KPI sources — is changed by an admin.</p></div>
      ${serverCardHtml()}
      ${dataFolderCardHtml()}
      ${breakawayCardHtml()}
      ${await acctSettingsHtml()}
      ${transferCardHtml()}
    </div>`;
  $('#theme-choice').addEventListener('change', (e) => setTheme(e.target.value));
  navSettingsWire(renderSettings);
  acctSettingsWire(renderSettings);
}

async function renderSettings() {
  if (!acctAdmin()) { await renderMySettings(); return; }
  const [areas, settings, team] = await Promise.all([loadAreas(), api.get('/settings'), api.get('/team-pack/status').catch(() => null)]);
  state.settings = settings;
  const ta = team?.applied;
  main().innerHTML = `
    <h1>Settings</h1>
    <div class="grid dash">
      <div class="card">
        <h2>Areas</h2>
        <p class="small muted">The choices in the “Area” drop-down on ideas. Rename an area by editing its name.
          Untick <b>Active</b> to hide it from the drop-down without changing ideas that already use it.</p>
        <table class="log">
          <thead><tr><th>Name</th><th>Active</th><th class="num">Ideas</th><th></th></tr></thead>
          <tbody>${areas.map((a) => `<tr>
            <td><input type="text" value="${esc(a.name)}" data-area-name="${a.id}"></td>
            <td><input type="checkbox" data-area-active="${a.id}" ${a.active ? 'checked' : ''}></td>
            <td class="num">${a.idea_count}</td>
            <td>${a.idea_count ? '' : `<button class="icon" data-action="delete-area" data-id="${a.id}" title="Delete">✕</button>`}</td>
          </tr>`).join('')}</tbody>
        </table>
        ${areas.length ? '' : '<div class="empty">No areas yet.</div>'}
        <div class="row" style="margin-top:10px;flex-wrap:nowrap">
          <input type="text" id="new-area" placeholder="New area… (Enter)" autocomplete="off">
          <button data-action="add-area">Add</button></div>
      </div>
      <div class="card">
        <h2>General</h2>
        <label class="f">Appearance <span class="muted small">${ACCT.account ? '— yours, kept with your account' : ''}</span>
          <select id="theme-choice" style="max-width:220px">${options({ auto: 'Automatic (follow Windows)', light: 'Light', dark: 'Dark' }, store.get('theme', 'auto'))}</select></label>
        ${navSettingsHtml()}
        <p class="small muted">People and departments for owners and attendees are on the <a href="#/contacts">Contacts</a> page.</p>
        <label class="f">Currency symbol — idea costs, and project budgets and costs unless a project sets its own
          <input type="text" id="currency" value="${esc(settings.currency)}" maxlength="5" style="max-width:120px"></label>
        <div class="f"><span>Exchange rates — for costs logged in another currency than their project's (what one of each is in ${esc(settings.currency)}); a cost keeps the rate it was logged at</span>
          <div id="fx-rows">${Object.entries(fxRates()).filter(([c]) => c !== settings.currency).map(([c, v]) => fxRow(c, v)).join('')}</div>
          <div class="row" style="gap:8px;margin-top:4px"><button type="button" class="small" id="fx-add">＋ Add a rate</button><span class="small muted" id="fx-saved"></span></div></div>
      </div>
      ${await acctSettingsHtml()}
      ${serverCardHtml()}
      ${dataFolderCardHtml()}
      ${breakawayCardHtml()}
      ${transferCardHtml()}
      <div class="card">
        <h2>Team pack</h2>
        <p class="small muted">What everyone on the team shares: the <b>contacts lists</b> (People with their roles, Departments and any lists added)
          and the <b>project categories</b> and <b>policy deployment</b> lists. Save it as <code>cimanager-team-….json</code> next to <b>CIManager-Setup.bat</b> on the network:
          each install picks up the newest one by itself (at start-up and every 30 minutes) and <b>adds</b> what it doesn't have yet — nothing is removed or overwritten,
          and a person's role or department is only filled in where it's blank.</p>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <a class="button" href="api/team-pack" download>⬇ Export team pack</a>
          <label class="button">⬆ Add from a team pack…<input type="file" accept=".json" hidden id="team-file"></label></div>
        ${ta ? `<p class="small muted" style="margin:8px 0 0">From the network: <span title="${esc(ta.file)}">${esc(ta.file.split(/[\\/]/).pop())}</span>, ${esc(fmtDateTime(ta.at))} — added ${ta.added.lists} list${ta.added.lists === 1 ? '' : 's'}, ${ta.added.names} name${ta.added.names === 1 ? '' : 's'}${ta.added.filled ? ` (${ta.added.filled} filled in)` : ''}, ${ta.added.lookups} project list entr${ta.added.lookups === 1 ? 'y' : 'ies'}.</p>` : ''}
      </div>
    </div>`;
  acctSettingsWire(renderSettings);
  navSettingsWire(renderSettings);
  $('#team-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    let body; try { body = JSON.parse(await f.text()); } catch { toast('That isn\'t a team pack', 'error'); return; }
    try { const r = await api.post('/team-pack', body); toast(`Added ${r.lists} list${r.lists === 1 ? '' : 's'}, ${r.names} name${r.names === 1 ? '' : 's'}${r.filled ? ` (${r.filled} filled in)` : ''}, ${r.lookups} project list entr${r.lookups === 1 ? 'y' : 'ies'}`); } catch (err) { toast(err.message, 'error'); }
    renderSettings();
  });

  const patchArea = async (id, body) => {
    try { await api.patch(`/areas/${id}`, body); toast('Area saved'); } catch (err) { toast(err.message, 'error'); }
    renderSettings();
  };
  $$('[data-area-name]').forEach((el) => el.addEventListener('change', () => patchArea(el.dataset.areaName, { name: el.value })));
  $$('[data-area-active]').forEach((el) => el.addEventListener('change', () => patchArea(el.dataset.areaActive, { active: el.checked })));
  $('#new-area').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') actions['add-area']().catch((err) => toast(err.message, 'error'));
  });
  $('#theme-choice').addEventListener('change', (e) => setTheme(e.target.value));
  const fxSave = async () => { const o = {}; for (const r of $$('.fx-row')) { const c = r.querySelector('.fx-c').value.trim(); const v = Number(String(r.querySelector('.fx-v').value).replace(',', '.'));
      if (c.trim() && v > 0 && c !== state.settings.currency) o[c] = v; }
    state.settings = await api.patch('/settings', { fx_rates: JSON.stringify(o) }); $('#fx-saved').textContent = 'Saved'; };
  const fxWire = () => { $$('.fx-row input').forEach((i) => { i.onchange = () => fxSave().catch((err) => toast(err.message, 'error')); }); $$('.fx-rm').forEach((b) => { b.onclick = () => { b.closest('.fx-row').remove(); fxSave().catch((err) => toast(err.message, 'error')); }; }); };
  fxWire(); $('#fx-add').onclick = () => { $('#fx-rows').insertAdjacentHTML('beforeend', fxRow('', '')); fxWire(); $$('.fx-c').pop().focus(); };
  $('#currency').addEventListener('change', async (e) => {
    state.settings = await api.patch('/settings', { currency: e.target.value || '€' });
    toast('Currency saved');
  });
  const extra = document.createElement('div');
  main().append(extra);
  await renderCharterSettings(extra);
  settingsTabs();
}

// ======================================================================
// Activity log, backups, search
// ======================================================================

async function renderLog() {
  const pid = store.get('logProject', ''); const q = store.get('logQ', '');
  const rows = await api.get(`/audit?limit=500${pid ? `&project_id=${pid}` : ''}`);
  const names = Object.fromEntries(state.projects.map((p) => [p.id, p.name]));
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Activity log</h1><div class="spacer"></div>
      <input type="search" id="log-q" placeholder="Find in the log…" value="${esc(q)}" style="max-width:240px">
      <select id="log-project" style="width:auto;max-width:280px"><option value="">All projects</option>
        ${state.projects.map((p) => `<option value="${p.id}" ${String(p.id) === String(pid) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
    <p class="muted small">Every insert, change and delete is recorded by the database itself — including edits made directly in DBeaver. Showing the latest 500.</p>
    <div class="card" style="overflow-x:auto"><table class="log log-days">
      <thead><tr><th>Time</th>${rows.some((r) => r.changed_by) ? '<th>Who</th>' : ''}<th>Project</th><th>What</th></tr></thead>
      <tbody>${(() => { const who = rows.some((x) => x.changed_by); let day = '';
        return rows.filter((r) => !q || `${r.summary} ${names[r.project_id] || ''} ${r.changed_by || ''}`.toLowerCase().includes(q.toLowerCase())).map((r) => {
          const dk = new Date(r.changed_at).toDateString(); const head = dk !== day ? `<tr class="log-day"><th colspan="${who ? 4 : 3}">${esc(fmtDate(r.changed_at))}</th></tr>` : ''; day = dk;
          return `${head}<tr><td class="nowrap muted">${esc(new Date(r.changed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</td>${who ? `<td class="nowrap">${r.changed_by ? personChip(r.changed_by) : ''}</td>` : ''}
            <td>${r.project_id ? (names[r.project_id] ? `<a href="#/project/${r.project_id}">${esc(names[r.project_id])}</a>` : `#${r.project_id}`) : ''}</td>
            <td>${esc(r.summary)}</td></tr>`; }).join(''); })()}</tbody>
    </table>${rows.length ? '' : '<div class="empty">No activity yet.</div>'}</div>`;
  $('#log-project').addEventListener('change', (e) => { store.set('logProject', e.target.value); renderLog(); });
  let qt = null; $('#log-q').oninput = (e) => { clearTimeout(qt); qt = setTimeout(() => { store.set('logQ', e.target.value); renderLog().then(() => { const i = $('#log-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 300); };
}

async function renderBackups() {
  const [list, info] = await Promise.all([api.get('/backups'), api.get('/info')]);
  const size = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  main().innerHTML = `
    <div class="kanban-tools"><h1 style="margin:0">Backups</h1><div class="spacer"></div>
      <button data-action="restore-pick" title="Replace all data with a backup file (.db or .json, compressed .gz too)">⤺ Restore from file…</button>
      <input type="file" id="restore-file" accept=".db,.json,.gz" hidden>
      <button class="primary" data-action="backup-now">💾 Back up now</button></div>
    <div class="card stack">
      <p><b>Your data folder:</b> <code>${esc(info.data_dir)}</code><br>
        <span class="small muted">Database: <code>${esc(info.db_file)}</code> (open this in DBeaver) ·
        Backups: <code>${esc(info.backup_dir)}</code> · Logs: <code>${esc(info.log_dir)}</code><br>
        Updating the app never touches it. It can be moved in Settings › Accounts & server › <i>Server: Data folder</i>.</span></p>
      <p>Backups run automatically (at start-up and on the interval set in <code>.env</code>). Each backup is a
        complete copy of the <b>database file</b> (<code>.db</code> — opens in DBeaver) plus a <b>JSON export</b> of every table.</p>
      <p class="small">${(() => { const k = info.backup || {}; const gb = (n) => `${(n / 1024 ** 3).toFixed(n < 10 * 1024 ** 3 ? 1 : 0)} GB`;
        const used = list.reduce((t, b) => t + b.size, 0);
        return `<b>${k.interval_hours > 0 ? `Every ${k.interval_hours === 1 ? 'hour' : `${k.interval_hours} hours`}` : 'Automatic backups off'}</b>`
          + ` · kept: ${k.keep_days > 0 ? (k.keep_all_hours >= k.keep_days * 24 ? `all from the last ${k.keep_days} days` : `all from the last ${k.keep_all_hours} hours, then one a day for ${k.keep_days} days`) : `the newest ${k.keep} of each kind`}`
          + ` · ${k.compress ? '🗜 compressed (each checked by unzipping it again; ⬇ gives the plain file)' : 'not compressed'}`
          + ` · ${size(used)} used${k.disk ? `, ${gb(k.disk.free)} free of ${gb(k.disk.total)}` : ''}`; })()}</p>
      <p class="small muted"><b>Restore</b> replaces <i>all</i> current data with a backup: use <b>Restore</b> on a row below, or
        <b>Restore from file…</b> for a backup kept somewhere else (e.g. a copy on OneDrive). You'll see what's in the backup
        and confirm first, and a safety backup of the current data is always taken, so a restore can itself be undone.</p>
    </div>
    <div class="card" style="margin-top:16px"><table class="log">
      <thead><tr><th>Created</th><th>Type</th><th>File</th><th>Size</th><th></th></tr></thead>
      <tbody>${list.map((b) => `<tr><td class="nowrap">${esc(fmtDateTime(b.created_at))}</td><td>${b.kind}${b.compressed ? ' <span class="muted small" title="Compressed; ⬇ gives the plain file">🗜</span>' : ''}</td>
        <td>${esc(b.file)}</td><td>${size(b.size)}</td>
        <td class="nowrap"><a class="button small" href="api/backups/${encodeURIComponent(b.kind)}/${encodeURIComponent(b.file)}/download" download title="Download it as a plain ${b.kind === 'db' ? '.db (opens in DBeaver)' : '.json'} file">⬇</a>
          <button class="small" data-action="restore-listed" data-kind="${esc(b.kind)}" data-file="${esc(b.file)}">⤺ Restore</button></td></tr>`).join('')}</tbody></table>
      ${list.length ? '' : '<div class="empty">No backups yet.</div>'}</div>`;
}

// Restore: read the backup first (?check=1), show what's in it, and only replace
// the data once confirmed. `send(check)` posts the file or names the listed backup.
async function restoreFlow(label, send) {
  let info;
  try { info = await send(true); } catch (err) { toast(err.message, 'error'); return; }
  const c = info.counts;
  const line = (n, word) => `<b>${n}</b> ${word}${n === 1 ? '' : 's'}`;
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Restore backup?</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p><b>${esc(label)}</b>${info.created ? `<br><span class="small muted">Backup taken ${esc(fmtDateTime(info.created))}</span>` : ''}</p>
    <p>It contains ${line(c.projects, 'project')}, ${line(c.tasks, 'task')}, ${line(c.notes, 'note')} and ${line(c.ideas, 'idea')}.</p>
    <p class="restore-warn">⚠ This <b>replaces all current data</b> with the backup's.
      A safety backup of the current data is taken first, so you can restore that if needed.</p>
    <div class="row" style="margin-top:12px"><div class="spacer"></div><button data-action="close-modal">Cancel</button>
      <button class="danger" id="restore-go">Replace all data</button></div>`);
  $('#restore-go').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Restoring…';
    try {
      const r = await send(false);
      closeModal();
      toast(r.problems ? `Restored, but ${r.problems} item(s) point at missing records` : 'Backup restored', r.problems ? 'error' : '');
      await loadProjects();
      await renderBackups();
      renderSidebar();
      pollAlerts();
    } catch (err) {
      toast(`Restore failed: ${err.message}`, 'error');
      e.target.disabled = false;
      e.target.textContent = 'Replace all data';
    }
  });
}

// 📦 Move your work: export it from your own copy, import it on the server (under your account)
function transferCardHtml() {
  const server = !!ACCT.enabled;
  return `<div class="card xfer-card"><h2>Move your work to the server</h2>
    <p class="small muted">Bring your projects, tasks and subtasks, notes, meetings, reminders, attached files, lists, Home focus and Notebook from your own copy of SITHUB to the server:
      <b>Export my work</b> on your own copy, then <b>Import work</b> here${server ? '' : ' on the server'} and pick the file. It's added as yours, next to what's there already; nothing is replaced.
      Importing the same file again only adds what wasn't brought across before. Tasks with no owner become yours.</p>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <a class="button" href="api/transfer/export" download>Export my work</a>
      <label class="button">Import work…<input type="file" accept=".json,application/json" data-xfer-file hidden></label></div>
    <p class="small muted">Not brought across: ideas, CAPEX, Reporting, Production and Capacity data, and who changed what before the import.</p></div>`;
}
async function transferPost(file, check) {
  const res = await fetch(`api/transfer/import${check ? '?check=1' : ''}`, { method: 'POST', body: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-Client-Id': me.id, ...(me.name ? { 'X-User-Name': encodeURIComponent(me.name) } : {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}
document.addEventListener('change', async (e) => {
  const inp = e.target.closest?.('[data-xfer-file]'); if (!inp || !inp.files?.[0]) return;
  const file = inp.files[0]; inp.value = '';
  let s; try { s = await transferPost(file, true); } catch (err) { toast(`Can't read that file: ${err.message}`, 'error'); return; }
  const rows = Object.values(s.counts).filter((c) => c.in_file);
  const nNew = rows.reduce((n, c) => n + c.new, 0);
  openModal(`<h2>Import work</h2>
    <p>From <b>${esc(s.person || 'a copy of SITHUB')}</b>${s.exported_at ? `, exported ${esc(fmtDateTime(s.exported_at))}` : ''}${s.into ? `, into <b>${esc(s.into)}</b>'s work` : ''}.</p>
    ${rows.length ? `<table class="xfer-tbl"><thead><tr><th></th><th>New</th><th>Already in</th></tr></thead><tbody>
      ${rows.map((c) => `<tr><td>${esc(c.label[0].toUpperCase() + c.label.slice(1))}</td><td><b>${c.new}</b></td><td class="muted">${c.already || ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">The file is empty.</p>'}
    ${s.skipped_files?.length ? `<p class="small muted">Left out when exported: ${s.skipped_files.map((f) => `${esc(f.name)} (${esc(f.why)})`).join(', ')}.</p>` : ''}
    <div class="row" style="gap:8px;justify-content:flex-end;margin-top:12px">
      <button type="button" data-xfer-cancel>Cancel</button>
      <button type="button" class="primary" data-xfer-go ${nNew ? '' : 'disabled'}>${nNew ? `Import ${nNew} record${nNew === 1 ? '' : 's'}` : 'Nothing new to import'}</button></div>`);
  $('#modal-body [data-xfer-cancel]').addEventListener('click', closeModal);
  $('#modal-body [data-xfer-go]').addEventListener('click', async (ev) => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = 'Importing…';
    try {
      const r = await transferPost(file, false); closeModal();
      const got = Object.values(r.counts).filter((c) => c.new).map((c) => `${c.new} ${c.label}`);
      toast(got.length ? `Imported: ${got.slice(0, 4).join(', ')}${got.length > 4 ? '…' : ''}` : 'Nothing new to import');
      await loadProjects(); renderSidebar(); refresh();
    } catch (err) { toast(`Import failed: ${err.message}`, 'error'); b.disabled = false; b.textContent = 'Try again'; }
  });
});

async function restoreUpload(file) {
  await restoreFlow(file.name, async (check) => {
    const res = await fetch(`api/backups/restore${check ? '?check=1' : ''}`, { method: 'POST', body: file,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(file.name) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
    return check && !data.created ? { ...data, created: new Date(file.lastModified).toISOString() } : data;
  });
}

async function renderSearch(q) {
  $('#search').value = q;
  const r = await api.get(`/search?q=${encodeURIComponent(q)}`);
  const places = placesFor(q);
  const card = (title, items, html, empty = 'None') => `<div class="card"><h2>${title} ${items.length ? `<span class="muted small">${items.length}</span>` : ''}</h2>${items.length ? html : `<div class="empty">${empty}</div>`}</div>`;
  const kpiWeek = (x) => `<li style="display:block"><a href="#/kpi/${x.snap || ''}">📊 <b>${esc(x.week)}</b></a> <span class="small muted">${x.ref ? `A3 box ${esc(x.ref)}` : 'the week\'s notes'}</span>
    <div class="small muted">${esc(String(x.text || '').replace(/\s+/g, ' ').slice(0, 200))}</div></li>`;
  // every module the account has, and only those
  main().innerHTML = `<h1>Search: “${esc(q)}”</h1>
    ${places.length ? `<div class="card search-places"><h2>Go to <span class="muted small">— places in the app</span></h2><div class="search-place-list">
      ${places.map((pl) => `<button type="button" class="search-place" data-place="${PLACES.indexOf(pl)}"><b>${esc(pl.label)}</b><span class="small muted">${esc(pl.where)}</span></button>`).join('')}</div></div>` : ''}
    <div class="grid dash">
      ${modOk('planning') ? card('Production <span class="muted small">— work orders and cards</span>', r.production, `<ul class="mini">${r.production.map((x) => `<li style="display:block">
        <a href="#" data-search-find="${x.kind}:${esc(x.key)}">${x.kind === 'wo' ? '📦' : '💳'} <b>${esc(x.label)}</b></a>${x.open ? ' <span class="pf-open">open</span>' : ''} <div class="small muted">${esc(x.sub || '')}</div></li>`).join('')}</ul>`) : ''}
      ${projOk() ? card('Projects', r.projects, `<ul class="mini">${r.projects.map((p) => `<li><a href="#/project/${p.id}">${esc(p.name)}</a> <span class="small muted">${PSTATUS[p.status]}</span></li>`).join('')}</ul>`) : ''}
      ${card('Tasks', r.tasks, `<ul class="mini">${r.tasks.map(miniTask).join('')}</ul>`)}
      ${card('Notebook <span class="muted small">— your own notes</span>', r.notebook || [], `<ul class="mini">${(r.notebook || []).map((n) => `<li style="display:block">
        <a href="#/notebook/${n.id}"><b>${esc(n.title)}</b></a> <span class="small muted">${[n.category, fmtDateTime(n.updated_at)].filter(Boolean).map(esc).join(' · ')}</span>${n.priority !== 2 ? ` ${prioPill(n.priority)}` : ''}
        ${n.snippet ? `<div class="small muted">${esc(n.snippet)}</div>` : ''}</li>`).join('')}</ul>`)}
      ${modOk('ideas') ? card('Ideas', r.ideas, `<ul class="mini">${r.ideas.map((i) => `<li>
        <span class="t" data-action="open-idea" data-id="${i.id}"><b>${esc(i.ref)}</b> ${esc(i.title)}</span> ${ideaStatusPill(i.status)}</li>`).join('')}</ul>`) : ''}
      ${modOk('kpi') ? card('Reporting <span class="muted small">— typed on the Weekly SC Report</span>', r.reporting, `<ul class="mini">${r.reporting.map(kpiWeek).join('')}</ul>`) : ''}
      ${card('Library', r.library, `<ul class="mini">${r.library.map((d) => `<li style="display:block">
        <a href="#/library/${d.id}">📄 <b>${esc(d.title)}</b></a> <span class="small muted">${esc(d.folder)}</span>
        <div class="small muted">${esc(d.snippet)}</div></li>`).join('')}</ul>`)}
      ${card('Meetings', r.meetings, `<ul class="mini">${r.meetings.map((m) => `<li style="display:block">
        <span class="t" data-action="open-meeting" data-id="${m.id}">🗓 <b>${esc(m.title)}</b></span>
        <span class="small muted">${esc(fmtDateTime(m.held_at))}${m.project_name ? ` · ${esc(m.project_name)}` : ''}${m.task_title ? ` · ${esc(m.task_title)}` : ''}</span>
        ${m.notes_text ? `<div class="pre small">${esc(m.notes_text.slice(0, 300))}${m.notes_text.length > 300 ? '…' : ''}</div>` : ''}</li>`).join('')}</ul>`)}
      ${card('Notes', r.notes, `<ul class="mini">${r.notes.map((n) => `<li style="display:block">
        <div class="small muted">${esc(fmtDateTime(n.created_at))} · ${n.project_id ? `<a href="#/project/${n.project_id}">${esc(n.project_name)}</a>` : n.task_id ? `<a href="javascript:void 0" data-action="open-task" data-id="${n.task_id}">${esc(n.task_title || 'Task')}</a>` : '<a href="#/dashboard">Quick note on Home, not assigned yet</a>'}</div>
        ${n.title && !n.project_id && !n.task_id ? `<b>${esc(n.title)}</b>` : ''}<div class="pre">${esc(n.body)}</div></li>`).join('')}</ul>`)}
      ${modOk('maint') ? card('Maintenance <span class="muted small">— machine tickets and spare parts</span>', [...(r.maint_tickets || []), ...(r.maint_parts || [])], `<ul class="mini">${(r.maint_tickets || []).map((t) => `<li style="display:block">
        <a href="#/maintenance/tickets/${t.id}"><b>${esc(t.ref)}</b> ${esc(t.description.length > 80 ? `${t.description.slice(0, 80)}…` : t.description)}</a> <span class="small muted">${esc({ open: 'Open', in_progress: 'In progress', on_hold: 'On hold', closed: 'Closed' }[t.status] || t.status)}</span>
        <div class="small muted">${esc([t.machine, t.area, t.owner, fmtDate(t.reported_date)].filter(Boolean).join(' · '))}</div></li>`).join('')}${(r.maint_parts || []).map((x) => `<li style="display:block">
        <a href="#/maintenance/inventory/${esc(x.urn)}"><b>${esc(x.urn)}</b> ${esc(x.name)}</a> <span class="small muted">${x.quantity} on the shelf${x.min_qty != null && x.quantity <= x.min_qty ? ' · low' : ''}</span>
        <div class="small muted">${esc([x.location ? `Kept: ${x.location}` : '', x.category, x.machine_group, x.source].filter(Boolean).join(' · '))}</div></li>`).join('')}</ul>`) : ''}
      ${modOk('contacts') ? card('Contacts', r.contacts, `<ul class="mini">${r.contacts.map((c) => `<li style="display:block"><a href="#/contacts"><b>${esc(c.name)}</b></a>
        <span class="small muted">${esc([c.department, c.detail, c.list].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>`) : ''}
    </div>`;
  main().onclick = (e) => {
    const pl = e.target.closest('[data-place]'); if (pl) { goPlace(Number(pl.dataset.place)); return; }
    const f = e.target.closest('[data-search-find]');
    if (f) { e.preventDefault(); const [kind, ...key] = f.dataset.searchFind.split(':'); pfBack.length = 0; pfOpen(kind, key.join(':')); }
  };
}

// ======================================================================
// Modals
// ======================================================================

const modal = () => $('#modal');
// Clicking the dimmed area around a pop-up window closes it. The press has to start
// outside too, so selecting text and letting go outside the window doesn't count.
function closeOnBackdrop(dialog, onOutside) {
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('mousedown', (e) => { pressedOutside = e.target === dialog && outside(e); });
  dialog.addEventListener('click', (e) => {
    if (pressedOutside && e.target === dialog && outside(e)) onOutside();
    pressedOutside = false;
  });
}

// A form that hasn't been submitted (new project, phase, cost…) asks before its
// typing is thrown away; windows that save as you go just close.
let modalFormDirty = false;
$('#modal-body').addEventListener('input', (e) => { if (e.target.closest('form')) modalFormDirty = true; });
closeOnBackdrop(modal(), () => {
  if (modalFormDirty && !confirm('Close without saving? What you typed in this form will be lost.')) return;
  closeModal();
});

function openModal(html, opts = {}) {
  modalFormDirty = false;
  modal().onkeydown = null; // a window's own shortcut (the task window's Ctrl+Enter) goes with it
  modal().classList.toggle('wide', !!opts.wide);
  if (modal().dataset.cls) modal().classList.remove(modal().dataset.cls);
  if (opts.cls) { modal().classList.add(opts.cls); modal().dataset.cls = opts.cls; } else delete modal().dataset.cls;
  $('#modal-body').innerHTML = html;
  if (!modal().open) modal().showModal();
  reschedHydrate($('#modal-body'));
  joinLabels();
}
function closeModal() { modal().close(); }
modal().addEventListener('close', () => { if (state.modalDirty) { state.modalDirty = false; refresh(); } });

async function projectForm(p = {}) {
  const isNew = !p.id;
  if (isNew) await loadLookups();
  openModal(`
    <div class="modal-head"><h2 style="margin:0">${isNew ? 'New project — charter' : 'Edit project'}</h2>
      <button class="icon" data-action="close-modal">✕</button></div>
    ${isNew ? '<p class="muted small" style="margin-top:0">Fields marked <span class="req">*</span> are needed to create the project; complete the rest of the charter (KPIs, scope, benefits) on its Charter tab.</p>' : ''}
    <form id="project-form" class="form-grid">
      ${isNew ? charterFieldsHtml() : `<label class="f full">Name<input type="text" name="name" required value="${esc(p.name)}"></label>`}
      <label class="f full">${isNew ? 'Notes / description (optional)' : 'Description'}<textarea name="description" rows="2">${esc(p.description)}</textarea></label>
      <label class="f">Priority<select name="priority">${options(PRIORITY, p.priority || 2)}</select></label>
      <label class="f">Start date<input type="date" name="start_date" value="${esc(p.start_date || (isNew ? new Date().toLocaleDateString('sv') : ''))}"></label>
      <label class="f">Due date<input type="date" name="due_at" value="${toDateInput(p.due_at)}"></label>
      <label class="f"><span class="f-l">Budget (<span id="pf-cur">${esc(projCur(p))}</span>)</span><input type="number" name="budget" min="0" step="0.01" value="${p.budget ?? ''}" placeholder="optional"></label>
      <label class="f" title="This project's budget and costs in another currency than the app's — blank: the app's (${esc(state.settings.currency)}, set in Settings)">Currency<input type="text" name="currency" maxlength="5" list="pf-curs" value="${esc(p.currency || '')}" placeholder="${esc(state.settings.currency)} (the app's)" style="max-width:160px">${curList('pf-curs')}</label>
      ${isNew ? `
        <label class="f full">Baseline tasks — one per line (you can add more at any time)
          <textarea name="baseline_tasks" rows="5" placeholder="Gather requirements&#10;Draft proposal&#10;Review with manager"></textarea></label>
        <label class="f full"><span>Project team — one per line as <i>Name, role</i>, or 📇 to pick from your contacts (optional; leader and sponsor are above)</span>
          <textarea name="team" rows="3" data-contact-lines placeholder="Sam Patel, Quality engineer&#10;Alex Jones, Maintenance"></textarea></label>
        <label class="f full">First note (optional)<textarea name="initial_note" rows="2"></textarea></label>` : `
        <label class="f">Status<select name="status">${options(PSTATUS, p.status)}</select></label>
        <div class="f full small muted">Charter fields (problem, goals, sponsor, team, KPIs…) are edited on the project's <a href="#/project/${p.id}/charter" data-action="close-modal-go">📋 Charter</a> tab.</div>`}
      <div class="full row">
        ${isNew ? '' : '<button type="button" class="danger" data-action="delete-project">Delete project…</button>'}
        <div class="spacer"></div>
        <button type="button" data-action="close-modal">Cancel</button>
        <button class="primary" type="submit">${isNew ? 'Create project' : 'Save'}</button>
      </div>
    </form>`, { wide: isNew });
  if (isNew) enhanceContactFields($('#project-form'), null);
  $('#project-form [name=currency]').addEventListener('input', (e) => { $('#pf-cur').textContent = e.target.value.trim() || state.settings.currency; });
  $('#project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    f.due_at = f.due_at || null;
    f.priority = Number(f.priority);
    if (isNew) {
      f.baseline_tasks = f.baseline_tasks.split('\n');
      let created;
      try { created = await api.post('/projects', f); } catch (err) { toast(err.message, 'error'); return; }
      closeModal();
      toast('Project created — baseline set');
      location.hash = `#/project/${created.id}`;
      await loadProjects();
    } else {
      await api.patch(`/projects/${p.id}`, f);
      closeModal();
      toast('Project saved');
      await refresh();
    }
  });
}

// The task window: everything about a task at a glance, laid out like Home. A strip of coloured tags
// (status, priority, dates, repeat, project, phase: click one to change it) under the title, then three
// columns that scroll on their own, never the window: what it is (description, subtasks), the notes,
// and who and what else (people, depends on, reminders, meetings, attachments). On a phone they stack.
async function taskModal(id) {
  const t = await api.get(`/tasks/${id}`);
  const [siblings, waitingNames, ownerGroups, phases] = await Promise.all([
    t.project_id ? api.get(`/tasks?project_id=${t.project_id}`) : Promise.resolve([]), api.get('/tasks/waiting-names'),
    ownerOptions(t.project_id),
    t.project_id ? api.get(`/projects/${t.project_id}/phases`) : Promise.resolve([])]);
  const projectChoices = state.projects.filter((x) => x.status !== 'archived' && x.status !== 'completed' || x.id === t.project_id);
  // Tasks this one could depend on: same project, not itself, its subtasks, or ones already linked.
  const below = new Set([t.id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of siblings) if (s.parent_id && below.has(s.parent_id) && !below.has(s.id)) { below.add(s.id); grew = true; }
  }
  const linked = new Set(t.depends_on.map((d) => d.id));
  const candidates = siblings.filter((s) => !below.has(s.id) && !linked.has(s.id))
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const p = state.projects.find((x) => x.id === t.project_id);
  const baselineText = t.is_baseline ? '<span class="badge baseline">Baseline task</span>'
    : (p && p.baseline_set_at ? '<span class="badge added">Added after baseline</span>' : '');
  const subDone = t.subtasks.filter((s) => s.status === 'done').length;
  const subOpen = t.subtasks.length - subDone;
  const phase = phases.find((ph) => ph.id === t.phase_id);
  const pendingReminders = t.reminders.filter((r) => r.status === 'pending');
  // a date as a tag: click it for the calendar, ✕ clears it
  const dateTag = (name, icon, label, value, tone = '', note = '') => `<span class="tm-tag tm-datetag ${value ? '' : 'empty'} ${tone}">
      <button type="button" data-tm-date="${name}" title="${label}${value ? `: ${esc(fmtDate(value))}` : ' — click to set'}">${icon} ${label} <b>${value ? esc(fmtShortDate(value)) : 'none'}</b>${note ? ` <span class="tm-note">${esc(note)}</span>` : ''}</button>
      ${value ? `<button type="button" class="tm-x" data-tm-clear="${name}" title="Clear the ${label.toLowerCase()}">✕</button>` : ''}
      <input type="date" name="${name}" value="${name === 'due_at' ? toDateInput(value) : esc(value || '')}" tabindex="-1" aria-hidden="true"></span>`;
  const n = t.due_at && t.status !== 'done' ? dayDiff(t.due_at) : null;
  const dueTone = n === null ? '' : n < 0 ? 'bad' : n <= 1 ? 'soon' : '';
  const panel = (cls, icon, title, count, body, extra = '') => `<section class="tm-panel ${cls}">
      <div class="tm-ph"><h3>${title}${count !== '' && count != null ? ` <span class="tm-count">${count}</span>` : ''}</h3>${extra}</div>${body}</section>`;
  // the same task drawn again (a file added, a field saved): each part stays scrolled where it was, so what was just
  // added is still in sight (it used to jump back to the top)
  const SCROLLERS = ['.tm-side', '.tm-col', '.tm-sublist', '.tm-notelist', '.tm-desc'];
  const again = modal().open && $('#task-form')?.dataset.id === String(t.id);
  const kept = again ? { win: modal().scrollTop, parts: SCROLLERS.map((s) => $$(`#modal ${s}`).map((el) => el.scrollTop)) } : null;

  openModal(`
    <div class="tm" id="task-form" data-id="${t.id}" tabindex="-1">
    <div class="modal-head tm-head">
      <div class="tm-crumb small">${t.project_id ? `<a href="#/project/${t.project_id}" data-action="modal-open-project" data-id="${t.project_id}" title="Open the project">🗂 ${esc(t.project_name)}</a>` : '<span class="muted">Tasks (no project)</span>'}
        ${t.parent_id ? (t.parent_title ? `<span class="tm-sep">›</span><a href="javascript:void 0" class="tm-parent-link" data-action="open-task" data-id="${t.parent_id}" title="Open the task this is part of">↳ ${esc(t.parent_title)}</a>` : '<span class="tm-sep">›</span><span class="muted" title="Its task isn\'t shared with you: you see this subtask because it\'s yours">↳ 🔒 part of a task not shared with you</span>') : ''}
        ${t.meeting ? `<span class="tm-sep">·</span><a href="#" data-action="open-meeting" data-id="${t.meeting.id}" data-return-task="${t.id}" title="Agreed at this meeting">🗓 from ${esc(t.meeting.title)}, ${esc(fmtDate(t.meeting.held_at))}</a>` : ''}
        ${t.notebook ? `<span class="tm-sep">·</span><a href="#/notebook/${t.notebook.id}" data-nb-open="${t.notebook.id}" title="Made from this note in your Notebook">Note: ${esc(t.notebook.title)}</a>` : ''}
        ${(t.notebook_links || []).filter((x) => x.id !== t.notebook?.id).map((x) => `<span class="tm-sep">·</span><a href="#/notebook/${x.id}" data-nb-open="${x.id}" title="Linked from this note in your Notebook">Note: ${esc(x.title)}</a>`).join('')}
        ${baselineText}</div>
      <div class="row"><span class="saved-flag" id="saved-flag">✓ Saved</span><button class="icon" data-nb-task="${t.id}" data-title="${esc(t.title)}" data-linked="${esc(JSON.stringify([...(t.notebook_links || []).map((x) => x.id), ...(t.notebook ? [t.notebook.id] : [])]))}" title="📓 Link this task to a note in your Notebook, or start a note about it">📓</button><button class="icon" data-action="history" data-kind="tasks" data-id="${t.id}" data-title="${esc(t.title)}" title="History: every change, with who made it">🕘</button><button class="icon" data-action="close-modal">✕</button></div>
    </div>
    <input type="text" class="tm-title" name="title" value="${esc(t.title)}" aria-label="Title" placeholder="What needs doing?">
    <div class="tm-tags">
      ${statusBtn(t, subOpen)}${prioBtn(t)}
      ${dateTag('start_date', '▶', 'Start', t.start_date)}
      ${dateTag('due_at', '📅', 'Due', t.due_at, dueTone, dueTone ? dueLabel(t.due_at) : '')}
      ${t.progress === null || t.progress === undefined
        ? '<button type="button" class="tm-tag empty" data-tm-pct-on title="Track how far it has got with a % done bar, filled in by hand">％ Track % done</button>'
        : `<span class="tm-tag on tm-pct" title="How far it has got — drag to set (it shows in the lists too)"><input type="range" min="0" max="100" step="5" value="${t.progress}" data-tm-pct aria-label="% done"><b data-tm-pct-n>${t.progress}%</b><button type="button" class="icon" data-tm-pct-off title="Stop tracking % done (takes the bar away)">✕</button></span>`}
      <span class="resched-slot tm-resched" ${t.due_at ? `data-resched="task:${t.id}"` : ''}></span>
      <button type="button" class="tm-tag ${t.recurrence ? 'on' : 'empty'}" data-tm-menu="recurrence" title="${t.recurrence ? `Repeats ${esc(REPEAT[t.recurrence].toLowerCase())}: ticking it off creates the next one${t.next_task_id ? ' (already created)' : ''}` : 'Make it repeat'}">🔁 ${t.recurrence ? esc(REPEAT[t.recurrence]) : 'Doesn\'t repeat'}</button>
      ${t.parent_id ? '' : `<button type="button" class="tm-tag tm-proj" data-tm-menu="project_id" title="Move this task (and its subtasks) to another project">🗂 ${t.project_id ? esc(t.project_name) : 'No project'}</button>`}
      ${phases.length && !t.parent_id ? `<button type="button" class="tm-tag ${phase ? 'on' : 'empty'}" data-tm-menu="phase_id" title="Which phase of the project this task (and its subtasks) belongs to">🧭 ${phase ? esc(phase.name) : 'No phase'}</button>` : ''}
      ${t.parent_id && t.phase_name ? `<span class="tm-tag on static" title="From its parent task">${esc(t.phase_name)}</span>` : ''}
    </div>

    <div class="tm-grid">
      <div class="tm-col">
        ${panel('tm-desc-panel', '📝', 'Description', '', `
          <div class="tm-desc ${t.description ? '' : 'empty'}" data-tm-desc tabindex="0" title="Click to edit">${t.description ? linkify(t.description) : 'Add a description: what needs doing, why, links and file paths…'}</div>
          <textarea name="description" class="tm-desc-edit" hidden placeholder="What needs doing, why, links and file paths…">${esc(t.description)}</textarea>`,
          `<button class="icon" data-tm-desc title="Edit the description">✎</button>`)}
        ${panel('tm-subs', '☑', 'Subtasks', t.subtasks.length ? `${subDone}/${t.subtasks.length}` : '', `
          ${t.subtasks.length ? `<div class="tm-progress" title="${subDone} of ${t.subtasks.length} done"><span style="width:${Math.round((subDone / t.subtasks.length) * 100)}%"></span></div>` : ''}
          <ul class="tasks tm-sublist" data-reload-task="${t.id}">${t.subtasks.map((s) => `<li class="task ${s.status === 'done' ? 'done' : ''}" data-id="${s.id}"><div class="task-line">
            ${dragHandle()}
            <input type="checkbox" data-action="toggle-task" data-id="${s.id}" data-subs="${s.subtask_count - s.subtask_done}" ${s.status === 'done' ? 'checked' : ''}>
            <div class="tm-sub-main"><span class="task-title" data-action="open-task" data-id="${s.id}" data-rename title="Click to open · double-click to rename">${esc(s.title)}</span>
              ${(() => { const meta = `${['in_progress', 'blocked', 'on_hold'].includes(s.status) ? statusBtn(s, s.subtask_count - s.subtask_done) : ''}${s.priority >= 3 ? prioPill(s.priority) : ''}${s.status !== 'done' ? dueChip(s) : ''}${ownerChip(s)}`; return meta.trim() ? `<div class="tm-sub-meta">${meta}</div>` : ''; })()}</div>
            <span class="row-actions"><button class="icon" data-action="rename-task" title="Rename (or double-click the title)">✎</button></span></div></li>`).join('')}</ul>
          <input type="text" id="modal-add-sub" placeholder="+ Add a subtask… (Enter; !high @fri work too)" autocomplete="off">`)}
      </div>

      <div class="tm-col">
        ${panel('tm-notes', '💬', 'Notes', t.notes.length || '', `
          <div class="tm-compose"><textarea id="modal-note" rows="2" placeholder="Add a note… (Enter to save, Shift+Enter for a new line; [ ] lines become subtasks)"></textarea>
            <button class="primary small" data-action="save-task-note" data-id="${t.id}">Add</button></div>
          <ul class="timeline tm-notelist">${t.notes.map((x) => timelineItem({ type: 'note', ...x })).join('') || '<li class="empty">No notes yet: progress, decisions, who said what.</li>'}</ul>`)}
      </div>

      <div class="tm-col tm-side">
        ${panel('tm-people', '👥', 'People', '', `
          <div class="tm-field"><span class="tm-label">Owners</span><div id="owner-pick"></div></div>
          <div class="tm-field"><span class="tm-label">Waiting on${t.waiting_on && t.waiting_since ? ` <span class="tm-wait">⏳ since ${esc(fmtShortDate(t.waiting_since))} · ${daysSince(t.waiting_since)}d</span>` : ''}</span><div id="waiting-pick"></div></div>`)}
        ${ACCT.enabled ? panel('tm-access', '🔒', 'Who sees it', '', `<div data-access="task:${t.id}"><span class="small muted">…</span></div>`) : ''}
        ${t.project_id ? panel('tm-deps', '🔗', 'Depends on', t.depends_on.length || '', `
          <ul class="mini">${t.depends_on.map((d) => `<li>
            <span class="t" data-action="open-task" data-id="${d.id}">${d.status === 'done' ? '✅' : '⏳'} ${esc(d.title)}</span> ${dueChip(d)}
            <button class="icon" data-action="remove-dep" data-id="${d.link_id}" title="Remove dependency">✕</button></li>`).join('')}</ul>
          ${candidates.length ? `<select id="dep-add" class="tm-quiet-select"><option value="">+ A task this waits for…</option>
            ${candidates.map((c) => `<option value="${c.id}">${c.parent_id ? '↳ ' : ''}${esc(c.title)}</option>`).join('')}</select>` : ''}
          ${t.blocking.length ? `<div class="small muted">Waiting for this: ${t.blocking.map((b) => `<a href="#" data-action="open-task" data-id="${b.id}">${esc(b.title)}</a>`).join(', ')}</div>` : ''}`) : ''}
        ${panel('tm-rem', '🔔', 'Reminders', pendingReminders.length || '', `
          <ul class="mini">${pendingReminders.map((r) => `<li>
            <span class="t">${esc(fmtDateTime(r.remind_at))} <span class="muted small">(${fmtRelative(r.remind_at)})</span> ${r.message ? `— ${esc(r.message)}` : ''}</span>
            <button class="icon" data-action="delete-reminder" data-id="${r.id}" title="Delete">✕</button></li>`).join('')}</ul>`,
          `<button class="small" data-action="remind-task" data-id="${t.id}">＋ Remind me</button>`)}
        ${panel('tm-meet', '🗓', 'Meetings', t.meetings.length || '', `
          <ul class="mini">${t.meetings.map((m) => `<li><span class="t" data-action="open-meeting" data-id="${m.id}" data-return-task="${t.id}">${esc(m.title)}
            <span class="small muted">${esc(meetingWhen(m))}</span></span> <span class="small muted">${actionsLabel(m)}</span></li>`).join('')}</ul>`,
          `<button class="small" data-action="new-meeting" data-task="${t.id}">＋ New</button>`)}
        <div class="tm-panel tm-att">${attachmentsHtml(t.attachments, { kind: 'tasks', id: t.id })}</div>
      </div>
    </div>

    <div class="tm-foot">
      <span class="small muted">Created ${esc(fmtDateTime(t.created_at, { weekday: false }))} · updated ${esc(fmtDateTime(t.updated_at, { weekday: false }))}${t.completed_at ? ` · done ${esc(fmtDateTime(t.completed_at, { weekday: false }))}` : ''}
        · <a href="#" data-action="history" data-kind="tasks" data-id="${t.id}" data-title="${esc(t.title)}">🕘 History (${t.history.length})</a></span>
      <div class="spacer"></div>
      <button class="danger small" data-action="delete-task" data-id="${t.id}">Delete</button>
      ${t.project_id ? '' : `<button class="small" data-action="promote-task" data-id="${t.id}" title="Growing into something bigger? Make it a project">🚀 Promote to a project</button>`}
      ${canPoke(t) ? '<button class="small" id="poke-btn" title="Send the people this task is given to a ✉ nudge about it">👉 Poke</button>' : ''}
      <button class="primary" data-action="close-modal">Done</button>
    </div>
    </div>`, { wide: true, cls: 'task-modal' });
  if (kept) { modal().scrollTop = kept.win; SCROLLERS.forEach((s, i) => $$(`#modal ${s}`).forEach((el, j) => { if (kept.parts[i][j]) el.scrollTop = kept.parts[i][j]; })); }
  if (ACCT.enabled) accessPanel($('#modal [data-access]'), 'task', t.id);
  if (!modal().contains(document.activeElement) || document.activeElement === modal() || document.activeElement.closest('.tm-crumb')) $('#modal .tm').focus({ preventScroll: true });
  $('#poke-btn')?.addEventListener('click', () => pokeDialog(t, $('#modal .tm-tags')));

  const flagSaved = () => {
    const flag = $('#saved-flag');
    flag?.classList.add('show');
    setTimeout(() => flag?.classList.remove('show'), 1200);
  };
  // one field saved; some change other parts of the window, which is then drawn again
  let closing = false; // Ctrl+Enter is saving and closing: leaving a box doesn't save it again
  const save = async (name, value) => {
    if (closing) return;
    try {
      const saved = await api.patch(`/tasks/${t.id}`, { [name]: value });
      state.modalDirty = true;
      if (saved.next_occurrence) toast(`🔁 Next one created, due ${fmtDate(saved.next_occurrence.due_at)}`);
      if (name === 'project_id') toast(value ? 'Moved to the project (counts as new scope there)' : 'Moved to Tasks');
      if (['waiting_on', 'recurrence', 'status', 'description', 'project_id', 'phase_id', 'due_at', 'start_date', 'priority'].includes(name) && modal().open) return taskModal(t.id);
      flagSaved();
    } catch (err) {
      toast(err.message, 'error');
      if (modal().open) taskModal(t.id);
    }
  };
  // Waiting on: the contacts (people and departments), plus names waited on before that aren't in them.
  const known = new Set(ownerGroups.flatMap((g) => g.names.map((x) => x.toLowerCase())));
  const earlier = waitingNames.filter((x) => !known.has(String(x).toLowerCase()));
  ownerPicker($('#waiting-pick'), { value: t.waiting_on, groups: [...ownerGroups, ...(earlier.length ? [{ label: 'Waited on before', names: earlier }] : [])],
    placeholder: 'Person or team', bookTitle: 'Waiting on whom?',
    onChange: (waiting_on) => save('waiting_on', waiting_on || null) });
  ownerPicker($('#owner-pick'), { value: t.owner, groups: ownerGroups, placeholder: "Who's responsible?",
    onChange: async (owner) => {
      try { await api.patch(`/tasks/${t.id}`, { owner }); state.modalDirty = true; flagSaved(); } catch (err) { toast(err.message, 'error'); }
    } });
  // the title: saved when it's left (Enter leaves it)
  const title = $('#modal .tm-title');
  title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); title.blur(); } });
  title.addEventListener('change', () => { if (!title.value.trim()) { title.value = t.title; return; } save('title', title.value.trim()); });
  // the description: read as text with its links, edited in place
  const desc = $('#modal .tm-desc'); const descEdit = $('#modal .tm-desc-edit');
  const grow = () => { descEdit.style.height = 'auto'; descEdit.style.height = `${Math.min(descEdit.scrollHeight + 2, 320)}px`; };
  const editDesc = () => { desc.hidden = true; descEdit.hidden = false; grow(); descEdit.focus(); descEdit.setSelectionRange(descEdit.value.length, descEdit.value.length); };
  $$('#modal [data-tm-desc]').forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('a')) return; editDesc(); }));
  desc.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); editDesc(); } });
  descEdit.addEventListener('input', grow);
  descEdit.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); descEdit.value = t.description || ''; descEdit.blur(); } });
  descEdit.addEventListener('blur', () => {
    if ((descEdit.value || '') !== (t.description || '')) save('description', descEdit.value);
    else { descEdit.hidden = true; desc.hidden = false; }
  });
  // dates: the tag opens the calendar; ✕ clears it
  $$('#modal [data-tm-date]').forEach((b) => b.addEventListener('click', () => {
    const input = b.parentElement.querySelector('input[type=date]');
    try { input.showPicker(); } catch { input.focus(); input.click(); }
  }));
  $$('#modal .tm-datetag input[type=date]').forEach((input) => input.addEventListener('change', () => save(input.name, input.value || null)));
  $$('#modal [data-tm-clear]').forEach((b) => b.addEventListener('click', () => save(b.dataset.tmClear, null)));
  // repeat, project and phase: a short menu under the tag
  $$('#modal [data-tm-menu]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.tmMenu;
    const items = k === 'recurrence' ? Object.entries(REPEAT).map(([v, l]) => ({ v, label: `${l}`, on: (t.recurrence || '') === v }))
      : k === 'project_id' ? [{ v: '', label: 'No project (Tasks)', on: !t.project_id }, ...projectChoices.map((x) => ({ v: String(x.id), label: `${x.name}`, on: x.id === t.project_id }))]
        : [{ v: '', label: '— No phase —', on: !t.phase_id }, ...phases.map((ph, i) => ({ v: String(ph.id), label: `${i + 1}. ${ph.name}${ph.status === 'done' ? ' ✓' : ''}`, on: ph.id === t.phase_id }))];
    pickMenu(b, items.map((x) => `<button type="button" class="tm-menu-item ${x.on ? 'on' : ''}" data-pick="${esc(x.v)}">${esc(x.label)}</button>`).join(''), 'tm', (v) => {
      if (k === 'recurrence') return save(k, v || null);
      return save(k, v ? Number(v) : null);
    });
  }));
  $('#dep-add')?.addEventListener('change', async (e) => {
    if (!e.target.value) return;
    try {
      await api.post(`/tasks/${t.id}/dependencies`, { depends_on_id: Number(e.target.value) });
      state.modalDirty = true;
    } catch (err) { toast(err.message, 'error'); }
    await taskModal(t.id);
  });
  $('#modal-add-sub').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || (e.ctrlKey || e.metaKey)) return;
    const q = parseQuick(e.target.value);
    if (!q.title) return;
    await api.post('/tasks', { parent_id: t.id, ...q });
    state.modalDirty = true;
    await taskModal(t.id);
    $('#modal-add-sub').focus();
  });
  wireAttachments($('#modal-body'), t.attachments, () => taskModal(t.id));
  $('#modal-note').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); saveTaskNote(t.id); }
  });
  // Ctrl+Enter (⌘+Enter on a Mac), anywhere in the window: what's typed and not saved yet (the title, the
  // description, a note, a subtask) is saved, and the window closes
  modal().onkeydown = async (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.isComposing || e.defaultPrevented) return; // (a note being edited saves itself)
    e.preventDefault(); e.stopPropagation();
    if (closing) return; closing = true;
    const body = {}; const tv = title.value.trim();
    if (tv && tv !== t.title) body.title = tv;
    if (!descEdit.hidden && (descEdit.value || '') !== (t.description || '')) body.description = descEdit.value;
    const note = ($('#modal-note')?.value || '').trim(); const sub = parseQuick($('#modal-add-sub')?.value || '');
    try {
      if (Object.keys(body).length) await api.patch(`/tasks/${t.id}`, body);
      if (note) await api.post('/notes', { task_id: t.id, body: note });
      if (sub.title) await api.post('/tasks', { parent_id: t.id, ...sub });
      if (Object.keys(body).length || note || sub.title) { state.modalDirty = true; toast('Saved'); }
      closeModal();
    } catch (err) { closing = false; toast(err.message, 'error'); }
  };
}

async function saveTaskNote(taskId) {
  const body = $('#modal-note').value.trim();
  if (!body) return;
  const note = await api.post('/notes', { task_id: taskId, body });
  if (note.created_tasks?.length) toast(noteToast(note).replace('tasks', 'subtasks').replace('task created', 'subtask created'));
  state.modalDirty = true;
  await taskModal(taskId);
  $('#modal-note').focus();
}

// Reminder dialog: quick buttons or a custom time.
function reminderDialog({ taskId, projectId, label, returnToTask }) {
  const quick = [
    ['In 15 min', () => new Date(Date.now() + 15 * 60000)],
    ['In 1 hour', () => new Date(Date.now() + 60 * 60000)],
    ['In 3 hours', () => new Date(Date.now() + 180 * 60000)],
    ['Today 16:00', () => at(0, 16)],
    ['Next workday 9:00', nextWorkdayAt9],
    ['In 1 week', () => at(7, 9)],
  ];
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Remind me</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="muted">${esc(label)}</p>
    <label class="f">Message (optional)<input type="text" id="rem-msg" placeholder="${esc(label)}"></label>
    <div class="quick-times" style="margin:12px 0">${quick.map(([l], i) => `<button data-quick="${i}">${l}</button>`).join('')}</div>
    <div class="row"><label class="f" style="flex:1">Custom time<input type="datetime-local" id="rem-at" value="${toLocalInput(new Date(Date.now() + 3600000))}"></label>
      <button class="primary" id="rem-save" style="align-self:flex-end">Set reminder</button></div>`);
  const save = async (when) => {
    if (!when || Number.isNaN(when.getTime())) return toast('Pick a valid time', 'error');
    await api.post('/reminders', { task_id: taskId || null, project_id: projectId || null, remind_at: when.toISOString(), message: $('#rem-msg').value.trim() || null });
    toast(`Reminder set for ${fmtDateTime(when)}`);
    state.modalDirty = true;
    if (returnToTask) await taskModal(taskId); else closeModal();
  };
  $$('[data-quick]').forEach((b) => b.addEventListener('click', () => save(quick[b.dataset.quick][1]())));
  $('#rem-save').addEventListener('click', () => save(new Date($('#rem-at').value)));
  ensureNotificationPermission();
}

// Quick note (📝 in the top bar, or N): a time-stamped title and a box to write in, nothing else. It lands
// on Home under Quick notes, to be assigned to a task or project later.
const quickNoteTitle = (d = new Date()) => { const p = (n) => String(n).padStart(2, '0'); return `Quick Note ${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
// a new task from a note: its own title, else the note's first line
const noteTaskTitle = (n) => (n.title && !/^Quick Note \d/.test(n.title) ? n.title : String(n.body || '').split(/\r?\n/).find((l) => l.trim()) || '').replace(/^\s*[-*•]?\s*\[\s?\]\s*/, '').trim().slice(0, 120);
function quickNoteDialog(note = null) {
  const title = note?.title || quickNoteTitle();
  openModal(`
    <div class="modal-head"><h2 style="margin:0"><span id="qn-head">${esc(title)}</span></h2><button class="icon" data-action="close-modal">✕</button></div>
    ${note ? `<input id="qn-title" value="${esc(title)}" maxlength="200" style="width:100%;margin-bottom:8px" title="The note's title">` : ''}
    <textarea id="qn-body" rows="8" style="width:100%" placeholder="Write it down… (Ctrl+Enter to save)">${esc(note?.body || '')}</textarea>
    <div class="row" style="margin-top:10px"><span class="small muted">${note ? '' : 'Lands on Home under Quick notes, to assign to a task or project later.'}</span><div class="spacer"></div>
      <button data-action="close-modal">Cancel</button><button class="primary" id="qn-save">Save</button></div>`);
  const save = async () => {
    const body = $('#qn-body').value.trim();
    if (!body) { $('#qn-body').focus(); return; }
    try {
      if (note) await api.patch(`/notes/${note.id}`, { body, title: $('#qn-title').value.trim() || title });
      else await api.post('/notes', { inbox: true, title, body });
    } catch (err) { toast(err.message, 'error'); return; }
    toast(note ? 'Note saved' : '📝 Saved to Quick notes on Home');
    closeModal();
    if (state.view === 'dashboard') await refresh();
  };
  $('#qn-title')?.addEventListener('input', (e) => { $('#qn-head').textContent = e.target.value || title; });
  $('#qn-save').addEventListener('click', save);
  $('#qn-body').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save(); });
  $('#qn-body').focus();
}

// A quick note assigned from Home: onto an existing task, as a new task (standalone or in a project), or
// onto a project. [ ] lines in it become tasks then.
async function assignNoteDialog(note) {
  const active = state.projects.filter((p) => p.status !== 'archived');
  const [open, TL] = await Promise.all([api.get('/tasks?open=1'), api.get('/task-lists').catch(() => ({ lists: [] }))]);
  const myLists = TL.lists || []; const lastList = store.get('lastNoteList', '');
  const byId = new Map(open.map((t) => [t.id, t]));
  const onProject = state.view === 'project' ? Number(state.projectId) : null;
  let mode = store.get('lastNoteMode', open.length ? 'task' : 'new');
  if (mode === 'task' && !open.length) mode = 'new';
  if (mode === 'project' && !active.length) mode = 'new';
  const lastTask = store.get('lastNoteTask');
  const taskLabel = (t) => `${t.parent_id && byId.get(t.parent_id) ? `↳ ${byId.get(t.parent_id).title} › ` : ''}${t.title}${t.due_at ? ` · due ${fmtDate(t.due_at)}` : ''}`;
  const taskOptions = (filter = '') => {
    const f = filter.trim().toLowerCase();
    const match = (t) => !f || taskLabel(t).toLowerCase().includes(f) || (t.project_name || '').toLowerCase().includes(f);
    const group = (label, list) => (list.length ? `<optgroup label="${esc(label)}">${list.map((t) =>
      `<option value="${t.id}" ${t.id === lastTask ? 'selected' : ''}>${esc(taskLabel(t))}</option>`).join('')}</optgroup>` : '');
    return group('Standalone tasks', open.filter((t) => !t.project_id && match(t)))
      + active.map((p) => group(p.name, open.filter((t) => t.project_id === p.id && match(t)))).join('');
  };
  const projectOptions = (selected) => active.map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  openModal(`
    <div class="modal-head"><h2 style="margin:0">Assign “${esc(note.title || 'Quick note')}”</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="pre small qn-preview">${linkify(note.body)}</div>
    <div class="row" style="margin-top:10px"><span class="small muted">Add to</span><div class="seg" id="qn-mode">
      <button type="button" data-mode="task" ${open.length ? '' : 'disabled'}>Existing task</button>
      <button type="button" data-mode="new">New task</button>
      <button type="button" data-mode="project" ${active.length ? '' : 'disabled'}>Project</button></div></div>
    <div data-pane="task" style="margin-top:10px">
      <input id="qn-filter" placeholder="Filter tasks…" autocomplete="off" style="width:100%">
      <select id="qn-task" size="7" style="width:100%;margin-top:6px">${taskOptions()}</select></div>
    <div data-pane="new" style="margin-top:10px">
      <label class="f">New task title<input id="qn-title" value="${esc(noteTaskTitle(note))}" placeholder="e.g. Call supplier !high @fri"></label>
      <label class="f" style="margin-top:8px">Project<select id="qn-new-project"><option value="">— None (standalone task) —</option>${projectOptions(onProject)}</select></label>
      ${myLists.length ? `<label class="f" style="margin-top:8px">My list<select id="qn-new-list"><option value="">— Not in a list —</option>${myLists.map((l) => `<option value="${l.id}" ${String(l.id) === String(lastList) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label>` : ''}</div>
    <div data-pane="project" style="margin-top:10px">
      <label class="f">Project<select id="qn-project">${projectOptions(onProject || store.get('lastNoteProject'))}</select></label></div>
    <div class="small muted" id="qn-hint" style="margin-top:8px"></div>
    <div class="row" style="margin-top:12px"><div class="spacer"></div><button data-action="close-modal">Cancel</button>
      <button class="primary" id="qn-save">Assign</button></div>`);
  const setMode = (m) => {
    mode = m;
    $$('#qn-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    $$('[data-pane]').forEach((el) => { el.hidden = el.dataset.pane !== m; });
    const hint = { task: '[ ] lines become subtasks', new: '[ ] lines become subtasks of the new task', project: '[ ] lines become tasks' }[m];
    $('#qn-hint').textContent = /^\s*(?:[-*•]\s*)?\[\s?\]\s+/m.test(note.body) ? `In the note: ${hint}.` : '';
  };
  setMode(mode);
  if (!$('#qn-task').value && $('#qn-task').options.length) $('#qn-task').selectedIndex = 0;
  $('#qn-mode').addEventListener('click', (e) => { const b = e.target.closest('button[data-mode]'); if (b && !b.disabled) setMode(b.dataset.mode); });
  $('#qn-filter').addEventListener('input', (e) => {
    const keep = $('#qn-task').value;
    $('#qn-task').innerHTML = taskOptions(e.target.value);
    $('#qn-task').value = keep;
    if (!$('#qn-task').value && $('#qn-task').options.length) $('#qn-task').selectedIndex = 0;
  });
  const save = async () => {
    let payload;
    if (mode === 'task') {
      const taskId = Number($('#qn-task').value);
      if (!taskId) { toast('Pick a task'); return; }
      payload = { task_id: taskId };
      store.set('lastNoteTask', taskId);
    } else if (mode === 'new') {
      const title = $('#qn-title').value.trim();
      if (!title) { $('#qn-title').focus(); return; }
      payload = { new_task: { title, project_id: Number($('#qn-new-project').value) || null } };
    } else {
      payload = { project_id: Number($('#qn-project').value) };
      store.set('lastNoteProject', payload.project_id);
    }
    let saved; try { saved = await api.post(`/notes/${note.id}/assign`, payload); } catch (err) { toast(err.message, 'error'); return; }
    // the new task into one of My lists, if one was picked
    const listId = mode === 'new' ? Number($('#qn-new-list')?.value) || null : null;
    if (mode === 'new' && $('#qn-new-list')) store.set('lastNoteList', listId ? String(listId) : '');
    if (listId && saved.task?.id) { try { await api.put(`/task-lists/task/${saved.task.id}`, { list: listId }); } catch (err) { toast(err.message, 'error'); } }
    store.set('lastNoteMode', mode);
    toast(saved.task ? `Task “${saved.task.title}” created with the note${listId ? ` in ${myLists.find((l) => l.id === listId)?.name || 'your list'}` : ''}` : noteToast(saved).replace('Note added', 'Note assigned'));
    closeModal();
    await refresh();
  };
  $('#qn-save').addEventListener('click', save);
  (mode === 'task' ? $('#qn-filter') : mode === 'new' ? $('#qn-title') : $('#qn-project')).focus();
}

// ======================================================================
// Actions (event delegation)
// ======================================================================

async function setTaskStatus(id, status, openSubtasks = 0) {
  let cascade = false;
  if (status === 'done' && openSubtasks > 0) {
    cascade = confirm(`This task has ${openSubtasks} open subtask(s). Mark them done too?\n\nOK: done with it. Cancel: they stay open here${' '}(if the task repeats, its next one gets fresh copies of them either way).`);
  }
  // ⏸ on hold: why (kept in the task's notes); cancelled, nothing changes
  let hold_reason;
  if (status === 'on_hold') { hold_reason = await askHoldReason(); if (!hold_reason) { if (!modal().open) await refresh(); return; } }
  const saved = await api.patch(`/tasks/${id}`, { status, cascade, ...(hold_reason ? { hold_reason } : {}) });
  if (saved.next_occurrence) toast(`🔁 Repeating task — next one due ${fmtDate(saved.next_occurrence.due_at)}`);
  if (modal().open) { state.modalDirty = true; await taskModal($('#task-form')?.dataset.id || id); } else await refresh();
}

// ⏸ Why is it on hold? A small window over whatever is open → the reason, or null if cancelled.
function askHoldReason() {
  return new Promise((resolve) => {
    const d = document.createElement('dialog'); d.className = 'cdialog hold-dialog';
    d.innerHTML = `<form method="dialog" class="hold-form"><h3 style="margin-top:0">Put on hold</h3>
      <label class="f"><span class="f-l">Why is it on hold? <span class="small muted">— kept in the task's notes</span></span><textarea rows="3" required maxlength="1000" placeholder="e.g. Waiting for the budget decision in March"></textarea></label>
      <div class="row" style="margin-top:10px"><div class="spacer"></div><button type="button" value="cancel">Cancel</button><button class="primary" type="submit">Put on hold</button></div></form>`;
    document.body.append(d);
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    d.querySelector('form').onsubmit = (e) => { e.preventDefault(); const v = d.querySelector('textarea').value.trim(); if (v) done(v); };
    d.querySelector('button[value=cancel]').onclick = () => done(null);
    d.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    d.showModal(); d.querySelector('textarea').focus();
  });
}

// The ⋯ menu in the top bar (Activity log, Backups, Settings, dark mode, stop server).
function toggleMenu(open = $('#top-menu').hidden) {
  $('#top-menu').hidden = !open;
  $('#menu-btn').setAttribute('aria-expanded', String(open));
}
$('#top-menu').addEventListener('click', (e) => { if (e.target.closest('a, button[data-action="ticket"], button[data-action="change-password"]')) toggleMenu(false); });
// 📱 a phone: search opens across the top bar from 🔍, and closes again when left empty
$('#search-btn')?.addEventListener('click', () => { document.body.classList.add('search-open'); $('#search').focus(); });
$('#search')?.addEventListener('blur', () => { setTimeout(() => { if (!$('#search').value.trim()) document.body.classList.remove('search-open'); }, 150); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#top-menu').hidden) { toggleMenu(false); $('#menu-btn').focus(); }
});

const actions = {
  'toggle-sidebar': () => {
    if (matchMedia('(max-width: 700px)').matches) { document.body.classList.toggle('sidebar-open'); return; }
    setSidebarHidden(!document.body.classList.contains('sidebar-hidden'));
  },
  'toggle-menu': () => toggleMenu(),
  'new-project': () => projectForm(),
  'edit-project': () => projectForm(state.project),
  'project-access': () => { const p = state.project; openModal(`<div class="modal-head"><h2 style="margin:0">Who sees “${esc(p.name)}”</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted">Everyone on the project sees all of it: whoever made it, its leader and sponsor, its team, and anyone invited.</p><div data-access="project:${p.id}"></div>`); accessPanel($('#modal [data-access]'), 'project', p.id); },
  'add-phase': () => phaseDialog(state.project, null),
  'library-import': () => libraryImportDialog(),
  'library-print': () => {
    document.body.classList.add('printing-doc');
    $$('.lib-doc details').forEach((d) => { d.dataset.wasOpen = d.open; d.open = true; });
    window.print();
    setTimeout(() => {
      document.body.classList.remove('printing-doc');
      $$('.lib-doc details').forEach((d) => { d.open = d.dataset.wasOpen === 'true'; });
    }, 500);
  },
  'library-copy-link': async (el) => {
    await navigator.clipboard.writeText(`[[${el.dataset.title}]]`);
    toast(`Copied [[${el.dataset.title}]] — paste it into a task or project description`);
  },
  'toggle-theme': () => {
    setTheme(effectiveTheme() === 'dark' ? 'light' : 'dark');
    if ($('#theme-choice')) $('#theme-choice').value = store.get('theme');
  },
  'new-meeting': (el) => newMeetingDialog({ projectId: Number(el.dataset.project) || null, taskId: Number(el.dataset.task) || null }),
  'outlook-event': (el) => outlookEventDialog(JSON.parse(el.dataset.ev)),
  'open-meeting': (el) => meetingEditor(el.dataset.id, { returnTask: Number(el.dataset.returnTask) || null }),
  'toggle-all-meetings': (el) => { store.set(`allMeetings:${el.dataset.id}`, !store.get(`allMeetings:${el.dataset.id}`, false)); refresh(); },
  'add-member': (el) => memberDialog(state.project, null, el.dataset.name || ''),
  'edit-member': (el, e) => { if (!e?.target.closest('button, a')) memberDialog(state.project, state.project.charter.team.find((m) => String(m.id) === el.dataset.id)); },
  'del-member': (el) => removeMember(state.project.charter.team.find((m) => String(m.id) === el.dataset.id)),
  'edit-phase': (el) => phaseDialog(state.project, state.project.charter.phases.find((ph) => String(ph.id) === el.dataset.id)),
  'close-modal': () => closeModal(),
  'modal-open-project': (el) => { closeModal(); location.hash = `#/project/${el.dataset.id}`; },
  'quick-note': () => quickNoteDialog(),
  ticket: () => ticketDialog(),
  'qn-assign': async (el) => { const n = await quickNoteById(el.dataset.id); if (n) assignNoteDialog(n); else refresh(); },
  'qn-edit': async (el) => { const n = await quickNoteById(el.dataset.id); if (n) quickNoteDialog(n); else refresh(); },
  'qn-delete': async (el) => {
    if (!confirm('Delete this quick note?')) return;
    try { await api.del(`/notes/${el.dataset.id}`); toast('Note deleted'); } catch (err) { toast(err.message, 'error'); }
    refresh();
  },
  'save-note': () => saveProjectNote(),
  'save-task-note': (el) => saveTaskNote(el.dataset.id),
  // In lists a title opens the task on a single click and is renamed on a double click,
  // so the single click waits a moment to see whether a second one follows.
  'open-task': (el) => {
    if (!('rename' in el.dataset)) return taskModal(el.dataset.id);
    clearTimeout(openTaskTimer);
    openTaskTimer = setTimeout(() => taskModal(el.dataset.id), 250);
  },
  'rename-task': (el) => startRename(el.closest('.task-line').querySelector('[data-rename]')),
  'toggle-task': (el) => setTaskStatus(el.dataset.id, el.checked ? 'done' : 'todo', Number(el.dataset.subs || 0)),
  'toggle-hide-done': (el) => { store.set('hideDone', el.checked); route(); },
  'tasks-view': (el) => { store.set('projTaskView', el.dataset.view); route(); },
  'standalone-view': (el) => { store.set('taskPageView', el.dataset.view); route(); },
  'board-subcards': (el) => { store.set('boardSubCards', el.checked); route(); },
  'toggle-hide-done-standalone': (el) => { store.set('hideDoneStandalone', el.checked); route(); },
  'promote-task': async (el) => { const t = await api.get(`/tasks/${el.dataset.id}`); promoteDialog(t); },
  'print-charter': () => printCharter(),
  'close-modal-go': (el) => { closeModal(); location.hash = el.getAttribute('href'); },
  'del-team': async (el) => { await api.del(`/team/${el.dataset.id}`); route(); },
  'del-kpi': async (el) => { await api.del(`/kpis/${el.dataset.id}`); route(); },
  'projects-view': (el) => { store.set('projectsView', el.dataset.view); route(); },
  'ideas-view': (el) => { store.set('ideaFilter', { ...store.get('ideaFilter', {}), view: el.dataset.view }); route(); },
  'log-cost': () => costDialog(state.project),
  'toggle-costs': () => { store.set('showCosts', !store.get('showCosts', false)); route(); },
  'convert-cost': async (el) => {
    const pc = projCur(state.project); const guess = fxConvert(el.dataset.amount, el.dataset.cur, pc);
    const v = prompt(`${el.dataset.cur.trim()}${Number(el.dataset.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} in ${pc.trim()} (what it came to) — counted against the budget:`, guess ?? '');
    if (v === null || v.trim() === '') return;
    await api.patch(`/costs/${el.dataset.id}`, { amount_project: v });
    await refresh();
  },
  'delete-cost': async (el) => {
    if (!confirm('Delete this cost? (The activity log keeps a record.)')) return;
    await api.del(`/costs/${el.dataset.id}`);
    await refresh();
  },
  'remove-dep': async (el) => {
    await api.del(`/task-links/${el.dataset.id}`);
    state.modalDirty = true;
    await taskModal($('#task-form').dataset.id);
  },
  'open-path': async (el) => {
    const p = el.dataset.path;
    try {
      const r = await api.post('/open-path', { path: p });
      if (r.opened) { toast('Opened in File Explorer'); return; }
    } catch (err) { toast(err.message, 'error'); }
    // on the shared server File Explorer would open on the server: the path is copied for your own PC
    if (await copyText(p)) toast('Path copied — paste it into File Explorer\'s address bar');
    else prompt('Copy this path and paste it into File Explorer\'s address bar:', p);
  },
  'dash-jump': (el) => {
    if (el.dataset.target === 'ideas') { location.hash = '#/ideas'; return; }
    $(`#${el.dataset.target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  'open-project': (el) => { location.hash = `#/project/${el.dataset.id}`; },
  'edit-note': (el) => noteEditStart(el),
  'project-field': async (el) => {
    await api.patch(`/projects/${state.project.id}`, { [el.dataset.field]: el.value });
    toast('Project updated');
    await refresh();
  },
  'set-baseline': async () => {
    const msg = state.project.baseline_set_at
      ? 'Re-baseline? All current tasks and the current due date become the new baseline.'
      : 'Set the baseline? All current tasks and the due date are frozen as the original plan.';
    if (!confirm(msg)) return;
    await api.post(`/projects/${state.project.id}/baseline`);
    toast('Baseline set');
    await refresh();
  },
  'delete-project': async () => {
    const p = state.project;
    const typed = prompt(`This permanently deletes "${p.name}" with all its tasks and notes (the activity log keeps a record).\nConsider setting the status to Archived instead.\n\nType the project name to confirm:`);
    if (typed !== p.name) return;
    await api.del(`/projects/${p.id}`);
    closeModal();
    toast('Project deleted');
    location.hash = '#/dashboard';
    await loadProjects();
  },
  'add-subtask': (el) => {
    const slot = $(`[data-slot="${el.dataset.id}"]`);
    if (slot.firstChild) { slot.firstChild.focus(); return; }
    slot.innerHTML = '<input type="text" placeholder="Subtask title… (Enter to add, Esc to cancel)">';
    const input = slot.firstChild;
    input.focus();
    input.addEventListener('keydown', async (e) => {
      if (e.key === 'Escape') { slot.innerHTML = ''; return; }
      if (e.key !== 'Enter') return;
      const q = parseQuick(input.value);
      if (!q.title) return;
      await api.post('/tasks', { parent_id: el.dataset.id, ...q });
      await refresh();
      $(`[data-action="add-subtask"][data-id="${el.dataset.id}"]`)?.click();
    });
  },
  'remind-task': (el) => {
    const inModal = modal().open;
    const title = inModal ? $('#task-form [name=title]').value : state.project?.tasks.find((t) => String(t.id) === el.dataset.id)?.title;
    reminderDialog({ taskId: el.dataset.id, label: title || 'Task', returnToTask: inModal });
  },
  'remind-project': () => reminderDialog({ projectId: state.project.id, label: state.project.name }),
  'delete-task': async (el) => {
    if (!confirm('Delete this task and its subtasks? (The activity log keeps a record.)')) return;
    await api.del(`/tasks/${el.dataset.id}`);
    state.modalDirty = true;
    closeModal();
  },
  'delete-note': async (el) => {
    if (!confirm('Delete this note? (The activity log keeps a copy.)')) return;
    await api.del(`/notes/${el.dataset.id}`);
    if (modal().open) { state.modalDirty = true; await taskModal($('#task-form').dataset.id); } else await refresh();
  },
  'delete-reminder': async (el) => {
    await api.del(`/reminders/${el.dataset.id}`);
    if (modal().open) { state.modalDirty = true; await taskModal($('#task-form').dataset.id); } else await refresh();
  },
  'restore-pick': () => {
    const input = $('#restore-file');
    input.value = '';
    input.onchange = () => { if (input.files[0]) restoreUpload(input.files[0]); };
    input.click();
  },
  'restore-listed': (el) => restoreFlow(el.dataset.file, (check) =>
    api.post(`/backups/${encodeURIComponent(el.dataset.kind)}/${encodeURIComponent(el.dataset.file)}/restore${check ? '?check=1' : ''}`)),
  'backup-now': async (el) => {
    el.disabled = true;
    try {
      const r = await api.post('/backups');
      toast('Backup done');
      await renderBackups();
    } finally { el.disabled = false; }
  },
  'enable-notifications': () => ensureNotificationPermission(true),
  'new-idea': () => ideaForm(),
  'open-idea': (el) => { location.hash = `#/idea/${el.dataset.id}`; },
  'escalate-idea': () => escalateDialog(state.idea),
  'save-idea-note': () => saveIdeaNote(),
  'delete-idea': async () => {
    const i = state.idea;
    if (!confirm(`Delete ${i.ref} "${i.title}" and its notes? (The activity log keeps a record.)`)) return;
    await api.del(`/ideas/${i.id}`);
    toast(`${i.ref} deleted`);
    location.hash = '#/ideas';
  },
  'delete-idea-note': async (el) => {
    if (!confirm('Delete this note? (The activity log keeps a copy.)')) return;
    await api.del(`/idea-notes/${el.dataset.id}`);
    await renderIdea(state.idea.id);
  },
  'goto-settings': () => { closeModal(); location.hash = '#/settings'; },
  'add-area': async () => {
    const input = $('#new-area');
    if (!input.value.trim()) return;
    await api.post('/areas', { name: input.value });
    toast('Area added');
    await renderSettings();
    $('#new-area').focus();
  },
  'delete-area': async (el) => {
    if (!confirm('Delete this area?')) return;
    await api.del(`/areas/${el.dataset.id}`);
    await renderSettings();
  },
  history: (el) => collabHistory(el.dataset.kind, el.dataset.id, el.dataset.title || ''),
  'set-name': () => Promise.resolve(collabAskName(true)).then(() => mailPoll()),
  'change-password': () => acctPasswordDialog(false),
  'sign-out': async () => { await api.post('/auth/logout', {}); location.reload(); },
  'see-all': () => toggleSeeAll(),
  'whats-new': () => whatsNew(),
  'stop-server': async () => {
    if (!confirm('Stop SITHUB? Reminders won\'t pop up until you start it again.')) return;
    await api.post('/shutdown');
    document.body.innerHTML = `<div class="card" style="margin:40px auto;max-width:480px">
      <h2>SITHUB stopped</h2>
      <p>Start it again by double-clicking <b>start-hidden.vbs</b> (or <b>start.bat</b>) in the app folder.</p></div>`;
  },
};

// ---- Light / dark ------------------------------------------------------------------

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const effectiveTheme = () => {
  const t = store.get('theme', 'auto');
  return t === 'auto' ? (darkQuery.matches ? 'dark' : 'light') : t;
};
function drawThemeSwitch() {
  const dark = effectiveTheme() === 'dark';
  const sw = $('#theme-toggle');
  if (!sw) return;
  sw.setAttribute('aria-checked', String(dark));
  $('.knob', sw).textContent = dark ? '🌙' : '☀';
  sw.title = `${dark ? 'Dark' : 'Light'} mode${store.get('theme', 'auto') === 'auto' ? ' (following Windows)' : ''} — click to switch`;
}
// 'auto' follows Windows; 'light' / 'dark' are fixed choices. Signed in, it's kept with your account
// (so it follows you to another PC) as well as in this browser.
function setTheme(choice, { save = true } = {}) {
  store.set('theme', choice);
  if (save && ACCT.account) api.patch('/auth/prefs', { theme: choice }).then((a) => { ACCT.account.theme = a.theme; }).catch(() => { /* this browser keeps it */ });
  if (choice === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  drawThemeSwitch();
}
darkQuery.addEventListener?.('change', drawThemeSwitch);
drawThemeSwitch();

// ---- The top bar in one row: the steps it takes as room runs out (see styles.css) --------------
const TB_STEPS = ['tb-icons', 'tb-brand', 'tb-time'];
// 📱 the tab bar along the bottom: no fade at the right once it's swiped to the end
// 📱 reminders on a phone: one at a time, with how many more are waiting (see styles.css)
if (window.MutationObserver && $('#popups')) new MutationObserver(() => { const n = $('#popups').children.length; if (n > 1) $('#popups').dataset.more = n - 1; else delete $('#popups').dataset.more; }).observe($('#popups'), { childList: true });
$('#topnav')?.addEventListener('scroll', (e) => { const n = e.target; n.classList.toggle('at-end', n.scrollLeft + n.clientWidth >= n.scrollWidth - 4); }, { passive: true });
function fitTopbar() {
  const bar = $('#topbar'); const nav = $('#topnav'); if (!bar || !nav) return;
  const oneRow = () => { const tops = new Set([...nav.children].filter((a) => !a.hidden && a.offsetParent).map((a) => a.offsetTop)); return tops.size <= 1; };
  bar.classList.remove(...TB_STEPS);
  if (matchMedia('(max-width: 700px)').matches) return; // a phone: its own layout
  for (const step of TB_STEPS) { if (oneRow()) return; bar.classList.add(step); }
}
let fitTimer = null;
const refitTopbar = () => { cancelAnimationFrame(fitTimer); fitTimer = requestAnimationFrame(fitTopbar); };
if (window.ResizeObserver && document.getElementById("topbar")) new ResizeObserver(refitTopbar).observe(document.getElementById("topbar")); else window.addEventListener("resize", refitTopbar);

// ---- The top bar's pages in each person's own order --------------------------------------------
// Dragged into place on the top bar, or set in Settings. Signed in, the order is kept with the
// account, so it's the same on any PC using the server; without accounts it's this browser's. A page
// added later (a new module, My work) takes its standard place among the ones already ordered.
const NAV_STANDARD = [...document.querySelectorAll('#topnav a[data-nav]')].map((a) => a.dataset.nav);
const navLinks = () => [...document.querySelectorAll('#topnav > a[data-nav]')];
const navStandard = () => { const keys = navLinks().map((a) => a.dataset.nav); return [...keys.filter((k) => !NAV_STANDARD.includes(k)), ...NAV_STANDARD.filter((k) => keys.includes(k))]; };
// the saved order: the account's when signed in, else this browser's
const navSaved = () => (ACCT.account ? ACCT.account.nav_order : store.get('navOrder', null));
function navArranged(order = navSaved()) {
  const std = navStandard();
  if (!Array.isArray(order) || !order.length) return std;
  const out = order.filter((k) => std.includes(k));
  std.forEach((k, i) => {
    if (out.includes(k)) return;
    let at = 0; // after the nearest page before it in the standard order that's placed
    for (let j = i - 1; j >= 0; j--) { const p = out.indexOf(std[j]); if (p >= 0) { at = p + 1; break; } }
    out.splice(at, 0, k);
  });
  return out;
}
function applyNavOrder(order, hidden = navHidden()) {
  const nav = $('#topnav'); if (!nav) return;
  const links = navLinks();
  for (const k of navArranged(order)) { const a = links.find((l) => l.dataset.nav === k); if (a) nav.append(a); }
  // pages taken off the top bar: in the ⋯ menu instead (and Search's Go to)
  const off = new Set(hidden || []); off.delete('dashboard');
  links.forEach((a) => a.classList.toggle('nav-off', off.has(a.dataset.nav)));
  let box = $('#top-menu-hidden');
  const shown = navArranged(order).map((k) => links.find((l) => l.dataset.nav === k)).filter((a) => a && !a.hidden && off.has(a.dataset.nav));
  if (!box && shown.length) { box = document.createElement('div'); box.id = 'top-menu-hidden'; $('#top-menu')?.prepend(box); }
  if (box) box.innerHTML = shown.length ? `<div class="small muted top-menu-label">Hidden from the top bar</div>${shown.map((a) => `<a href="${a.getAttribute('href')}" data-nav="${esc(a.dataset.nav)}">${esc(navLabel(a))}</a>`).join('')}<hr>` : '';
  refitTopbar();
}
const navLabel = (a) => a.textContent.replace(/\s+\d+$/, '').trim();
// the pages taken off the top bar: the account's when signed in, else this browser's
const navHidden = () => (ACCT.account ? ACCT.account.nav_hidden || [] : store.get('navHidden', []));
async function saveNavHidden(list) {
  const value = [...new Set(list)].filter((k) => k !== 'dashboard');
  store.set('navHiddenLast', { who: ACCT.account?.username || null, hidden: value });
  if (ACCT.account) { const a = await api.patch('/auth/prefs', { nav_hidden: value }); ACCT.account.nav_hidden = a.nav_hidden; } else store.set('navHidden', value);
  applyNavOrder(undefined, value);
}
// how often each page is opened: a count per day, in this browser, for the last 60 days (Settings shows the last 30)
const NAV_USE_DAYS = 60;
function navCountUse(k) {
  if (!NAV_STANDARD.includes(k)) return;
  try {
    const day = new Date().toISOString().slice(0, 10); const u = store.get('navUse', {});
    if (!store.get('navUseSince', null)) store.set('navUseSince', day);
    const d = (u[k] = u[k] || {}); d[day] = (d[day] || 0) + 1;
    const cut = new Date(Date.now() - NAV_USE_DAYS * 86400000).toISOString().slice(0, 10);
    for (const kk of Object.keys(u)) for (const dd of Object.keys(u[kk])) if (dd < cut) delete u[kk][dd];
    store.set('navUse', u);
  } catch { /* storage off: no counts */ }
}
function navUses(k, days = 30) {
  const cut = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  return Object.entries(store.get('navUse', {})[k] || {}).reduce((n, [d, c]) => n + (d >= cut ? c : 0), 0);
}
// days the counts have been kept (the suggestion waits for two weeks of them)
const navUseDays = () => { const s = store.get('navUseSince', null); return s ? Math.floor((Date.now() - new Date(s).getTime()) / 86400000) : 0; };
const NAV_RARE = 2; // opened fewer times than this in 30 days: "rarely used"
async function saveNavOrder(order) {
  const std = navStandard();
  const value = order && order.join() !== std.join() ? order : null; // the standard order is kept as "none"
  // this browser remembers it too, so the next start shows it straight away
  store.set('navOrderLast', { who: ACCT.account?.username || null, order: value });
  if (ACCT.account) {
    const a = await api.patch('/auth/prefs', { nav_order: value });
    ACCT.account.nav_order = a.nav_order;
  } else store.set('navOrder', value);
  applyNavOrder(value);
}
// dragging a page along the top bar
function wireNavDrag() {
  const nav = $('#topnav'); if (!nav) return;
  let dragged = null; let before = '';
  nav.addEventListener('dragstart', (e) => {
    const a = e.target.closest?.('a[data-nav]'); if (!a) return;
    dragged = a; before = navLinks().map((l) => l.dataset.nav).join();
    nav.classList.add('nav-dragging'); a.classList.add('nav-dragged');
    e.dataTransfer.effectAllowed = 'move';
  });
  nav.addEventListener('dragover', (e) => {
    if (!dragged) return;
    e.preventDefault();
    const over = e.target.closest?.('a[data-nav]');
    if (!over || over === dragged) return;
    const r = over.getBoundingClientRect();
    over[e.clientX < r.left + r.width / 2 ? 'before' : 'after'](dragged);
  });
  nav.addEventListener('drop', (e) => { if (dragged) e.preventDefault(); });
  nav.addEventListener('dragend', () => {
    if (!dragged) return;
    dragged.classList.remove('nav-dragged'); nav.classList.remove('nav-dragging'); dragged = null;
    const now = navLinks().map((l) => l.dataset.nav);
    if (now.join() === before) return;
    saveNavOrder(now).then(() => toast(ACCT.account ? 'Top bar order saved — the same on any PC you sign in on' : 'Top bar order saved in this browser'))
      .catch((err) => { toast(err.message, 'error'); applyNavOrder(); });
  });
}
// Settings: the order as a list, moved with ↑ ↓ (pages you can't open aren't listed)
function navSettingsHtml() {
  const links = navLinks(); const off = new Set(navHidden()); const days = navUseDays(); const counted = days >= 14;
  const rows = navArranged().map((k) => links.find((l) => l.dataset.nav === k)).filter((a) => a && !a.hidden);
  const rare = rows.filter((a) => a.dataset.nav !== 'dashboard' && !off.has(a.dataset.nav) && navUses(a.dataset.nav) < NAV_RARE);
  return `<div class="f"><span>Top bar — the order of the pages, and which are on it ${ACCT.account ? '<span class="muted small">— yours, kept with your account</span>' : '<span class="muted small">— in this browser</span>'}</span>
    <ol class="nav-order" id="nav-order">${rows.map((a, i) => { const k = a.dataset.nav; const n = navUses(k); const isOff = off.has(k);
      return `<li data-k="${esc(k)}" class="${isOff ? 'off' : ''}"><label class="nav-show" title="${k === 'dashboard' ? 'Home is always on the top bar' : isOff ? 'Hidden: in the ⋯ menu instead. Tick to put it back on the top bar' : 'On the top bar. Untick to move it to the ⋯ menu'}"><input type="checkbox" data-nav-show ${isOff ? '' : 'checked'} ${k === 'dashboard' ? 'disabled' : ''}></label>
      <span>${esc(navLabel(a))}</span><span class="nav-use small ${counted && k !== 'dashboard' && n < NAV_RARE ? 'rare' : 'muted'}" title="Times you opened it in the last 30 days, in this browser">${n ? `${n}×` : 'not opened'}${counted && k !== 'dashboard' && n < NAV_RARE ? ' · rarely used' : ''}</span>
      <button type="button" class="icon" data-nav-move="-1" ${i ? '' : 'disabled'} title="Move left">↑</button><button type="button" class="icon" data-nav-move="1" ${i < rows.length - 1 ? '' : 'disabled'} title="Move right">↓</button></li>`; }).join('')}</ol>
    <div class="row small" style="gap:8px;flex-wrap:wrap"><button type="button" class="small link" id="nav-reset" ${navSaved() ? '' : 'disabled'}>Back to the standard order</button>
      <button type="button" class="small" id="nav-hide-rare" ${counted && rare.length ? '' : 'disabled'} title="${counted ? `Untick the pages opened fewer than ${NAV_RARE} times in the last 30 days` : 'Once two weeks of use are counted'}">Hide the rarely used${counted && rare.length ? ` (${rare.length})` : ''}</button>
      ${off.size ? '<button type="button" class="small link" id="nav-show-all">Show them all</button>' : ''}
      <span class="muted">Untick a page to take it off the top bar: it moves to the ⋯ menu. Drag the pages along the top bar to reorder them. ${counted ? 'The counts are the last 30 days in this browser.' : `The counts are this browser's; “rarely used” shows once two weeks are counted (${days} day${days === 1 ? '' : 's'} so far).`}</span></div></div>`;
}
function navSettingsWire(rerender) {
  const list = $('#nav-order'); if (!list) return;
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-nav-move]'); if (!b) return;
    const k = b.closest('li').dataset.k; const order = navArranged();
    const i = order.indexOf(k);
    // past pages that aren't shown, to the next one that is
    const shown = new Set($$('#nav-order li').map((li) => li.dataset.k));
    let j = i; do { j += Number(b.dataset.navMove); } while (j >= 0 && j < order.length && !shown.has(order[j]));
    if (j < 0 || j >= order.length) return;
    order.splice(i, 1); order.splice(j, 0, k);
    try { await saveNavOrder(order); rerender(); } catch (err) { toast(err.message, 'error'); }
  });
  $('#nav-reset')?.addEventListener('click', async () => { try { await saveNavOrder(null); rerender(); } catch (err) { toast(err.message, 'error'); } });
  // on the top bar or not
  list.addEventListener('change', async (e) => {
    const c = e.target.closest('[data-nav-show]'); if (!c) return;
    const k = c.closest('li').dataset.k; const off = new Set(navHidden());
    if (c.checked) off.delete(k); else off.add(k);
    try { await saveNavHidden([...off]); rerender(); } catch (err) { toast(err.message, 'error'); }
  });
  $('#nav-hide-rare')?.addEventListener('click', async () => {
    const rare = $$('#nav-order li').map((li) => li.dataset.k).filter((k) => k !== 'dashboard' && navUses(k) < NAV_RARE);
    if (!rare.length || !confirm(`Take ${rare.length} page${rare.length === 1 ? '' : 's'} you rarely open off the top bar? They stay in the ⋯ menu, and can be ticked back here.`)) return;
    try { await saveNavHidden([...navHidden(), ...rare]); toast(`${rare.length} page${rare.length === 1 ? '' : 's'} moved to the ⋯ menu`); rerender(); } catch (err) { toast(err.message, 'error'); }
  });
  $('#nav-show-all')?.addEventListener('click', async () => { try { await saveNavHidden([]); rerender(); } catch (err) { toast(err.message, 'error'); } });
}

// ---- Task lists: inline rename and reordering ---------------------------------------

let openTaskTimer = null;
const dragHandle = () => '<span class="drag-handle" draggable="true" tabindex="0" title="Drag to reorder (or focus and use ↑ ↓)">⠿</span>';

// Swaps a task title for a text box: Enter or leaving it saves, Esc cancels.
function startRename(span) {
  if (!span || span.querySelector('input')) return;
  clearTimeout(openTaskTimer);
  const old = span.textContent;
  const action = span.dataset.action;
  delete span.dataset.action; // clicks in the box mustn't open the task
  span.innerHTML = `<input type="text" class="rename-input" value="${esc(old)}">`;
  const input = span.querySelector('input');
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    span.dataset.action = action;
    span.textContent = save && title ? title : old;
    if (!save || !title || title === old) return;
    try {
      await api.patch(`/tasks/${span.dataset.id}`, { title });
      toast('Renamed');
      if (span.closest('#modal')) state.modalDirty = true;
      else await refresh();
    } catch (err) { span.textContent = old; toast(err.message, 'error'); }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

document.addEventListener('dblclick', (e) => {
  const span = e.target.closest('[data-rename]');
  if (!span || !span.dataset.action) return;
  e.preventDefault();
  startRename(span);
});

// Saves the order of the items in a list after a drag or an arrow-key move.
async function saveListOrder(ul) {
  const ids = [...ul.children].filter((li) => li.dataset.id).map((li) => Number(li.dataset.id));
  try {
    await api.post('/tasks/reorder', { ids });
    if (ul.dataset.reloadTask) { state.modalDirty = true; await taskModal(ul.dataset.reloadTask); } else await refresh();
  } catch (err) { toast(err.message, 'error'); await refresh(); }
}

let dragRow = null;
let dragStartOrder = '';
const listOrder = (ul) => [...ul.children].map((li) => li.dataset.id).join(',');
document.addEventListener('dragstart', (e) => {
  const handle = e.target.closest?.('.drag-handle');
  if (!handle) return;
  dragRow = handle.closest('li[data-id]');
  dragStartOrder = listOrder(dragRow.parentElement);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', dragRow.dataset.id);
  e.dataTransfer.setDragImage(dragRow, 20, 16);
  setTimeout(() => dragRow?.classList.add('dragging-row'), 0);
});
// Rows move live while dragging, but only among their own siblings.
document.addEventListener('dragover', (e) => {
  if (!dragRow) return;
  const over = e.target.closest?.('li[data-id]');
  if (!over || over === dragRow || over.parentElement !== dragRow.parentElement) return;
  e.preventDefault();
  const box = over.getBoundingClientRect();
  const after = e.clientY > box.top + Math.min(box.height, 36) / 2;
  if (after ? over.nextElementSibling !== dragRow : over.previousElementSibling !== dragRow) over[after ? 'after' : 'before'](dragRow);
});
document.addEventListener('drop', (e) => { if (dragRow) e.preventDefault(); });
document.addEventListener('dragend', () => {
  if (!dragRow) return;
  const row = dragRow;
  dragRow = null;
  row.classList.remove('dragging-row');
  if (listOrder(row.parentElement) !== dragStartOrder) saveListOrder(row.parentElement);
});
document.addEventListener('keydown', (e) => {
  const handle = e.target.closest?.('.drag-handle');
  if (!handle || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const li = handle.closest('li[data-id]');
  const other = e.key === 'ArrowUp' ? li.previousElementSibling : li.nextElementSibling;
  if (!other?.dataset.id) return;
  other[e.key === 'ArrowUp' ? 'before' : 'after'](li);
  handle.focus();
  clearTimeout(li.parentElement._saveTimer);
  li.parentElement._saveTimer = setTimeout(() => saveListOrder(li.parentElement), 600);
});

async function runAction(el, e) {
  const fn = actions[el.dataset.action];
  if (!fn) return;
  try { await fn(el, e); } catch (err) { toast(err.message, 'error'); }
}

// On a narrow screen the sidebar slides over the page; a click elsewhere closes it.
document.addEventListener('click', (e) => {
  if (!$('#top-menu').hidden && !e.target.closest('.top-menu')) toggleMenu(false);
  if (document.body.classList.contains('sidebar-open') && !e.target.closest('#sidebar, [data-action="toggle-sidebar"]')) {
    document.body.classList.remove('sidebar-open');
  }
}, true);

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href]');
  if (link && !link.dataset.action) return; // plain links (e.g. inside a clickable row) navigate normally
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT' || el.type === 'checkbox') return;
  e.preventDefault();
  runAction(el, e);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && (el.tagName === 'SELECT' || el.type === 'checkbox')) runAction(el, e);
});

// The sidebar can be hidden for more room (☰ or [); remembered on this computer.
function setSidebarHidden(hidden) {
  document.body.classList.toggle('sidebar-hidden', hidden);
  store.set('sidebarHidden', hidden);
  const b = $('.menu-toggle');
  if (b) b.title = hidden ? 'Show the sidebar ( [ )' : 'Hide the sidebar ( [ )';
}
setSidebarHidden(store.get('sidebarHidden', false));

// Keyboard shortcuts: N = quick note, T = add task, / = search, [ = sidebar
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || modal().open) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return; // (typing in a box with formatting too)
  if (e.key === 'n') { e.preventDefault(); quickNoteDialog(); }
  const addTask = $('#add-task-input') || $('#board-add');
  if (e.key === 't' && addTask) { e.preventDefault(); addTask.focus(); }
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === '[' && !matchMedia('(max-width: 700px)').matches) { e.preventDefault(); setSidebarHidden(!document.body.classList.contains('sidebar-hidden')); }
});

$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.value.trim()) location.hash = `#/search/${encodeURIComponent(e.target.value.trim())}`;
});
$('#show-archived').addEventListener('change', loadProjects);

// ======================================================================
// Reminders & alerts
// ======================================================================

const popups = new Map(); // key -> element
let seenDue = store.get('seenDue', {});

function ensureNotificationPermission(explicit) {
  if (!('Notification' in window)) { if (explicit) toast('This browser does not support desktop notifications', 'error'); return; }
  if (Notification.permission === 'default') {
    Notification.requestPermission().then(updateNotifyButton);
  } else if (explicit && Notification.permission === 'denied') {
    toast('Desktop alerts are blocked — allow notifications for this site in the browser settings', 'error');
  }
}
function updateNotifyButton() {
  $('#notify-btn').hidden = !('Notification' in window) || Notification.permission === 'granted';
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25].forEach((offset) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + offset);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.2);
      o.start(ctx.currentTime + offset); o.stop(ctx.currentTime + offset + 0.22);
    });
  } catch { /* audio unavailable */ }
}

function desktopNotify(key, title, body, onClick) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag: key, requireInteraction: true });
  n.onclick = () => { window.focus(); onClick?.(); n.close(); };
}

function showPopup(key, { title, body, overdue, buttons }) {
  if (popups.has(key)) return false;
  const el = document.createElement('div');
  el.className = `popup ${overdue ? 'overdue' : ''}`;
  el.innerHTML = `<div class="ptitle">${esc(title)}</div><div class="small pre">${esc(body)}</div>
    <div class="actions">${buttons.map((b, i) => `<button data-i="${i}" class="${b.primary ? 'primary' : ''}">${esc(b.label)}</button>`).join('')}</div>`;
  el.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', async () => {
    const b = buttons[btn.dataset.i];
    try {
      await b.run();
      if (!b.keep) closePopup(key); // "Open" leaves the popup up until it's dealt with
    } catch (err) { toast(err.message, 'error'); }
  }));
  $('#popups').append(el);
  popups.set(key, el);
  return true;
}
function closePopup(key) {
  popups.get(key)?.remove();
  popups.delete(key);
}

let lastAlerts = null; // what the bell's list shows
async function pollAlerts() {
  let a;
  try { a = await api.get('/alerts'); } catch { return; }
  lastAlerts = a; if ($('#bell-pop')) bellDraw();
  const liveKeys = new Set();

  for (const r of a.reminders) {
    const key = `rem-${r.id}-${r.remind_at}`;
    liveKeys.add(key);
    const title = `${r.message || r.task_title || r.project_name || 'Reminder'}`;
    const body = [r.message && r.task_title ? r.task_title : '', r.project_name, `Set for ${fmtDateTime(r.remind_at)}`]
      .filter(Boolean).join('\n');
    const open = () => (r.task_id ? taskModal(r.task_id) : (location.hash = `#/project/${r.project_id}`));
    const snooze = (minutes) => async () => { await api.patch(`/reminders/${r.id}`, { action: 'snooze', minutes }); refresh(); };
    const isNew = showPopup(key, {
      title, body,
      buttons: [
        { label: 'Snooze 10m', run: snooze(10) },
        { label: '1h', run: snooze(60) },
        { label: 'Tomorrow', run: async () => { await api.patch(`/reminders/${r.id}`, { action: 'snooze', minutes: Math.round((nextWorkdayAt9() - Date.now()) / 60000) }); refresh(); } },
        { label: 'Open', keep: true, run: open },
        { label: 'Dismiss', primary: true, run: async () => { await api.patch(`/reminders/${r.id}`, { action: 'dismiss' }); refresh(); } },
      ],
    });
    if (isNew) { beep(); desktopNotify(key, title, body, open); }
  }

  // Due-date alerts: pop up once when a task is due today, and again once it's overdue.
  for (const t of a.due_tasks) {
    const days = dayDiff(t.due_at);
    if (days > 0) continue;
    const overdue = days < 0;
    const key = `due-${t.id}-${t.due_at}-${overdue ? 'over' : 'today'}`;
    if (seenDue[key]) continue;
    liveKeys.add(key);
    const title = `${overdue ? '⚠ Overdue' : '⏳ Due today'}: ${t.title}`;
    const body = `${t.project_name ? `${t.project_name}\n` : ''}Due ${fmtDate(t.due_at)} (${dueLabel(t.due_at)})`;
    const markSeen = () => { seenDue[key] = Date.now(); store.set('seenDue', seenDue); };
    const isNew = showPopup(key, {
      title, body, overdue,
      buttons: [
        { label: 'Mark done', run: async () => { markSeen(); await setTaskStatus(t.id, 'done', t.subtask_count - t.subtask_done); } },
        { label: 'Remind in 1h', run: async () => { markSeen(); await api.post('/reminders', { task_id: t.id, remind_at: new Date(Date.now() + 3600000).toISOString() }); refresh(); } },
        { label: 'Open', keep: true, run: () => taskModal(t.id) },
        { label: 'OK', primary: true, run: async () => markSeen() },
      ],
    });
    if (isNew) { beep(); desktopNotify(key, title, body, () => taskModal(t.id)); }
  }

  // Drop popups that are no longer relevant (dismissed/snoozed elsewhere, task completed).
  for (const key of [...popups.keys()]) if (!liveKeys.has(key)) closePopup(key);

  // Prune remembered due alerts older than 30 days.
  const cutoff = Date.now() - 30 * 86400000;
  for (const [k, v] of Object.entries(seenDue)) if (v < cutoff) delete seenDue[k];

  const count = a.due_tasks.filter((t) => new Date(t.due_at) < new Date()).length + a.reminders.length;
  $('#bell-count').hidden = !count;
  $('#bell-count').textContent = count;
  document.title = count ? `(${count}) ${appName()}` : appName();
}

// 🔔 the bell: a list of what's pending — reminders due, overdue tasks, tasks due today — to open or deal with
// there (Home is a link at its foot)
function bellDraw() {
  const box = $('#bell-pop'); if (!box) return; const a = lastAlerts;
  if (!a) { box.innerHTML = '<p class="muted small">Loading…</p>'; return; }
  const over = a.due_tasks.filter((t) => dayDiff(t.due_at) < 0); const today = a.due_tasks.filter((t) => dayDiff(t.due_at) === 0);
  const taskRow = (t, bad) => `<li class="bp-row" data-bp-task="${t.id}"><div class="bp-main"><div class="bp-t">${esc(t.title)}</div><div class="small muted">${t.project_name ? `${esc(t.project_name)} · ` : ''}<span class="${bad ? 'pl-late' : 'pl-warn'}">${esc(dueLabel(t.due_at))}</span></div></div>
    <div class="bp-acts"><button type="button" class="small" data-bp-done="${t.id}" data-subs="${(t.subtask_count || 0) - (t.subtask_done || 0)}" title="Mark it done">Done</button><button type="button" class="small" data-bp-later="${t.id}" title="Remind me in an hour">1h</button></div></li>`;
  const remRow = (r) => `<li class="bp-row" data-bp-rem="${r.id}"><div class="bp-main"><div class="bp-t">${esc(r.message || r.task_title || r.project_name || 'Reminder')}</div><div class="small muted">${esc([r.message && r.task_title ? r.task_title : '', r.project_name, `set for ${fmtDateTime(r.remind_at)}`].filter(Boolean).join(' · '))}</div></div>
    <div class="bp-acts"><button type="button" class="small" data-bp-snooze="${r.id}" title="Snooze an hour">1h</button><button type="button" class="small" data-bp-dismiss="${r.id}">Dismiss</button></div></li>`;
  const sec = (label, rows, cls = '') => (rows.length ? `<div class="bp-h ${cls}">${label} <span class="muted">${rows.length}</span></div><ul class="bp-list">${rows.join('')}</ul>` : '');
  const n = a.reminders.length + over.length + today.length;
  box.innerHTML = `<div class="bp-head"><b>Pending</b><span class="muted small">${n ? `${n} to deal with` : ''}</span></div>
    ${n ? sec('Reminders', a.reminders.map(remRow)) + sec('Overdue', over.map((t) => taskRow(t, true)), 'bad') + sec('Due today', today.map((t) => taskRow(t, false)))
    : '<p class="muted small bp-empty">Nothing pending — no reminders due, nothing overdue or due today.</p>'}
    <div class="bp-foot"><a href="#/dashboard" data-bp-home>Open Home</a></div>`;
}
function bellClose() { $('#bell-pop')?.remove(); $('#bell')?.setAttribute('aria-expanded', 'false'); }
async function bellOpen() {
  const bell = $('#bell'); if (!bell) return;
  const box = document.createElement('div'); box.id = 'bell-pop'; box.className = 'bell-pop card'; document.body.append(box);
  const r = bell.getBoundingClientRect(); box.style.top = `${Math.round(r.bottom + 6)}px`; // under the bell, kept on the screen
  const w = box.offsetWidth; box.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, Math.round(r.right - w)))}px`;
  if (document.body.classList.contains('nl') && r.left < 300) { box.style.left = `${Math.round(r.right + 8)}px`; box.style.top = 'auto'; box.style.bottom = '8px'; } // ✨ new layout: beside the sidebar
  bell.setAttribute('aria-expanded', 'true'); bellDraw();
  try { lastAlerts = await api.get('/alerts'); } catch { /* the last one read */ } bellDraw();
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); const done = async (f) => { try { await f(); await pollAlerts(); refresh(); } catch (err) { toast(err.message, 'error'); } };
    if (b?.dataset.bpDone) return done(() => setTaskStatus(Number(b.dataset.bpDone), 'done', Number(b.dataset.subs) || 0));
    if (b?.dataset.bpLater) return done(() => api.post('/reminders', { task_id: Number(b.dataset.bpLater), remind_at: new Date(Date.now() + 3600000).toISOString() }));
    if (b?.dataset.bpSnooze) return done(() => api.patch(`/reminders/${b.dataset.bpSnooze}`, { action: 'snooze', minutes: 60 }));
    if (b?.dataset.bpDismiss) return done(() => api.patch(`/reminders/${b.dataset.bpDismiss}`, { action: 'dismiss' }));
    if (e.target.closest('[data-bp-home]')) { bellClose(); return; }
    const tr = e.target.closest('[data-bp-task]'); if (tr) { bellClose(); taskModal(Number(tr.dataset.bpTask)); return; }
    const rr = e.target.closest('[data-bp-rem]'); if (rr) { const rem = (lastAlerts?.reminders || []).find((x) => String(x.id) === rr.dataset.bpRem); bellClose(); if (rem?.task_id) taskModal(rem.task_id); else if (rem?.project_id) location.hash = `#/project/${rem.project_id}`; }
  });
}
document.addEventListener('click', (e) => {
  if (e.target.closest('#bell')) { e.preventDefault(); if ($('#bell-pop')) bellClose(); else bellOpen(); return; }
  if ($('#bell-pop') && !e.target.closest('#bell-pop')) bellClose();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#bell-pop')) bellClose(); });

// ======================================================================
// Start-up
// ======================================================================

function tickClock() {
  const d = new Date();
  const c = $('#clock');
  c.innerHTML = `<span class="ck-d">${esc(d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }))}</span><span class="ck-s"> · </span><span class="ck-t">${pad(d.getHours())}:${pad(d.getMinutes())}</span>`;
  c.closest('.top-brand').title = `SITHUB — ${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}. Click for Home`;
}

window.addEventListener('hashchange', route);
(async function init() {
  // the top bar as last arranged in this browser, until the account's order is known
  applyNavOrder(store.get('navOrderLast', null)?.order ?? store.get('navOrder', null), store.get('navHiddenLast', null)?.hidden ?? store.get('navHidden', []));
  wireNavDrag();
  tickClock();
  setInterval(tickClock, 15000);
  updateNotifyButton();
  try { const hl = await api.get('/health'); state.mode = hl.mode || 'full'; state.shared = !!hl.shared; state.local = hl.local !== false; state.version = hl.version || null; } catch { state.mode = 'full'; }
  if (state.version) { const b = $('#wn-menu'); if (b) b.textContent = `What's new (${state.version})`; }
  // the shared server: switched off on the server itself only
  if (state.shared && !state.local) $$('.stop-server').forEach((b) => { b.previousElementSibling?.tagName === 'HR' && b.previousElementSibling.remove(); b.remove(); });
  // 👤 with accounts on: signed in, or the sign-in page instead of the app
  if (!(await acctInit())) return;
  applyNavOrder(); // signed in: the account's own order
  if (typeof nlStart === 'function') nlStart(); // ✨ the new layout trial, if this person has it on (nl.js)
  whatsNewNotice(state.version); // 📦 updated since this browser last looked: say so, once
  mailWire(); // ✉ messages to you
  if (state.mode === 'planner') {
    // SITHUB Planner: Planning on its own, shared by several people
    document.body.classList.add('planner-mode');
    if (typeof nlApply === 'function') nlApply(false);
    document.title = 'SITHUB Planner';
    $('#topbar .brand').textContent = '🏭 SITHUB Planner';
    if (!me.name && !ACCT.account) { const n = (prompt('Your name — so others using the planner can see who\'s here:') || '').trim(); if (n) me.setName(n); }
    try { state.settings = await api.get('/settings'); } catch (err) { toast(err.message, 'error'); }
    await route();
    return;
  }
  try {
    [state.settings] = await Promise.all([api.get('/settings'), loadProjects(), loadPersonColours()]);
  } catch (err) { toast(err.message, 'error'); }
  plannerLink();
  if (state.shared) await collabStart();
  await route();
  pollAlerts();
  setInterval(pollAlerts, 30000);
})();
// With a shared planner set (Setup → Planning server), the Planning tab opens it.
function plannerLink() {
  const a = $('#topnav a[data-nav="planning"]'); const url = String(state.settings?.planner_url || '').trim();
  if (!a) return;
  if (url) { a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.title = `Production planning — the shared planner (${url})`; } else { a.href = '#/planning'; a.removeAttribute('target'); }
}
