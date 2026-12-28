'use strict';
// ✨ The new layout (trial), phase 6: Notebook. Today's Notebook draws the tree and the page editor exactly as before
// (notebook.js); this file adds around it, only while the trial is on:
//   head:  Notebook · Mine | Team | Projects · + New page · ⋯ (Export, and Update from vault… on the guide)
//   tree:  "Unsorted · quick notes land here" at the top of your first notebook, and "SITHUB guide · read only"
//          (the Library's numbered guide pages) after your notebooks
//   Unsorted: a quick note box, then each quick note with Make a task, Attach to a project and Move to a section
//   the guide: a guide page, read only, in the page's place
// Quick notes and notebook pages are kept in different tables, so Unsorted is a list of the quick notes on top of
// the notebooks (nothing is moved); "Move to a section" makes the note a Blank page there and removes the quick note.

const nlNbOn = () => typeof nlOn === 'function' && nlOn();
const nlNbState = { guideAll: false };
let nlNbGuide = null; // the guide's pages (the Library's numbered ones), read once per visit
let nlNbQn = null; // the quick notes as last read (drawn at once next time; the fresh ones follow)
const nlGuideNum = (t) => (String(t).match(/^[\d.]+/) || ['999'])[0].split('.').filter(Boolean).map(Number);
const nlGuideSort = (a, b) => { const x = nlGuideNum(a.title); const y = nlGuideNum(b.title); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? -1) - (y[i] ?? -1); if (d) return d; } return a.title.localeCompare(b.title); };
async function nlGuidePages() {
  if (nlNbGuide) return nlNbGuide;
  let docs = []; try { docs = (await api.get('/library')).docs || []; } catch { docs = []; }
  return (nlNbGuide = docs.filter((d) => /^\d{1,2}([.\s_-]|$)/.test(d.title)).sort(nlGuideSort));
}

// renderNotebook is today's; the trial's parts are added after each drawing (it draws itself again on most clicks)
if (typeof renderNotebook === 'function') {
  const nbDraw = renderNotebook;
  // eslint-disable-next-line no-global-assign
  // (what the trial adds is fetched while Notebook draws, so it goes in as the page appears: fetched after, there
  // were moments with today's heading and a tree without Unsorted, whenever the fetch took longer than a frame)
  // Once the quick notes have been read, the next drawing uses those at once and puts the fresh ones in when they come
  // (the count, or the list on Unsorted), so the tree never shows without Unsorted while they're fetched.
  renderNotebook = async function nlRenderNotebook(id, sub) {
    if (!nlNbOn()) return nbDraw(id, sub);
    const fresh = api.get('/notes/inbox').catch(() => null);
    // (on Unsorted the list is the page: a note just added or moved must show as it is, so the fresh ones come first;
    // the page stays as it was until then)
    if (id === 'unsorted') nlNbQn = (await fresh) || nlNbQn;
    const pre = Promise.all([nlNbQn ? Promise.resolve(nlNbQn) : fresh, nlGuidePages()]);
    await nbDraw(id, sub);
    if (!document.querySelector('#main .nb')) return;
    const got = await pre; const used = got[0] || [];
    await nlNotebookAfter(id, sub, [used, got[1]]);
    const qn = await fresh; if (!qn) return;
    const same = qn.length === used.length && qn.every((n, i) => n.id === used[i]?.id && n.updated_at === used[i]?.updated_at);
    nlNbQn = qn; if (same || !nlNbOn()) return;
    const cnt = $('#main .nl-unsorted .nb-count'); if (cnt) cnt.textContent = qn.length;
    const work = $('#main .nb-main'); if (id === 'unsorted' && work) { work.innerHTML = nlUnsortedHtml(qn); nlUnsortedWire(work, qn); }
  };
}

async function nlNotebookAfter(id, sub, got = null) {
  const m = main(); const k = nlParts();
  const unsorted = id === 'unsorted'; const guideId = id === 'guide' ? Number(sub) || null : null; const onGuide = id === 'guide';
  const [qn, guide] = got || await Promise.all([api.get('/notes/inbox').catch(() => []), nlGuidePages()]);
  if (!m.querySelector('.nb')) return;
  m.classList.add('nl-nb');
  // ---- the head
  const tab = ['team', 'projects'].includes(store.get('nbTab', 'pages')) ? store.get('nbTab') : 'pages';
  const head = nlPageHead(); head.dataset.owner = 'notebook';
  const sec = Number(store.get('nbSec', 0));
  const more = [{ label: 'Export pages (PDF or Word)…', run: () => $('#nb-export')?.click() },
    ...(onGuide ? [{ label: 'Update from vault…', run: () => libraryImportDialog() }] : []),
    ...(nlTop('library') && !nlTop('library').hidden ? [{ label: 'Open the Library', run: () => { location.hash = '#/library'; } }] : [])];
  head.innerHTML = `${k.header({ title: 'Notebook', stream: { items: [['pages', 'Mine'], ['team', 'Team'], ['projects', 'Projects']], value: tab, label: 'Whose pages',
      onChange: (v) => { store.set('nbTab', v); if (unsorted || onGuide) location.hash = '#/notebook'; else renderNotebook(id, sub); } },
    primary: { label: '+ New page', run: () => nbNewDialog(sec ? { section_id: sec } : {}) }, more })}`;
  k.wire(head); head.hidden = false;
  // today's own heading, Export and switch are in the head now; the search box is the palette's (Ctrl K)
  $$('.nb-navtop h2, #nb-export, .nb-tabs, #nb-q', m).forEach((el) => el.classList.add('nl-hid'));
  // the tree's own + New (a section or a notebook) stays at the top of the tree, as a plain button: + New page is the page's one primary
  $('#nb-new', m)?.classList.remove('primary');

  // ---- the tree: Unsorted at the top of your first notebook, the guide after your notebooks
  const firstBook = $('.nb-books.nb-tree:not(.nb-strip) .nb-tbook', m);
  if (tab === 'pages' && firstBook) {
    const secs = $('.nb-tsecs', firstBook);
    const row = `<div class="nb-tnode nl-nb-virtual"><a class="nb-tsec nl-unsorted ${unsorted ? 'on' : ''}" style="--sec: var(--accent)" href="#/notebook/unsorted" title="Quick notes land here, from any page (N)">
        <span class="nb-tsec-bar"></span><span class="nb-tsec-n">Unsorted <span class="small muted">quick notes land here</span></span><span class="nb-count">${qn.length}</span></a></div>`;
    if (secs) secs.insertAdjacentHTML('afterbegin', row); else firstBook.insertAdjacentHTML('beforeend', `<div class="nb-tsecs">${row}</div>`);
  }
  const ownTree = $('.nb-books.nb-tree', m);
  if (tab === 'pages' && ownTree && guide.length) {
    const open = onGuide || !!store.get('nlGuideTree', false);
    const shown = open ? (nlNbState.guideAll || onGuide ? guide : guide.slice(0, 3)) : [];
    ownTree.insertAdjacentHTML('beforeend', `<div class="nb-tnode nb-tbook nl-nb-guide">
      <div class="nb-book ${onGuide ? 'on' : ''}" data-nl-guide-book title="The SITHUB guide: read only, from the Library"><button type="button" class="nb-chev ${open ? 'open' : ''}" data-nl-guide-fold aria-expanded="${open}" title="${open ? 'Close' : 'Open'}">›</button>
        <span class="nb-book-ic"></span><span class="nb-book-n">SITHUB guide<span class="nb-from">read only</span></span><span class="nb-count">${guide.length}</span></div>
      ${open ? `<div class="nb-tsecs nb-pagelist">${shown.map((d) => `<a class="nb-page ${guideId === d.id ? 'on' : ''}" href="#/notebook/guide/${d.id}" draggable="false"><span class="nb-page-top"><span class="nb-page-t">${esc(d.title)}</span></span></a>`).join('')}
        ${shown.length < guide.length ? `<button type="button" class="nl-link nl-nb-more" data-nl-guide-all>${guide.length - shown.length} more guide pages</button>` : ''}</div>` : ''}</div>`);
  }
  if (unsorted || onGuide) $$('.nb-tsec.on:not(.nl-unsorted), .nb-book.on:not([data-nl-guide-book]), .nb-page.on:not([href^="#/notebook/guide/"])', m).forEach((el) => el.classList.remove('on'));
  m.querySelector('[data-nl-guide-fold]')?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); store.set('nlGuideTree', !store.get('nlGuideTree', false)); renderNotebook(id, sub); });
  m.querySelector('[data-nl-guide-book]')?.addEventListener('click', (e) => { if (e.target.closest('[data-nl-guide-fold]')) return; if (guide[0]) location.hash = `#/notebook/guide/${guideId || guide[0].id}`; });
  m.querySelector('[data-nl-guide-all]')?.addEventListener('click', () => { nlNbState.guideAll = true; store.set('nlGuideTree', true); renderNotebook(id, sub); });

  // ---- the page's place: Unsorted, or a guide page
  const work = $('.nb-main', m); if (!work) return;
  if (unsorted) { work.innerHTML = nlUnsortedHtml(qn); nlUnsortedWire(work, qn); }
  if (onGuide) {
    const doc = guide.find((d) => d.id === guideId) || guide[0];
    if (!doc) { work.innerHTML = '<div class="card empty">The guide isn\'t in this SITHUB yet: it comes in with the Library (⋯ › Update from vault…).</div>'; return; }
    let d; try { d = await api.get(`/library/docs/${doc.id}`); } catch (err) { work.innerHTML = `<div class="card empty">${esc(err.message)}</div>`; return; }
    const i = guide.indexOf(doc); const prev = guide[i - 1]; const next = guide[i + 1];
    work.innerHTML = `<article class="nl-card nl-guide-page"><div class="small muted">SITHUB guide · read only · updated ${esc(fmtDate(d.updated_at || doc.updated_at))}</div>
      <h1>${esc(d.title)}</h1><div class="md">${d.html || ''}</div>
      <nav class="nl-guide-nav">${prev ? `<a href="#/notebook/guide/${prev.id}">‹ ${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a href="#/notebook/guide/${next.id}">${esc(next.title)} ›</a>` : ''}</nav></article>`;
    // links to other guide pages stay in Notebook
    const ids = new Set(guide.map((g) => String(g.id)));
    $$('a[href^="#/library/"]', work).forEach((a) => { const t = a.getAttribute('href').split('/')[2]; if (ids.has(t)) a.setAttribute('href', `#/notebook/guide/${t}`); });
  }
}

function nlUnsortedHtml(qn) {
  const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `<div class="nl-unsorted-page">
    <section class="nl-card"><div class="small muted">My notebook › Unsorted</div>
      <form class="nl-qn-new" data-nl-qn-new><input type="text" maxlength="4000" placeholder="Quick note… it lands here, from any page" aria-label="A quick note" autocomplete="off"><kbd title="Quick note from any page">N</kbd></form></section>
    <section class="nl-card"><div class="nl-card-h"><h2>Quick notes to file · ${qn.length}</h2></div>
      ${qn.length ? `<ul class="nl-qn-file">${qn.map((n) => `<li data-qn="${n.id}"><div class="small muted">${esc(n.title && !/^quick note$/i.test(n.title.trim()) ? n.title : 'Quick note')} · ${esc(when(n.created_at))}</div>
        <div class="nl-qn-body">${linkify(n.body)}</div>
        <div class="nl-qn-acts"><button type="button" class="nl-btn" data-nl-qn="task">Make a task</button><button type="button" class="nl-btn" data-nl-qn="project">Attach to a project</button><button type="button" class="nl-btn" data-nl-qn="section">Move to a section</button>
          <span class="nl-qn-x"><button type="button" class="nl-btn nl-icon nl-xs" data-action="qn-edit" data-id="${n.id}" aria-label="Change the note">${nlSym('edit')}</button><button type="button" class="nl-btn nl-icon nl-xs" data-action="qn-delete" data-id="${n.id}" aria-label="Delete the note">✕</button></span></div></li>`).join('')}</ul>`
    : '<p class="nl-empty">Nothing to file. A quick note (N, from any page) lands here.</p>'}</section>
    <p class="small muted">Quick notes sit here until they're filed: on a task, on a project, or as a page in one of your sections.</p></div>`;
}

function nlUnsortedWire(work, qn) {
  const f = $('[data-nl-qn-new]', work); const inp = $('input', f);
  f.onsubmit = async (e) => { e.preventDefault(); const body = inp.value.trim(); if (!body) return;
    try { await api.post('/notes', { inbox: true, title: quickNoteTitle(), body }); toast('Quick note saved'); renderNotebook('unsorted'); } catch (err) { toast(err.message, 'error'); } };
  work.onclick = async (e) => {
    const b = e.target.closest('[data-nl-qn]'); if (!b) return;
    const n = qn.find((x) => x.id === Number(b.closest('[data-qn]').dataset.qn)); if (!n) return;
    // Make a task and Attach to a project are today's Assign, opened on that choice
    if (b.dataset.nlQn === 'task') { store.set('lastNoteMode', 'new'); return assignNoteDialog(n); }
    if (b.dataset.nlQn === 'project') { store.set('lastNoteMode', 'project'); return assignNoteDialog(n); }
    nlQnToSection(n);
  };
}

// Move to a section: a Blank page in the section picked, with the note's text; the quick note is then removed
async function nlQnToSection(n) {
  const r = await nbList();
  const opts = r.books.flatMap((b) => b.sections.filter((s) => s.role !== 'read').map((s) => [s.id, `${b.name} › ${s.name}`]));
  const last = Number(store.get('nlQnSec', 0));
  openModal(`<div class="modal-head"><h2 style="margin:0">Move to a section</h2><button class="icon" data-action="close-modal">✕</button></div>
    <p class="small muted" style="margin-top:0">The note becomes a page (Blank) in the section you pick, and leaves the quick notes.</p>
    <label class="small muted">Title<input id="nl-qs-title" maxlength="200" value="${esc(noteTaskTitle(n) || 'Quick note')}" style="width:100%"></label>
    <label class="small muted" style="display:block;margin-top:8px">Section<select id="nl-qs-sec" style="width:100%">${opts.map(([id, l]) => `<option value="${id}" ${id === last ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <div class="row" style="margin-top:12px"><div class="spacer"></div><button data-action="close-modal">Cancel</button><button class="primary" id="nl-qs-go">Move</button></div>`);
  $('#nl-qs-go').onclick = async () => {
    const section_id = Number($('#nl-qs-sec').value); store.set('nlQnSec', section_id);
    const html = esc(n.body).replace(/\r?\n/g, '<br>');
    try {
      const p = await api.post('/notebook', { template: 'blank', title: $('#nl-qs-title').value.trim() || 'Quick note', section_id, fields: { notes: html } });
      await api.del(`/notes/${n.id}`);
      closeModal(); toast('Moved to the section'); location.hash = `#/notebook/${p.id}`;
    } catch (err) { toast(err.message, 'error'); }
  };
}
