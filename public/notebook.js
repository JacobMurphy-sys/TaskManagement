'use strict';
// 📓 Notebook (the basic pack): your own notes — a template's form filled in (meeting notes, a day planner, a to-do
// list… or Blank, one box) — with a priority, a category and a pin; linked to other notes, tasks and meetings; and
// tasks made straight from a note (each checklist item, or all the open ones), which are ordinary tasks in the Tasks
// list, linked back to it. Only you see your notes (src/api.js, db.js's views). Saved as you type. The templates and
// their fields are the server's (src/nbtemplates.js).

let NB_TPLS = null;
const nbTemplates = async () => NB_TPLS || (NB_TPLS = await api.get('/notebook/templates'));
const nbTpl = (key) => (NB_TPLS || []).find((t) => t.key === key) || (NB_TPLS || [])[0];
const NB_KIND = { note: 'Notes', task: 'Tasks', meeting: 'Meetings' };
let NB_PEOPLE = null; // the contacts offered for a person's field (as a task's owners)
const nbPeople = async () => NB_PEOPLE || (NB_PEOPLE = await ownerOptions(null).catch(() => []));
let nbSaveTimer = null; let nbSearchTimer = null; let nbFlushNow = null;
// leaving a note with a change not yet saved: saved first (the form is still on the page then)
window.addEventListener('hashchange', () => { const f = nbFlushNow; nbFlushNow = null; if (f && nbSaveTimer) f(); });
const nbLocalDT = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

// ---- books › sections › pages (OneNote-style) --------------------------------------------------------------------
// Your notebooks down the left, the open notebook's sections as coloured tabs across the top, the section's pages (and
// their subpages, indented) beside the page that's open. Pages are dragged to another place in the list, under another
// page (as a subpage), onto a section's tab or onto a notebook. Team and Projects show the same pages by person and by
// project, across every notebook; searching looks through them all. Each person's own: no one else sees them.
const NB_SWATCH = ['#7b4fd6', '#2f80ed', '#16a085', '#e67e22', '#c0392b', '#d4a017', '#8e44ad', '#2c7a7b', '#d35400', '#5d6d7e'];
let NB_WHERE = new Map(); // a section's id → "Book › Section", for lists outside the page column
const nbWhere = (x) => NB_WHERE.get(x.section_id) || x.category || '';
const nbList = () => api.get('/notebook').then((r) => { NB_WHERE = new Map(r.books.flatMap((b) => b.sections.map((s) => [s.id, `${b.name} › ${s.name}`]))); return r; });
const nbShortDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const nbBySort = (a, b) => (b.pinned - a.pinned) || ((a.sort ?? 1e12) - (b.sort ?? 1e12)) || a.id - b.id;
// a section's pages in their order: each page, then its subpages
const nbOrdered = (notes, secId) => {
  const inSec = notes.filter((n) => n.section_id === secId); const ids = new Set(inSec.map((n) => n.id));
  return inSec.filter((n) => !n.parent_id || !ids.has(n.parent_id)).sort(nbBySort).flatMap((t) => [t, ...inSec.filter((c) => c.parent_id === t.id).sort(nbBySort)]);
};

async function renderNotebook(id, sub) {
  const f = store.get('nbFilter', { q: '', prio: '' });
  // #/notebook/person/<name>: a person's overview (Team)
  let who = null; if (id === 'person') { try { who = decodeURIComponent(sub || ''); } catch { who = sub || ''; } id = null; if (!who) { location.hash = '#/notebook'; return; } store.set('nbTab', 'team'); }
  const [list, note, , , team, person] = await Promise.all([nbList(), id && /^\d+$/.test(String(id)) ? api.get(`/notebook/${id}`).catch(() => null) : null, nbTemplates(), nbPeople(),
    api.get('/notebook/people').catch(() => ({ reports: [], profiles: [] })), who ? api.get(`/notebook/person/${encodeURIComponent(who)}`).catch(() => null) : null]);
  const books = list.books;
  const secOf = new Map(); books.forEach((b) => b.sections.forEach((s) => secOf.set(s.id, { ...s, book: b })));
  const tab = { notes: 'pages' }[store.get('nbTab', 'pages')] || (['pages', 'team', 'projects'].includes(store.get('nbTab', 'pages')) ? store.get('nbTab', 'pages') : 'pages');
  // where you are: the open page's section, else the one last open (in the notebook last open)
  let book = (note && secOf.get(note.section_id)?.book) || books.find((b) => b.id === Number(store.get('nbBook', 0))) || books[0];
  const lastSec = store.get('nbSecOf', {});
  let sec = (note && secOf.get(note.section_id)) || secOf.get(Number(lastSec[book.id])) || null;
  if (!sec || sec.book.id !== book.id) sec = secOf.get(book.sections[0].id);
  store.set('nbBook', book.id); store.set('nbSec', sec.id); store.set('nbSecOf', { ...lastSec, [book.id]: sec.id });
  const lastPage = store.get('nbLastPage', {});
  if (note && note.section_id === sec.id) store.set('nbLastPage', { ...lastPage, [sec.id]: note.id });
  const q = String(f.q || '').trim().toLowerCase();
  const match = (n) => (note && n.id === note.id && !q) || ((!f.prio || String(n.priority) === f.prio)
    && (!q || `${n.title} ${n.snippet} ${n.category || ''} ${nbWhere(n)} ${n.person || ''} ${n.project_name || ''} ${n.project_code || ''}`.toLowerCase().includes(q)));
  // a filter on (the priority, in the notebooks panel, which may be folded away): said above the list, one click to clear
  const filterBar = f.prio ? `<div class="nb-filterbar small">Only <b>${esc(PRIORITY[f.prio] || f.prio)}</b> priority pages<span class="spacer"></span><button type="button" class="link small" data-nb-clearf>Show all</button></div>` : '';
  const ordered = nbOrdered(list.notes, sec.id);
  // a section opened with no page asked for: its page last open, else its first
  if (!id && !who && tab === 'pages' && !q) {
    const go = ordered.find((n) => n.id === lastPage[sec.id]) || ordered.find(match);
    if (go) { location.replace(`#/notebook/${go.id}`); return; }
  }
  // fold: a page with subpages in the tree ({ kids, open }: its arrow, and how many are hidden while shut); pad: room for
  // the arrow on a page without one, in a section where some have one (so the titles line up)
  const pageRow = (n, where = false, fold = null, pad = false) => `<a class="nb-page ${n.parent_id && !where ? 'sub' : ''} ${where ? 'where' : ''} ${note && note.id === n.id ? 'on' : ''}" href="#/notebook/${n.id}" draggable="${where || n.can_move === false ? 'false' : 'true'}" data-page="${n.id}" title="${esc(n.title)} · ${esc(nbShortDate(n.updated_at))}">
      <span class="nb-page-top">${fold ? chev(`p${n.id}`, fold.open) : pad && !n.parent_id ? '<span class="nb-chev-sp"></span>' : ''}<span class="nb-page-t">${esc(n.title)}</span>${fold && !fold.open ? `<span class="nb-count" title="${fold.kids} subpage${fold.kids === 1 ? '' : 's'} folded away">${fold.kids}</span>` : ''}${n.pinned ? '<span class="nb-pin" title="Pinned">●</span>' : ''}${n.priority !== 2 ? prioPill(n.priority) : ''}</span>
      ${where ? `<span class="nb-page-d small muted"><span class="nb-dot" style="--sec:${esc(secOf.get(n.section_id)?.color || '#999')}"></span>${esc(nbWhere(n))} · ${esc(nbShortDate(n.updated_at))}</span>` : ''}</a>`;
  // ---- the tree, as OneNote: notebooks › sections › pages (› subpages), each folding open. The open notebook and
  // section are always open; any other is opened or closed by its arrow, and stays so (remembered)
  const fold = store.get('nbTree', {});
  const isOpen = (k, dflt) => (k in fold ? !!fold[k] : dflt);
  const count = (b) => list.notes.filter((n) => b.sections.some((s) => s.id === n.section_id)).length;
  const chev = (k, open) => `<button type="button" class="nb-chev ${open ? 'open' : ''}" data-fold="${k}" aria-expanded="${open}" title="${open ? 'Close' : 'Open'}">›</button>`;
  const secTree = (b, x) => {
    const open = isOpen(`s${x.id}`, x.id === sec.id); const mine = nbOrdered(list.notes, x.id); const ro = x.role === 'read';
    // a page's subpages fold away under it as a section's pages do (open unless folded; the page open now keeps its page open)
    const kids = new Map(); for (const n of mine) if (n.parent_id) kids.set(n.parent_id, (kids.get(n.parent_id) || 0) + 1);
    const pageOpen = (pid) => isOpen(`p${pid}`, true) || (note && note.parent_id === pid);
    const shown = mine.filter(match).filter((n) => !n.parent_id || !kids.has(n.parent_id) || pageOpen(n.parent_id) || (note && note.id === n.id));
    return `<div class="nb-tnode">
      <div class="nb-tsec ${x.id === sec.id ? 'on' : ''}" data-sec="${x.id}" draggable="${b.shared_with_me ? 'false' : 'true'}" style="--sec:${esc(x.color || NB_SWATCH[1])}" title="${esc(x.name)}${b.shared_with_me ? ` — shared by ${esc(x.from)}${ro ? ', to read' : ''}` : x.shared ? ' — shared' : ''}">
        ${chev(`s${x.id}`, open)}<span class="nb-tsec-bar"></span><span class="nb-tsec-n">${esc(x.name)}</span>${x.shared ? '<span class="nb-shared-dot" title="Shared"></span>' : ''}${ro ? '<span class="small muted" title="Shared with you to read">read</span>' : ''}
        <span class="nb-count">${mine.length}</span>
        ${ro ? '' : `<button type="button" class="icon nb-plus" data-newpage="${x.id}" title="A new page in ${esc(x.name)}">＋</button>`}
        ${b.shared_with_me ? '' : `<button type="button" class="icon nb-more" data-sec-edit="${x.id}" title="Rename, colour, move, share or delete this section">⋯</button>`}</div>
      ${open ? `<div class="nb-pagelist" data-sec-list="${x.id}">${shown.map((n) => pageRow(n, false, kids.has(n.id) ? { kids: kids.get(n.id), open: pageOpen(n.id) } : null, kids.size > 0)).join('') || `<div class="nb-tempty small muted">${mine.length ? `No page matches the filter. <button type="button" class="link small" data-nb-clearf>Show all ${mine.length}</button>` : 'No pages.'}</div>`}</div>` : ''}</div>`;
  };
  const bookTree = (b) => {
    const open = isOpen(`b${b.id}`, b.id === book.id); const inn = !!b.shared_with_me;
    return `<div class="nb-tnode nb-tbook">
      <div class="nb-book ${inn ? 'nb-book-in' : ''} ${b.id === book.id ? 'on' : ''}" data-book="${b.id}" draggable="${inn ? 'false' : 'true'}" style="--bk:${esc(b.color || NB_SWATCH[0])}" title="${esc(b.name)}${inn ? ` — shared by ${esc(b.from)}${b.role === 'read' ? ', to read' : ''}` : nbSharedOut(b) ? ' — shared' : ''}">
        ${chev(`b${b.id}`, open)}<span class="nb-book-ic"></span><span class="nb-book-n">${esc(b.name)}${inn ? `<span class="nb-from">${b.single ? '' : `${esc(b.from)} · `}${b.role === 'read' ? 'read only' : 'can edit'}</span>` : ''}</span>
        ${nbSharedOut(b) ? '<span class="nb-shared" title="Shared with others (the notebook or a section of it)">Shared</span>' : ''}<span class="nb-count">${count(b)}</span>
        ${inn ? '' : `<button type="button" class="icon nb-more" data-book-edit="${b.id}" title="Rename, colour, share or delete this notebook">⋯</button>`}</div>
      ${open ? `<div class="nb-tsecs">${b.sections.map((x) => secTree(b, x)).join('')}</div>` : ''}</div>`;
  };
  const viewTabs = `<div class="seg nb-tabs" role="tablist">${[['pages', 'Notebooks'], ['team', 'Team'], ['projects', 'Projects']].map(([k, l]) => `<button type="button" role="tab" data-nb-tab="${k}" class="${tab === k ? 'on' : ''}" title="${{ pages: 'Your notebooks, sections and pages', team: 'Pages by the person they\'re about, across your notebooks', projects: 'Pages by project, across your notebooks' }[k]}">${l}</button>`).join('')}</div>`;
  const tree = tab === 'pages'
    ? (q ? `<div class="nb-booklabel small muted">Found in all your notebooks</div><div class="nb-found">${list.notes.filter(match).map((n) => pageRow(n, true)).join('') || '<div class="empty small">No page matches.</div>'}</div>`
      : `${filterBar}<div class="nb-books nb-tree">${books.filter((b) => !b.shared_with_me).map(bookTree).join('')}</div>
        ${books.some((b) => b.shared_with_me) ? `<div class="nb-booklabel small muted">Shared with you</div><div class="nb-books nb-tree">${books.filter((b) => b.shared_with_me).map(bookTree).join('')}</div>` : ''}`)
    : `${tab === 'team' ? `<div class="row nb-findp"><input type="search" list="nb-people" id="nb-person" placeholder="Someone's overview…" title="Open the overview of anyone: type or pick a name, then Enter"><datalist id="nb-people">${(NB_PEOPLE || []).map((x) => `<option value="${esc(x.name || x)}">`).join('')}</datalist></div>` : ''}
      <div class="nb-list">${nbFolders(list.notes.filter(match), tab, note, (n) => pageRow(n, true), !!q, { team, who: person?.person || who }) || '<div class="empty small">No pages yet.</div>'}</div>`;
  // folded away: a strip of the notebooks' icons
  const strip = `<div class="nb-books nb-strip">${books.map((b) => `<div class="nb-book ${b.id === book.id ? 'on' : ''}" data-book="${b.id}" draggable="false" style="--bk:${esc(b.color || NB_SWATCH[0])}" title="${esc(b.name)}"><span class="nb-book-ic"></span></div>`).join('')}</div>`;
  const shut = !!store.get('nbNavShut', false); // the notebooks panel folded to a strip of their icons (remembered)
  main().innerHTML = `<div class="nb nb-one nb-treed ${shut ? 'nav-shut' : ''}">
    <aside class="nb-nav card">
      <div class="row nb-navtop" style="gap:6px;align-items:center"><h2 style="margin:0">Notebook</h2><span class="spacer"></span><button type="button" class="small primary" id="nb-new" title="A new notebook, or a new section in one of your notebooks">＋ New</button><button type="button" class="small" id="nb-export" title="Download pages as a PDF or a Word document">Export</button>
        <button type="button" class="small nb-navtoggle ${shut ? 'primary' : ''}" id="nb-navtoggle" title="${shut ? `Show the notebooks panel${f.prio || f.q ? ' (a filter is on)' : ''}` : 'Hide the notebooks panel, for more room for the page'}" aria-expanded="${!shut}">${shut ? '<span class="nb-nt-ic">»</span>' : '<span class="nb-nt-ic">«</span> Hide'}</button></div>
      ${shut ? strip : `<div class="row nb-navf"><input type="search" id="nb-q" placeholder="Search notebooks…" title="Searches every notebook and section" value="${esc(f.q)}">
        <select id="nb-prio" title="Priority"><option value="">Any priority</option>${[4, 3, 2, 1].map((p) => `<option value="${p}" ${String(p) === f.prio ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select></div>
      ${viewTabs}
      <div class="nb-tscroll">${tree}</div>
      <p class="small muted nb-navfoot">${books.some((b) => nbSharedOut(b)) ? 'Only you see your notebooks, apart from what you share (marked Shared).' : 'Only you see your notebooks, unless you share one (⋯).'}</p>`}
    </aside>
    <section class="nb-work"><div class="nb-main">${person ? nbPersonView(person) : who ? '<div class="card empty">That person couldn\'t be opened.</div>' : note ? nbEditor(note, list.categories)
      : `<div class="card empty">${id ? 'That page isn\'t there (or isn\'t yours).' : tab === 'team' ? 'Pick a page, or a person\'s name for their overview.' : sec.role === 'read' ? 'No pages in this section yet.' : `<b>${esc(sec.name)}</b> has no pages yet. <button type="button" class="nb-soft small" data-newpage="${sec.id}">＋ Page</button>`}</div>`}</div></section></div>`;
  const redraw = () => (location.hash === '#/notebook' ? renderNotebook() : (location.hash = '#/notebook'));
  const setF = (k, v) => { store.set('nbFilter', { ...f, [k]: v }); renderNotebook(id, sub); };
  if ($('#nb-q')) $('#nb-q').oninput = (e) => { clearTimeout(nbSearchTimer); const v = e.target.value; nbSearchTimer = setTimeout(() => { if ($('#nb-q')?.value === v) { store.set('nbFilter', { ...store.get('nbFilter', f), q: v }); renderNotebook(id, sub).then(() => { const el = $('#nb-q'); if (el) { el.focus(); el.setSelectionRange(v.length, v.length); } }); } }, 250); };
  if ($('#nb-prio')) $('#nb-prio').onchange = (e) => setF('prio', e.target.value);
  $$('[data-nb-clearf]').forEach((b) => { b.onclick = () => { store.set('nbFilter', { ...f, prio: '' }); renderNotebook(id, sub); }; });
  $('#nb-navtoggle').onclick = () => { store.set('nbNavShut', !shut); renderNotebook(id, sub); };
  $$('[data-newpage]').forEach((b) => { b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); nbNewDialog({ section_id: Number(b.dataset.newpage) }); }; });
  const findP = $('#nb-person'); if (findP) findP.onkeydown = (e) => { if (e.key === 'Enter' && findP.value.trim()) location.hash = `#/notebook/person/${encodeURIComponent(findP.value.trim())}`; };
  $$('[data-nb-tab]').forEach((b) => { b.onclick = () => { store.set('nbTab', b.dataset.nbTab); renderNotebook(id, sub); }; });
  $$('.nb-folder').forEach((d) => { d.addEventListener('toggle', () => { if (d.open) nbOpenNow.add(d.dataset.key); else nbOpenNow.delete(d.dataset.key); }); });
  $('#nb-export').onclick = () => nbExportDialog(list.notes, note ? [note.id] : []);
  // a notebook's or a section's arrow: open or close it, nothing else
  $$('[data-fold]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); e.preventDefault(); /* (a page's arrow sits in its link) */ const k = b.dataset.fold; store.set('nbTree', { ...store.get('nbTree', {}), [k]: !b.classList.contains('open') }); renderNotebook(id, sub); }; });
  // a notebook: open it (its section and page last open), or, the open one, fold it
  $$('[data-book]').forEach((el) => { el.onclick = (e) => { if (e.target.closest('[data-book-edit],[data-fold]')) return; const bid = Number(el.dataset.book);
    if (bid === book.id && !shut) { store.set('nbTree', { ...store.get('nbTree', {}), [`b${bid}`]: !isOpen(`b${bid}`, true) }); renderNotebook(id, sub); return; }
    store.set('nbBook', bid); store.set('nbTree', { ...store.get('nbTree', {}), [`b${bid}`]: true }); if (tab !== 'pages') store.set('nbTab', 'pages'); redraw(); }; });
  $$('[data-book-edit]').forEach((el) => { el.onclick = (e) => { e.stopPropagation(); const b = books.find((x) => x.id === Number(el.dataset.bookEdit)); nbBookDialog(b, count(b), books); }; });
  // a section: open it (its page last open), or, the open one, fold its pages
  $$('[data-sec]').forEach((el) => {
    el.onclick = (e) => { if (e.target.closest('[data-sec-edit],[data-newpage],[data-fold]')) return; const sid = Number(el.dataset.sec); const x = secOf.get(sid);
      if (sid === sec.id && !q) { store.set('nbTree', { ...store.get('nbTree', {}), [`s${sid}`]: !isOpen(`s${sid}`, true) }); renderNotebook(id, sub); return; }
      store.set('nbBook', x.book.id); store.set('nbSecOf', { ...store.get('nbSecOf', {}), [x.book.id]: sid }); store.set('nbTree', { ...store.get('nbTree', {}), [`s${sid}`]: true });
      if (q) store.set('nbFilter', { ...f, q: '' }); redraw(); };
    el.ondblclick = (e) => { if (!e.target.closest('button') && !secOf.get(Number(el.dataset.sec)).book.shared_with_me) nbSectionDialog(secOf.get(Number(el.dataset.sec)), books, list.notes); };
  });
  $$('[data-sec-edit]').forEach((el) => { el.onclick = (e) => { e.stopPropagation(); nbSectionDialog(secOf.get(Number(el.dataset.secEdit)), books, list.notes); }; });
  if ($('#nb-new')) $('#nb-new').onclick = () => nbAddDialog(books, book, redraw);
  nbDrag({ notes: list.notes, sec, books, ordered, reload: () => renderNotebook(id, sub) });
  if (note) nbWire(note);
  if (person) nbPersonWire(person);
}

// + New, at the top of the notebooks panel: a notebook, or a section in one of your notebooks, put where you choose
// (at the end, at the top or after a section; sections can still be dragged about afterwards)
function nbAddDialog(books, cur, redraw) {
  const own = books.filter((b) => !b.shared_with_me);
  let kind = store.get('nbAddKind', 'section'); if (!own.length) kind = 'book';
  openModal(`<div class="modal-head"><h2 style="margin:0">New</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="nb-af">
      <span class="seg" role="group" aria-label="What to make"><button type="button" data-nba-kind="section">Section</button><button type="button" data-nba-kind="book">Notebook</button></span>
      <label class="f" style="margin-top:10px"><span id="nba-namel">Name</span><input type="text" name="name" maxlength="80" required autocomplete="off"></label>
      <div id="nba-sec">
        <label class="f">In the notebook<select name="book">${own.map((b) => `<option value="${b.id}" ${cur && b.id === cur.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
        <label class="f">Where<select name="place"></select></label>
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:10px"><button type="submit" class="primary">Make it</button></div></form>`);
  const form = $('#nb-af');
  const places = () => { const b = own.find((x) => x.id === Number(form.book.value)); if (!b) return;
    form.place.innerHTML = `<option value="end">At the end</option>${b.sections.length ? '<option value="top">At the top</option>' : ''}${b.sections.slice(0, -1).map((x) => `<option value="${x.id}">After ${esc(x.name)}</option>`).join('')}`; };
  const draw = () => { $$('[data-nba-kind]').forEach((x) => x.classList.toggle('on', x.dataset.nbaKind === kind)); $('#nba-sec').hidden = kind !== 'section';
    form.name.placeholder = kind === 'section' ? 'e.g. Meetings' : 'e.g. Work'; };
  $$('[data-nba-kind]').forEach((x) => { x.onclick = () => { if (x.dataset.nbaKind === 'section' && !own.length) return; kind = x.dataset.nbaKind; store.set('nbAddKind', kind); draw(); form.name.focus(); }; });
  form.book.onchange = places; places(); draw(); form.name.focus();
  form.onsubmit = async (e) => { e.preventDefault(); const name = form.name.value.trim(); if (!name) return;
    try {
      if (kind === 'book') { const r = await api.post('/notebook/books', { name }); store.set('nbBook', r.id); closeModal(); redraw(); return; }
      const b = own.find((x) => x.id === Number(form.book.value)); const r = await api.post('/notebook/sections', { book_id: b.id, name });
      const list = b.sections; const p = form.place.value; // (made at the end: moved if it goes elsewhere)
      if (p !== 'end' && list.length) { const k = p === 'top' ? 0 : list.findIndex((x) => x.id === Number(p)) + 1;
        if (k < list.length) await api.patch(`/notebook/sections/${r.id}`, { sort: k > 0 ? (list[k - 1].sort + list[k].sort) / 2 : list[0].sort - 1 }); }
      store.set('nbBook', b.id); store.set('nbSecOf', { ...store.get('nbSecOf', {}), [b.id]: r.id }); store.set('nbTree', { ...store.get('nbTree', {}), [`b${b.id}`]: true });
      closeModal(); redraw();
    } catch (err) { toast(err.message, 'error'); } };
}

const nbSwatches = (cur) => `<div class="nb-swatches">${NB_SWATCH.map((c) => `<button type="button" class="nb-sw ${c === cur ? 'on' : ''}" data-sw="${c}" style="--sw:${c}" title="This colour"></button>`).join('')}</div>`;
const nbSwatchWire = () => { let v = $('.nb-sw.on')?.dataset.sw || null; $$('[data-sw]').forEach((b) => { b.onclick = () => { $$('[data-sw]').forEach((x) => x.classList.toggle('on', x === b)); v = b.dataset.sw; }; }); return () => v; };
// 🤝 shared out: the notebook, or a section of it
const nbSharedOut = (b) => !b.shared_with_me && (b.shared > 0 || b.sections.some((x) => x.shared > 0));
function nbBookDialog(b, pages, books) {
  openModal(`<div class="modal-head"><h2 style="margin:0">Notebook</h2><span class="spacer"></span><button type="button" class="small" id="nb-bshare">Share…</button><button class="icon" data-action="close-modal">✕</button></div>
    <form id="nb-bf"><label class="f">Name<input type="text" name="name" value="${esc(b.name)}" maxlength="80" required></label>
      <div class="nb-flabel" style="margin-top:10px">Colour</div>${nbSwatches(b.color)}
      <div class="row" style="justify-content:space-between;margin-top:14px"><button type="button" class="small danger" id="nb-bdel" ${books.length < 2 ? 'disabled title="Your last notebook can\'t be deleted"' : ''}>Delete the notebook</button><button type="submit" class="primary">Save</button></div></form>`);
  const color = nbSwatchWire();
  $('#nb-bshare').onclick = () => nbShareDialog('book', b, b);
  $('#nb-bf').onsubmit = async (e) => { e.preventDefault(); try { await api.patch(`/notebook/books/${b.id}`, { name: e.target.name.value, color: color() }); closeModal(); renderNotebook(); } catch (err) { toast(err.message, 'error'); } };
  $('#nb-bdel').onclick = async () => {
    if (!confirm(pages ? `Delete “${b.name}” and its ${pages} page${pages === 1 ? '' : 's'}? The tasks made from them stay in your Tasks list. This can't be undone.` : `Delete “${b.name}”?`)) return;
    try { await api.del(`/notebook/books/${b.id}?pages=delete`); closeModal(); store.set('nbBook', 0); location.hash = '#/notebook'; renderNotebook(); } catch (err) { toast(err.message, 'error'); }
  };
}
function nbSectionDialog(s, books, notes) {
  const pages = notes.filter((n) => n.section_id === s.id).length; const book = books.find((b) => b.sections.some((x) => x.id === s.id));
  const others = books.filter((b) => !b.shared_with_me).flatMap((b) => b.sections.filter((x) => x.id !== s.id).map((x) => ({ id: x.id, label: `${b.name} › ${x.name}` })));
  openModal(`<div class="modal-head"><h2 style="margin:0">Section</h2><span class="spacer"></span><button type="button" class="small" id="nb-sshare">Share…</button><button class="icon" data-action="close-modal">✕</button></div>
    <form id="nb-sf"><label class="f">Name<input type="text" name="name" value="${esc(s.name)}" maxlength="80" required></label>
      <div class="nb-flabel" style="margin-top:10px">Colour</div>${nbSwatches(s.color)}
      <label class="f" style="margin-top:10px">In the notebook<select name="book_id">${books.filter((b) => !b.shared_with_me).map((b) => `<option value="${b.id}" ${b.id === book.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <div class="row" style="justify-content:flex-end;margin-top:12px"><button type="submit" class="primary">Save</button></div></form>
    <div class="nb-secdel"><div class="nb-flabel">Delete the section</div>
      ${book.sections.length < 2 ? '<p class="small muted" style="margin:4px 0 0">A notebook keeps at least one section: delete the notebook instead, or add another section first.</p>'
        : pages ? `<p class="small muted" style="margin:4px 0 6px">It holds ${pages} page${pages === 1 ? '' : 's'}.</p>
          <div class="row" style="gap:6px;flex-wrap:wrap"><select id="nb-sdel-to">${others.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join('')}</select><button type="button" class="small" id="nb-sdel-move">Move them there, delete the section</button>
          <button type="button" class="small danger" id="nb-sdel-all">Delete it with its pages</button></div>`
          : '<button type="button" class="small danger" id="nb-sdel-all">Delete the section</button>'}</div>`);
  const color = nbSwatchWire();
  const gone = () => { closeModal(); location.hash = '#/notebook'; renderNotebook(); };
  $('#nb-sshare').onclick = () => nbShareDialog('section', s, book);
  $('#nb-sf').onsubmit = async (e) => { e.preventDefault(); const bid = Number(e.target.book_id.value);
    try { await api.patch(`/notebook/sections/${s.id}`, { name: e.target.name.value, color: color(), ...(bid !== book.id ? { book_id: bid } : {}) }); if (bid !== book.id) { store.set('nbBook', bid); store.set('nbSecOf', { ...store.get('nbSecOf', {}), [bid]: s.id }); } closeModal(); renderNotebook(); } catch (err) { toast(err.message, 'error'); } };
  if ($('#nb-sdel-move')) $('#nb-sdel-move').onclick = async () => { try { await api.del(`/notebook/sections/${s.id}?move_to=${$('#nb-sdel-to').value}`); toast('Section deleted, its pages moved'); gone(); } catch (err) { toast(err.message, 'error'); } };
  if ($('#nb-sdel-all')) $('#nb-sdel-all').onclick = async () => {
    if (!confirm(pages ? `Delete “${s.name}” and its ${pages} page${pages === 1 ? '' : 's'}? The tasks made from them stay. This can't be undone.` : `Delete “${s.name}”?`)) return;
    try { await api.del(`/notebook/sections/${s.id}?pages=delete`); toast('Section deleted'); gone(); } catch (err) { toast(err.message, 'error'); }
  };
}
// a page moved by hand: to a notebook, a section, and under a page or not
async function nbMoveDialog(n) {
  const list = await nbList(); const books = list.books;
  const cur = books.find((b) => b.sections.some((s) => s.id === n.section_id)) || books[0];
  const hasSubs = list.notes.some((x) => x.parent_id === n.id);
  openModal(`<div class="modal-head"><h2 style="margin:0">Move “${esc(n.title)}”</h2><button class="icon" data-action="close-modal">✕</button></div>
    <form id="nb-mf" class="form-grid"><label class="f">Notebook<select name="book">${books.filter((b) => b.sections.some((x) => x.role !== 'read')).map((b) => `<option value="${b.id}" ${b.id === cur.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
      <label class="f">Section<select name="section"></select></label>
      <label class="f full">Under the page<select name="parent" ${hasSubs ? 'disabled title="It has subpages of its own, so it stays a page"' : ''}></select></label>
      ${hasSubs ? '<p class="small muted full" style="margin:0">Its subpages move with it.</p>' : ''}
      <div class="full row" style="justify-content:flex-end"><button type="submit" class="primary">Move</button></div></form>`);
  const form = $('#nb-mf');
  const fill = (keepSec) => {
    const b = books.find((x) => x.id === Number(form.book.value));
    form.section.innerHTML = b.sections.filter((s) => s.role !== 'read').map((s) => `<option value="${s.id}" ${s.id === (keepSec || n.section_id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    const tops = nbOrdered(list.notes, Number(form.section.value)).filter((x) => !x.parent_id && x.id !== n.id);
    form.parent.innerHTML = `<option value="">— none: a page of its own</option>${tops.map((x) => `<option value="${x.id}" ${x.id === n.parent_id ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}`;
  };
  form.book.onchange = () => fill(); form.section.onchange = () => fill(Number(form.section.value)); fill();
  form.onsubmit = async (e) => { e.preventDefault(); const sid = Number(form.section.value); const pid = Number(form.parent.value) || null;
    const sibs = list.notes.filter((x) => x.section_id === sid && x.id !== n.id && (pid ? x.parent_id === pid : !x.parent_id));
    try { await api.patch(`/notebook/${n.id}`, { section_id: sid, parent_id: pid, sort: Math.max(0, ...sibs.map((x) => x.sort || 0)) + 1 }); closeModal(); toast('Moved'); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
}

// ---- dragging: pages to a place, under a page, onto a section or a notebook; sections and notebooks into order ----
function nbDrag({ notes, sec, books, ordered, reload }) {
  let drag = null; // { kind: 'page' | 'sec' | 'book', id }
  const byId = (id) => notes.find((n) => n.id === id);
  const clear = () => $$('.drop-before,.drop-into,.drop-on').forEach((el) => el.classList.remove('drop-before', 'drop-into', 'drop-on'));
  const secRole = new Map(books.flatMap((b) => b.sections.map((x) => [x.id, x.role || 'own'])));
  const move = async (id, body) => { if (secRole.get(body.section_id) === 'read') { toast('That section is shared with you to read only', 'error'); return; } try { await api.patch(`/notebook/${id}`, body); reload(); } catch (err) { toast(err.message, 'error'); reload(); } };
  const endOf = (sid, pid = null) => Math.max(0, ...notes.filter((x) => x.section_id === sid && (pid ? x.parent_id === pid : !x.parent_id)).map((x) => x.sort || 0)) + 1;
  const start = (kind, id) => (e) => { drag = { kind, id }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(id)); } catch { /* old browsers */ } e.currentTarget.classList.add('dragging'); };
  const end = (e) => { e.currentTarget.classList.remove('dragging'); clear(); drag = null; };
  // where on a page row: the top half places it before; the bottom half puts it under (a top page, for a page without subpages)
  const pageSpot = (row, e) => { const t = byId(Number(row.dataset.page)); const p = byId(drag.id); const r = row.getBoundingClientRect();
    const into = e.clientY > r.top + r.height / 2 && t && !t.parent_id && t.id !== p.id && !notes.some((x) => x.parent_id === p.id);
    return { t, into }; };
  $$('.nb-pagelist [data-page]').forEach((row) => {
    row.addEventListener('dragstart', start('page', Number(row.dataset.page))); row.addEventListener('dragend', end);
    row.addEventListener('dragover', (e) => { if (drag?.kind !== 'page' || Number(row.dataset.page) === drag.id) return; e.preventDefault(); clear(); row.classList.add(pageSpot(row, e).into ? 'drop-into' : 'drop-before'); });
    row.addEventListener('dragleave', () => row.classList.remove('drop-before', 'drop-into'));
    row.addEventListener('drop', (e) => {
      if (drag?.kind !== 'page' || Number(row.dataset.page) === drag.id) return; e.preventDefault(); e.stopPropagation();
      const { t, into } = pageSpot(row, e); const id = drag.id; clear();
      if (into) { move(id, { section_id: t.section_id, parent_id: t.id, sort: endOf(t.section_id, t.id) }); return; }
      // before it, among its siblings
      const sibs = nbOrdered(notes, t.section_id).filter((x) => (x.parent_id || null) === (t.parent_id || null) && x.id !== id); const k = sibs.findIndex((x) => x.id === t.id);
      const before = sibs[k - 1]; const sort = before ? ((before.sort ?? 0) + (t.sort ?? 0)) / 2 : (t.sort ?? 1) - 1;
      move(id, { section_id: t.section_id, parent_id: t.parent_id || null, sort });
    });
  });
  $$('.nb-pagelist[data-sec-list]').forEach((listEl) => { const sid = Number(listEl.dataset.secList);
    listEl.addEventListener('dragover', (e) => { if (drag?.kind === 'page' && e.target === listEl) e.preventDefault(); });
    listEl.addEventListener('drop', (e) => { if (drag?.kind !== 'page' || e.target !== listEl) return; e.preventDefault(); move(drag.id, { section_id: sid, parent_id: null, sort: endOf(sid) }); });
  });
  // a section: a page dropped on it goes there (at the end); a section dropped on another goes before it
  $$('[data-sec]').forEach((tabEl) => {
    const sid = Number(tabEl.dataset.sec);
    tabEl.addEventListener('dragstart', start('sec', sid)); tabEl.addEventListener('dragend', end);
    tabEl.addEventListener('dragover', (e) => { if (!drag || (drag.kind === 'sec' && drag.id === sid) || drag.kind === 'book') return; e.preventDefault(); clear(); tabEl.classList.add(drag.kind === 'page' ? 'drop-on' : 'drop-before'); });
    tabEl.addEventListener('dragleave', () => tabEl.classList.remove('drop-on', 'drop-before'));
    tabEl.addEventListener('drop', async (e) => {
      if (!drag) return; e.preventDefault(); clear();
      if (drag.kind === 'page') { if (byId(drag.id)?.section_id === sid) return; move(drag.id, { section_id: sid, parent_id: null, sort: endOf(sid) }); toast('Moved'); return; }
      if (drag.kind !== 'sec' || drag.id === sid) return;
      const bk = books.find((b) => b.sections.some((s) => s.id === sid)); if (bk.shared_with_me) return; const list = bk.sections.filter((s) => s.id !== drag.id); const k = list.findIndex((s) => s.id === sid);
      const sort = k > 0 ? (list[k - 1].sort + list[k].sort) / 2 : list[k].sort - 1;
      try { await api.patch(`/notebook/sections/${drag.id}`, { sort, ...(books.find((b) => b.sections.some((s) => s.id === drag.id)).id !== bk.id ? { book_id: bk.id } : {}) }); reload(); } catch (err) { toast(err.message, 'error'); }
    });
  });
  // a notebook: a page dropped on it goes to its first section; a section, to it; a notebook before it
  $$('[data-book]').forEach((el) => {
    const bid = Number(el.dataset.book);
    el.addEventListener('dragstart', start('book', bid)); el.addEventListener('dragend', end);
    el.addEventListener('dragover', (e) => { if (!drag || (drag.kind === 'book' && drag.id === bid)) return; e.preventDefault(); clear(); el.classList.add(drag.kind === 'book' ? 'drop-before' : 'drop-on'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop-on', 'drop-before'));
    el.addEventListener('drop', async (e) => {
      if (!drag) return; e.preventDefault(); clear(); const b = books.find((x) => x.id === bid);
      if (b.shared_with_me && drag.kind !== 'page') return;
      try {
        if (drag.kind === 'page') { const sid = (b.sections.find((x) => x.role !== 'read') || b.sections[0]).id; if (byId(drag.id)?.section_id === sid) return; await api.patch(`/notebook/${drag.id}`, { section_id: sid, parent_id: null, sort: endOf(sid) }); toast(`Moved to ${b.name}`); }
        else if (drag.kind === 'sec') { await api.patch(`/notebook/sections/${drag.id}`, { book_id: bid }); toast(`Section moved to ${b.name}`); }
        else { const list = books.filter((x) => x.id !== drag.id); const k = list.findIndex((x) => x.id === bid); await api.patch(`/notebook/books/${drag.id}`, { sort: k > 0 ? (list[k - 1].sort + list[k].sort) / 2 : list[k].sort - 1 }); }
        reload();
      } catch (err) { toast(err.message, 'error'); reload(); }
    });
  });
}

// Team / Projects: the notes in a folder each, by person or by project, A to Z (those without one in a last folder).
// The folders start closed: each is opened by hand, and stays open while you're in the Notebook (opening a note, saving,
// changing a filter). Coming back to the Notebook from elsewhere, they're all closed again. While searching, the folders
// with a match are open (or the matches would be hidden).
const nbOpenNow = new Set();
try { store.set('nbOpen', null); } catch { /* storage unavailable */ } // (they used to be remembered)
window.addEventListener('hashchange', (e) => { if (!/#\/notebook(\/|$)/.test(new URL(e.oldURL).hash)) nbOpenNow.clear(); });
function nbFolders(notes, tab, open, item, searching = false, { team = null, who = null } = {}) {
  const keyOf = (n) => (tab === 'team' ? (n.person ? `p:${n.person.toLowerCase()}` : '') : (n.project_ref ? `j:${n.project_ref}` : ''));
  const groups = new Map();
  for (const n of notes) { const k = keyOf(n); if (!groups.has(k)) groups.set(k, { key: k, label: tab === 'team' ? n.person : (n.project_name || 'A project you can no longer see'), code: tab === 'projects' ? n.project_code : '', notes: [] }); groups.get(k).notes.push(n); }
  const mine = new Set((team?.reports || []).map((p) => p.toLowerCase())); const kept = new Set((team?.profiles || []).map((p) => p.person.toLowerCase()));
  if (tab === 'team' && !searching) for (const p of [...(team?.reports || []), ...(team?.profiles || []).map((x) => x.person)]) { const k = `p:${p.toLowerCase()}`; if (!groups.has(k)) groups.set(k, { key: k, label: p, notes: [] }); }
  const none = groups.get(''); groups.delete('');
  const list = [...groups.values()].sort((a, b) => String(a.label).localeCompare(String(b.label)));
  if (none) list.push({ ...none, label: tab === 'team' ? 'No person' : 'No project', none: true });
  return list.map((g) => { const fk = `${tab}:${g.key || 'none'}`; const isOpen = searching || nbOpenNow.has(fk);
    const pk = String(g.label || '').toLowerCase(); const here = tab === 'team' && !g.none && who && pk === String(who).toLowerCase();
    const name = tab === 'team' && !g.none ? `<a class="nb-pname" href="#/notebook/person/${encodeURIComponent(g.label)}" title="${esc(g.label)}'s overview: objectives, to-dos with them, next review">${esc(g.label)}</a>${mine.has(pk) ? '<span class="nb-tag" title="Reports to you in the org chart">Your team</span>' : ''}${kept.has(pk) ? '<span class="nb-kept" title="You keep an overview of them"></span>' : ''}` : `<b>${esc(g.label)}</b>`;
    return `<details class="nb-folder ${g.none ? 'none' : ''} ${here ? 'here' : ''}" data-key="${esc(fk)}" ${isOpen || here ? 'open' : ''}><summary>${tab === 'team' && !g.none ? personDot(g.label) : ''}${name}${g.code ? ` <span class="small muted">${esc(g.code)}</span>` : ''}<span class="spacer"></span><span class="nb-count">${g.notes.length}</span></summary>
      <div class="nb-folder-in">${g.notes.map(item).join('') || '<div class="small muted" style="padding:4px 6px">No notes about them yet.</div>'}</div></details>`; }).join('');
}

// ---- the form: a field each, as its template has them ----------------------------------------------------------
const nbRow = {
  checklist: (key, it, n, k) => { const t = it.task_id ? n.tasks.find((x) => x.id === it.task_id) : null;
    return `<div class="nb-frow ${it.done ? 'done' : ''}" data-row data-task="${it.task_id || ''}"><input type="checkbox" data-done ${it.done ? 'checked' : ''} title="Done">
      <input type="text" data-li value="${esc(it.text || '')}" placeholder="Something to do…" title="Add !high or a date like @tomorrow, and its task gets them">
      ${it.task_id ? (t ? `<a href="#" class="nb-ftask ${t.status === 'done' ? 'done' : ''}" data-action="open-task" data-id="${t.id}" title="The task made from it — ${esc(t.title)}">Task${t.status === 'done' ? ' (done)' : ''}</a>` : '<span class="small muted" title="The task made from it is gone, or not yours to see">task</span>')
        : `<button type="button" class="small nb-mktask" data-mktask="${key}:${k}" title="Make this a task in your Tasks list, linked to this note">Make task</button>`}
      <button type="button" class="icon" data-rm title="Remove">✕</button></div>`; },
  schedule: (key, r) => `<div class="nb-frow" data-row><input type="time" data-time value="${esc(r.time || '')}"><input type="text" data-what value="${esc(r.what || '')}" placeholder="…"><button type="button" class="icon" data-rm title="Remove">✕</button></div>`,
};
function nbField(fd, v, n) {
  const lab = `<div class="nb-flabel">${esc(fd.label)}</div>`;
  if (fd.kind === 'text') return `<label class="nb-field">${lab}<input type="text" data-f="${fd.key}" value="${esc(v || '')}" placeholder="${esc(fd.placeholder || '')}"></label>`;
  // a box with formatting (the meeting notes' editor) and a person's field (the contacts, as a task's owners): set up by nbWire
  if (fd.kind === 'rich') return `<div class="nb-field nb-wide">${lab}<div class="rt nb-rich" data-rich="${fd.key}" style="--nb-rows:${fd.rows || 4}"></div></div>`;
  if (fd.kind === 'people') return `<div class="nb-field">${lab}<div class="nb-people" data-people="${fd.key}"></div></div>`;
  if (fd.kind === 'date') return `<label class="nb-field">${lab}<input type="date" data-f="${fd.key}" value="${esc(v || '')}"></label>`;
  if (fd.kind === 'datetime') return `<label class="nb-field">${lab}<input type="datetime-local" data-f="${fd.key}" value="${esc(v || '')}"></label>`;
  const rows = (v || []).map((x, k) => nbRow[fd.kind](fd.key, x, n, k)).join('');
  const add = { checklist: '＋ Add an item', schedule: '＋ Add a time' }[fd.kind];
  return `<div class="nb-field nb-wide" data-group="${fd.key}" data-kind="${fd.kind}">${lab}<div class="nb-rows">${rows}</div><button type="button" class="small nb-soft nb-add" data-add="${fd.key}">${add}</button></div>`;
}
function nbEditor(n, categories) {
  const ro = n.can_edit === false;
  const tpl = nbTpl(n.template); const hasChecks = tpl.fields.some((f) => f.kind === 'checklist');
  const linksOf = (k) => n.links.filter((l) => l.kind === k);
  const linkChip = (l) => { const r = l.ref;
    const open = l.kind === 'note' ? `href="#/notebook/${r.id}"` : l.kind === 'task' ? `href="#" data-action="open-task" data-id="${r.id}"` : `href="#" data-action="open-meeting" data-id="${r.id}"`;
    const sub = l.kind === 'task' ? ` <span class="muted">${esc(r.status === 'done' ? 'done' : r.due_at ? `due ${fmtDate(r.due_at)}` : r.project_name || '')}</span>` : l.kind === 'meeting' ? ` <span class="muted">${esc(fmtDate(r.held_at))}</span>` : '';
    return `<span class="nb-chip ${l.kind === 'task' && r.status === 'done' ? 'done' : ''}"><a ${open}>${esc(r.title)}</a>${sub}<button type="button" class="icon" data-nb-unlink="${l.id}" title="Remove the link">✕</button></span>`; };
  // person, project and priority: add-ons, shown once set (or added with ＋ Add)
  const projOpts = `<option value="">None</option>${(state.projects || []).map((p) => `<option value="${p.id}" ${p.id === n.project_ref ? 'selected' : ''}>${esc(p.project_code ? `${p.project_code} ${p.name}` : p.name)}</option>`).join('')}${n.project_ref && !(state.projects || []).some((p) => p.id === n.project_ref) ? `<option value="${n.project_ref}" selected>${esc(n.project_name || 'A project you can no longer see')}</option>` : ''}`;
  const has = { person: !!n.person, project: !!n.project_ref, priority: n.priority !== 2 };
  const addon = (k, label, inner, title) => `<span class="nb-addon" data-addon="${k}" ${has[k] ? '' : 'hidden'} title="${title}"><span class="nb-addon-l">${label}</span>${inner}${ro ? '' : `<button type="button" class="icon" data-addon-off="${k}" title="Take it off">✕</button>`}</span>`;
  const single = tpl.fields.length === 1; // a Blank page: one box, no label
  return `${ro ? `<div class="nb-ro-note small">Shared with you by <b>${esc(n.shared_from || 'its owner')}</b> to read: you can't change it.</div>` : ''}<div class="card nb-ed nb-sheet ${ro ? 'nb-ro' : ''}" data-id="${n.id}">
    ${ro ? '' : '<div class="nb-ribbon" id="nb-ribbon"></div>'}
    <div class="nb-sheet-in">
    <div class="row nb-topline small">
      <span class="nb-crumb" style="--sec:${esc(n.section_color || '#999')}" title="Where it's filed"><span class="nb-dot"></span>${esc([n.book_name, n.section_name].filter(Boolean).join(' › '))}</span>
      <span class="muted" title="The template it started from">${esc(tpl.label)}</span>
      ${n.shared_from && !ro ? `<span class="nb-shared" title="Shared with you by ${esc(n.shared_from)}: you can edit it">Shared by ${esc(n.shared_from)}</span>` : n.shared_count ? '<span class="nb-shared" title="Its section is shared: the people it\'s shared with see this page">Shared</span>' : ''}
      <span class="spacer"></span><span class="saved-flag" id="nb-saved">✓ Saved</span>
      <button type="button" class="small nb-quiet nb-pinbtn ${n.pinned ? 'on' : ''}" id="nb-pin" title="${n.pinned ? 'Pinned to the top of the list — click to unpin' : 'Pin it to the top of the list'}">${n.pinned ? 'Pinned' : 'Pin'}</button>
      <button type="button" class="small nb-soft" id="nb-sub" title="A new page under this one">＋ Subpage</button>
      ${n.can_delete === false ? '' : '<button type="button" class="small nb-quiet" id="nb-move" title="Move it to another section or notebook, or under another page (or drag it in the list)">Move</button>'}
      <button type="button" class="small nb-quiet" id="nb-copy" title="Copy the page, formatted, to paste into an email or a document (Outlook, Word…)">Copy for email</button>
      ${n.can_delete === false ? '' : '<button type="button" class="small nb-quiet" id="nb-del" title="Delete this page (the tasks made from it stay; its subpages become pages)">Delete</button>'}</div>
    <input type="text" id="nb-title" class="nb-title" value="${esc(n.title)}" placeholder="Untitled page" aria-label="Title">
    <div class="row nb-meta small">
      <span class="muted">${esc(fmtDateTime(n.created_at))}${n.made_by_name ? ` · made by ${esc(n.made_by_name)}` : ''}${n.edited_by_name ? ` · last changed by <b>${esc(n.edited_by_name)}</b> ${esc(fmtDateTime(n.updated_at))}` : ''}</span>
      ${addon('person', 'About', '<div id="nb-person-f" class="nb-person"></div>', 'Who it\'s about: files it under them on the Team tab')}
      ${addon('project', 'Project', `<select id="nb-proj-f">${projOpts}</select>`, 'The project it\'s about: files it under it on the Projects tab. The page stays yours only.')}
      ${addon('priority', 'Priority', `<select id="nb-prio-f">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === n.priority ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select>`, 'Its priority: the list can be filtered by it')}
      ${ro || (has.person && has.project && has.priority) ? '' : `<span class="nb-addmenu"><button type="button" class="small nb-soft" id="nb-addon" title="Add who it's about, a project or a priority">＋ Add</button>
        <span class="nb-addlist" hidden>${[['person', 'Who it\'s about'], ['project', 'A project'], ['priority', 'A priority']].map(([k, l]) => `<button type="button" data-addon-on="${k}" ${has[k] ? 'hidden' : ''}>${l}</button>`).join('')}</span></span>`}
    </div>
    <div class="nb-form ${single ? 'nb-single' : ''}" id="nb-form">${tpl.fields.map((fd) => nbField(fd, n.answers[fd.key], n)).join('')}</div>
    <div class="nb-foot">
      <div><h3 class="nb-h">Tasks from this page <span class="small muted">— ordinary tasks in your Tasks list, linked back here</span></h3>
        <ul class="nb-tasks">${n.tasks.map((t) => `<li class="${t.status === 'done' ? 'done' : ''}"><a href="#" data-action="open-task" data-id="${t.id}">${esc(t.title)}</a>${t.status === 'done' ? ' <span class="small muted">(done)</span>' : ''} <span class="small muted">${[t.due_at ? `due ${esc(fmtDate(t.due_at))}` : '', t.owner ? esc(t.owner) : '', t.project_name ? esc(t.project_name) : ''].filter(Boolean).join(' · ')}</span> ${t.priority !== 2 ? prioPill(t.priority) : ''}</li>`).join('') || '<li class="muted small">None yet.</li>'}</ul>
        <form class="row nb-taskform" id="nb-taskform" style="gap:6px;flex-wrap:wrap;align-items:center">
          <input type="text" name="title" placeholder="A task from this page (e.g. Send the minutes !high @tomorrow)" required>
          <input type="date" name="due_at" title="Due"><select name="priority" title="Priority">${[4, 3, 2, 1].map((p) => `<option value="${p}" ${p === 2 ? 'selected' : ''}>${PRIORITY[p]}</option>`).join('')}</select>
          <button type="submit" class="small nb-soft">＋ Task</button></form>
        ${hasChecks ? '<div class="row" style="gap:8px;margin-top:6px;align-items:center"><button type="button" class="small" id="nb-fromcheck" title="Each open checklist item with no task yet becomes one, linked to it">Make tasks from the open checklist items</button><span class="small muted">Or one at a time with its Make task.</span></div>' : ''}</div>
      <div><h3 class="nb-h">Links <span class="small muted">— to other pages, tasks and meetings</span></h3>
        ${Object.keys(NB_KIND).map((k) => (linksOf(k).length ? `<div class="nb-linkrow"><span class="small muted">${NB_KIND[k]}</span>${linksOf(k).map(linkChip).join('')}</div>` : '')).join('') || '<p class="muted small" style="margin:0 0 6px">None yet.</p>'}
        <div class="row" style="gap:6px">${Object.keys(NB_KIND).map((k) => `<button type="button" class="small nb-soft" data-nb-link="${k}">＋ ${NB_KIND[k].replace(/s$/, '')}</button>`).join('')}</div>
        ${n.backlinks.length ? `<div class="nb-linkrow" style="margin-top:8px"><span class="small muted">Linked from</span>${n.backlinks.map((b) => `<span class="nb-chip"><a href="#/notebook/${b.id}">${esc(b.title)}</a></span>`).join('')}</div>` : ''}</div>
    </div></div></div>`;
}

// the form's answers, as they stand
function nbAnswersNow(tpl) {
  const out = {};
  for (const fd of tpl.fields) {
    if (['text', 'date', 'datetime'].includes(fd.kind)) { out[fd.key] = $(`#nb-form [data-f="${fd.key}"]`)?.value ?? ''; continue; }
    if (fd.kind === 'rich') { out[fd.key] = $(`#nb-form [data-rich="${fd.key}"] .rt-area`)?.innerHTML ?? ''; continue; }
    if (fd.kind === 'people') { out[fd.key] = $(`#nb-form [data-people="${fd.key}"]`)?.dataset.value ?? ''; continue; }
    const rows = $$(`#nb-form [data-group="${fd.key}"] [data-row]`);
    if (fd.kind === 'checklist') out[fd.key] = rows.map((r) => ({ text: r.querySelector('[data-li]').value, done: r.querySelector('[data-done]').checked, task_id: Number(r.dataset.task) || null }));
    else out[fd.key] = rows.map((r) => ({ time: r.querySelector('[data-time]').value, what: r.querySelector('[data-what]').value }));
  }
  return out;
}

// a save refused because someone else changed the page meanwhile: say so, keep what you typed to copy, reload theirs
function nbConflict(n, msg) {
  const box = document.querySelector('.nb-conflict') || document.createElement('div'); box.className = 'nb-conflict small';
  box.innerHTML = `<b>Not saved:</b> ${esc(msg)} <button type="button" class="small primary" data-nb-reload>Reload the page</button> <span class="muted">(copy what you typed first if you need it)</span>`;
  const ed = document.querySelector('.nb-ed'); if (ed && !box.isConnected) ed.before(box);
  box.querySelector('[data-nb-reload]').onclick = () => { nbFlushNow = null; renderNotebook(n.id); };
}
function nbWire(n) {
  // read only (shared that way): nothing to change
  if (n.can_edit === false) { $$('.nb-ed.nb-ro input, .nb-ed.nb-ro select, .nb-ed.nb-ro textarea, .nb-ed.nb-ro button').forEach((x) => { if (x.id !== 'nb-copy') x.disabled = true; }); $$('.nb-ed.nb-ro [contenteditable]').forEach((x) => x.setAttribute('contenteditable', 'false'));
    $('#nb-copy').onclick = () => nbCopyForEmail(n); return; }
  const tpl = nbTpl(n.template);
  const flag = () => { const s = $('#nb-saved'); if (!s) return; s.classList.add('show'); clearTimeout(s._t); s._t = setTimeout(() => s.classList.remove('show'), 1500); };
  // 🤝 each save says which version it changes (base): someone else's change in between isn't saved over
  const save = async (fields, redraw = false) => {
    if (n.can_edit === false) return;
    try { const r = await api.patch(`/notebook/${n.id}`, { ...fields, base: n.updated_at }); Object.assign(n, r); flag(); if (redraw) renderNotebook(n.id); }
    catch (err) { if (err.status === 409 || /changed this page/.test(err.message)) { clearTimeout(nbSaveTimer); nbSaveTimer = null; nbConflict(n, err.message); } else toast(err.message, 'error'); }
  };
  const saveForm = () => save({ fields: nbAnswersNow(tpl) });
  const flush = async () => { if (nbSaveTimer) { clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm(); } };
  const soon = () => { clearTimeout(nbSaveTimer); nbSaveTimer = setTimeout(() => { nbSaveTimer = null; saveForm(); }, 700); };
  $('#nb-title').onchange = (e) => save({ title: e.target.value }, true);
  // the page list follows the title as it's typed (saved when you leave the box)
  $('#nb-title').oninput = (e) => { const t = $(`.nb-page[data-page="${n.id}"] .nb-page-t`); if (t) t.textContent = e.target.value.trim() || 'Untitled'; };
  $('#nb-title').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const first = $('#nb-form .rt-area, #nb-form input, #nb-form textarea'); if (first) first.focus(); } };
  $('#nb-prio-f').onchange = (e) => save({ priority: Number(e.target.value) }, true);
  // the add-ons: ＋ Add shows one (to fill in), ✕ takes it off the page
  const addList = $('.nb-addlist');
  if ($('#nb-addon')) $('#nb-addon').onclick = () => { addList.hidden = !addList.hidden; };
  $$('[data-addon-on]').forEach((b) => { b.onclick = () => { const k = b.dataset.addonOn; addList.hidden = true; b.hidden = true; $(`[data-addon="${k}"]`).hidden = false;
    if (![...$$('[data-addon-on]')].some((x) => !x.hidden)) $('.nb-addmenu').hidden = true;
    const box = $(`[data-addon="${k}"]`); (box.querySelector('select, input, .op-box') || box).focus?.(); if (k === 'person') box.querySelector('.op-box, input')?.click(); }; });
  $$('[data-addon-off]').forEach((b) => { b.onclick = () => { const k = b.dataset.addonOff;
    save(k === 'person' ? { person: null } : k === 'project' ? { project_ref: null } : { priority: 2 }, true); }; });
  $('#nb-sub').onclick = () => nbNewDialog({ section_id: n.section_id, parent_id: n.parent_id || n.id });
  if ($('#nb-move')) $('#nb-move').onclick = () => nbMoveDialog(n);
  $('#nb-pin').onclick = () => save({ pinned: !n.pinned }, true);
  $('#nb-proj-f').onchange = (e) => save({ project_ref: e.target.value ? Number(e.target.value) : null }, true);
  ownerPicker($('#nb-person-f'), { value: n.person || '', groups: NB_PEOPLE || [], placeholder: 'Who it\'s about…', bookTitle: 'Who is this note about?', single: true, onChange: (v) => save({ person: v || null }, true) });
  if ($('#nb-del')) $('#nb-del').onclick = async () => { if (!confirm(`Delete “${n.title}”? The tasks made from it stay in your Tasks list.`)) return; try { await api.del(`/notebook/${n.id}`); toast('Page deleted'); location.hash = '#/notebook'; } catch (err) { toast(err.message, 'error'); } };
  $('#nb-copy').onclick = async () => { await flush(); nbCopyForEmail({ ...n, answers: { ...n.answers, ...nbAnswersNow(tpl) } }); };
  // the form: saved as you type; rows added, removed, ticked
  const form = $('#nb-form');
  const ribbon = $('#nb-ribbon'); if (ribbon) rtRibbon(ribbon);
  for (const fd of tpl.fields) {
    if (fd.kind === 'rich') richEditor($(`#nb-form [data-rich="${fd.key}"]`), n.answers[fd.key] || '', () => soon(), { ribbon });
    if (fd.kind === 'people') { const el = $(`#nb-form [data-people="${fd.key}"]`); el.dataset.value = n.answers[fd.key] || '';
      ownerPicker(el, { value: el.dataset.value, groups: NB_PEOPLE || [], placeholder: fd.placeholder || 'Add someone…', bookTitle: fd.single ? 'Choose who' : `Choose: ${fd.label.toLowerCase()}`, wholeDepartments: !fd.single, single: !!fd.single,
        onChange: (v) => { el.dataset.value = v || ''; soon(); } }); }
  }
  form.addEventListener('input', soon); form.addEventListener('change', (e) => { if (e.target.matches('[data-done]')) e.target.closest('[data-row]').classList.toggle('done', e.target.checked); soon(); });
  const addRow = (key, after = null) => { const fd = tpl.fields.find((f) => f.key === key); const box = $(`#nb-form [data-group="${key}"] .nb-rows`);
    const html = fd.kind === 'checklist' ? nbRow.checklist(key, { text: '', done: false, task_id: null }, n, box.children.length) : nbRow.schedule(key, { time: '', what: '' });
    if (after) after.insertAdjacentHTML('afterend', html); else box.insertAdjacentHTML('beforeend', html);
    const row = after ? after.nextElementSibling : box.lastElementChild; (row.querySelector('[data-li], [data-time]')).focus(); };
  form.addEventListener('click', async (e) => {
    const add = e.target.closest('[data-add]'); if (add) { addRow(add.dataset.add); soon(); return; }
    const rm = e.target.closest('[data-rm]'); if (rm) { const row = rm.closest('[data-row]'); if (row.dataset.task && !confirm('Remove this item? The task made from it stays in your Tasks list.')) return; row.remove(); soon(); return; }
    const mk = e.target.closest('[data-mktask]'); if (mk) { const [field] = mk.dataset.mktask.split(':'); const row = mk.closest('[data-row]'); const index = [...row.parentElement.children].indexOf(row);
      if (!row.querySelector('[data-li]').value.trim()) { toast('Write the item first', 'error'); return; }
      clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm();
      try { const r = await api.post(`/notebook/${n.id}/tasks`, { item: { field, index } }); toast(`Task made: ${r.made[0].title} — it's in your Tasks list`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }
  });
  // Enter in a list or checklist line: a new line after it
  form.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || !e.target.matches('[data-li], [data-what]')) return; e.preventDefault(); addRow(e.target.closest('[data-group]').dataset.group, e.target.closest('[data-row]')); soon(); });
  $('#nb-taskform').onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target); await flush();
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { title: fd.get('title'), due_at: fd.get('due_at') || null, priority: Number(fd.get('priority')) }); toast(`Task made: ${r.made[0].title} — it's in your Tasks list`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  const fc = $('#nb-fromcheck'); if (fc) fc.onclick = async () => { clearTimeout(nbSaveTimer); nbSaveTimer = null; await saveForm();
    try { const r = await api.post(`/notebook/${n.id}/tasks`, { from_checklist: true }); toast(`${r.made.length} task${r.made.length === 1 ? '' : 's'} made from the checklist`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } };
  $$('[data-nb-unlink]').forEach((b) => { b.onclick = async () => { try { await api.del(`/notebook/${n.id}/links/${b.dataset.nbUnlink}`); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }; });
  $$('[data-nb-link]').forEach((b) => { b.onclick = () => nbLinkDialog(n, b.dataset.nbLink); });
  nbFlushNow = flush;
}

// ＋ New note: a template (its form), made at once and opened
// Copy for email: the page as formatted text (pastes into Outlook or Word, like a meeting's Copy minutes), with a
// plain-text fallback. Every part of its template that has something in it, under its heading; empty parts left out.
async function nbCopyForEmail(n) {
  const tpl = nbTpl(n.template); const a = n.answers || {};
  const asText = (html) => { const tmp = document.createElement('div'); tmp.innerHTML = html || '';
    $$('li', tmp).forEach((li) => li.prepend(li.parentElement?.tagName === 'OL' ? `${[...li.parentElement.children].indexOf(li) + 1}. ` : '- '));
    $$('ul, ol', tmp).forEach((list) => list.before('\n')); $$('br', tmp).forEach((br) => br.replaceWith('\n'));
    $$('li, p, div, tr, h1, h2, h3, h4', tmp).forEach((el) => el.append('\n')); $$('td, th', tmp).forEach((el) => el.append('\t'));
    return tmp.textContent.replace(/\n{3,}/g, '\n\n').trim(); };
  const parts = []; // [{ label, html, text, line }]
  for (const fd of tpl.fields) {
    const v = a[fd.key];
    if (fd.kind === 'rich') { const t = asText(v); if (t) parts.push({ label: fd.label, html: v, text: t }); continue; }
    if (fd.kind === 'checklist') {
      const items = (v || []).filter((x) => String(x.text || '').trim()).map((x) => `${x.text.trim()}${x.done ? ' (done)' : ''}`);
      if (items.length) parts.push({ label: fd.label, html: `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`, text: items.map((i) => `- ${i}`).join('\n') });
      continue; }
    if (fd.kind === 'schedule') {
      const rows = (v || []).filter((x) => String(x.what || '').trim()).map((x) => `${x.time ? `${x.time} ` : ''}${x.what.trim()}`);
      if (rows.length) parts.push({ label: fd.label, html: rows.map(esc).join('<br>'), text: rows.join('\n') });
      continue; }
    const t = fd.kind === 'people' ? String(v || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean).join(', ')
      : fd.kind === 'date' ? (v ? fmtDate(v) : '') : fd.kind === 'datetime' ? (v ? fmtDateTime(v) : '') : String(v || '').trim();
    if (t) parts.push({ label: fd.label, line: true, html: esc(t), text: t });
  }
  // short ones (date, attendees, purpose) as "Label: value" lines under the title; the rest under their headings
  const lines = parts.filter((x) => x.line); const blocks = parts.filter((x) => !x.line);
  const title = n.title || 'Untitled page';
  const html = `<h3>${esc(title)}</h3>${lines.length ? `<p>${lines.map((x) => `<b>${esc(x.label)}:</b> ${x.html}`).join('<br>')}</p>` : ''}`
    + blocks.map((x) => `<p><b>${esc(x.label)}</b></p>${x.html}`).join('');
  const text = [title, ...lines.map((x) => `${x.label}: ${x.text}`), ...blocks.flatMap((x) => ['', x.label, x.text])].join('\n');
  try {
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]); }
    catch { await navigator.clipboard.writeText(text); }
    toast('Page copied: paste it into an email or a document');
  } catch { toast('Couldn\'t copy here', 'error'); }
}

// Export: pick one or more notes, PDF or Word — in SITHUB's export style, each note on its own page (src/nbexport.js)
function nbExportDialog(notes, ticked = []) {
  if (!notes.length) { toast('No notes to export yet', 'error'); return; }
  const on = new Set(ticked); let fmt = store.get('nbExportFmt', 'pdf');
  openModal(`<div class="modal-head"><h2 style="margin:0">Export notes</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
      <span class="seg" role="group" aria-label="Format"><button type="button" data-nbx-fmt="pdf">PDF</button><button type="button" data-nbx-fmt="docx">Word</button></span>
      <input type="search" id="nbx-q" placeholder="Find a note…" style="flex:1;min-width:160px">
      <button type="button" class="small link" id="nbx-all">Select all shown</button><button type="button" class="small link" id="nbx-none">None</button></div>
    <div class="nb-pick nbx-list" id="nbx-list"></div>
    <div class="row" style="gap:8px;align-items:center;margin-top:10px"><span class="small muted" id="nbx-n"></span><span class="spacer"></span>
      <button type="button" data-action="close-modal">Cancel</button><button type="button" class="primary" id="nbx-go">Export</button></div>
    <p class="small muted" style="margin:6px 0 0">Each note starts on its own page, in the order of the list, with the tasks made from it and its links. Parts left empty are left out.</p>`);
  const shown = () => { const q = $('#nbx-q').value.trim().toLowerCase(); return notes.filter((x) => !q || `${x.title} ${x.snippet} ${nbWhere(x)}`.toLowerCase().includes(q)); };
  const draw = () => {
    $$('[data-nbx-fmt]').forEach((b) => b.classList.toggle('on', b.dataset.nbxFmt === fmt));
    $('#nbx-list').innerHTML = shown().map((x) => `<label class="nb-pick-row nbx-row"><input type="checkbox" data-nbx="${x.id}" ${on.has(x.id) ? 'checked' : ''}>
      <span><b>${esc(x.title)}</b><span class="small muted">${esc([nbWhere(x), nbTpl(x.template)?.label, fmtDateTime(x.updated_at)].filter(Boolean).join(' · '))}</span></span></label>`).join('') || '<div class="empty small">No note matches.</div>';
    $('#nbx-n').textContent = on.size ? `${on.size} note${on.size === 1 ? '' : 's'} picked` : 'Pick the notes to export';
    $('#nbx-go').disabled = !on.size; $('#nbx-go').textContent = `Export ${fmt === 'docx' ? 'Word' : 'PDF'}`;
  };
  $('#nbx-list').addEventListener('change', (e) => { const c = e.target.closest('[data-nbx]'); if (!c) return; const id = Number(c.dataset.nbx); if (c.checked) on.add(id); else on.delete(id); draw(); });
  $$('[data-nbx-fmt]').forEach((b) => { b.onclick = () => { fmt = b.dataset.nbxFmt; store.set('nbExportFmt', fmt); draw(); }; });
  $('#nbx-q').oninput = draw;
  $('#nbx-all').onclick = () => { shown().forEach((x) => on.add(x.id)); draw(); };
  $('#nbx-none').onclick = () => { on.clear(); draw(); };
  $('#nbx-go').onclick = async () => {
    if (nbFlushNow && nbSaveTimer) await nbFlushNow(); // (what's being typed in the open note: saved first)
    const ids = notes.filter((x) => on.has(x.id)).map((x) => x.id); // the list's order
    const link = document.createElement('a'); link.href = `api/notebook/export?ids=${ids.join(',')}&format=${fmt}`; link.download = '';
    document.body.append(link); link.click(); link.remove();
    closeModal(); toast(`Exporting ${ids.length} note${ids.length === 1 ? '' : 's'} as ${fmt === 'docx' ? 'Word' : 'PDF'}…`);
  };
  draw(); $('#nbx-q').focus();
}

async function nbNewDialog(given = {}) {
  const T = await nbTemplates();
  openModal(`<div class="modal-head"><h2 style="margin:0">${given.parent_id ? 'New subpage' : 'New page'}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">${given.parent_id ? 'A subpage. ' : ''}${given.person ? `About ${esc(given.person)}. ` : ''}Pick a template: a form with a box for each part. Blank is one box to write in.</p>
    <div class="nb-tpls">${T.map((t) => `<button type="button" class="nb-tpl" data-nb-tpl="${t.key}"><b>${esc(t.label)}</b><span class="small muted">${esc(t.what)}</span></button>`).join('')}</div>`, { wide: true });
  $$('[data-nb-tpl]').forEach((b) => { b.onclick = async () => { const t = T.find((x) => x.key === b.dataset.nbTpl);
    const here = Number(store.get('nbSec', 0)); const where = !given.section_id && !given.parent_id && NB_WHERE.has(here) ? { section_id: here } : {};
    try { const r = await api.post('/notebook', { template: t.key, category: t.category || null, ...where, ...given }); closeModal(); location.hash = `#/notebook/${r.id}`; }
    catch (err) { toast(err.message, 'error'); } }; });
}

// ＋ a link: search your notes, your open tasks or the meetings around now, click one
async function nbLinkDialog(n, kind) {
  const label = NB_KIND[kind]; const linked = new Set(n.links.filter((l) => l.kind === kind).map((l) => l.ref.id));
  let items = [];
  try {
    if (kind === 'note') items = (await nbList()).notes.filter((x) => x.id !== n.id).map((x) => ({ id: x.id, title: x.title, sub: nbWhere(x) }));
    else if (kind === 'task') items = (await api.get('/tasks?open=1')).map((t) => ({ id: t.id, title: t.title, sub: [t.project_name, t.owner, t.due_at ? `due ${fmtDate(t.due_at)}` : ''].filter(Boolean).join(' · ') }));
    else { const from = new Date(Date.now() - 120 * 86400000).toISOString(); const to = new Date(Date.now() + 120 * 86400000).toISOString();
      items = (await api.get(`/meetings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).sort((a, b) => String(b.held_at).localeCompare(String(a.held_at))).map((m) => ({ id: m.id, title: m.title, sub: fmtDateTime(m.held_at) })); }
  } catch (err) { toast(err.message, 'error'); return; }
  openModal(`<div class="modal-head"><h2 style="margin:0">Link a ${label.toLowerCase().replace(/s$/, '')}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <input type="search" id="nb-lq" placeholder="Search…" style="width:100%;margin-bottom:8px">
    <div class="nb-pick" id="nb-pick"></div>${kind === 'meeting' ? '<p class="small muted">Meetings from four months back to four months ahead.</p>' : kind === 'task' ? '<p class="small muted">Your open tasks (and those you can see).</p>' : ''}`);
  const draw = () => { const q = $('#nb-lq').value.toLowerCase();
    $('#nb-pick').innerHTML = items.filter((x) => !q || `${x.title} ${x.sub}`.toLowerCase().includes(q)).slice(0, 80).map((x) => `<button type="button" class="nb-pick-row" data-nb-pick="${x.id}" ${linked.has(x.id) ? 'disabled' : ''}><b>${esc(x.title)}</b><span class="small muted">${esc(x.sub)}${linked.has(x.id) ? ' · linked already' : ''}</span></button>`).join('') || '<div class="empty small">Nothing found.</div>';
    $$('[data-nb-pick]').forEach((b) => { b.onclick = async () => { try { await api.post(`/notebook/${n.id}/links`, { kind, ref_id: Number(b.dataset.nbPick) }); closeModal(); renderNotebook(n.id); } catch (err) { toast(err.message, 'error'); } }; }); };
  $('#nb-lq').oninput = draw; draw(); $('#nb-lq').focus();
}

// 📓 from a task or a meeting: pick one of your notes to link it to, or start a new note already linked to it
async function nbPickNote({ heading, kind, refId, exclude = [], newNote, back }) {
  let notes = []; try { notes = (await nbList()).notes; } catch (err) { toast(err.message, 'error'); return; }
  const skip = new Set(exclude.map(Number));
  openModal(`<div class="modal-head"><h2 style="margin:0">${esc(heading)}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <div class="row" style="gap:6px;margin-bottom:8px"><input type="search" id="nb-pq" placeholder="Search your notes…" style="flex:1"><button type="button" class="small nb-soft" id="nb-pnew" title="${esc(`A new note, “${newNote.title}”, linked to it`)}">＋ New note</button></div>
    <div class="nb-pick" id="nb-pl"></div>
    <div class="row" style="margin-top:8px"><span class="small muted">Only you see your notes.</span><span class="spacer"></span>${back ? '<button type="button" id="nb-pback">↑ Back</button>' : ''}</div>`);
  const link = async (id) => { await api.post(`/notebook/${id}/links`, { kind, ref_id: refId }); };
  const draw = () => { const q = $('#nb-pq').value.toLowerCase();
    $('#nb-pl').innerHTML = notes.filter((x) => !q || `${x.title} ${x.snippet} ${nbWhere(x)}`.toLowerCase().includes(q)).slice(0, 80)
      .map((x) => `<button type="button" class="nb-pick-row" data-nb-pickn="${x.id}" ${skip.has(x.id) ? 'disabled' : ''}><b>${esc(x.title)}</b><span class="small muted">${esc([nbWhere(x), fmtDateTime(x.updated_at)].filter(Boolean).join(' · '))}${skip.has(x.id) ? ' · linked already' : ''}</span></button>`).join('')
      || `<div class="empty small">${notes.length ? 'No note matches.' : 'No notes yet — ＋ New note.'}</div>`;
    $$('[data-nb-pickn]').forEach((b) => { b.onclick = async () => { try { await link(Number(b.dataset.nbPickn)); toast('Linked to the note'); if (back) back(); else closeModal(); } catch (err) { toast(err.message, 'error'); } }; }); };
  $('#nb-pq').oninput = draw; draw(); $('#nb-pq').focus();
  $('#nb-pnew').onclick = async () => { try { const r = await api.post('/notebook', newNote); await link(r.id); closeModal(); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } };
  if (back) $('#nb-pback').onclick = back;
}
const nbJson = (s) => { try { return JSON.parse(s || '[]'); } catch { return []; } };
document.addEventListener('click', (e) => {
  // a task's 📓 (its pop-out): link it to a note, or start one about it
  const tb = e.target.closest('[data-nb-task]');
  if (tb) { e.preventDefault(); const id = Number(tb.dataset.nbTask); const title = tb.dataset.title || 'the task';
    nbPickNote({ heading: 'Link this task to a note', kind: 'task', refId: id, exclude: nbJson(tb.dataset.linked), back: () => taskModal(id),
      newNote: { title: `Notes — ${title}`.slice(0, 200), template: 'blank', fields: { notes: `About the task “${title}”.\n\n` } } }); return; }
  // a meeting's 📓 In your Notebook: a new meeting note (the template, filled in), or link one
  const mb = e.target.closest('[data-nb-meeting]');
  if (mb) { e.preventDefault(); const id = Number(mb.dataset.id); const title = mb.dataset.title || 'Meeting';
    const when = mb.dataset.when ? new Date(mb.dataset.when) : new Date(); const day = when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    // (its notes and actions are filled in from the meeting by the server)
    const newNote = { title: `${title} — ${day}`.slice(0, 200), template: 'meeting', category: 'Meetings', fields: { when: nbLocalDT(when), attendees: mb.dataset.who || '' }, from_meeting: id };
    if (mb.dataset.nbMeeting === 'new') { (async () => { try { const r = await api.post('/notebook', newNote); await api.post(`/notebook/${r.id}/links`, { kind: 'meeting', ref_id: id }); closeModal(); location.hash = `#/notebook/${r.id}`; } catch (err) { toast(err.message, 'error'); } })(); return; }
    nbPickNote({ heading: `Link a note to “${title}”`, kind: 'meeting', refId: id, exclude: nbJson(mb.dataset.linked), back: () => meetingEditor(id), newNote }); }
});

// a note opened from somewhere else (a task's "from note" link): the pop-up closed first
document.addEventListener('click', (e) => { const a = e.target.closest('[data-nb-open]'); if (!a) return; e.preventDefault(); try { closeModal(); } catch { /* none open */ } location.hash = `#/notebook/${a.dataset.nbOpen}`; });

// ---- 👤 A person's overview (Team) --------------------------------------------------------------------------------
// What SITHUB knows of them (department and role from the contacts, their manager and people from the org chart, their
// open work) and what you keep about them: objectives, to-dos with them, start date, next review, notes. Saved as you
// type; only you see it, as your notes.
const NB_OBJ = { not_started: 'Not started', on_track: 'On track', at_risk: 'At risk', done: 'Done' };
function nbPersonView(p) {
  const s = p.sithub; const pr = p.profile || { fields: {} }; const fl = pr.fields || {};
  const facts = [s.department && `Department: ${s.department}`, s.role && `Role: ${s.role}`, s.manager && `Reports to ${s.manager}`, s.reports.length && (s.reports.length === 1 ? '1 person reports to them' : `${s.reports.length} people report to them`)].filter(Boolean);
  const obj = (o, i) => `<div class="nb-obj ${o.status}" data-i="${i}"><input type="text" class="nb-obj-text" value="${esc(o.text)}" placeholder="What they're to achieve"><input type="date" class="nb-obj-due" value="${esc(o.due || '')}" title="By when">
    <select class="nb-obj-st" title="How it's going">${Object.entries(NB_OBJ).map(([k, l]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select><button type="button" class="icon" data-nbp-del="objectives" data-i="${i}" title="Remove">✕</button></div>`;
  const todo = (t, i) => `<div class="nb-todo ${t.done ? 'done' : ''}" data-i="${i}"><input type="checkbox" class="nb-todo-done" ${t.done ? 'checked' : ''} ${t.task_id && t.task_status === 'done' ? 'disabled title="Its task is done"' : ''}><input type="text" class="nb-todo-text" value="${esc(t.text)}" placeholder="Something to do with them">
    ${t.task_id ? `<a href="#" class="small" data-action="open-task" data-id="${t.task_id}" title="The task made from it, in your Tasks list">Task${t.task_status === 'done' ? ' (done)' : ''}</a>` : `<button type="button" class="small" data-nbp-task="${i}" title="Make it a task in your Tasks list (ticked here when it's done)">Make task</button>`}<button type="button" class="icon" data-nbp-del="todos" data-i="${i}" title="Remove">✕</button></div>`;
  return `<div class="card nb-person">
    <div class="row" style="align-items:center;gap:10px">${personDot(p.person)}<div style="min-width:0"><h2 style="margin:0">${esc(p.person)}</h2><div class="small muted">${facts.map(esc).join(' · ') || 'Not in SITHUB\'s contacts or org chart: what you write here is all there is.'}</div></div>
      <span class="spacer"></span>${s.reports_to_me ? '<span class="nb-tag">Your team</span>' : ''}<span class="saved-flag" id="nb-saved">✓ Saved</span></div>
    <div class="nb-pfacts small">${s.open_tasks ? `<span><b>${s.open_tasks}</b> open task${s.open_tasks === 1 ? '' : 's'}${s.overdue_tasks ? ` · <b class="bad">${s.overdue_tasks} overdue</b>` : ''}</span>` : '<span class="muted">No open tasks</span>'}${s.account ? '<span>Has a SITHUB account</span>' : ''}${s.reports.length ? `<span>Their people: ${s.reports.map((r) => `<a href="#/notebook/person/${encodeURIComponent(r)}">${esc(r)}</a>`).join(', ')}</span>` : ''}</div>
    <div class="nb-pgrid">
      <label>Department<input type="text" id="nbp-dept" value="${esc(pr.department || '')}" placeholder="${esc(s.department || 'Department')}" title="${s.department ? 'Blank: SITHUB\'s, from the contacts' : ''}"></label>
      <label>Role<input type="text" id="nbp-role" value="${esc(pr.role || '')}" placeholder="${esc(s.role || 'Role')}" title="${s.role ? 'Blank: SITHUB\'s, from the contacts' : ''}"></label>
      <label>Started<input type="date" id="nbp-start" value="${esc(fl.start_date || '')}"></label>
      <label>Next review<input type="date" id="nbp-review" value="${esc(fl.review_date || '')}"></label>
    </div></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">Objectives</h3><span class="spacer"></span><button type="button" class="small" id="nbp-add-obj">+ Objective</button></div>
    <div id="nbp-objs">${(fl.objectives || []).map(obj).join('') || '<div class="small muted">None yet.</div>'}</div></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">To-dos with them</h3><span class="spacer"></span><button type="button" class="small" id="nbp-add-todo">+ To-do</button></div>
    <div id="nbp-todos">${(fl.todos || []).map(todo).join('') || '<div class="small muted">None yet: things to raise, follow up or do for them.</div>'}</div></div>
  <div class="card"><h3 style="margin:0 0 6px">About them</h3><textarea id="nbp-about" rows="5" placeholder="Strengths, development, what was agreed, anything to remember…">${esc(fl.about || '')}</textarea></div>
  <div class="card"><div class="row" style="align-items:center"><h3 style="margin:0">Notes about them</h3><span class="spacer"></span><button type="button" class="small nb-soft" id="nbp-note">＋ New note about them</button></div>
    ${p.notes.length ? `<ul class="mini">${p.notes.map((n) => `<li><a href="#/notebook/${n.id}"><b>${esc(n.title)}</b></a> <span class="small muted">${[n.category, fmtDateTime(n.updated_at)].filter(Boolean).map(esc).join(' · ')}</span></li>`).join('')}</ul>` : '<div class="small muted">None yet: a 1:1 or meeting note with them as its person shows here.</div>'}</div>
  ${p.profile ? '<div class="row"><span class="spacer"></span><button type="button" class="small danger" id="nbp-remove" title="Stop keeping this overview (their notes stay)">Remove this overview</button></div>' : ''}`;
}
function nbPersonWire(p) {
  const fl = { objectives: [], todos: [], ...(p.profile?.fields || {}) };
  const flag = () => { const s = $('#nb-saved'); if (!s) return; s.classList.add('show'); clearTimeout(s._t); s._t = setTimeout(() => s.classList.remove('show'), 1500); };
  const read = () => {
    fl.objectives = $$('.nb-obj').map((r) => ({ text: $('.nb-obj-text', r).value, due: $('.nb-obj-due', r).value || null, status: $('.nb-obj-st', r).value }));
    fl.todos = $$('.nb-todo').map((r, i) => ({ text: $('.nb-todo-text', r).value, done: $('.nb-todo-done', r).checked, task_id: fl.todos[i]?.task_id || null }));
    fl.start_date = $('#nbp-start').value || null; fl.review_date = $('#nbp-review').value || null; fl.about = $('#nbp-about').value;
    return { department: $('#nbp-dept').value, role: $('#nbp-role').value, fields: fl };
  };
  // (reread: the form read first; not when a row was just added or removed in fl)
  const save = async (redraw = false, reread = true) => { clearTimeout(nbSaveTimer); nbSaveTimer = null; nbFlushNow = null;
    const body = reread ? read() : { department: $('#nbp-dept').value, role: $('#nbp-role').value, fields: fl };
    try { const r = await api.put(`/notebook/person/${encodeURIComponent(p.person)}`, body); p.profile = r.profile; flag(); if (redraw) renderNotebook('person', encodeURIComponent(p.person)); } catch (err) { toast(err.message, 'error'); } };
  const later = () => { clearTimeout(nbSaveTimer); nbFlushNow = () => save(); nbSaveTimer = setTimeout(() => save(), 600); };
  const main = $('.nb-main');
  main.addEventListener('input', (e) => { if (e.target.matches('input:not([type=checkbox]):not([type=date]), textarea')) later(); });
  main.addEventListener('change', (e) => { if (e.target.matches('select, [type=checkbox], [type=date]')) { if (e.target.matches('.nb-obj-st')) e.target.closest('.nb-obj').className = `nb-obj ${e.target.value}`; if (e.target.matches('.nb-todo-done')) e.target.closest('.nb-todo').classList.toggle('done', e.target.checked); save(); } });
  const add = (k, item) => { read(); fl[k].push(item); save(true, false); };
  $('#nbp-add-obj').onclick = () => add('objectives', { text: '', due: null, status: 'not_started' });
  $('#nbp-add-todo').onclick = () => add('todos', { text: '', done: false, task_id: null });
  $$('[data-nbp-del]').forEach((b) => { b.onclick = () => { read(); fl[b.dataset.nbpDel].splice(Number(b.dataset.i), 1); save(true, false); }; });
  $$('[data-nbp-task]').forEach((b) => { b.onclick = async () => { read(); const t = fl.todos[Number(b.dataset.nbpTask)]; if (!t?.text.trim()) { toast('Write the to-do first', 'error'); return; }
    try { const r = await api.post('/tasks', { title: `${t.text.trim()} (with ${p.person})`, owner: (typeof ACCT !== 'undefined' && ACCT.account?.person) || me.name || null }); t.task_id = r.id; toast('Task made — it\'s in your Tasks list'); save(true, false); } catch (err) { toast(err.message, 'error'); } }; });
  $('#nbp-note').onclick = () => nbNewDialog({ person: p.person });
  const rm = $('#nbp-remove'); if (rm) rm.onclick = async () => { if (!confirm(`Stop keeping ${p.person}'s overview? Their objectives, to-dos and what you wrote about them go; their notes stay.`)) return;
    try { await api.del(`/notebook/person/${encodeURIComponent(p.person)}`); renderNotebook('person', encodeURIComponent(p.person)); } catch (err) { toast(err.message, 'error'); } };
  // newly added row: focus its text
  const last = (sel) => { const r = $$(sel).pop(); const i = r && $('input:not([type=checkbox])', r); if (i && !i.value) i.focus(); };
  last('.nb-obj'); last('.nb-todo');
}

// 🤝 sharing a notebook or a section: people (accounts) and teams (departments, everyone in them as it changes), each
// to read or to edit its pages. Only you change the notebook or section itself, and who it's shared with.
async function nbShareDialog(kind, x, book) {
  let T; let S; try { [T, S] = await Promise.all([api.get('/notebook/share-targets'), api.get(`/notebook/shares?kind=${kind}&id=${x.id}`)]); } catch (err) { toast(err.message, 'error'); return; }
  const what = kind === 'book' ? `the notebook “${x.name}”` : `the section “${x.name}”`;
  const draw = () => {
    const taken = new Set(S.shares.map((r) => (r.account_id ? `a${r.account_id}` : `d${String(r.department).toLowerCase()}`)));
    $('#nbs-list').innerHTML = S.shares.length ? S.shares.map((r) => `<div class="nbs-row"><span class="nbs-who">${r.department ? '<span class="nbs-team">Team</span>' : ''}${esc(r.name)}</span>
        <select data-nbs-role="${r.id}"><option value="edit" ${r.role === 'edit' ? 'selected' : ''}>Can edit</option><option value="read" ${r.role === 'read' ? 'selected' : ''}>Read only</option></select>
        <button type="button" class="icon" data-nbs-rm="${r.id}" title="Stop sharing with ${esc(r.name)}">✕</button></div>`).join('') : '<p class="small muted" style="margin:0">Not shared yet: only you see it.</p>';
    $('#nbs-who').innerHTML = `<option value="">Pick a person or a team…</option>
      <optgroup label="People">${T.accounts.filter((a) => !taken.has(`a${a.id}`)).map((a) => `<option value="a${a.id}">${esc(a.name)}</option>`).join('')}</optgroup>
      ${T.departments.length ? `<optgroup label="Teams (departments)">${T.departments.filter((dp) => !taken.has(`d${dp.name.toLowerCase()}`)).map((dp) => `<option value="d${esc(dp.name)}">${esc(dp.name)}${dp.accounts ? ` — ${dp.accounts} with an account` : ' — no one with an account yet'}</option>`).join('')}</optgroup>` : ''}`;
    $$('[data-nbs-role]').forEach((el) => { el.onchange = async () => { try { S = await api.patch(`/notebook/shares/${el.dataset.nbsRole}`, { role: el.value }); draw(); } catch (err) { toast(err.message, 'error'); } }; });
    $$('[data-nbs-rm]').forEach((el) => { el.onclick = async () => { try { S = await api.del(`/notebook/shares/${el.dataset.nbsRm}`); draw(); } catch (err) { toast(err.message, 'error'); } }; });
  };
  openModal(`<div class="modal-head"><h2 style="margin:0">Share ${esc(kind === 'book' ? 'notebook' : 'section')}</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin:0 0 10px">Share ${esc(what)} with people or a team. They see its pages in their Notebook under <b>Shared with you</b>${kind === 'book' ? ' (every section in it, and any you add later)' : ''}: with <b>Can edit</b> they can change pages and add their own; with <b>Read only</b> they only read them. Only you rename, move or delete it, and change who it's shared with. A team is a department in the contacts: everyone in it, as it changes.</p>
    <div id="nbs-list" class="nbs-list"></div>
    <form id="nbs-add" class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap"><select id="nbs-who" style="flex:1;min-width:220px"></select>
      <select id="nbs-role"><option value="edit">Can edit</option><option value="read">Read only</option></select><button type="submit" class="primary">Share</button></form>
    ${kind === 'section' && book && !book.shared_with_me ? `<p class="small" style="margin:12px 0 0"><a href="#" id="nbs-whole">Share the whole notebook “${esc(book.name)}” instead</a></p>` : ''}
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button type="button" data-action="close-modal">Done</button></div>`);
  draw();
  $('#nbs-add').onsubmit = async (e) => { e.preventDefault(); const v = $('#nbs-who').value; if (!v) { toast('Pick a person or a team', 'error'); return; }
    try { S = await api.post('/notebook/shares', { kind, id: x.id, role: $('#nbs-role').value, ...(v[0] === 'a' ? { account_id: Number(v.slice(1)) } : { department: v.slice(1) }) }); toast('Shared'); draw(); } catch (err) { toast(err.message, 'error'); } };
  $('#nbs-whole')?.addEventListener('click', (e) => { e.preventDefault(); nbShareDialog('book', book, book); });
  // closed: the panel shows what's shared
  document.getElementById('modal')?.addEventListener('close', () => { if (state.view === 'notebook') renderNotebook(location.hash.split('/')[2] || undefined); }, { once: true });
}
