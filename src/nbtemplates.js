'use strict';
// 📓 Notebook templates: each one a form of named fields to fill in (no formatting to write). Shared with the page
// (GET /api/notebook/templates). A note keeps its answers as JSON (notebook.fields); its body is their plain text,
// worked out here, for search and the list's snippets.
//
// Field kinds:  text (a line) · people (names from the contacts, as a task's owners) · rich (a box with formatting:
//               bold, lists… kept as safe HTML, richtext.js) · date · datetime ·
//               checklist (rows: text, done, and the task made from it) · schedule (rows: a time and what)
const { sanitizeHtml, htmlToText } = require('./richtext');

const TEMPLATES = [
  { key: 'blank', label: 'Blank', what: 'One box to write in', title: 'New note',
    fields: [{ key: 'notes', label: 'Notes', kind: 'rich', rows: 14 }] },
  { key: 'meeting', label: 'Meeting notes', what: 'Attendees, agenda, notes, decisions and actions', category: 'Meetings', title: 'Meeting notes — {date}',
    fields: [{ key: 'when', label: 'Date and time', kind: 'datetime' }, { key: 'attendees', label: 'Attendees', kind: 'people', placeholder: 'Add attendee…' },
      { key: 'purpose', label: 'Purpose', kind: 'text', placeholder: 'What the meeting is for' }, { key: 'agenda', label: 'Agenda', kind: 'rich', rows: 3 },
      { key: 'notes', label: 'Notes', kind: 'rich', rows: 6 }, { key: 'decisions', label: 'Decisions', kind: 'rich', rows: 2 }, { key: 'actions', label: 'Actions', kind: 'checklist', rows: 2 }] },
  { key: 'day', label: 'Day planner', what: 'Your top three, the day hour by hour, and the rest', category: 'Planning', title: 'Day plan — {day}',
    fields: [{ key: 'date', label: 'Day', kind: 'date' }, { key: 'top', label: 'Top 3 today', kind: 'checklist', rows: 3 },
      { key: 'schedule', label: 'Schedule', kind: 'schedule', times: ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'] },
      { key: 'also', label: 'Also to do', kind: 'checklist', rows: 2 }, { key: 'notes', label: 'Notes', kind: 'rich', rows: 3 }] },
  { key: 'todo', label: 'To-do list', what: 'Must, should and could do, and what you\'re waiting on', category: 'To-do', title: 'To-do — {date}',
    fields: [{ key: 'must', label: 'Must do', kind: 'checklist', rows: 3 }, { key: 'should', label: 'Should do', kind: 'checklist', rows: 2 },
      { key: 'could', label: 'Could do', kind: 'checklist', rows: 2 }, { key: 'waiting', label: 'Waiting on', kind: 'rich', rows: 2 }] },
  { key: 'week', label: 'Week plan', what: 'Goals for the week, day by day, and how it went', category: 'Planning', title: 'Week {week} plan',
    fields: [{ key: 'goals', label: 'Goals this week', kind: 'checklist', rows: 3 },
      ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((d) => ({ key: d.slice(0, 3).toLowerCase(), label: d, kind: 'rich', rows: 2 })),
      { key: 'review', label: 'How it went', kind: 'rich', rows: 3 }] },
  { key: 'oneone', label: '1:1', what: 'Their topics, yours, feedback and actions', category: 'Meetings', title: '1:1 — {date}',
    fields: [{ key: 'with', label: 'With', kind: 'people', single: true, placeholder: 'Who' }, { key: 'date', label: 'Date', kind: 'date' },
      { key: 'theirs', label: 'Their topics', kind: 'rich', rows: 3 }, { key: 'mine', label: 'My topics', kind: 'rich', rows: 3 },
      { key: 'feedback', label: 'Feedback', kind: 'rich', rows: 3 }, { key: 'actions', label: 'Actions', kind: 'checklist', rows: 2 }] },
  { key: 'ideas', label: 'Brainstorm', what: 'A question, ideas, the best few and next steps', category: 'Ideas', title: 'Ideas — ',
    fields: [{ key: 'question', label: 'The question', kind: 'rich', rows: 2 }, { key: 'ideas', label: 'Ideas', kind: 'rich', rows: 5 },
      { key: 'best', label: 'The best three', kind: 'rich', rows: 3 }, { key: 'next', label: 'Next steps', kind: 'checklist', rows: 2 }] },
  { key: 'decision', label: 'Decision', what: 'What was decided, why, the options and follow-up', category: 'Decisions', title: 'Decision — ',
    fields: [{ key: 'decision', label: 'Decision', kind: 'rich', rows: 2 }, { key: 'context', label: 'Context', kind: 'rich', rows: 3 },
      { key: 'options', label: 'Options', kind: 'rich', rows: 3 }, { key: 'why', label: 'Why this one', kind: 'rich', rows: 3 }, { key: 'followup', label: 'Follow-up', kind: 'checklist', rows: 2 }] },
];
// a box's HTML: kept to the safe formats; plain text (a note from before, or one sent by a program) and a list of
// lines (the first forms) made into it
const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function richOf(v) {
  if (Array.isArray(v)) { const li = v.map((x) => String(x ?? '').trim()).filter(Boolean); return li.length ? `<ul>${li.map((x) => `<li>${escHtml(x)}</li>`).join('')}</ul>` : ''; }
  const s = String(v ?? ''); if (!s.trim()) return '';
  return sanitizeHtml(/<[a-z][^>]*>/i.test(s) ? s : escHtml(s).replace(/\r?\n/g, '<br>'), { rich: true }).slice(0, 200000);
}
const byKey = new Map(TEMPLATES.map((t) => [t.key, t]));
const templateOf = (key) => byKey.get(key) || byKey.get('blank');
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDT = (d) => `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

// a new note's answers: empty rows to fill in, today's date, the day's hours
function defaultsOf(key, given = {}) {
  const t = templateOf(key); const now = new Date(); const out = {};
  for (const f of t.fields) {
    if (f.kind === 'date') out[f.key] = localDay(now);
    else if (f.kind === 'datetime') out[f.key] = localDT(now);
    else if (f.kind === 'checklist') out[f.key] = Array.from({ length: f.rows || 1 }, () => ({ text: '', done: false, task_id: null }));
    else if (f.kind === 'schedule') out[f.key] = (f.times || []).map((time) => ({ time, what: '' }));
    else out[f.key] = '';
  }
  return clean(key, { ...out, ...given });
}

// the answers, kept to the template's fields and kinds (a field it doesn't have, or the wrong shape: left out)
function clean(key, fields) {
  const t = templateOf(key); const src = fields && typeof fields === 'object' ? fields : {}; const out = {};
  const str = (v, n) => String(v ?? '').slice(0, n);
  for (const f of t.fields) {
    const v = src[f.key];
    if (f.kind === 'rich') out[f.key] = richOf(v);
    else if (f.kind === 'checklist') out[f.key] = (Array.isArray(v) ? v : []).slice(0, 200).map((x) => ({ text: str(x?.text, 2000), done: !!x?.done, task_id: Number.isInteger(Number(x?.task_id)) && x?.task_id ? Number(x.task_id) : null }));
    else if (f.kind === 'schedule') out[f.key] = (Array.isArray(v) ? v : []).slice(0, 48).map((x) => ({ time: /^\d{2}:\d{2}$/.test(String(x?.time || '')) ? x.time : '', what: str(x?.what, 500) }));
    else if (f.kind === 'date') out[f.key] = /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : '';
    else if (f.kind === 'datetime') out[f.key] = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(v || '')) ? String(v).slice(0, 16) : '';
    else out[f.key] = str(v, 500);
  }
  return out;
}

// the answers as plain text: for search, the list's snippets and a copy
function toText(key, fields) {
  const t = templateOf(key); const f0 = fields || {}; const lines = [];
  for (const f of t.fields) {
    const v = f0[f.key]; let txt = '';
    if (f.kind === 'rich') txt = htmlToText(v || '').trim();
    else if (f.kind === 'checklist') txt = (v || []).filter((x) => String(x.text).trim()).map((x) => `${x.done ? '[x]' : '[ ]'} ${x.text}`).join('\n');
    else if (f.kind === 'schedule') txt = (v || []).filter((x) => String(x.what).trim()).map((x) => `${x.time} ${x.what}`).join('\n');
    else if (f.kind === 'datetime') txt = String(v || '').replace('T', ' ');
    else txt = String(v || '').trim();
    if (txt) lines.push(t.key === 'blank' ? txt : `${f.label}:\n${txt}`);
  }
  return lines.join('\n\n');
}

// every checklist item: { field, index, item }
const checklistItems = (key, fields) => templateOf(key).fields.filter((f) => f.kind === 'checklist').flatMap((f) => (fields?.[f.key] || []).map((item, index) => ({ field: f.key, label: f.label, index, item })));

// a new note's title: {date}, {day} and {week} filled in
function titleOf(key, now = new Date()) {
  const t = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())); const dow = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dow);
  const week = Math.ceil(((t - new Date(Date.UTC(t.getUTCFullYear(), 0, 1))) / 86400000 + 1) / 7);
  return templateOf(key).title.replace(/\{date\}/g, now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))
    .replace(/\{day\}/g, now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })).replace(/\{week\}/g, String(week));
}

module.exports = { TEMPLATES, templateOf, defaultsOf, clean, toText, checklistItems, titleOf };
