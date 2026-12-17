'use strict';
// ✨ The new layout (trial): the task window keeps its own layout (app.js taskModal: the tags under the title,
// three columns, the footer) and only takes on the new look. Line icons in place of the emoji, a chip with no value
// reads "+ Start" rather than "Start none", and the styling is in nl.css (body.nl dialog#modal.task-modal). The
// window draws parts of itself again as things change (a saved field, a subtask added), so an observer dresses
// whatever arrives, straight away (in the observer's own turn, before the screen is drawn). The box to add a subtask
// sits at the top of Subtasks, the list under it. Only while the trial is on.

const NL_TASK_SYM = {
  plus: 'M12 5v14M5 12h14',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M12 21a9 9 0 100-18 9 9 0 000 18zM5.6 5.6l12.8 12.8',
  todo: 'M12 21a9 9 0 100-18 9 9 0 000 18z',
  cal: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 013-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 01-3 3H3',
  project: 'M3 7h7l2 2h9v11H3z',
  flag: 'M5 21V4h11l-2 4 2 4H5',
  notebook: 'M6 3h12v18H6zM9 3v18M12 8h4M12 12h4',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  x: 'M6 6l12 12M18 6L6 18',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 018 0v4',
  bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 20a2 2 0 004 0',
  nudge: 'M4 12h12M12 6l6 6-6 6',
  up: 'M12 19V5M5 12l7-7 7 7',
  ok: 'M5 12l5 5L20 7',
  person: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21c1-4 4-6 8-6s7 2 8 6',
  pct: 'M19 5L5 19M7 9a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  clip: 'M21 11l-8.5 8.5a5 5 0 01-7-7L14 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L15 7',
  down: 'M12 4v12M6 10l6 6 6-6M4 20h16',
  doc: 'M6 3h9l4 4v14H6zM14 3v5h5',
  bin: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  link: 'M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1',
  meet: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5M8 14h3',
  team: 'M9 11a3 3 0 100-6 3 3 0 000 6zM17 11a3 3 0 100-6M3 20c.7-3 3-5 6-5s5.3 2 6 5M15 15c3 0 5 2 6 5',
};
// the window's emoji (and a few symbols) and the line icon each becomes; one not listed is simply left out
const NL_TASK_EMOJI = {
  '\u{FF0B}': 'plus', '+': 'plus', '\u{25B6}': 'play', '\u{23F8}': 'pause', '\u{26D4}': 'stop', '\u{25CB}': 'todo', '\u{2713}': 'ok', '\u{2705}': 'ok', '\u{1F4C5}': 'cal', '\u{1F4C6}': 'cal', '\u{1F5D3}': 'meet',
  '\u{1F501}': 'repeat', '\u{1F5C2}': 'project', '\u{1F9ED}': 'flag', '\u{1F4D3}': 'notebook', '\u{1F558}': 'clock', '\u{23F3}': 'clock', '\u{270E}': 'edit', '\u{2715}': 'x', '\u{1F512}': 'lock',
  '\u{1F514}': 'bell', '\u{1F449}': 'nudge', '\u{1F680}': 'up', '\u{1F4C7}': 'person', '\u{1F464}': 'person', '\u{1F465}': 'team', '\u{FF05}': 'pct', '\u{1F4CE}': 'clip', '\u{2B07}': 'down', '\u{1F4CB}': 'doc',
  '\u{1F4DD}': 'doc', '\u{1F5D1}': 'bin', '\u{1F5BC}': 'image', '\u{1F4F7}': 'image', '\u{1F517}': 'link',
};
const nlTaskSym = (k) => `<svg class="nl-sym" viewBox="0 0 24 24" aria-hidden="true"><path d="${NL_TASK_SYM[k]}"/></svg>`;
// a text that starts with an emoji (or one of the symbols above): the emoji, and the rest
const NL_TASK_LEAD = /^(\s*)(\p{Extended_Pictographic}\u{FE0F}?|[\u{FF0B}\u{25B6}\u{23F8}\u{26D4}\u{25CB}\u{2713}\u{270E}\u{2715}\u{FF05}\u{2B07}])\s?/u;
// what the person wrote is left as it is
const NL_TASK_KEEP = 'textarea, input, .tm-title, .tm-desc, .note-body, .task-title, .t, .tm-crumb a[data-nb-open], .chip, .pchip, .att-name';

function nlTaskIcons(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest(NL_TASK_KEEP) || n.parentElement?.closest('svg, option, script, style') ? NodeFilter.FILTER_REJECT : NL_TASK_LEAD.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
  const hits = []; for (let n = walk.nextNode(); n; n = walk.nextNode()) hits.push(n);
  for (const n of hits) {
    const m = n.nodeValue.match(NL_TASK_LEAD); const k = NL_TASK_EMOJI[m[2].replace('️', '')];
    // "+ Add a subtask" style words keep their plus as a symbol only on buttons; elsewhere a plain "+" stays
    if (m[2] === '+' && !n.parentElement.closest('button, .button')) continue;
    const rest = n.nodeValue.slice(m[0].length);
    if (k) { const s = document.createElement('span'); s.className = 'nl-tm-ic'; s.innerHTML = nlTaskSym(k); n.before(s); }
    n.nodeValue = (rest && k ? '' : m[1]) + rest;
  }
  // a select's own choices can't hold an icon: the emoji just goes
  for (const o of root.querySelectorAll('option')) { const m = o.textContent.match(NL_TASK_LEAD); if (m && m[2] !== '+') o.textContent = o.textContent.slice(m[0].length); }
  // a button left with only an icon is named by its tooltip
  for (const b of root.querySelectorAll('button, a')) if (!b.textContent.trim() && !b.getAttribute('aria-label') && b.title) b.setAttribute('aria-label', b.title.replace(/^\S*\p{Extended_Pictographic}\S*\s*/u, ''));
}

// a property with no value: "+ Start" (dashed), not "Start none"
function nlTaskEmpty(root) {
  const plus = (el, words) => { if (el.dataset.nlEmpty === words) return; el.dataset.nlEmpty = words; el.innerHTML = `<span class="nl-tm-ic">${nlTaskSym('plus')}</span>${esc(words)}`; };
  for (const b of root.querySelectorAll('.tm-datetag.empty > button[data-tm-date]')) plus(b, b.dataset.tmDate === 'due_at' ? 'Due' : 'Start');
  const tag = (sel, words) => { const b = root.querySelector(sel); if (b) plus(b, words); };
  tag('.tm-tag.empty[data-tm-menu="recurrence"]', 'Repeat');
  tag('.tm-tag.empty[data-tm-menu="phase_id"]', 'Phase');
  tag('[data-tm-pct-on]', '% done');
  const proj = root.querySelector('.tm-proj');
  if (proj && /No project/.test(proj.textContent)) { proj.classList.add('empty'); plus(proj, 'Project'); }
}

function nlTaskDress() {
  const m = document.getElementById('modal');
  if (!m?.classList.contains('task-modal') || !(typeof nlOn === 'function' && nlOn())) return;
  const tm = m.querySelector('.tm'); if (!tm) return;
  nlTaskObs.disconnect();
  try {
    nlTaskEmpty(tm); nlTaskIcons(tm);
    // the head in two lines, not three: where it lives (small) over the title, the icons beside the title
    const head = tm.querySelector(':scope > .tm-head'); const title = tm.querySelector(':scope > .tm-title'); const crumb = head?.querySelector(':scope > .tm-crumb');
    if (head && title && crumb && !head.querySelector('.nl-tm-titlecol')) {
      const col = document.createElement('div'); col.className = 'nl-tm-titlecol'; head.prepend(col); col.append(crumb, title);
    }
    // the subtask box at the top of Subtasks, under its heading, with the list working down from it
    const add = tm.querySelector('#modal-add-sub'); const subHead = add?.closest('.tm-subs')?.querySelector(':scope > .tm-ph');
    if (add && subHead && subHead.nextElementSibling !== add) { const had = document.activeElement === add; subHead.after(add); if (had) add.focus({ preventScroll: true }); }
    // the main action in the footer; Delete stays quiet until hovered
    tm.querySelector('.tm-foot button.primary[data-action="close-modal"]')?.classList.add('nl-tm-done');
    // names for the controls that have none (read out, and found by the accessibility check)
    const name = (el, words) => { if (el && !el.getAttribute('aria-label')) el.setAttribute('aria-label', words); };
    name(tm.querySelector('.tm-head [data-action="close-modal"]'), 'Close');
    name(tm.querySelector('#dep-add'), 'Add a task this waits for');
    name(tm.querySelector('[data-acc-pick]'), 'Invite someone to see this task');
    for (const c of tm.querySelectorAll('.tm-sublist input[data-action="toggle-task"]')) name(c, `Done: ${c.closest('.task-line')?.querySelector('.task-title')?.textContent.trim() || 'subtask'}`);
  } finally { nlTaskObs.observe(document.getElementById('modal-body'), { childList: true, subtree: true }); }
}
const nlTaskObs = new MutationObserver(nlTaskDress);
if (document.getElementById('modal-body')) nlTaskObs.observe(document.getElementById('modal-body'), { childList: true, subtree: true });
