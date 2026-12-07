'use strict';
// 📦 What's new: the updates released to the shared server (src/changelog.js, from docs/data.js › RELEASES), newest
// first, each with what changed; Copy for email puts the announcement on the clipboard (formatted, and as text).

const WN_AREA = { platform: 'Platform', projects: 'Projects & tasks', knowledge: 'Knowledge', reporting: 'Reporting', production: 'Production', capacity: 'Capacity', look: 'Look & feel' };

async function whatsNew(version = null) {
  let d; try { d = await api.get('/changelog'); } catch (err) { toast(err.message, 'error'); return; }
  if (!d.releases.length) { toast('No updates recorded yet'); return; }
  const r = d.releases.find((x) => x.version === version) || d.releases[0];
  openModal(`
    <div class="modal-head"><div><h2 style="margin:0">What's new in SITHUB</h2><div class="small muted">This copy is version <b>${esc(d.version || '—')}</b></div></div><button class="icon" data-action="close-modal">✕</button></div>
    ${d.releases.length > 1 ? `<div class="seg" style="margin-bottom:10px;flex-wrap:wrap">${d.releases.map((x) => `<button type="button" data-wn="${esc(x.version)}" class="${x.version === r.version ? 'on' : ''}">${esc(x.version)}</button>`).join('')}</div>` : ''}
    <div class="wn-head"><span class="wn-ver">Update ${esc(r.version)}</span>${r.date ? `<span class="muted">${esc(fmtDate(r.date))}</span>` : ''}</div>
    ${r.summary ? `<p style="margin:6px 0 12px">${esc(r.summary)}</p>` : ''}
    <ul class="wn-list">${r.items.map((it) => `<li><div><b>${esc(it.title)}</b> <span class="pill wn-area">${esc(WN_AREA[it.area] || it.area || '')}</span></div><div>${esc(it.text)}</div>
      ${it.points.length ? `<ul class="small muted">${it.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>
    ${r.also.length ? `<div class="cx-sec">Also</div><ul class="wn-also">${r.also.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
    <div class="row" style="margin-top:12px;gap:8px"><span class="small muted">To announce it: paste into an email (the subject is copied first, on its own line).</span><span class="spacer"></span>
      <button type="button" data-wn-copy="text">Copy as plain text</button><button type="button" class="primary" data-wn-copy="html">📋 Copy for email</button></div>`, { wide: true });
  $('#modal-body').onclick = async (e) => {
    const v = e.target.closest('[data-wn]'); if (v) { whatsNew(v.dataset.wn); return; }
    const c = e.target.closest('[data-wn-copy]'); if (!c) return;
    try {
      const m = await api.get(`/changelog/${encodeURIComponent(r.version)}/email`);
      const text = `${m.subject}\n\n${m.text}`;
      if (c.dataset.wnCopy === 'html' && window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([`<p><b>${esc(m.subject)}</b></p>${m.html}`], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
      } else await navigator.clipboard.writeText(text);
      toast(`Copied: “${m.subject}” and the list of changes`);
    } catch (err) { toast(`Couldn't copy (${err.message}): select the text instead`, 'error'); }
  };
}

// after an update: once per browser, a note that it's been updated (not on a first visit: nothing to compare with)
function whatsNewNotice(version) {
  if (!version) return;
  let seen = null; try { seen = localStorage.getItem('sithubSeenVersion'); localStorage.setItem('sithubSeenVersion', version); } catch { return; }
  if (!seen || seen === version) return;
  const n = document.createElement('div'); n.className = 'wn-notice';
  n.innerHTML = `<span>SITHUB has been updated to <b>${esc(version)}</b>.</span><button type="button" class="link" data-wn-open>See what's new</button><button type="button" class="icon" data-wn-close title="Close">✕</button>`;
  document.body.append(n);
  n.onclick = (e) => { if (e.target.closest('[data-wn-open]')) { whatsNew(version); n.remove(); } else if (e.target.closest('[data-wn-close]')) n.remove(); };
  setTimeout(() => n.remove(), 30000);
}
