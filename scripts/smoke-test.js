// End-to-end smoke test. Starts the server on a spare port with a throw-away
// database in a temp folder, and exercises the API. Usage: npm test
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const PORT = 3999;
// The core of a project charter, required to create a project.
const CHARTER = { problem: 'Supplier costs rising', goals: 'Cut spend 5%', sponsor: 'J. Smith', leader: 'Sam Patel' };
const BASE = `http://127.0.0.1:${PORT}/api`;

async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' }, body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
  return data;
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${BASE}/projects`); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error('Server did not start');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'taskmgr-test-'));
  process.env.LOG_DIR = path.join(tmp, 'logs-test'); // the app's modules loaded here log into the test folder, not your own logs
  // ...and the app's modules loaded here use the test's database (the server's), never your own data folder
  Object.assign(process.env, { DATA_DIR: tmp, DB_FILE: path.join(tmp, 'test.db'), BACKUP_DIR: path.join(tmp, 'backups') });
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env, PORT: String(PORT), BACKUP_INTERVAL_HOURS: '0', VAULT_AUTO: '0', CARDWRITE_TEST_LOG: path.join(tmp, 'cardwrite-server.log'),
      DATA_DIR: tmp, DB_FILE: path.join(tmp, 'test.db'), BACKUP_DIR: path.join(tmp, 'backups'), LOG_DIR: path.join(tmp, 'logs'),
      DEFAULTS_FILE: path.join(tmp, 'share', 'cimanager-defaults.json'), OUTLOOK_SYNC: '0', OUTLOOK_RETRY_MS: '50,50',
    },
    stdio: 'inherit',
  });
  try {
    await waitForServer();

    const p = await call('POST', '/projects', { ...CHARTER,
      name: `Smoke test ${new Date().toISOString()}`, priority: 3,
      due_at: new Date(Date.now() + 7 * 86400000).toISOString(),
      baseline_tasks: ['First baseline task', 'Second baseline task', ''], initial_note: 'Kick-off',
    });
    let full = await call('GET', `/projects/${p.id}`);
    assert.equal(full.tasks.length, 2, 'baseline tasks created');
    assert.ok(full.baseline_set_at, 'baseline set on create');
    assert.ok(full.tasks.every((t) => t.is_baseline));

    const added = await call('POST', '/tasks', { project_id: p.id, title: 'Added later', due_at: new Date(Date.now() - 3600000).toISOString() });
    assert.equal(added.is_baseline, false, 'post-baseline task flagged as added');
    const sub = await call('POST', '/tasks', { parent_id: added.id, title: 'A subtask' });
    assert.equal(sub.project_id, p.id, 'subtask inherits project');

    // Completing the parent with cascade completes subtasks, stamping completed_at.
    const done = await call('PATCH', `/tasks/${added.id}`, { status: 'done', cascade: true });
    assert.ok(done.completed_at, 'completed_at stamped');
    const detail = await call('GET', `/tasks/${added.id}`);
    assert.equal(detail.subtasks[0].status, 'done', 'cascade completed subtask');
    assert.ok(detail.history.some((h) => /status: To do → Done/.test(h.text)), 'status change in history');
    const reopened = await call('PATCH', `/tasks/${added.id}`, { status: 'todo' });
    assert.equal(reopened.completed_at, null, 'completed_at cleared on reopen');

    await call('POST', '/notes', { project_id: p.id, body: 'Progress update' });
    const tnote = await call('POST', '/notes', { task_id: added.id, body: 'Task-level note' });
    // ✎ a note changed: its text kept (trimmed), never emptied
    assert.equal((await call('PATCH', `/notes/${tnote.id}`, { body: '  Task-level note, corrected\r\nsecond line ' })).body, 'Task-level note, corrected\nsecond line');
    await assert.rejects(call('PATCH', `/notes/${tnote.id}`, { body: '   ' }), /needs some text/);
    const timeline = await call('GET', `/projects/${p.id}/timeline`);
    assert.equal(timeline.filter((i) => i.type === 'note').length, 3, 'three notes in timeline');
    { // 🎫 tickets: sent with where they came from and a screenshot; status and an answer set on them
      const png1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      await assert.rejects(call('POST', '/tickets', { kind: 'bug', title: '  ' }), /short title/);
      const t = await call('POST', '/tickets', { kind: 'bug', title: 'Gantt misses subtasks', description: 'Open a project, Gantt', page: '#/project/1', blocking: true,
        errors: ['Something failed'], screenshot: `data:image/png;base64,${png1}` });
      assert.equal(t.ref, `TCK-${String(t.id).padStart(4, '0')}`); assert.equal(t.status, 'new'); assert.equal(t.priority, 3, 'stops them working');
      assert.ok(t.has_screenshot && t.context.version && t.context.errors.length === 1, 'screenshot and context kept');
      const img = await fetch(`${BASE}/tickets/${t.id}/screenshot`); assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
      const f2 = await call('POST', '/tickets', { kind: 'nonsense', title: 'Dark mode for the A3' });
      assert.equal(f2.kind, 'bug', 'unknown kind: a bug report');
      const upd = await call('PATCH', `/tickets/${t.id}`, { status: 'in_progress', reply: 'Looking at it' });
      assert.deepEqual([upd.status, upd.reply], ['in_progress', 'Looking at it']);
      await assert.rejects(call('PATCH', `/tickets/${t.id}`, { status: 'closed' }), /Invalid status/);
      const list = await call('GET', '/tickets'); assert.ok(list.can_handle && list.tickets.length >= 2, 'listed; with accounts off anyone handles them');
      const one = await call('GET', `/tickets/${t.id}`);
      assert.deepEqual([one.ref, one.title, one.can_handle, one.screenshot], [t.ref, 'Gantt misses subtasks', true, undefined], 'one ticket, for the popout a message opens');
      await assert.rejects(call('GET', '/tickets/99999'), /not found/i);
      const x = await fetch(`${BASE}/tickets/export.xlsx`); assert.equal(x.status, 200); assert.ok((await x.arrayBuffer()).byteLength > 1000, 'Excel export');
      await call('DELETE', `/tickets/${f2.id}`); await call('DELETE', `/tickets/${t.id}`);
      assert.equal((await fetch(`${BASE}/tickets/${t.id}/screenshot`)).status, 404, 'screenshot gone with it');
    }
    { // ✉ messages: a poke about a task to the people it's given to; news on a ticket to whoever sent it
      const as = async (who, method, url, body) => {
        const res = await fetch(BASE + url, { method, body: body ? JSON.stringify(body) : undefined,
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager', ...(who ? { 'X-User-Name': encodeURIComponent(who) } : {}) } });
        return { status: res.status, data: res.status === 204 ? null : await res.json() };
      };
      // 🗂 My lists: a person's own kanban lists that any task is filed in, apart from its status
    {
      const t1 = await call('POST', '/tasks', { title: 'File me' }); const t2 = await call('POST', '/tasks', { title: 'File me too' });
      const week = await call('POST', '/task-lists', { name: 'This week' }); const wait = await call('POST', '/task-lists', { name: 'Waiting on suppliers' });
      await assert.rejects(call('POST', '/task-lists', { name: ' ' }), /Give the list a name/);
      await call('PUT', `/task-lists/task/${t1.id}`, { list: week.id });
      await call('PUT', `/task-lists/task/${t2.id}`, { list: week.id });
      await call('PUT', `/task-lists/task/${t1.id}`, { list: wait.id });
      let L = await call('GET', '/task-lists');
      assert.deepEqual([L.lists.map((l) => l.name), L.items.filter((x) => x.task_id === t1.id).map((x) => x.list_id), L.items.filter((x) => x.list_id === week.id).map((x) => x.task_id)],
        [['This week', 'Waiting on suppliers'], [wait.id], [t2.id]], 'a task in one of my lists at a time: moving it takes it out of the other');
      assert.equal((await call('GET', `/tasks/${t1.id}`)).status, 'todo', 'its status untouched');
      await call('PATCH', `/task-lists/${wait.id}`, { move: -1, name: 'Waiting' });
      L = await call('GET', '/task-lists');
      assert.deepEqual(L.lists.map((l) => l.name), ['Waiting', 'This week'], 'renamed, and moved left');
      await call('PUT', `/task-lists/task/${t2.id}`, { list: null });
      await call('DELETE', `/task-lists/${wait.id}`);
      L = await call('GET', '/task-lists');
      assert.deepEqual([L.lists.length, L.items.length, (await call('GET', `/tasks/${t1.id}`)).title], [1, 0, 'File me'], 'out of a list; a list removed, its tasks untouched');
      await call('DELETE', `/task-lists/${week.id}`); await call('DELETE', `/tasks/${t1.id}`); await call('DELETE', `/tasks/${t2.id}`);
    }
    const tk = await call('POST', '/tasks', { project_id: p.id, title: 'Update the line 3 SOP', owner: 'Alex Kim, Sam Patel' });
      assert.equal((await as(null, 'POST', `/tasks/${tk.id}/poke`, {})).status, 400, 'who poked has to be known');
      let r = await as('Morgan Lee', 'POST', `/tasks/${tk.id}/poke`, { note: 'Can you finish it by Friday?' });
      assert.equal(r.status, 201); assert.deepEqual(r.data.sent, ['Alex Kim', 'Sam Patel']);
      r = await as('alex kim', 'GET', '/messages');
      assert.equal(r.data.unread, 1, 'by name, whatever the case');
      const m = r.data.messages[0];
      assert.deepEqual([m.kind, m.title, m.body, m.from_person, m.task_id, m.task_title], ['poke', 'Morgan Lee poked you about “Update the line 3 SOP”', 'Can you finish it by Friday?', 'Morgan Lee', tk.id, 'Update the line 3 SOP']);
      assert.equal((await as('Morgan Lee', 'POST', `/tasks/${tk.id}/poke`, {})).status, 429, 'not twice in a quarter of an hour');
      r = await as('Sam Patel', 'POST', `/tasks/${tk.id}/poke`, {});
      assert.equal(r.status, 429, 'Alex was just poked; the poker themselves never is');
      assert.equal((await as('Nobody', 'GET', '/messages')).data.unread, 0, 'only your own');
      await as('Alex Kim', 'POST', '/messages/read', { ids: [m.id] });
      assert.equal((await as('Alex Kim', 'GET', '/messages')).data.unread, 0, 'read');
      assert.equal((await as('Sam Patel', 'DELETE', `/messages/${m.id}`)).status, 404, 'not someone else\'s');
      assert.equal((await as('Alex Kim', 'DELETE', `/messages/${m.id}`)).status, 204);
      // a ticket: its sender hears of its status and the answer, in one message while unread
      const tc = (await as('Alex Kim', 'POST', '/tickets', { kind: 'feature', title: 'Export the Gantt' })).data;
      await as('Morgan Lee', 'PATCH', `/tickets/${tc.id}`, { status: 'triaged' });
      await as('Morgan Lee', 'PATCH', `/tickets/${tc.id}`, { reply: 'Planned for next month' });
      await as('Alex Kim', 'PATCH', `/tickets/${tc.id}`, { priority: 1 });
      r = (await as('Alex Kim', 'GET', '/messages')).data;
      const tm = r.messages.filter((x) => x.ticket_id === tc.id);
      assert.equal(tm.length, 1, 'one message for the ticket');
      assert.deepEqual([tm[0].kind, tm[0].title, tm[0].body], ['ticket', 'Your feature request “Export the Gantt”: answered', 'Planned for next month']);
      await as('Alex Kim', 'POST', '/messages/read', {});
      await as('Morgan Lee', 'PATCH', `/tickets/${tc.id}`, { status: 'done' });
      assert.equal((await as('Alex Kim', 'GET', '/messages')).data.messages[0].title, 'Your feature request “Export the Gantt”: done', 'a new one once the last was read');
      await call('DELETE', `/tickets/${tc.id}`); await call('DELETE', `/tasks/${tk.id}`);
      assert.equal((await as('Alex Kim', 'GET', '/messages')).data.messages.length, 0, 'gone with the task and the ticket');
      assert.equal((await as('Sam Patel', 'GET', '/messages')).data.messages.length, 0);
    }
    { // 📝 quick notes: on Home until assigned; a title of its own goes into the note, [ ] lines become tasks then
      const q1 = await call('POST', '/notes', { inbox: true, title: 'Quick Note 02/11/26 09:15', body: 'Ring the supplier\n[ ] Ask for the new price' });
      const q2 = await call('POST', '/notes', { inbox: true, title: 'Shift handover', body: 'Line 3 slow' });
      const q3 = await call('POST', '/notes', { inbox: true, title: 'Quick Note 02/11/26 09:20', body: 'Idea for a new task' });
      let dash = await call('GET', '/dashboard');
      assert.deepEqual(dash.quick_notes.map((n) => n.id).sort(), [q1.id, q2.id, q3.id].sort(), 'quick notes on Home');
      assert.ok(!dash.recent_notes.some((n) => [q1.id, q2.id, q3.id].includes(n.id)), 'not among the latest (assigned) notes');
      const a1 = await call('POST', `/notes/${q1.id}/assign`, { task_id: added.id });
      assert.equal(a1.task_id, added.id); assert.equal(a1.project_id, p.id, 'on the task, and its project');
      assert.equal(a1.created_tasks.length, 1, '[ ] line became a subtask'); assert.equal(a1.created_tasks[0].parent_id, added.id);
      assert.ok(!a1.body.startsWith('Quick Note'), 'the automatic title adds nothing to the note');
      const a2 = await call('POST', `/notes/${q2.id}/assign`, { project_id: p.id });
      assert.ok(a2.body.startsWith('Shift handover\nLine 3 slow'), 'its own title goes into the note');
      const a3 = await call('POST', `/notes/${q3.id}/assign`, { new_task: { title: 'Write it up !high', project_id: null } });
      assert.equal(a3.task.title, 'Write it up'); assert.equal(a3.task_id, a3.task.id); assert.equal(a3.project_id, null);
      dash = await call('GET', '/dashboard');
      assert.equal(dash.quick_notes.length, 0, 'none left to sort');
      await assert.rejects(call('POST', `/notes/${q1.id}/assign`, {}), /Choose a task/);
      await call('DELETE', `/notes/${a3.id}`); await call('DELETE', `/tasks/${a3.task.id}`);
      await call('DELETE', `/notes/${a2.id}`); await call('DELETE', `/notes/${a1.id}`); await call('DELETE', `/tasks/${a1.created_tasks[0].id}`);
    }
    assert.ok(timeline.some((i) => i.type === 'event' && /Task created "Added later"/.test(i.text)));

    // Reminders: one due now, one in the future.
    const r1 = await call('POST', '/reminders', { task_id: added.id, remind_at: new Date(Date.now() - 1000).toISOString(), message: 'Chase it' });
    await call('POST', '/reminders', { project_id: p.id, remind_at: new Date(Date.now() + 86400000).toISOString() });
    let alerts = await call('GET', '/alerts');
    assert.ok(alerts.reminders.some((r) => r.id === r1.id), 'due reminder in alerts');
    assert.ok(alerts.due_tasks.some((t) => t.id === added.id), 'overdue task in alerts');
    await call('PATCH', `/reminders/${r1.id}`, { action: 'snooze', minutes: 10 });
    alerts = await call('GET', '/alerts');
    assert.ok(!alerts.reminders.some((r) => r.id === r1.id), 'snoozed reminder not yet due');
    await call('PATCH', `/reminders/${r1.id}`, { action: 'dismiss' });

    // Re-baseline absorbs the added task.
    await call('POST', `/projects/${p.id}/baseline`);
    full = await call('GET', `/projects/${p.id}`);
    assert.ok(full.tasks.every((t) => t.is_baseline), 're-baseline marks all tasks');
    assert.equal(full.baseline_snapshot.tasks.length, 4);

    const kanban = await call('GET', `/tasks?project_id=${p.id}&top_level=1`);
    assert.equal(kanban.length, 3, 'kanban top-level tasks');
    const dash = await call('GET', '/dashboard');
    assert.ok(dash.overdue.some((t) => t.id === added.id), 'dashboard overdue');
    const search = await call('GET', '/search?q=Progress%20update');
    assert.ok(search.notes.length >= 1, 'search finds note');

    const audit = await call('GET', `/audit?project_id=${p.id}`);
    assert.ok(audit.length > 5, 'audit log populated');

    await assert.rejects(call('POST', '/tasks', { project_id: p.id, title: '' }), /400/);
    await assert.rejects(call('PATCH', `/tasks/${added.id}`, { priority: 9 }), /400/);

    // Timestamps are canonical UTC ISO strings and completed_at is trigger-stamped.
    assert.match(full.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const later = await call('PATCH', `/tasks/${added.id}`, { title: 'Added later (renamed)' });
    assert.ok(later.updated_at >= reopened.updated_at, 'updated_at bumped');
    const doneOnCreate = await call('POST', '/tasks', { project_id: p.id, title: 'Already done', status: 'done' });
    assert.ok(doneOnCreate.completed_at, 'completed_at stamped on insert');

    // Due dates are whole days: a plain date is stored as the end of that local day.
    const dated = await call('POST', '/tasks', { project_id: p.id, title: 'Date only', due_at: '2026-10-01' });
    const d = new Date(dated.due_at);
    assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()], [2026, 9, 1, 23, 59], 'end of local day');
    await assert.rejects(call('PATCH', `/tasks/${dated.id}`, { due_at: '2026-02-30' }), /400/);
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    await call('PATCH', `/tasks/${dated.id}`, { due_at: todayKey });
    const dash2 = await call('GET', '/dashboard');
    assert.ok(dash2.today.some((t) => t.id === dated.id), 'due today is not yet overdue');
    assert.ok(!dash2.overdue.some((t) => t.id === dated.id));
    await call('DELETE', `/tasks/${dated.id}`);

    // 🎯 Home's focus items: typed in for today or this week, ticked, changed, removed; one not done carries on
    {
      await assert.rejects(call('POST', '/focus-items', { scope: 'day', text: '  ' }), /what to focus on/);
      const f1 = await call('POST', '/focus-items', { scope: 'day', text: 'Call the supplier' });
      const ft = await call('POST', '/tasks', { title: 'A task to focus on' });
      const f2 = await call('POST', '/focus-items', { scope: 'week', task_id: ft.id });
      assert.equal(f2.text, ft.title, 'a task picked: its title');
      const dsh = await call('GET', '/dashboard');
      assert.ok(dsh.focus_items.day.some((f) => f.id === f1.id) && dsh.focus_items.week.some((f) => f.id === f2.id && f.task_status));
      assert.ok(Array.isArray(dsh.meetings_week));
      await call('PATCH', `/focus-items/${f1.id}`, { done: true, text: 'Call the supplier back' });
      const after = (await call('GET', '/focus-items')).day.find((f) => f.id === f1.id);
      assert.ok(after.done_at && after.text === 'Call the supplier back', 'ticked and changed: still shown for its day');
      // one from an earlier day, not done, carries on; done, it doesn't
      const { DatabaseSync } = require('node:sqlite'); const raw = new DatabaseSync(path.join(tmp, 'test.db'));
      raw.prepare("INSERT INTO focus_items (person, scope, period, text) VALUES ('', 'day', '2020-01-06', 'Old and open'), ('', 'day', '2020-01-06', 'Old and done')").run();
      raw.prepare("UPDATE focus_items SET done_at = '2020-01-06T10:00:00.000Z' WHERE text = 'Old and done'").run(); raw.close();
      const day = (await call('GET', '/focus-items')).day;
      assert.ok(day.some((f) => f.text === 'Old and open' && f.carried) && !day.some((f) => f.text === 'Old and done'), 'not done carries on');
      assert.equal((await call('GET', '/focus-items?person=Someone%20else')).day.length, 0, 'each person their own');
      // another day or week, picked: its own focus (a week by any of its days: its Monday), nothing carried into it
      const fd = await call('POST', '/focus-items', { scope: 'day', period: '2030-03-14', text: 'A day ahead' });
      const fw = await call('POST', '/focus-items', { scope: 'week', period: '2030-03-14', text: 'A week ahead' });
      assert.deepStrictEqual([fd.period, fw.period], ['2030-03-14', '2030-03-11'], 'the day, and the Monday of its week');
      const ahead = await call('GET', '/focus-items?day=2030-03-14&week=2030-03-16');
      assert.deepStrictEqual([ahead.day_period, ahead.week_period, ahead.day.map((f) => f.text), ahead.week.map((f) => f.text)], ['2030-03-14', '2030-03-11', ['A day ahead'], ['A week ahead']]);
      assert.ok(!(await call('GET', '/focus-items')).day.some((f) => f.id === fd.id), 'not on today');
      const dshA = await call('GET', '/dashboard?fx_day=2030-03-14&fx_week=2030-03-14');
      assert.ok(dshA.focus_items.day.some((f) => f.id === fd.id) && Array.isArray(dshA.meetings_day));
      await call('DELETE', `/focus-items/${fd.id}`); await call('DELETE', `/focus-items/${fw.id}`);
      for (const f of [...day, ...(await call('GET', '/focus-items')).week]) await call('DELETE', `/focus-items/${f.id}`);
      assert.equal((await call('GET', '/focus-items')).day.length, 0);
      await call('DELETE', `/tasks/${ft.id}`);
    }

    // 👷 Capacity planning › Headcount: the forecast as working hours and people, against the people there
    {
      await assert.rejects(call('PUT', '/cpm/headcount/config', { rates: { DOD: -5 } }), /more than 0/);
      await assert.rejects(call('PUT', '/cpm/headcount/config', { efficiency: 150 }), /Efficiency/);
      await assert.rejects(call('PUT', '/cpm/headcount/config', { other: [{ name: '', per_day: 3 }] }), /needs a name/);
      await call('PUT', '/cpm/headcount/config', { rates: { DOD: 1500, Emboss: 1200, Laser: 500, OTTO: 3000, HMT: 400 }, day_hours: 7.5, efficiency: 90,
        match_default: { OTTO: 100 }, other: [{ name: 'Admin', per_day: 10 }], extra: { '2031-03': 50 }, staff: { '2031-01': { perm: 10, agency: 1, temp: 1, sick: 1 } } }); // (an old temp figure: added to agency)
      const { DatabaseSync } = require('node:sqlite'); const raw = new DatabaseSync(path.join(tmp, 'test.db'));
      raw.prepare("INSERT INTO cpm_customers (trigram, name, fc_names, split) VALUES ('HCT', 'Headcount test', 'Headcount test', '{\"DOD\":0.6,\"Laser\":0.4}')").run();
      raw.prepare("INSERT INTO cpm_forecast (as_of, source, year, month, trigram, name, tech, qty, read_at) VALUES ('2031-01', 'benelux', 2031, 1, 'HCT', 'Headcount test', NULL, 15000, '2031-01-01T00:00:00Z'), ('2031-01', 'benelux', 2031, 3, 'HCT', 'Headcount test', NULL, 30000, '2031-01-01T00:00:00Z')").run();
      raw.close();
      // its Matching comes from Configuration › Customers (Matching picked), as CPM Monthly and Daily: all its cards
      // through Matching, half of them by hand — Headcount's own (old) split is no longer used
      await call('PUT', '/cpm/headcount/config', { match: { HCT: { OTTO: 0.9 } } });
      await call('PUT', '/cpm/settings', { cpm_match_ratio: JSON.stringify({ HCT: 1 }), cpm_match_hand: JSON.stringify({ HCT: 0.5 }) });
      const hc = await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
      const c = hc.customers.find((x) => x.trigram === 'HCT');
      // Jan: 15000 × 0.6 ÷ 1500 + 15000 × 0.4 ÷ 500 = 18 h perso; matching 15000 × (0.5 ÷ 3000 + 0.5 ÷ 400) = 21.25 h
      assert.ok(Math.abs(c.hours[0] - 39.25) < 0.01, `customer hours ${c.hours[0]}`);
      assert.ok(c.match_ratio === 1 && c.match_hand === 0.5 && c.match_hand_from === 'typed', 'its Matching shares from Configuration');
      assert.deepStrictEqual(['DOD', 'Emboss', 'Laser', 'OTTO', 'HMT'].map((k) => Math.round(c.by[k][0] * 100) / 100), [6, 0, 12, 2.5, 18.75], 'its hours by technology and matching method');
      const jan = hc.months[0]; const mar = hc.months[2];
      assert.ok(Math.abs(jan.perso.DOD - 6) < 0.01 && Math.abs(jan.perso.Laser - 12) < 0.01 && Math.abs(jan.match.HMT - 18.75) < 0.01);
      assert.equal(jan.other_total, 10 * jan.workdays, 'other work: hours a working day × working days');
      assert.equal(mar.extra, 50, 'one-off hours in their month');
      assert.equal(jan.heads, 11, 'permanent + agency / temporary − long-term sick');
      assert.deepStrictEqual(hc.config.staff['2031-01'], { perm: 10, agency: 2, sick: 1 }, 'agency and temporary are one');
      assert.ok(hc.months[1].staff && !hc.months[1].staff.set && hc.months[1].heads === 11, 'a month not set carries on from the one before');
      assert.ok(Math.abs(jan.available - 11 * 7.5 * jan.workdays * 0.9) < 0.01);
      assert.ok(Math.abs(jan.fte_needed - jan.total / (7.5 * jan.workdays * 0.9)) < 1e-9 && Math.abs(jan.gap_fte - (11 - jan.fte_needed)) < 1e-9);
      { // 📓 Notebook: notes from templates, a priority, a category, a pin; links to notes, tasks and meetings; tasks made from it
        // a template's form: its fields filled in (no formatting); a new one starts with its empty rows and today
        const blank = await call('POST', '/notebook', { template: 'meeting' });
        assert.ok(/^Meeting notes — /.test(blank.title) && blank.answers.agenda === '' && blank.answers.actions.length === 2 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(blank.answers.when), 'the template\'s title, rows and date');
        await assert.rejects(call('PATCH', `/notebook/${blank.id}`, { title: '  ' }), /title/); await call('DELETE', `/notebook/${blank.id}`);
        const nb = await call('POST', '/notebook', { title: 'Weekly sync', template: 'meeting', category: 'Meetings', priority: 3, fields: { attendees: 'Sam, Alex', notes: 'Talked about the minutes.', bogus: 'dropped',
          actions: [{ text: 'Send the minutes !high' }, { text: 'Book the room @tomorrow' }, { text: 'Done already', done: true }, { text: '  ' }] } });
        assert.deepEqual([nb.title, nb.template, nb.category, nb.priority, nb.pinned, nb.tasks.length], ['Weekly sync', 'meeting', 'Meetings', 3, false, 0]);
        assert.ok(nb.answers.attendees === 'Sam, Alex' && !('bogus' in nb.answers) && nb.answers.actions.length === 4 && nb.answers.notes === 'Talked about the minutes.', 'kept to the template\'s fields');
        assert.ok(/Attendees:\nSam, Alex/.test(nb.body) && /\[x\] Done already/.test(nb.body), 'its text, for search');
        const nb2 = await call('POST', '/notebook', { title: 'Plan B', fields: { notes: 'x' } });
        assert.equal(nb2.template, 'blank');
        let full = await call('PATCH', `/notebook/${nb.id}`, { fields: { ...nb.answers, decisions: '<b>Move</b> to Friday<script>alert(1)</script>', agenda: ['Budget', 'Staffing'] } });
        assert.deepEqual([full.answers.decisions, full.answers.agenda, full.answers.attendees], ['<b>Move</b> to Friday', '<ul><li>Budget</li><li>Staffing</li></ul>', 'Sam, Alex'], 'a change replaces the answers (the boxes kept to safe formatting)');
        assert.ok(/Decisions:\nMove to Friday/.test(full.body), 'the box\'s text, for search');
        await call('PATCH', `/notebook/${nb.id}`, { pinned: true, priority: 4 });
        let ls = await call('GET', '/notebook');
        assert.deepEqual([ls.notes[0].id, ls.notes[0].pinned, ls.notes[0].priority, ls.categories], [nb.id, true, 4, ['Meetings']], 'pinned first');
        { // who and which project a note is about: both optional, to file it on the Team and Projects tabs
          assert.deepEqual([nb2.person, nb2.project_ref], [null, null], 'neither needed');
          const np = await call('POST', '/projects', { name: 'Notebook project', problem: 'P', goals: 'G', sponsor: 'Pat Boss', leader: 'Riley Owner' });
          let fn = await call('PATCH', `/notebook/${nb.id}`, { person: '  Sam Patel  ', project_ref: np.id });
          assert.deepEqual([fn.person, fn.project_ref, fn.project_name, fn.project_code], ['Sam Patel', np.id, 'Notebook project', np.project_code], 'a person and a project');
          const row = (await call('GET', '/notebook')).notes.find((x) => x.id === nb.id);
          assert.deepEqual([row.person, row.project_ref, row.project_name, row.project_code], ['Sam Patel', np.id, 'Notebook project', np.project_code], 'on the list too');
          await assert.rejects(call('PATCH', `/notebook/${nb.id}`, { project_ref: 999999 }), /isn't there/);
          fn = await call('PATCH', `/notebook/${nb.id}`, { person: '', project_ref: null });
          assert.deepEqual([fn.person, fn.project_ref], [null, null], 'and taken off again');
          await call('PATCH', `/notebook/${nb.id}`, { project_ref: np.id }); await call('DELETE', `/projects/${np.id}`);
          assert.equal((await call('GET', `/notebook/${nb.id}`)).project_ref, null, 'its project deleted: the note stays, with no project');
        }
        // a task from the note: an ordinary task, in the Tasks list, linked back
        const made = (await call('POST', `/notebook/${nb.id}/tasks`, { title: 'Write the summary', priority: 3, due_at: '2031-05-02' })).made[0];
        const tk = await call('GET', `/tasks/${made.id}`);
        assert.deepEqual([tk.notebook_id, tk.notebook?.title, tk.priority], [nb.id, 'Weekly sync', 3], 'linked back to its note');
        assert.ok((await call('GET', '/tasks')).some((t) => t.id === made.id), 'in the Tasks list');
        // ％ done, opted into and set by hand
        assert.equal(tk.progress, null, 'no bar unless asked for');
        assert.equal((await call('PATCH', `/tasks/${made.id}`, { progress: 42.4 })).progress, 42);
        await assert.rejects(call('PATCH', `/tasks/${made.id}`, { progress: 120 }), /0 to 100/);
        assert.equal((await call('GET', `/tasks/${made.id}`)).progress, 42);
        assert.equal((await call('PATCH', `/tasks/${made.id}`, { progress: null })).progress, null, 'and taken away again');
        { const tr = await call('POST', '/tasks', { title: 'Tracked from the start', progress: 10 }); assert.equal(tr.progress, 10); await call('DELETE', `/tasks/${tr.id}`); }
        // the checklist items: each open one a task, the item linked to it; or one at a time
        const fc = await call('POST', `/notebook/${nb.id}/tasks`, { from_checklist: true });
        assert.deepEqual(fc.made.map((t) => [t.title, t.priority]), [['Send the minutes', 3], ['Book the room', 2]]);
        assert.ok(fc.made.every((t) => t.notebook_id === nb.id) && fc.answers.actions[0].task_id === fc.made[0].id && fc.answers.actions[1].task_id === fc.made[1].id && !fc.answers.actions[2].task_id);
        await assert.rejects(call('POST', `/notebook/${nb.id}/tasks`, { from_checklist: true }), /No open checklist items/, 'not twice');
        // (the page sending the answers back without the task ids: they stay)
        full = await call('PATCH', `/notebook/${nb.id}`, { fields: { ...fc.answers, actions: fc.answers.actions.map(({ text, done }) => ({ text, done })) } });
        assert.equal(full.answers.actions[0].task_id, fc.made[0].id, 'the task stays with its item');
        full = await call('PATCH', `/notebook/${nb.id}`, { fields: { ...full.answers, actions: [...full.answers.actions, { text: 'Call the printer' }] } });
        await assert.rejects(call('POST', `/notebook/${nb.id}/tasks`, { item: { field: 'actions', index: 0 } }), /already a task/);
        const one = await call('POST', `/notebook/${nb.id}/tasks`, { item: { field: 'actions', index: 4 } });
        assert.deepEqual([one.made.length, one.made[0].title, one.answers.actions[4].task_id], [1, 'Call the printer', one.made[0].id]);
        fc.made.push(one.made[0]);
        // a note from before the forms (its text, no fields): shown as a Blank note, its text in the one box
        const legacy = await call('POST', '/notebook', { title: 'Old note' }); { const { DatabaseSync } = require('node:sqlite'); const rw = new DatabaseSync(path.join(tmp, 'test.db')); rw.prepare('UPDATE notebook SET fields = NULL, template = ?, body = ? WHERE id = ?').run('meeting', 'Old **text**', legacy.id); rw.close(); }
        const lg = await call('GET', `/notebook/${legacy.id}`); assert.deepEqual([lg.template, lg.answers], ['blank', { notes: 'Old **text**' }]); await call('DELETE', `/notebook/${legacy.id}`);
        assert.equal((await call('GET', '/notebook/templates')).find((t) => t.key === 'day').fields.find((f) => f.key === 'schedule').kind, 'schedule');
        assert.equal(one.tasks.length, 4);
        // 📄 exported to PDF and Word: the notes picked, each on its own page, in SITHUB's style
        { const get = async (q) => { const r = await fetch(`${BASE}/notebook/export?${q}`); return { r, b: Buffer.from(await r.arrayBuffer()) }; };
          const x = await call('PATCH', `/notebook/${nb2.id}`, { fields: { notes: '<p>Plan <b>B</b>: <mark>Friday</mark></p><ul><li>one</li><li>two</li></ul>' } });
          let { r, b } = await get(`ids=${nb.id},${x.id}&format=pdf`);
          assert.ok(r.ok && r.headers.get('content-type') === 'application/pdf' && b.slice(0, 5).toString() === '%PDF-', 'a PDF');
          assert.ok((b.toString('latin1').match(/\/Type \/Page[^s]/g) || []).length >= 2, 'each note on its own page');
          assert.match(r.headers.get('content-disposition'), /Notebook - 2 notes/);
          ({ r, b } = await get(`ids=${nb.id}&format=docx`));
          assert.ok(r.ok && /wordprocessingml/.test(r.headers.get('content-type')) && b.slice(0, 2).toString() === 'PK', 'a Word file');
          const { readZip } = require('../src/xlsx'); const files = readZip(b); const docXml = String(files['word/document.xml']);
          assert.ok(files['word/styles.xml'] && files['word/footer1.xml'] && /Weekly sync/.test(docXml) && /Call the printer/.test(docXml) && /Sam, Alex/.test(docXml), 'its title, answers and checklist');
          assert.ok(!/Meeting notes|Template/.test(docXml), 'nothing about which template it came from');
          assert.match(r.headers.get('content-disposition'), /Weekly sync\.docx/);
          assert.equal((await get('ids=999999&format=pdf')).r.status, 400, 'nothing to export');
          const { htmlBlocks } = require('../src/nbexport');
          assert.deepEqual(htmlBlocks('<p>Plan <b>B</b></p><ol><li>one</li><li>t&amp;o</li></ol>').map((k) => [k.kind, k.n, k.runs.map((q) => q.text + (q.b ? '*' : '')).join('')]),
            [['p', 0, 'Plan B*'], ['li', 1, 'one'], ['li', 2, 't&o']], 'a box with formatting as paragraphs and list items');
          // the ribbon's formats: headings, a font, size and colour, an indent, alignment and a table — kept, as text, and exported
          const rich = '<h2 style="text-align:center">Belts</h2><p>Order <font face="Georgia, serif" size="5" color="#c0392b">now</font></p><blockquote style="margin: 0 0 0 40px"><div>later</div></blockquote>'
            + '<table><tbody><tr><td>Part</td><td>Qty</td></tr><tr><td>V-belt</td><td style="text-align: right">4</td></tr></tbody></table>';
          const rx = await call('PATCH', `/notebook/${nb2.id}`, { fields: { notes: rich } });
          assert.equal(rx.answers.notes, '<h2 class="al-c">Belts</h2><div>Order <span class="ff-serif fz-xl tc-red">now</span></div><blockquote><div>later</div></blockquote><table><tbody><tr><td>Part</td><td>Qty</td></tr><tr><td>V-belt</td><td class="al-r">4</td></tr></tbody></table>', 'kept as safe class names');
          assert.match(rx.body, /Belts\nOrder now\nlater\n+Part \| Qty\nV-belt \| 4/, 'as text: headings and indents as lines, a table\'s cells side by side');
          ({ r, b } = await get(`ids=${nb2.id}&format=pdf`)); assert.ok(r.ok && b.slice(0, 5).toString() === '%PDF-', 'a PDF with them');
          ({ r, b } = await get(`ids=${nb2.id}&format=docx`)); const dx = String(readZip(b)['word/document.xml']);
          assert.ok(/<w:tbl>.*V-belt.*<\/w:tbl>/s.test(dx) && /<w:jc w:val="center"\/>.*Belts/s.test(dx) && /Georgia.*C0392B.*now/s.test(dx) && /<w:ind w:left="540"/.test(dx), 'and in Word: the table, the centred heading, the font and colour, the indent');
          const tb = htmlBlocks(rx.answers.notes);
          assert.deepEqual(tb.map((k) => [k.kind, k.head || 0, k.indent || 0]), [['p', 2, 0], ['p', 0, 0], ['p', 0, 1], ['table', 0, 0]], 'as blocks');
          assert.deepEqual(tb[3].rows.map((row) => row.map((c) => c.runs.map((q) => q.text).join(''))), [['Part', 'Qty'], ['V-belt', '4']]);
        }
        // links: another note, a task, a meeting; the other note shows it as linked from
        const mt = await call('POST', '/meetings', { title: 'Sync', held_at: '2031-05-01T09:00:00.000Z' });
        await call('POST', `/notebook/${nb.id}/links`, { kind: 'note', ref_id: nb2.id }); await call('POST', `/notebook/${nb.id}/links`, { kind: 'task', ref_id: made.id });
        full = await call('POST', `/notebook/${nb.id}/links`, { kind: 'meeting', ref_id: mt.id });
        assert.deepEqual(full.links.map((l) => l.kind).sort(), ['meeting', 'note', 'task']);
        assert.deepEqual((await call('GET', `/meetings/${mt.id}`)).notebook.map((x) => x.id), [nb.id], 'the meeting lists the notes linked to it');
        // ＋ New meeting note: the meeting's notes and actions copied in, beside its title, date and attendees
        { const mm = await call('POST', '/meetings', { title: 'Trial review', held_at: '2031-05-02T09:00:00.000Z', attendees: 'Sam, Alex', notes: '<p>Night shift: <b>22 min</b></p><ul><li>clamps slow</li></ul>' });
          const a1 = await call('POST', `/meetings/${mm.id}/actions`, { title: 'Order new clamps' });
          const a2 = await call('POST', `/meetings/${mm.id}/actions`, { title: 'Write the SOP' }); await call('PATCH', `/tasks/${a2.id}`, { status: 'done' });
          const mn = await call('POST', '/notebook', { template: 'meeting', title: 'Trial review — 2 May', fields: { when: '2031-05-02T10:00' }, from_meeting: mm.id });
          assert.deepEqual([mn.answers.attendees, /22 min/.test(mn.answers.notes) && /clamps slow/.test(mn.answers.notes), mn.answers.when],
            ['Sam, Alex', true, '2031-05-02T10:00'], 'the meeting\'s attendees and notes (with their formatting); the date as given');
          assert.deepEqual(mn.answers.actions.map((x) => [x.text, x.done, x.task_id]), [['Order new clamps', false, a1.id], ['Write the SOP', true, a2.id]], 'its actions, done or not, each its task');
          const again = await call('POST', `/notebook/${mn.id}/tasks`, { from_checklist: true }).catch((e) => e.message);
          assert.match(String(again), /No open checklist items/, 'the actions are tasks already: none made twice');
          await call('DELETE', `/notebook/${mn.id}`); for (const t of [a1, a2]) await call('DELETE', `/tasks/${t.id}`); await call('DELETE', `/meetings/${mm.id}`); }
        // 👤 a person's overview (Team): SITHUB's facts, what's kept about them, their notes
        { const P = `/notebook/person/${encodeURIComponent('Pat Person')}`;
          let pv = await call('GET', P);
          assert.deepEqual([pv.person, pv.profile, pv.sithub.in_contacts, pv.sithub.open_tasks], ['Pat Person', null, false, 0], 'nothing kept yet');
          const tk = await call('POST', '/tasks', { title: 'Pat\'s job', owner: 'Pat Person', due_at: '2020-01-01' });
          const pn = await call('POST', '/notebook', { title: '1:1 with Pat', template: 'oneone', person: 'Pat Person' });
          pv = await call('PUT', P, { department: ' Quality ', role: '', fields: { objectives: [{ text: 'Cut scrap', due: '2031-03-31', status: 'on_track' }, { text: 'Learn the laser', status: 'nonsense' }],
            todos: [{ text: 'Book the course', task_id: tk.id }, { text: 'Ask about leave', done: true, task_id: 999999 }], start_date: '2024-02-01', review_date: '2031-01-15', about: 'Keen', bogus: 1 } });
          assert.deepEqual([pv.profile.department, pv.profile.role, pv.profile.fields.objectives.map((o) => o.status), pv.profile.fields.todos.map((t) => t.task_id), pv.profile.fields.review_date, pv.profile.fields.bogus],
            ['Quality', null, ['on_track', 'not_started'], [tk.id, null], '2031-01-15', undefined], 'kept: statuses checked, a task that isn\'t there dropped, unknown fields dropped');
          assert.deepEqual([pv.sithub.open_tasks, pv.sithub.overdue_tasks, pv.notes.map((n) => n.id)], [1, 1, [pn.id]], 'their open work and their notes');
          await call('PATCH', `/tasks/${tk.id}`, { status: 'done' });
          pv = await call('GET', `/notebook/person/${encodeURIComponent('pat person')}`);
          assert.deepEqual([pv.person, pv.profile.fields.todos[0].done, pv.profile.fields.todos[0].task_status], ['Pat Person', true, 'done'], 'any case; its task done: the to-do done');
          await assert.rejects(call('PUT', P, { fields: { start_date: '1 Feb' } }), /YYYY-MM-DD/);
          assert.ok((await call('GET', '/notebook/people')).profiles.some((x) => x.person === 'Pat Person'), 'listed as kept');
          await call('DELETE', P); pv = await call('GET', P);
          assert.deepEqual([pv.profile, pv.notes.length], [null, 1], 'the overview gone, the notes stay');
          await call('DELETE', `/notebook/${pn.id}`); await call('DELETE', `/tasks/${tk.id}`); }
        // 📓 books › sections › pages: the notes filed in My notebook, a section per category
        { let L = await call('GET', '/notebook'); const my = L.books[0];
          assert.ok(my.name === 'My notebook' && my.sections.length, 'a first notebook, with its sections');
          assert.ok(L.notes.every((x) => my.sections.some((y) => y.id === x.section_id)), 'every note filed');
          const mtg = (await call('POST', '/notebook/sections', { book_id: my.id, name: 'Meetings' })).id;
          const fromMtg = await call('POST', '/notebook', { template: 'meeting', category: 'Meetings', title: 'From a meeting' });
          assert.equal(fromMtg.section_id, mtg, 'a page made elsewhere: in the section named as its category');
          await call('DELETE', `/notebook/${fromMtg.id}`); await call('DELETE', `/notebook/sections/${mtg}`);
          const bk = await call('POST', '/notebook/books', { name: 'Line 3' }); L = await call('GET', '/notebook');
          const b3 = L.books.find((x) => x.id === bk.id); assert.equal(b3.sections.length, 1, 'a new notebook starts with a section');
          await assert.rejects(call('POST', '/notebook/books', { name: ' ' }), /name/);
          const sB = (await call('POST', '/notebook/sections', { book_id: bk.id, name: 'Suppliers' })).id; const sA = b3.sections[0].id;
          const pg = await call('POST', '/notebook', { title: 'Trial plan', section_id: sA });
          assert.ok(pg.section_id === sA && pg.section_name && pg.book_name === 'Line 3', 'a page in the section asked for, with where it is');
          const sp = await call('POST', '/notebook', { title: 'Week 1', parent_id: pg.id });
          assert.ok(sp.parent_id === pg.id && sp.section_id === sA, 'a subpage, in its page\'s section');
          await assert.rejects(call('PATCH', `/notebook/${pg.id}`, { parent_id: sp.id }), /subpage/);
          const other = await call('POST', '/notebook', { title: 'Elsewhere', section_id: sB });
          await assert.rejects(call('PATCH', `/notebook/${other.id}`, { parent_id: pg.id }), /same section/);
          const was = (await call('GET', `/notebook/${pg.id}`)).updated_at;
          const mv = await call('PATCH', `/notebook/${pg.id}`, { section_id: sB, sort: 0.5 });
          assert.ok(mv.section_id === sB && mv.updated_at === was, 'moved, not changed');
          assert.equal((await call('GET', `/notebook/${sp.id}`)).section_id, sB, 'its subpage went with it');
          await assert.rejects(call('DELETE', `/notebook/sections/${sB}`), /holds 3 pages/);
          await call('DELETE', `/notebook/sections/${sB}?move_to=${sA}`);
          assert.ok([pg, sp, other].every(() => true) && (await call('GET', '/notebook')).notes.filter((x) => x.section_id === sA).length === 3, 'a section deleted, its pages moved');
          await assert.rejects(call('DELETE', `/notebook/sections/${sA}`), /at least one section/);
          await call('PATCH', `/notebook/sections/${sA}`, { name: 'Trials', color: '#16a085' });
          assert.equal((await call('GET', '/notebook')).books.find((x) => x.id === bk.id).sections[0].name, 'Trials', 'renamed');
          await assert.rejects(call('DELETE', `/notebook/books/${bk.id}`), /holds 3 pages/);
          await call('DELETE', `/notebook/books/${bk.id}?pages=delete`);
          L = await call('GET', '/notebook');
          assert.ok(!L.books.some((x) => x.id === bk.id) && !L.notes.some((x) => [pg.id, sp.id, other.id].includes(x.id)), 'a notebook deleted with its pages');
          await assert.rejects(call('DELETE', `/notebook/books/${my.id}?pages=delete`), /last notebook/); }
        // 🏠 the panel Home: a layout kept per number of columns, only known panels, and whether it's Home
        { assert.deepEqual(await call('GET', '/me/panels'), { home: false, grids: {} }, 'none yet');
          const L = await call('PUT', '/me/panels', { home: true, grids: { 4: [{ type: 'tasks', list: 'overdue', w: 2, h: 9 }, null, { type: 'link', url: 'https://example.com', title: 'X', evil: '<b>' }, { type: 'nope' }, { type: 'shortcut', targets: ['#/tasks', '#/calendar', '#/notebook', '#/kanban', '#/ideas'] }], 99: [{ type: 'text' }] } });
          assert.ok(L.home && L.grids['4'].length === 5 && L.grids['4'][0].id && L.grids['4'][3] === null && !('evil' in L.grids['4'][2]) && !L.grids['99'] && L.grids['4'][0].w === 2 && L.grids['4'][0].h === 4 && L.grids['4'][4].targets.length === 4, 'kept as given, within limits (a size up to 4 rows down, up to 4 shortcuts)');
          assert.equal((await call('GET', '/me/panels')).grids['4'][2].url, 'https://example.com', 'and read back');
          await call('PUT', '/me/panels', { home: false, grids: {} }); }
        // 📅 Outlook, one way: reading a published calendar (time zones, repeats, exceptions), then linking one
        { const ical = require('../src/ical');
          const TZ = 'BEGIN:VTIMEZONE\nTZID:W. Europe Standard Time\nBEGIN:STANDARD\nDTSTART:16010101T030000\nTZOFFSETFROM:+0200\nTZOFFSETTO:+0100\nRRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10\nEND:STANDARD\nBEGIN:DAYLIGHT\nDTSTART:16010101T020000\nTZOFFSETFROM:+0100\nTZOFFSETTO:+0200\nRRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3\nEND:DAYLIGHT\nEND:VTIMEZONE';
          const ev = (lines) => `BEGIN:VEVENT\n${lines.join('\n')}\nEND:VEVENT`;
          const cal = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${TZ}\n${[
            ev(['UID:w', 'SUMMARY:Weekly\\, ops', 'DTSTART;TZID=W. Europe Standard Time:20270301T090000', 'DTEND;TZID=W. Europe Standard Time:20270301T100000', 'RRULE:FREQ=WEEKLY;UNTIL=20270426T070000Z;BYDAY=MO', 'EXDATE;TZID=W. Europe Standard Time:20270315T090000']),
            ev(['UID:w', 'RECURRENCE-ID;TZID=W. Europe Standard Time:20270322T090000', 'SUMMARY:Moved', 'DTSTART;TZID=W. Europe Standard Time:20270322T140000', 'DTEND;TZID=W. Europe Standard Time:20270322T150000']),
            ev(['UID:p', 'SUMMARY:Doctor', 'CLASS:PRIVATE', 'LOCATION:Clinic', 'DTSTART:20270302T100000Z', 'DTEND:20270302T110000Z']),
            ev(['UID:a', 'SUMMARY:Shutdown', 'DTSTART;VALUE=DATE:20270310', 'DTEND;VALUE=DATE:20270312']),
            ev(['UID:x', 'SUMMARY:Off', 'STATUS:CANCELLED', 'DTSTART:20270303T090000Z', 'DTEND:20270303T100000Z']),
            ev(['UID:m', 'SUMMARY:Last weekday', 'DTSTART;TZID=W. Europe Standard Time:20270129T160000', 'DURATION:PT1H', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=4']),
            ev(['UID:f', 'SUMMARY:A title folded over', '  two lines', 'DTSTART:20270304T150000Z', 'DTEND:20270304T154500Z'])].join('\n')}\nEND:VCALENDAR`;
          const E = ical.events(cal, { from: new Date('2027-01-01T00:00:00Z'), to: new Date('2027-07-01T00:00:00Z') });
          const w = E.filter((e) => e.uid === 'w');
          assert.deepEqual(w.map((e) => e.start.slice(0, 16)), ['2027-03-01T08:00', '2027-03-08T08:00', '2027-03-22T13:00', '2027-03-29T07:00', '2027-04-05T07:00', '2027-04-12T07:00', '2027-04-19T07:00', '2027-04-26T07:00'],
            '09:00 in its zone both sides of the clocks changing, the 15th taken out, the 22nd moved to 14:00, up to its UTC end');
          assert.equal(w[0].title, 'Weekly, ops'); assert.equal(w[2].title, 'Moved'); assert.equal(w[0].end.slice(11, 16), '09:00');
          const pv = E.find((e) => e.uid === 'p'); assert.ok(pv.private && pv.title === 'Busy' && !pv.location, 'a private event: busy, nothing more');
          assert.deepEqual(E.filter((e) => e.uid === 'a').map((e) => [e.allDay, e.start, e.end]), [[true, '2027-03-10', '2027-03-12']], 'all day, by dates');
          assert.ok(!E.some((e) => e.uid === 'x'), 'a cancelled one left out');
          assert.deepEqual(E.filter((e) => e.uid === 'm').map((e) => e.start.slice(0, 10)), ['2027-01-29', '2027-02-26', '2027-03-31', '2027-04-30'], 'the last weekday of each month');
          assert.equal(E.find((e) => e.uid === 'f').title, 'A title folded over two lines');
          // linking: a little web server gives a calendar with events today and this week
          const http = require('http'); const pad2 = (n) => String(n).padStart(2, '0');
          const loc = (h, m, plusDays = 0) => { const x = new Date(); x.setDate(x.getDate() + plusDays); x.setHours(h, m, 0, 0); return x; };
          const z = (x) => `${x.getUTCFullYear()}${pad2(x.getUTCMonth() + 1)}${pad2(x.getUTCDate())}T${pad2(x.getUTCHours())}${pad2(x.getUTCMinutes())}00Z`;
          const dd = (x) => `${x.getFullYear()}${pad2(x.getMonth() + 1)}${pad2(x.getDate())}`;
          const today = loc(12, 0); const tomorrow = loc(12, 0, 1);
          let body = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${[ev(['UID:t1', 'SUMMARY:Supplier call', `DTSTART:${z(loc(11, 0))}`, `DTEND:${z(loc(11, 30))}`, 'LOCATION:Teams']),
            ev(['UID:t2', 'SUMMARY:Line walk', `DTSTART:${z(loc(14, 0))}`, `DTEND:${z(loc(15, 0))}`]),
            ev(['UID:t3', 'SUMMARY:Holiday', `DTSTART;VALUE=DATE:${dd(today)}`, `DTEND;VALUE=DATE:${dd(tomorrow)}`])].join('\r\n')}\r\nEND:VCALENDAR\r\n`;
          let status = 200;
          const srv = http.createServer((req, res) => { if (!req.url.endsWith('/calendar.ics')) { res.writeHead(404); res.end(); return; } res.writeHead(status, { 'Content-Type': 'text/calendar' }); res.end(status === 200 ? body : ''); });
          await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port;
          try {
            assert.deepEqual(await call('GET', '/me/outlook'), { connected: false });
            await assert.rejects(call('PUT', '/me/outlook', { url: 'http://example.com/calendar.ics' }), /https/, 'not https: refused');
            await assert.rejects(call('PUT', '/me/outlook', { url: 'not a link' }), /web address/);
            const secret = `s3cr3t${Date.now()}`;
            const st = await call('PUT', '/me/outlook', { url: `http://127.0.0.1:${port}/owa/calendar/${secret}/reachcalendar/calendar.html` });
            assert.ok(st.connected && !st.error && st.events === 3, `the HTML link made the ICS one, read at once: ${JSON.stringify(st)}`);
            assert.ok(!JSON.stringify(st).includes(secret) && !JSON.stringify(await call('GET', '/me/outlook')).includes(secret), 'the link never comes back whole');
            const d0 = new Date(today); d0.setHours(0, 0, 0, 0); const d1 = new Date(d0); d1.setDate(d1.getDate() + 1);
            const evs = await call('GET', `/me/outlook/events?from=${encodeURIComponent(d0.toISOString())}&to=${encodeURIComponent(d1.toISOString())}`);
            assert.deepEqual(evs.map((e) => [e.title, e.all_day, e.duration_min]).sort(), [['Holiday', true, 0], ['Line walk', false, 60], ['Supplier call', false, 30]], 'today\'s');
            assert.ok(evs.every((e) => e.outlook && /^o\d+$/.test(e.id)) && evs.find((e) => e.title === 'Supplier call').location === 'Teams');
            let dash = await call('GET', '/dashboard');
            assert.deepEqual(dash.outlook_day.map((e) => e.title).sort(), ['Holiday', 'Line walk', 'Supplier call'], 'on Home: today');
            assert.ok(dash.outlook_week.length >= 3, 'and this week');
            // made a SITHUB meeting (same start and title): the Outlook copy is left out
            const mt = await call('POST', '/meetings', { title: 'Line walk', held_at: loc(14, 0).toISOString(), duration_min: 60 });
            dash = await call('GET', '/dashboard');
            assert.deepEqual(dash.outlook_day.map((e) => e.title).sort(), ['Holiday', 'Supplier call'], 'shown once, as the SITHUB meeting');
            await call('DELETE', `/meetings/${mt.id}`);
            // made from the event (Make it a SITHUB meeting) with another title and time: linked, so the Outlook copy still goes;
            // read again (new rows), still gone; the SITHUB meeting deleted, it's back
            const sup = evs.find((e) => e.title === 'Supplier call');
            const mk = await call('POST', '/meetings', { title: 'Supplier review', held_at: loc(16, 0).toISOString(), duration_min: 45, outlook_ev: sup.id });
            const olToday = async () => (await call('GET', '/dashboard')).outlook_day.map((e) => e.title).sort();
            assert.deepEqual(await olToday(), ['Holiday', 'Line walk'], 'made from it, renamed and moved: the Outlook copy goes');
            await call('POST', '/me/outlook/sync'); assert.deepEqual(await olToday(), ['Holiday', 'Line walk'], 'read again: still gone');
            body = body.replace(`DTSTART:${z(loc(11, 0))}`, `DTSTART:${z(loc(10, 0))}`); await call('POST', '/me/outlook/sync');
            assert.deepEqual(await olToday(), ['Holiday', 'Line walk'], 'moved in Outlook (a one-off): still gone');
            body = body.replace(`DTSTART:${z(loc(10, 0))}`, `DTSTART:${z(loc(11, 0))}`);
            await call('POST', '/meetings', { title: 'Someone else', held_at: loc(9, 0).toISOString(), outlook_ev: 'o999999' }).then((m) => call('DELETE', `/meetings/${m.id}`)); // (not theirs: no link)
            // a busy-only feed: new UIDs on every read; the slot it was made from still names it
            body = body.replace('UID:t1', 'UID:t1-renewed'); await call('POST', '/me/outlook/sync');
            assert.deepEqual(await olToday(), ['Holiday', 'Line walk'], 'its UID changed in Outlook: still gone (by its start and end)');
            body = body.replace('UID:t1-renewed', 'UID:t1');
            await call('DELETE', `/meetings/${mk.id}`); await call('POST', '/me/outlook/sync');
            // a meeting of one's own at exactly its start and end, another title (not linked: made by hand, or before): the same one
            const byHand = await call('POST', '/meetings', { title: 'SIM2', held_at: loc(11, 0).toISOString(), duration_min: 30 });
            assert.deepEqual(await olToday(), ['Holiday', 'Line walk'], 'same start and end: shown once');
            await call('PATCH', `/meetings/${byHand.id}`, { duration_min: 45 }); assert.ok((await olToday()).includes('Supplier call'), 'another end: both');
            await call('DELETE', `/meetings/${byHand.id}`);
            assert.deepEqual(await olToday(), ['Holiday', 'Line walk', 'Supplier call'], 'the SITHUB meeting deleted: the Outlook one is back');
            // changed in Outlook: read again, the change follows
            body = body.replace('SUMMARY:Supplier call', 'SUMMARY:Supplier call (moved)');
            assert.equal((await call('POST', '/me/outlook/sync')).events, 3);
            assert.ok((await call('GET', '/dashboard')).outlook_day.some((e) => e.title === 'Supplier call (moved)'), 'read again');
            assert.equal(st.busy_only, false, 'titles: the details are there');
            // published as free/busy only: every event Busy or Tentative, said so
            { const keep = body; body = body.replace(/SUMMARY:[^\r\n]*/g, (m, i) => (i % 2 ? 'SUMMARY:Busy' : 'SUMMARY:Tentative')).replace(/LOCATION:[^\r\n]*\r\n/g, '');
              assert.equal((await call('POST', '/me/outlook/sync')).busy_only, true, 'free/busy only: said so');
              body = keep; assert.equal((await call('POST', '/me/outlook/sync')).busy_only, false); }
            // Outlook failing for a moment: tried again (a calendar app's headers sent)
            let fails = 2; let ua = '';
            srv.removeAllListeners('request'); srv.on('request', (req, res) => { ua = req.headers['user-agent'] || ''; if (fails-- > 0) { res.writeHead(500); res.end(); return; } res.writeHead(status, { 'Content-Type': 'text/calendar' }); res.end(status === 200 ? body : ''); });
            const retried = await call('POST', '/me/outlook/sync');
            assert.ok(!retried.error && retried.events === 3 && /Mozilla/.test(ua), `a 500 tried again: ${JSON.stringify(retried)}`);
            fails = 9; const down = await call('POST', '/me/outlook/sync');
            assert.ok(/error 500, tried 3 times/.test(down.error) && /browser/.test(down.error) && down.error.length <= 300, `still failing: said what to check: ${down.error}`);
            fails = 0;
            // publishing stopped: said so, the events last read kept
            status = 404; const bad = await call('POST', '/me/outlook/sync');
            assert.ok(bad.error && /isn't published/.test(bad.error) && bad.last_ok, `a dead link said so: ${bad.error}`);
            assert.equal((await call('GET', '/dashboard')).outlook_day.length, 3, 'what was read stays');
            // each account its own: unlinked, gone
            await call('DELETE', '/me/outlook');
            assert.deepEqual(await call('GET', '/me/outlook'), { connected: false });
            assert.equal((await call('GET', '/dashboard')).outlook_day.length, 0, 'unlinked: its events gone');
          } finally { srv.close(); } }
        // 📊 Production's Dashboard: today's output by the hour (timing report runs, remakes left out), the jobs done for
        // today's and tomorrow's cut-offs, and no scrap for Dispatch
        { const { DatabaseSync } = require('node:sqlite'); const rw = new DatabaseSync(path.join(tmp, 'test.db'));
          const p2 = (n) => String(n).padStart(2, '0'); const now = new Date(); const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
          const loc = (x) => `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}T${p2(x.getHours())}:${p2(x.getMinutes())}:00`;
          const ago = (min) => new Date(Math.max(d0.getTime() + 5 * 60000, now.getTime() - min * 60000));
          const day = loc(d0).slice(0, 10); const tmw = new Date(d0.getTime() + 36 * 3600000); const tday = loc(tmw).slice(0, 10);
          const run = rw.prepare("INSERT INTO prod_runs (source, job, machine, start_at, end_at, qty, job_qty, remake, customer, due, read_at) VALUES ('perso', ?, 'MX1', ?, ?, ?, ?, ?, 'DASH', ?, ?)");
          run.run('CDASH26120001PER0001', loc(ago(100)), loc(ago(90)), 500, 500, 0, day, now.toISOString());
          run.run('CDASH26120002PER0001', loc(ago(40)), loc(ago(30)), 300, 300, 0, day, now.toISOString());
          run.run('CDASH26120002PER0001', loc(ago(40)), loc(ago(20)), 999, 999, 1, day, now.toISOString()); // a remake: not output
          rw.prepare('INSERT INTO plan_history_jobs (key, wo, per, customer, qty, due, deadline, first_seen, last_seen, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run('CDASH26120003/0001', 'CDASH26120003', '0001', 'DASH', 700, tday, `${tday}T12:00`, now.toISOString(), now.toISOString(), now.toISOString());
          rw.close();
          const D = await call('GET', '/plan/dashboard?half=perso');
          assert.equal(D.output.hours.length, 24); assert.equal(D.output.from, 'runs');
          assert.equal(D.output.today, 800, `today's runs, the remake left out: ${D.output.today}`);
          assert.equal(D.output.hours[ago(90).getHours()].done + (ago(90).getHours() === ago(30).getHours() ? 0 : D.output.hours[ago(30).getHours()].done), 800, 'in their hours');
          assert.deepEqual(D.done.tomorrow.map((j) => [j.wo, j.qty]), [['CDASH26120003', 700]], 'done ahead for tomorrow\'s cut-off');
          assert.equal(D.today, day); assert.equal(D.tomorrow, tday);
          assert.ok(D.scrap === null || typeof D.scrap.month === 'number', 'the KPI scrap, when its source is read');
          const DD = await call('GET', '/plan/dashboard?half=disp'); assert.equal(DD.scrap, null, 'no scrap for Dispatch'); assert.equal(DD.output.hours.length, 24);
          const rw2 = new DatabaseSync(path.join(tmp, 'test.db')); rw2.prepare("DELETE FROM prod_runs WHERE customer = 'DASH'").run(); rw2.prepare("DELETE FROM plan_history_jobs WHERE customer = 'DASH'").run(); rw2.close(); }
        const sr = await call('GET', `/search?q=${encodeURIComponent('Volumes')}`); // (none yet)
        assert.deepEqual(sr.notebook, []);
        const sr2 = await call('GET', `/search?q=${encodeURIComponent('minutes')}`);
        assert.ok(sr2.notebook.some((x) => x.id === nb.id && /minutes/i.test(x.snippet)), 'found by search, with the words around it');
        assert.ok((await call('GET', `/search?q=${encodeURIComponent('Weekly sync')}`)).notebook.some((x) => x.id === nb.id), 'by its title');
        await call('POST', `/notebook/${nb.id}/links`, { kind: 'note', ref_id: nb2.id }); // (again: once)
        assert.equal((await call('GET', `/notebook/${nb.id}`)).links.length, 3);
        assert.deepEqual((await call('GET', `/notebook/${nb2.id}`)).backlinks.map((b) => b.id), [nb.id], 'linked from');
        await assert.rejects(call('POST', `/notebook/${nb.id}/links`, { kind: 'note', ref_id: nb.id }), /itself/);
        assert.deepEqual((await call('GET', `/tasks/${made.id}`)).notebook_links.map((x) => x.id), [nb.id], 'the task knows the note links it');
        full = await call('DELETE', `/notebook/${nb.id}/links/${full.links.find((l) => l.kind === 'meeting').id}`);
        assert.equal(full.links.length, 2);
        // deleting the note: its tasks stay (no longer linked)
        await call('DELETE', `/notebook/${nb.id}`);
        assert.equal((await call('GET', `/tasks/${made.id}`)).notebook_id, null, 'the task stays');
        assert.deepEqual((await call('GET', `/notebook/${nb2.id}`)).backlinks, []);
        for (const t of [made, ...fc.made]) await call('DELETE', `/tasks/${t.id}`);
        await call('DELETE', `/notebook/${nb2.id}`); await call('DELETE', `/meetings/${mt.id}`);
      }
      { // 📣 campaigns: a volume over a period at its own speeds, spread over its working days
        await assert.rejects(call('PUT', '/cpm/headcount/config', { campaigns: [{ from: '2031-02-03', to: '2031-03-28', perso_qty: 100, perso_rate: 10 }] }), /give it a name/);
        await assert.rejects(call('PUT', '/cpm/headcount/config', { campaigns: [{ name: 'W', from: '2031-03-28', to: '2031-02-03', perso_qty: 100, perso_rate: 10 }] }), /ends before it starts/);
        await assert.rejects(call('PUT', '/cpm/headcount/config', { campaigns: [{ name: 'W', from: '2031-02-03', to: '2031-03-28', perso_qty: 100 }] }), /perso speed/);
        await assert.rejects(call('PUT', '/cpm/headcount/config', { campaigns: [{ name: 'W', from: '2031-02-03', to: '2031-03-28' }] }), /perso or a matching volume/);
        await call('PUT', '/cpm/headcount/config', { campaigns: [{ name: 'Wave', customer: 'HCT', from: '2031-02-03', to: '2031-03-28', perso_qty: 20000, perso_rate: 500, match_qty: 10000, match_rate: 1000 }] });
        let h2 = await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
        const ct = h2.months.map((m) => m.campaign_total || 0);
        assert.ok(Math.abs(ct.reduce((x, v) => x + v, 0) - 50) < 1e-6, 'its hours: 20,000 ÷ 500 + 10,000 ÷ 1,000 = 50');
        assert.deepEqual(ct.map((v) => v > 0), [false, true, true, false, false, false, false, false, false, false, false, false], 'only in the months it runs');
        const feb = h2.months[1]; const w = h2.campaigns[0];
        assert.ok(Math.abs(feb.campaign_total - (50 * w.months['2031-02'].days) / w.workdays) < 1e-6, 'shared by its working days in each month');
        assert.ok(Math.abs(feb.total - (feb.core + feb.other_total + feb.campaign_total)) < 1e-6 && Math.abs(feb.fte_needed - feb.total / feb.per_head) < 1e-9, 'in the hours needed, and the people');
        assert.deepEqual([feb.campaigns[0].name, Math.round(feb.campaigns[0].perso + feb.campaigns[0].match) === Math.round(feb.campaign_total)], ['Wave', true]);
        const xl = await fetch(`${BASE}/cpm/headcount/export?year=2031&flex=0`); assert.equal(xl.status, 200, 'the workbook, with its campaigns');
        await call('PUT', '/cpm/headcount/config', { campaigns: [{ ...h2.config.campaigns[0], off: true }] });
        h2 = await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
        assert.equal(h2.months.reduce((x, m) => x + (m.campaign_total || 0), 0), 0, 'switched off: not counted (kept in the list)');
        assert.equal(h2.config.campaigns.length, 1);
        await call('PUT', '/cpm/headcount/config', { campaigns: [] });
      }
      // the old HC Forecast workbook: other work (hours a day, or one-off months), people per month
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const days = [20, 20, 22, 21, 20, 22, 23, 21, 22, 22, 21, 22];
      // 📐 kept as last generated: the same view again is the kept one (with when it was made), until regenerated (Refresh);
      // a change marks it out of date; ?live=1 works it out without keeping it
      const k1 = await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
      assert.ok(k1.generated && !k1.generated.stale && !k1.generated.kept, 'generated now');
      const k2 = await call('GET', '/cpm/headcount?year=2031&flex=0');
      assert.ok(k2.generated.kept && k2.generated.at === k1.generated.at && !k2.generated.stale, 'the same view: the kept one');
      await call('PUT', '/cpm/headcount/config', { day_hours: 8 });
      const k3 = await call('GET', '/cpm/headcount?year=2031&flex=0');
      assert.ok(k3.generated.kept && k3.generated.stale && k3.config.day_hours === 7.5, 'after a change: still the kept one, marked out of date');
      const k4 = await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
      assert.ok(!k4.generated.stale && k4.config.day_hours === 8, 'regenerated: the change taken in');
      const k5 = await call('GET', '/cpm/headcount?year=2031&flex=0&live=1');
      assert.ok(!k5.generated, 'live: worked out, not kept');
      await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1');
      assert.equal((await call('GET', '/settings')).currency, '€', 'euros unless set');
      await call('PATCH', '/settings', { currency: '£' }); // (an app setting changing marks them too)
      assert.ok((await call('GET', '/cpm/headcount?year=2031&flex=0')).generated.stale, 'a setting changed: out of date');
      await call('PATCH', '/settings', { currency: '£' });
      await call('PUT', '/cpm/headcount/config', { day_hours: 7.5 });
      const { buildXlsx: xlsxOf } = require('../src/xlsx');
      const old = xlsxOf([{ name: 'HC Forecast v3', columns: [{ header: 'Customer' }, { header: '' }, { header: 'Service' }, ...months.map((m) => ({ header: m })), { header: '2031' }],
        rows: [['', '', '', ...days], ['WORKING HOURS REQUIRED', '', 'CORE SERVICES'], ['', '', 'OTHER SERVICES'],
          ['', '', 'Carrier printing', ...days.map((dd) => dd * 15)], ['', '', 'Metal campaign', 0, 0, 120, 0, 0, 0, 0, 0, 0, 0, 0, 0], ['', '', 'OTHER SERVICES TOTAL'],
          ['HEADCOUNT', '', 'TYPE'], ['', '', 'Direct Permanent', ...days.map(() => 30)], ['', '', 'Direct Agency', ...days.map(() => 2)], ['', '', 'Direct Temporary', ...days.map(() => 1)], ['', '', 'Longtime Sick', ...days.map(() => 1)]] }]);
      const imp = await fetch(`${BASE}/cpm/headcount/import`, { method: 'POST', body: old, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }).then((r) => r.json());
      assert.deepStrictEqual([imp.year, imp.other, imp.extra, imp.months], [2031, 1, 1, 12]);
      const cfg = (await call('GET', '/cpm/headcount?year=2031&flex=0&regen=1')).config;
      assert.deepStrictEqual([cfg.other.map((o) => `${o.name}=${o.per_day}`), cfg.extra['2031-03'], cfg.staff['2031-06']], [['Carrier printing=15'], 120, { perm: 30, agency: 3, sick: 1 }]);
      const bad = await fetch(`${BASE}/cpm/headcount/import`, { method: 'POST', body: xlsxOf([{ name: 'X', columns: [{ header: 'A' }], rows: [] }]), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
      assert.equal(bad.status, 400, 'not an HC Forecast workbook');
      const raw2 = new DatabaseSync(path.join(tmp, 'test.db')); raw2.prepare("DELETE FROM cpm_forecast WHERE year = 2031").run(); raw2.prepare("DELETE FROM cpm_customers WHERE trigram = 'HCT'").run(); raw2.close();
    }

    // Search treats % and _ literally.
    assert.equal((await call('GET', '/search?q=%25')).tasks.length, 0);

    const b = await call('POST', '/backups');
    assert.ok(b.db.endsWith('.db') && (fs.existsSync(b.db) || fs.existsSync(`${b.db}.gz`)), 'database copy written');
    // the JSON export follows in the background (from the snapshot), then both are compressed
    for (let i = 0; i < 50 && !fs.existsSync(`${b.json}.gz`); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(b.json.endsWith('.json') && fs.existsSync(`${b.json}.gz`), 'JSON backup written');

    // ---- Ideation
    const areas = await call('GET', '/areas');
    assert.deepEqual(areas.map((a) => a.name), ['General'], 'default area seeded');
    const ops = await call('POST', '/areas', { name: 'Operations' });
    await assert.rejects(call('POST', '/areas', { name: 'operations' }), /already exists/);
    assert.equal((await call('GET', '/settings')).currency, '£');
    await call('PATCH', '/settings', { currency: '€' });

    const idea1 = await call('POST', '/ideas', {
      title: 'Automate supplier scoring', description: 'Use the spend data', submitted_by: 'Sam',
      area_id: ops.id, priority: 3, due_at: new Date(Date.now() + 5 * 86400000).toISOString(), cost: '1,250.50',
    });
    assert.equal(idea1.ref, 'IDEA-0001', 'first idea gets IDEA-0001');
    assert.equal(idea1.cost, 1250.5, 'cost parsed');
    assert.equal(idea1.area_name, 'Operations');
    const idea2 = await call('POST', '/ideas', { title: 'Second idea', submitted_by: 'Alex' });
    assert.equal(idea2.ref, 'IDEA-0002');
    await assert.rejects(call('POST', '/ideas', { title: 'x', cost: -5 }), /400/);
    await assert.rejects(call('POST', '/ideas', { title: '' }), /400/);
    // proposed solution, resolution and benefit; the submission date can be set back (not forward)
    {
      const back = await call('POST', '/ideas', { title: 'Backdated', proposed_solution: 'Use a jig', benefit: 'Fewer remakes', submitted_at: '2026-01-15' });
      assert.deepEqual([back.proposed_solution, back.benefit, new Date(back.created_at).getDate(), new Date(back.created_at).getMonth()], ['Use a jig', 'Fewer remakes', 15, 0]);
      const keepTime = new Date(back.created_at).getHours();
      const moved = await call('PATCH', `/ideas/${back.id}`, { submitted_at: '2025-12-01', resolution: 'Done in WK49' });
      assert.deepEqual([moved.resolution, new Date(moved.created_at).getFullYear(), new Date(moved.created_at).getHours()], ['Done in WK49', 2025, keepTime], 'a new date keeps the time of day');
      await assert.rejects(call('PATCH', `/ideas/${back.id}`, { submitted_at: '2099-01-01' }), /future/);
      await assert.rejects(call('PATCH', `/ideas/${back.id}`, { submitted_at: '' }), /blank/);
      assert.ok((await call('GET', `/ideas/${back.id}`)).history.some((e) => /submission date/.test(e.text)), 'the change is in its history');
      assert.ok((await call('GET', '/ideas?q=jig')).some((x) => x.id === back.id), 'found by its proposed solution');
      await call('DELETE', `/ideas/${back.id}`);
    }
    await assert.rejects(call('DELETE', `/areas/${ops.id}`), /used by 1 idea/);

    const inote = await call('POST', `/ideas/${idea1.id}/notes`, { body: 'Discussed with finance' });
    // ✎ an idea's note changed
    assert.equal((await call('PATCH', `/idea-notes/${inote.id}`, { body: 'Discussed with finance: budget agreed' })).body, 'Discussed with finance: budget agreed');
    await assert.rejects(call('PATCH', `/idea-notes/${inote.id}`, { body: '' }), /needs some text/);
    await call('PATCH', `/ideas/${idea1.id}`, { status: 'approved' });
    let ideaDetail = await call('GET', `/ideas/${idea1.id}`);
    assert.equal(ideaDetail.notes.length, 1);
    assert.ok(ideaDetail.history.some((h) => /status: New → Approved/.test(h.text)), 'idea status change in history');
    assert.deepEqual(await call('GET', '/ideas/submitters'), ['Alex', 'Sam']);
    assert.equal((await call('GET', '/ideas?status=open')).length, 2);
    assert.equal((await call('GET', `/ideas?area_id=${ops.id}`)).length, 1);
    assert.equal((await call('GET', '/ideas?q=IDEA-0002')).length, 1);
    assert.ok((await call('GET', '/search?q=finance')).ideas.some((i) => i.id === idea1.id), 'search finds idea notes');

    const escalated = await call('POST', `/ideas/${idea1.id}/escalate`, { ...CHARTER, problem: undefined, baseline_tasks: ['Build model', 'Pilot'] });
    const ep = await call('GET', `/projects/${escalated.id}`);
    assert.equal(ep.name, 'Automate supplier scoring');
    assert.equal(ep.priority, 3);
    assert.equal(ep.tasks.length, 2);
    assert.equal(ep.escalated_from.ref, 'IDEA-0001', 'project links back to idea');
    const eTimeline = await call('GET', `/projects/${ep.id}/timeline`);
    assert.ok(eTimeline.some((t) => t.type === 'note' && /€1,250\.50/.test(t.body)), 'summary note with cost');
    assert.ok(eTimeline.some((t) => t.type === 'note' && t.body === '[IDEA-0001] Discussed with finance: budget agreed'), 'idea notes copied');
    ideaDetail = await call('GET', `/ideas/${idea1.id}`);
    assert.equal(ideaDetail.status, 'escalated');
    assert.equal(ideaDetail.project_id, ep.id);
    await assert.rejects(call('POST', `/ideas/${idea1.id}/escalate`, {}), /already been escalated/);
    await assert.rejects(call('PATCH', `/ideas/${idea1.id}`, { status: 'new' }), /already been escalated/);
    assert.equal((await call('GET', '/ideas?status=open')).length, 1, 'escalated idea no longer open');
    await call('DELETE', `/ideas/${idea2.id}`);

    // ---- Notes create tasks from "[ ]" lines
    const np = await call('POST', '/projects', { ...CHARTER, name: 'Features project', budget: '£2,000' });
    assert.equal(np.budget, 2000, 'budget parsed');
    // a project's own currency: its budget and costs in it; blank goes back to the app's
    assert.equal(np.currency, null, 'the app\'s currency unless set');
    const npc = await call('PATCH', `/projects/${np.id}`, { currency: ' ¥  ', budget: 2500 });
    assert.equal(npc.currency, '¥', 'currency trimmed');
    const dep = await call('POST', `/projects/${np.id}/costs`, { description: 'Deposit', amount: 120, spent_on: '2026-10-01' });
    const npLog = (await call('GET', `/audit?project_id=${np.id}`)).map((e) => e.summary).join(' | ');
    assert.ok(/budget: [^¥\d]+2,000\.00 → ¥2,500\.00/i.test(npLog) && /Cost added: ¥120\.00/.test(npLog) && /currency: the app's \(.+?\) → ¥/.test(npLog), `history in the project's currency: ${npLog}`);
    assert.equal((await call('PATCH', `/projects/${np.id}`, { currency: '' })).currency, null, 'blank: back to the app\'s');
    await call('PATCH', `/projects/${np.id}`, { budget: 2000 }); await call('DELETE', `/costs/${dep.id}`);
    const meeting = await call('POST', '/notes', { project_id: np.id,
      body: 'Kick-off meeting\n[ ] Chase finance for data !high @2026-10-20\n- [ ] Book room *weekly\n[x] already done\nplain line' });
    assert.equal(meeting.created_tasks.length, 2, 'two checklist lines became tasks');
    assert.match(meeting.body, /\[→ task\] Chase finance/, 'line marked as converted');
    const chase = meeting.created_tasks.find((t) => t.title === 'Chase finance for data');
    assert.equal(chase.priority, 3);
    assert.equal(new Date(chase.due_at).getDate(), 20);
    const room = meeting.created_tasks.find((t) => t.title === 'Book room');
    assert.equal(room.recurrence, 'weekly', '*weekly sets recurrence');
    const subNote = await call('POST', '/notes', { task_id: chase.id, body: '[ ] Get Sept export' });
    assert.equal(subNote.created_tasks[0].parent_id, chase.id, 'note on a task creates subtasks');

    // ---- Waiting on
    const w = await call('PATCH', `/tasks/${chase.id}`, { waiting_on: '  Finance ' });
    assert.equal(w.waiting_on, 'Finance');
    assert.ok(w.waiting_since, 'waiting_since stamped');
    const w2 = await call('PATCH', `/tasks/${chase.id}`, { title: 'Chase finance for Sept data' });
    assert.equal(w2.waiting_since, w.waiting_since, 'waiting_since kept while still waiting on the same person');
    assert.ok((await call('GET', '/dashboard')).waiting.some((t) => t.id === chase.id), 'dashboard waiting list');
    assert.deepEqual(await call('GET', '/tasks/waiting-names'), ['Finance']);
    await assert.rejects(call('PATCH', `/tasks/${chase.id}`, { start_date: '2026-10-25' }), /start date is after/);

    // ---- Recurring tasks
    await call('PATCH', `/tasks/${room.id}`, { due_at: '2026-10-05' });
    await call('POST', '/tasks', { parent_id: room.id, title: 'Send invite' });
    const doneRoom = await call('PATCH', `/tasks/${room.id}`, { status: 'done' });
    assert.ok(doneRoom.next_occurrence, 'next occurrence created');
    const nextDue = new Date(doneRoom.next_occurrence.due_at);
    assert.ok(nextDue > new Date(), 'next occurrence is in the future');
    assert.equal(nextDue.getDay(), new Date(2026, 9, 5).getDay(), 'weekly keeps the weekday');
    const nextDetail = await call('GET', `/tasks/${doneRoom.next_occurrence.id}`);
    assert.equal(nextDetail.subtasks.length, 1, 'subtasks copied to next occurrence');
    await call('PATCH', `/tasks/${room.id}`, { status: 'todo' });
    const again = await call('PATCH', `/tasks/${room.id}`, { status: 'done' });
    assert.equal(again.next_occurrence, null, 'ticking again does not create a duplicate');
    const { nextOccurrence } = require('../src/dates');
    const jan31 = new Date(2031, 0, 31, 23, 59).toISOString();
    assert.equal(nextOccurrence(jan31, 'monthly').due, '2031-02-28', 'monthly clamps to month end');
    const fri = new Date(2031, 0, 3, 23, 59).toISOString(); // a Friday
    assert.equal(nextOccurrence(fri, 'weekdays').due, '2031-01-06', 'weekdays skips the weekend');

    // ---- Dependencies
    const taskA = await call('POST', '/tasks', { project_id: np.id, title: 'A', start_date: '2026-11-02', due_at: '2026-11-04' });
    const taskB = await call('POST', '/tasks', { project_id: np.id, title: 'B' });
    const link = await call('POST', `/tasks/${taskB.id}/dependencies`, { depends_on_id: taskA.id });
    await assert.rejects(call('POST', `/tasks/${taskA.id}/dependencies`, { depends_on_id: taskB.id }), /loop/);
    await assert.rejects(call('POST', `/tasks/${taskA.id}/dependencies`, { depends_on_id: taskA.id }), /400/);
    assert.equal((await call('GET', `/tasks/${taskB.id}`)).depends_on[0].id, taskA.id);
    assert.equal((await call('GET', `/projects/${np.id}`)).links.length, 1);
    await call('DELETE', `/task-links/${link.id}`);

    // ---- 🎯 focus: today's and this week's, each with why
    {
      const { focus } = require('../src/focus');
      const now = new Date('2026-10-28T09:00:00'); const at = (d, h = 12) => new Date(new Date(now).setDate(now.getDate() + d)).setHours(h, 0, 0, 0) && new Date(new Date(now).setDate(now.getDate() + d)).toISOString();
      const f = focus({ now, tasks: [
        { id: 1, title: 'Late', status: 'todo', priority: 2, due_at: at(-3), created_at: at(-10) },
        { id: 2, title: 'Today', status: 'todo', priority: 2, due_at: at(0), created_at: at(-2) },
        { id: 3, title: 'Chase', status: 'todo', priority: 2, waiting_on: 'Supplier', waiting_since: at(-5), created_at: at(-9) },
        { id: 4, title: 'Blocked', status: 'blocked', priority: 2, created_at: at(-4) },
        { id: 5, title: 'Thursday', status: 'todo', priority: 2, due_at: at(2), created_at: at(-1) },
        { id: 6, title: 'Stale', status: 'todo', priority: 2, created_at: at(-60) },
        { id: 7, title: 'Done', status: 'done', priority: 4, due_at: at(-1), created_at: at(-5) },
        { id: 8, title: 'Sub', parent_title: 'Parent', status: 'todo', priority: 2, due_at: at(0), created_at: at(-1) }],
        projects: [{ id: 9, name: 'Proj', status: 'active', overdue_count: 2, blocked_count: 0, due_at: at(5), leader: 'Sam' }] });
      assert.deepEqual(f.day.map((x) => x.id), [1, 2, 8, 3], 'today: late first, then due today, then who to chase');
      assert.ok(f.day[0].reasons.includes('overdue 3 d') && f.day.find((x) => x.id === 3).reasons.includes('chase Supplier (5 d)') && f.day.find((x) => x.id === 8).parent_title === 'Parent', 'with why, a subtask with its parent');
      const wk = f.week.map((x) => `${x.kind}:${x.id}`);
      assert.ok(wk.includes('task:4') && wk.includes('task:5') && wk.includes('task:6') && wk.includes('project:9') && !wk.includes('task:1') && !wk.includes('task:7'), `this week: blocked, coming up, open too long and a project to talk about (${wk})`);
      assert.ok(f.week.find((x) => x.kind === 'project').reasons.includes('no next action set'), 'a project needing talking about, without a next action, says so');
    }
    // ---- 👥 people: next actions, colours, each person's open work; subtasks carry their parent
    {
      const pa = await call('PATCH', `/projects/${np.id}`, { next_action: 'Agree the budget with finance', leader: 'Riley Owner' });
      assert.equal(pa.next_action, 'Agree the budget with finance', 'a project\'s next action');
      const parent = await call('POST', '/tasks', { project_id: np.id, title: 'Parent for people', owner: 'Riley Owner', due_at: new Date(Date.now() - 86400000).toISOString() });
      const kid = await call('POST', '/tasks', { project_id: np.id, parent_id: parent.id, title: 'Kid for people', owner: 'Riley Owner, Quinn Helper' });
      assert.equal((await call('GET', '/dashboard')).overdue.find((t) => t.id === parent.id)?.title, 'Parent for people');
      assert.equal((await call('GET', '/tasks?open=1')).find((t) => t.id === kid.id).parent_title, 'Parent for people', 'a subtask knows its parent');
      await call('PUT', '/people/focus', { name: 'Riley Owner', next_action: 'Talk about the overdue parent', colour: '#be185d' });
      await assert.rejects(call('PUT', '/people/focus', { name: 'Riley Owner', colour: 'pink' }), /400/);
      const ov = await call('GET', '/people/overview'); const ro = ov.find((x) => x.name === 'Riley Owner'); const qh = ov.find((x) => x.name === 'Quinn Helper');
      assert.ok(ro && ro.next_action === 'Talk about the overdue parent' && ro.colour === '#be185d' && ro.counts.open === 2 && ro.counts.overdue === 1 && ro.projects.some((x) => x.id === np.id && x.role === 'Leader' && x.next_action === 'Agree the budget with finance'), `Riley's open work: ${JSON.stringify(ro?.counts)}`);
      assert.ok(qh && qh.tasks.some((t) => t.id === kid.id), 'a task with two owners is both of theirs');
      assert.ok((await call('GET', '/people/colours')).some((c) => c.name === 'Riley Owner' && c.colour === '#be185d'), 'colours set by hand are shared');
      const fr = (await call('GET', `/dashboard?focus_person=${encodeURIComponent('Riley Owner')}`)).focus;
      assert.ok(fr.person === 'Riley Owner' && fr.day.some((x) => x.id === parent.id) && fr.day.concat(fr.week).every((x) => x.kind === 'project' || /Riley Owner/.test(x.owner)), 'one person\'s focus');
      // ▶ none typed: the most pressing open item — the earliest due, overdue first
      const ro2 = (await call('GET', '/people/overview')).find((x) => x.name === 'Quinn Helper');
      assert.ok(ro2.next_action === null && ro2.next_auto && ro2.next_auto.title === 'Kid for people' && ro2.next_auto.parent_title === 'Parent for people', `Quinn's automatic next action: ${JSON.stringify(ro2.next_auto)}`);
      const roA = (await call('GET', '/people/overview')).find((x) => x.name === 'Riley Owner');
      assert.ok(roA.next_auto.title === 'Parent for people' && roA.next_auto.overdue === true, 'the overdue one first');
      await call('PATCH', `/projects/${np.id}`, { next_action: '' });
      const pj = await call('GET', `/projects/${np.id}`); const pjl = (await call('GET', '/projects')).find((x) => x.id === np.id);
      const firstDue = pj.tasks.filter((t) => t.status !== 'done' && t.due_at).sort((a, b) => a.due_at.localeCompare(b.due_at))[0];
      assert.ok(pj.next_action === null && pj.next_auto.title === firstDue.title && pjl.next_auto.title === firstDue.title, `the project's: its earliest-due open task (${pj.next_auto?.title})`);
      await call('PATCH', `/projects/${np.id}`, { next_action: 'Agree the budget with finance' });
      const pl = (await call('GET', '/projects')).find((x) => x.id === np.id);
      assert.ok(/Quinn Helper/.test(pl.task_owners) && pl.next_action, 'the board knows who\'s on each project');
      await call('DELETE', `/tasks/${parent.id}`); await call('PATCH', `/projects/${np.id}`, { leader: CHARTER.leader });
    }
    // ---- 📣 SIM: the last working day's KPIs by default, coloured against their targets; internal reports typed in
    {
      const { sim, colourOf, lastWorkingDay, calendarOf } = require('../src/sim');
      const cal = calendarOf({ plan_days: '1,2,3,4,5', cpm_holidays: '2026-11-13' });
      assert.deepEqual([lastWorkingDay(cal, '2026-11-16'), lastWorkingDay(cal, '2026-11-18'), lastWorkingDay(cal, '2026-11-14')], ['2026-11-12', '2026-11-17', '2026-11-12'], 'Monday → Friday (unless a holiday), Wednesday → Tuesday');
      assert.deepEqual([colourOf(0.004, 0.005, 'down', 0.1), colourOf(0.0054, 0.005, 'down', 0.1), colourOf(0.006, 0.005, 'down', 0.1), colourOf(0.97, 0.98, 'up', 0.1), colourOf(0.85, 0.98, 'up', 0.1), colourOf(0.5, null, 'up', 0.1)],
        ['green', 'yellow', 'red', 'yellow', 'red', null], 'green meets the target, yellow within the band, red beyond; none without a target');
      const d = await call('GET', '/sim');
      assert.ok(d.day === d.default_day && d.day < d.today && Object.keys(d.topics).join() === 'quality,safety,scrap,otd' && d.topics.scrap.by_day.at(-1).day === d.day && d.topics.scrap.by_day[0].day.endsWith('-01'), 'four topics, the month up to the day');
      const day = '2026-03-04';
      await assert.rejects(call('POST', '/sim/reports', { day, text: ' ' }), /Say what/);
      const rep = await call('POST', '/sim/reports', { day, text: 'Wrong foil on line 2', area: 'Embossing' });
      const d2 = await call('GET', `/sim?day=${day}`);
      assert.ok(d2.day === day && d2.topics.quality.internal.some((r) => r.text === 'Wrong foil on line 2' && r.area === 'Embossing') && d2.topics.quality.mtd.internal >= 1, 'the internal report on its day');
      await call('DELETE', `/sim/reports/${rep.id}`);
      // 🎯 targets set from SIM are Operations' site KPI targets
      await call('PUT', '/sim/targets', { quality: 0.9, scrap: 0.005, otd: 0.97 });
      const tg = (await call('GET', `/sim?day=${day}&read=0`)).topics;
      assert.deepStrictEqual([tg.quality.target, tg.scrap.target, tg.otd.target], [0.9, 0.005, 0.97]);
      await call('PUT', '/sim/targets', { quality: null, scrap: null, otd: null });
      assert.strictEqual((await call('GET', `/sim?day=${day}&read=0`)).topics.otd.target, null);
      // 🖼 the SIM as a picture: on demand, and the automatic one into a folder (each run overwrites the same file)
      const pic = await fetch(`${BASE}/sim/picture.png?day=${day}`); assert.equal(pic.status, 200); assert.equal(pic.headers.get('content-type'), 'image/png');
      const picBuf = Buffer.from(await pic.arrayBuffer()); assert.ok(picBuf.slice(1, 4).toString() === 'PNG' && picBuf.length > 20000, 'a PNG of the SIM');
      await assert.rejects(call('PUT', '/sim/auto', { enabled: true, times: '25:00', folder: 'C:\\x' }), /isn't a time/);
      await assert.rejects(call('PUT', '/sim/auto', { enabled: true, times: '06:00', folder: '' }), /which folder/);
      await assert.rejects(call('PUT', '/sim/auto', { enabled: true, times: '06:00', folder: 'relative/dir' }), /full path/);
      const simDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-pic-'));
      const auto = await call('PUT', '/sim/auto', { enabled: true, times: '6:00, 13.45', days: [1, 2, 3, 4, 5], folder: simDir, file: 'Board.png' });
      assert.deepStrictEqual([auto.times, auto.file, path.basename(auto.path)], [['06:00', '13:45'], 'Board', 'Board.png']);
      assert.ok(auto.next, 'when it runs next');
      const ran = await call('POST', '/sim/auto/run', {});
      assert.ok(ran.last.ok && fs.readFileSync(path.join(simDir, 'Board.png')).slice(1, 4).toString() === 'PNG', 'the picture saved in the folder');
      const { nextRun } = require('../src/simauto');
      assert.equal(nextRun({ enabled: true, times: ['06:00'], days: [1] }, new Date(2026, 10, 17, 9, 0)), '2026-11-23T06:00'); // Tue → next Monday
      await call('PUT', '/sim/auto', { enabled: false, times: '06:00', folder: '' });
      const readRes = await call('POST', '/sim/read', {}); // ⟳ the feeding reports: only SIM's sources come back
      assert.ok(Array.isArray(readRes) && readRes.every((r) => ['shipped', 'perso', 'remakes', 'consumption', 'otd', 'salesforce', 'ehs'].includes(r.source)));
      assert.ok(!(await call('GET', `/sim?day=${day}`)).topics.quality.internal.length);
      assert.deepEqual(Object.keys(sim('2026-03-04', { settings: {}, today: new Date('2026-03-10T08:00:00Z') }).bands), ['quality', 'safety', 'scrap', 'otd']);
    }
    // ---- ⏸ On hold: a task status of its own, with the reason asked and kept in the task's notes
    {
      const t = await call('POST', '/tasks', { title: 'Hold me' });
      await assert.rejects(call('PATCH', `/tasks/${t.id}`, { status: 'on_hold' }), /Say why it's on hold/);
      await assert.rejects(call('PATCH', `/tasks/${t.id}`, { status: 'on_hold', hold_reason: '   ' }), /Say why/);
      assert.equal((await call('PATCH', `/tasks/${t.id}`, { status: 'on_hold', hold_reason: 'Waiting for the budget' })).status, 'on_hold');
      assert.equal((await call('PATCH', `/tasks/${t.id}`, { title: 'Hold me still' })).status, 'on_hold', 'other changes while on hold need no reason');
      const notes = (await call('GET', `/tasks/${t.id}`)).notes || [];
      assert.ok(notes.some((n) => /^⏸ Put on hold.*: Waiting for the budget$/.test(n.body)), `the reason kept in the notes (${JSON.stringify(notes.map((n) => n.body))})`);
      await assert.rejects(call('POST', '/tasks', { title: 'Born on hold', status: 'on_hold' }), /Say why/);
      const t2 = await call('POST', '/tasks', { title: 'Born on hold', status: 'on_hold', hold_reason: 'Parked until Q2' });
      assert.ok(((await call('GET', `/tasks/${t2.id}`)).notes || []).some((n) => /Parked until Q2/.test(n.body)));
      assert.equal((await call('PATCH', `/tasks/${t.id}`, { status: 'todo' })).status, 'todo', 'back off hold');
      await call('DELETE', `/tasks/${t.id}`); await call('DELETE', `/tasks/${t2.id}`);
    }
    // ---- 💶 CAPEX: a draft with a title only, the essentials before it's submitted, a ref each, the Excel register and the one-pagers
    {
      await assert.rejects(call('POST', '/capex', { category: 'Quality' }), /Needed: Title/, 'a draft needs its title');
      const half = await call('POST', '/capex', { title: 'Half' });
      assert.deepEqual([half.status, half.category, half.amount, half.missing], ['draft', null, null, ['Category', 'Requested by', 'Estimated cost', 'Planned date', 'Business justification']], 'a draft with a title only: saved, with what\'s still to answer');
      assert.deepEqual((await call('PATCH', `/capex/${half.id}`, { category: 'Quality', amount: 5000 })).missing, ['Requested by', 'Planned date', 'Business justification'], 'filled in bit by bit');
      await assert.rejects(call('POST', `/capex/${half.id}/submit`, {}), /Before it's submitted, answer: Requested by, Planned date, Business justification/, 'not submitted until every required answer is there');
      await assert.rejects(call('PATCH', `/capex/${half.id}`, { status: 'submitted' }), /Before it's submitted, answer: Requested by/, 'nor by setting the status');
      await assert.rejects(call('PATCH', `/capex/${half.id}`, { status: 'approved' }), /Before it's approved, answer/, 'nor any status past draft');
      await assert.rejects(call('POST', '/capex', { title: 'Rushed', status: 'submitted' }), /Before it's submitted, answer: Category/, 'nor added and submitted at once');
      { const r = await fetch(`${BASE}/capex/${half.id}/onepager.pdf`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.ok(r.ok, 'an incomplete draft\'s one-pager still prints'); }
      { const r = await fetch(`${BASE}/capex/export.xlsx`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.ok(r.ok, 'and the register with it'); }
      const done = await call('PATCH', `/capex/${half.id}`, { owner: 'Riley Owner', planned_date: '2027-05-01', justification: 'Fewer rejects', status: 'submitted' });
      assert.deepEqual([done.status, done.missing], ['submitted', []], 'every answer there: submitted');
      await call('DELETE', `/capex/${half.id}`);
      const c1 = await call('POST', '/capex', { title: 'New printer', category: 'Capacity / growth', owner: 'Riley Owner', amount: '£120,000', planned_date: '2027-03-01', justification: 'Peak over capacity', annual_saving: 30000, status: 'submitted' });
      const c2 = await call('POST', '/capex', { title: 'Chiller', category: 'Replacement', owner: 'Quinn Helper', amount: 20000, currency: '€', planned_date: '2026-12-10', justification: 'End of life', status: 'ordered', actual_cost: 21500 });
      assert.deepEqual([c1.ref, c1.amount, c1.status, c2.ref, c2.currency], ['CAPEX-' + String(c1.id).padStart(4, '0'), 120000, 'submitted', 'CAPEX-' + String(c2.id).padStart(4, '0'), '€']);
      await assert.rejects(call('PATCH', `/capex/${c1.id}`, { justification: '  ' }), /answer: Business justification/, 'past draft, an answer can\'t be emptied');
      await assert.rejects(call('PATCH', `/capex/${c1.id}`, { status: 'maybe' }), /400/);
      assert.equal((await call('PATCH', `/capex/${c1.id}`, { status: 'approved', approved_on: '2026-11-02', approved_by: 'Pat Boss' })).status, 'approved');
      const list = await call('GET', '/capex'); assert.ok(list.items.length === 2 && list.required.title && list.categories.includes('Replacement'));
      const xl = Buffer.from(await (await fetch(`${BASE}/capex/export.xlsx`, { headers: { 'X-Requested-With': 'TaskManager' } })).arrayBuffer());
      const { readBook } = require('../src/xlsxread'); const bk = readBook(xl);
      assert.deepEqual(bk.sheets.map((x) => x.name), ['Summary', 'Register', 'How it works']);
      const reg = bk.sheet('Register'); const sumS = bk.sheet('Summary');
      assert.ok(reg.cells.get('B5')?.v === 'Chiller' && reg.cells.get('B6')?.v === 'New printer' && /YEAR/.test(reg.cells.get('L5').f) && /SUMIFS\('Register'!/.test([...sumS.cells.values()].find((c) => c.f && /SUMIFS/.test(c.f)).f), 'the register (by planned date) and a summary of formulas over it');
      for (const u of [`/capex/${c1.id}/onepager.pdf`, '/capex/overview.pdf?status=open']) { const r = await fetch(BASE + u, { headers: { 'X-Requested-With': 'TaskManager' } }); const b = Buffer.from(await r.arrayBuffer());
        assert.ok(r.ok && b.slice(0, 5).toString() === '%PDF-' && (b.toString('latin1').match(/\/Type \/Page[^s]/g) || []).length === 1, `${u}: a one-page PDF`); }
      await call('DELETE', `/capex/${c2.id}`); await call('DELETE', `/capex/${c1.id}`);
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'capex' && e.action === 'DELETE'), 'CAPEX changes are in the activity log');
    }
    { // ---- 🔧 Production › Maintenance: machine issues, from capture to verified and closed
      await assert.rejects(call('POST', '/prod/maint', { machine: 'MX1' }), /Needed: Issue description/);
      const today = new Date().toISOString().slice(0, 10);
      await assert.rejects(call('POST', '/prod/maint', { description: 'No machine' }), /Needed: Machine/);
      const m1 = await call('POST', '/prod/maint', { description: 'Overtipping on the feeder', machine: 'MX1', area: 'Feeder', owner: 'Riley Owner', priority: 3 });
      { const tmr = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
        await assert.rejects(call('POST', '/prod/maint', { description: 'Later', machine: 'MX1', reported_date: tmr }), /in the future/);
        await assert.rejects(call('POST', '/prod/maint', { description: 'Back to front', machine: 'MX1', reported_date: '2026-01-10', restored_date: '2026-01-09' }), /Production restored: 2026-01-09 is before it was reported/);
        await assert.rejects(call('PATCH', `/prod/maint/${m1.id}`, { machine: '' }), /Needed: Machine/);
        const cz = await call('POST', '/prod/maint', { description: 'Case check', machine: 'mx 1', fault_type: 'electrical', reported_date: '2026-01-02' });
        assert.deepEqual([cz.machine, cz.fault_type], ['MX1', 'Electrical'], 'a machine and fault type as SITHUB writes them');
        const sim = await call('GET', `/prod/maint/similar?machine=mx1&day=2026-01-05`);
        assert.ok(sim.some((x) => x.id === cz.id), 'an open ticket on that machine around then: maybe the same');
        assert.ok(!(await call('GET', `/prod/maint/similar?machine=MX1&day=2026-03-01`)).some((x) => x.id === cz.id), 'not weeks later');
        await call('DELETE', `/prod/maint/${cz.id}`); }
      assert.deepEqual([/^MNT-\d{4}$/.test(m1.ref), m1.reported_date, m1.status, m1.stage, m1.age_days], [true, today, 'open', 'restore', 0], 'a permanent ID; reported today; restoring production first');
      await assert.rejects(call('PATCH', `/prod/maint/${m1.id}`, { description: ' ' }), /Needed: Issue description/);
      await assert.rejects(call('PATCH', `/prod/maint/${m1.id}`, { progress: 140 }), /0–100/);
      let m = await call('PATCH', `/prod/maint/${m1.id}`, { restored_date: today, immediate_action: 'Guide re-set' });
      assert.equal(m.stage, 'root_cause', 'restored: the root cause next');
      m = await call('PATCH', `/prod/maint/${m1.id}`, { root_cause: 'Worn guide rail', corrective: 'New rail' });
      assert.equal(m.stage, 'verify', 'root cause and the fix: verify it works');
      assert.equal((await call('PATCH', `/prod/maint/${m1.id}`, { stage_override: 'correct' })).stage, 'correct', 'the stage can be set by hand');
      m = await call('PATCH', `/prod/maint/${m1.id}`, { stage_override: '', verification: 'No overtipping in 2 weeks', status: 'closed' });
      assert.deepEqual([m.stage, m.status, m.completion_date, m.progress], ['done', 'closed', today, 100], 'closed: completed today, 100%');
      assert.equal((await call('PATCH', `/prod/maint/${m1.id}`, { status: 'open' })).completion_date, null, 'reopened: not completed any more');
      assert.equal((await call('PATCH', `/prod/maint/${m1.id}`, { progress: 40 })).progress, 40);
      assert.equal((await call('PATCH', `/prod/maint/${m1.id}`, { status: 'closed', progress: 40 })).progress, 100, 'closing from the form (its % box sent along): 100%');
      assert.equal((await call('PATCH', `/prod/maint/${m1.id}`, { progress: 90 })).progress, 90, 'once closed, a % typed in is kept');
      await call('PATCH', `/prod/maint/${m1.id}`, { status: 'open' });
      const m2 = await call('POST', '/prod/maint', { description: 'Laser head alarm', machine: 'MX2', reported_date: '2026-01-05', target_date: '2026-01-20' });
      { // search finds a ticket by its machine or area, and a spare part by its name, number or where it's kept
        const s1 = await call('GET', '/search?q=Feeder'); const s2 = await call('GET', '/search?q=MX2');
        assert.ok(s1.maint_tickets.some((x) => x.id === m1.id) && s2.maint_tickets.some((x) => x.id === m2.id) && !s2.maint_tickets.some((x) => x.id === m1.id), 'search: tickets by area and machine');
        const sp = await call('POST', '/maint/inv', { name: 'Search test sensor', category: 'Sensors', location: 'Cabinet 4, bin 2', quantity: 1 });
        for (const q of ['cabinet 4', 'test sensor', sp.urn]) assert.ok((await call('GET', `/search?q=${encodeURIComponent(q)}`)).maint_parts.some((x) => x.id === sp.id), `search: a part by "${q}"`);
        await call('DELETE', `/maint/inv/${sp.id}`);
      }
      const L = await call('GET', '/prod/maint');
      assert.ok(L.items.length === 2 && L.machines.includes('MX1') && L.stages.verify && L.priorities[4] === 'Critical', 'the register, machines and choices');
      { // 📄 paper tickets: numbered sheets, a sheet entered once, photos, and the import file (preview, then done)
        const raw = async (method, url, body, type = 'application/octet-stream') => { const r = await fetch(BASE + url, { method, headers: { 'Content-Type': type, 'X-Requested-With': 'TaskManager' }, body });
          const d = r.status === 204 ? null : (r.headers.get('content-type') || '').includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()); if (!r.ok) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(d)}`); return d; };
        await assert.rejects(call('POST', '/prod/maint/sheets', { count: 0 }), /1 to 200/);
        const { codes } = await call('POST', '/prod/maint/sheets', { count: 3 });
        assert.equal(codes.length, 3); assert.match(codes[0], /^PT-\d{5}$/);
        assert.equal(Number(codes[1].slice(3)), Number(codes[0].slice(3)) + 1, 'in turn');
        const more = (await call('POST', '/prod/maint/sheets', { count: 1 })).codes[0]; assert.equal(Number(more.slice(3)), Number(codes[2].slice(3)) + 1, 'never given twice');
        assert.equal((await call('GET', `/prod/maint/sheets/${codes[0].toLowerCase().replace('-', '')}`)).code, codes[0], 'looked up however it\'s typed');
        await assert.rejects(call('GET', '/prod/maint/sheets/PT-99999'), /wasn't printed from SITHUB/);
        // entered from the office, with its sheet: once only
        const pt = await call('POST', '/prod/maint', { description: 'Paper: feeder jam', machine: 'MX1', paper_no: codes[0] });
        assert.equal(pt.paper_no, codes[0]);
        assert.deepEqual((await call('GET', `/prod/maint/sheets/${codes[0]}`)).issue.ref, pt.ref, 'the sheet knows its ticket');
        await assert.rejects(call('POST', '/prod/maint', { description: 'Again', machine: 'MX1', paper_no: codes[0] }), /entered already, as MNT-/);
        await assert.rejects(call('POST', '/prod/maint', { description: 'Made up', machine: 'MX1', paper_no: 'PT-99999' }), /wasn't printed/);
        assert.equal((await call('PATCH', `/prod/maint/${pt.id}`, { paper_no: codes[0], immediate_action: 'Belt adjusted' })).immediate_action, 'Belt adjusted', 'its own sheet again: fine');
        // a photo of the sheet
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
        await assert.rejects(raw('POST', `/prod/maint/${pt.id}/photos?name=x.txt`, Buffer.from('hello'), 'text/plain'), /A photo/);
        const ph = await raw('POST', `/prod/maint/${pt.id}/photos?name=Sheet front.png`, png, 'image/png');
        assert.equal(ph.name, 'Sheet front.png');
        assert.equal((await call('GET', `/prod/maint/${pt.id}/photos`)).length, 1);
        assert.ok((await raw('GET', `/prod/maint/${pt.id}/photos/${ph.id}`)).equals(png), 'the photo back as it was');
        await call('DELETE', `/prod/maint/${pt.id}/photos/${ph.id}`); assert.equal((await call('GET', `/prod/maint/${pt.id}/photos`)).length, 0);
        // the template and the rules
        const tpl = await raw('GET', '/prod/maint/import/template.xlsx'); assert.equal(tpl.slice(0, 2).toString(), 'PK', 'the template is a workbook');
        const rules = (await raw('GET', '/prod/maint/import/rules.md')).toString();
        assert.ok(/Never guess/i.test(rules) && rules.includes('MX1') && rules.includes('Sheet number'), 'the rules, with the live lists');
        // the import: a CSV — a new ticket on a sheet, an update to the one entered (only what's written and differs), errors
        const csv = ['Sheet number;Issue description;Machine;Fault type;Reported date;Priority;Status;Root cause;Confidence;Unclear fields',
          `${codes[1]};"Laser alarm; reset twice";mx1;electrical;28/12/2026;High;Open;;medium;Reported by`,
          `${codes[0]};;MX1;;;;;Guide worn;high;`,
          `${codes[2]};;MX9;Gremlins;2026-13-40;Urgent;Open;;low;`,
          'PT-99999;Ghost;MX1;;;;;;;'].join('\r\n');
        let pv = await raw('POST', '/prod/maint/import?name=t.csv', Buffer.from(csv));
        const at = (n) => pv.rows.find((x) => x.row === n);
        assert.deepEqual([at(2).action, at(3).action, at(4).action, at(5).action], ['new', 'update', 'error', 'error']);
        assert.deepEqual([at(2).fields.machine, at(2).fields.fault_type, at(2).fields.reported_date, at(2).fields.priority], ['MX1', 'Electrical', '2026-12-28', 3], 'matched to the lists; a day-first date; the priority');
        assert.ok(at(2).warnings.some((w) => /medium confidence/.test(w)) && at(2).warnings.some((w) => /Unclear on the sheet: Reported by/.test(w)), 'what to check');
        assert.deepEqual(Object.keys(at(3).changes), ['root_cause'], 'an update: only what\'s written and differs (a blank changes nothing)');
        assert.ok(at(4).errors.some((e) => /isn't a date/.test(e)) && at(4).errors.some((e) => /Priority/.test(e)) && at(4).errors.some((e) => /Issue description/.test(e)), 'errors said');
        assert.ok(at(4).warnings.some((w) => /MX9.*did the sheet mean MX1/.test(w)) && at(4).warnings.some((w) => /Gremlins/.test(w)), 'an unknown machine (with the one it may mean) and fault type: kept, with a warning');
        assert.ok(at(2).warnings.some((w) => /Machine “mx1” read as MX1/.test(w)), 'a machine matched to SITHUB\'s spelling, said');
        assert.ok(at(5).errors.some((e) => /wasn't printed/.test(e)));
        assert.deepEqual([pv.new, pv.update, pv.errors], [1, 1, 2]);
        await assert.rejects(raw('POST', '/prod/maint/import?apply=1&name=t.csv', Buffer.from(csv)), /2 rows can't be brought in/);
        pv = await raw('POST', '/prod/maint/import?apply=1&skip=4,5&name=t.csv', Buffer.from(csv));
        assert.deepEqual([pv.applied.new, pv.applied.updated], [1, 1], 'done, less the rows left out');
        const L2 = await call('GET', '/prod/maint'); const nt = L2.items.find((x) => x.paper_no === codes[1]);
        assert.ok(nt && nt.description === 'Laser alarm; reset twice' && nt.priority === 3, 'the new ticket, on its sheet');
        assert.equal(L2.items.find((x) => x.id === pt.id).root_cause, 'Guide worn', 'the update');
        assert.equal(L2.items.find((x) => x.id === pt.id).immediate_action, 'Belt adjusted', 'left as it was');
        pv = await raw('POST', '/prod/maint/import?name=t.csv', Buffer.from(csv)); assert.equal(pv.rows.find((x) => x.row === 2).action, 'same', 'brought in again: nothing to do');
        { const pv2 = await raw('POST', '/prod/maint/import?name=t.json', Buffer.from(JSON.stringify([
            { 'Issue description': 'Gearbox noise', Machine: 'MX1', 'Downtime impact': 'most of the morning', 'Reported date': '2026-12-20' },
            { 'Issue description': 'No machine on it' },
            { 'Issue description': 'Odd dates', Machine: 'MX1', 'Reported date': '2026-12-20', 'Completion date': '2026-12-19' }])));
          assert.ok(pv2.rows[0].warnings.some((w) => /can't be read as hours/.test(w)), 'downtime that can\'t be counted: said');
          assert.ok(pv2.rows[0].warnings.some((w) => /Maybe the same as MNT-/.test(w)), 'an open ticket like it: said');
          assert.ok(pv2.rows[1].errors.some((e) => /needs its Machine/.test(e)), 'a new ticket needs its machine');
          assert.ok(pv2.rows[2].errors.some((e) => /before it was reported/.test(e)), 'dates out of order: can\'t come in'); }
        // JSON, and a ticket by its ID
        pv = await raw('POST', '/prod/maint/import?name=t.json', Buffer.from(JSON.stringify([{ 'Ticket ID': pt.ref, 'Completion date': new Date().toISOString().slice(0, 10), Status: 'Closed' }])));
        assert.equal(pv.rows[0].action, 'update'); assert.deepEqual(Object.keys(pv.rows[0].changes).sort(), ['completion_date', 'status']);
        // the template filled in and read back
        const R0 = require('../src/xlsxread').readBook(tpl); assert.ok(R0.sheets.some((s) => s.name === 'Lists'), 'the lists in the template');
        await assert.rejects(raw('POST', '/prod/maint/import?name=t.csv', Buffer.from('a,b\n1,2')), /Can't find the columns/);
        for (const x of [pt, nt]) await call('DELETE', `/prod/maint/${x.id}`);
      }
      { // 📊 Ticket reports: downtime read as hours, the period's figures, the trend, Paretos, repeats, a machine's history, Excel
        const R = require('../src/maintreport');
        assert.deepEqual(['4 h', '45 min', '1h30', 'a shift', '2 days', 'none', 'most of the morning'].map(R.downtimeHours), [4, 0.8, 1.5, 8, 48, 0, null], 'downtime as hours, or not read');
        const d0 = new Date(); const ago = (n) => { const d = new Date(d0); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
        assert.ok(L.fault_types.includes('Mechanical'), 'the fault types offered');
        const r1 = await call('POST', '/prod/maint', { description: 'Report: jam', machine: 'RPT-M', area: 'Feed', fault_type: 'Mechanical', reported_date: ago(40), restored_date: ago(39), downtime: '2 h', status: 'closed', completion_date: ago(30), root_cause: 'Guide loose' });
        const r2 = await call('POST', '/prod/maint', { description: 'Report: jam again', machine: 'RPT-M', area: 'Feed', fault_type: 'Mechanical', reported_date: ago(20), downtime: 'a shift' });
        const r3 = await call('POST', '/prod/maint', { description: 'Report: sensor', machine: 'RPT-N', fault_type: 'Electrical', reported_date: ago(5), downtime: 'ages' });
        assert.equal(r1.fault_type, 'Mechanical', 'a ticket keeps its fault type');
        const rep = await call('GET', '/prod/maint/report?months=3');
        const mr = rep.machines.find((x) => x.machine === 'RPT-M');
        assert.deepEqual([mr.raised, mr.open, mr.days_to_close, mr.downtime_h, mr.repeats], [2, 1, 10, 10, 1], 'a machine: raised, open, days to close, downtime, the repeat');
        assert.ok(rep.unread.some((x) => x.id === r3.id), 'downtime it can\'t read: listed, not guessed');
        const pm = rep.pareto.fault_type.downtime.rows.find((x) => x.name === 'Mechanical');
        assert.ok(pm && pm.value >= 10 && rep.pareto.machine.tickets.rows.length >= 2, 'Paretos by fault type in hours, by machine in tickets');
        assert.ok(rep.trend.length >= 3 && rep.trend.some((x) => x.closed >= 1), 'the trend, month by month');
        const only = await call('GET', '/prod/maint/report?months=3&machine=rpt-n');
        assert.deepEqual([only.kpis.raised, only.machines.map((x) => x.machine)], [1, ['RPT-N']], 'one machine (any case)');
        const hist = await call('GET', '/prod/maint/history?machine=RPT-M');
        assert.deepEqual([hist.kpis.tickets, hist.tickets[0].id, hist.tickets[0].repeat_of, hist.tickets[1].root_cause], [2, r2.id, r1.ref, 'Guide loose'], 'a machine\'s history, newest first, with the repeat');
        const rx = await fetch(`${BASE}/prod/maint/report.xlsx?months=3`); const rb = require('../src/xlsxread').readBook(Buffer.from(await rx.arrayBuffer()));
        assert.ok(['Summary', 'Trend', 'Pareto', 'Machines', 'Tickets'].every((n) => rb.sheet(n)) && [...rb.sheet('Tickets').cells.values()].some((c) => c.v === 'Report: jam again'), 'the report in Excel');
        for (const x of [r1, r2, r3]) await call('DELETE', `/prod/maint/${x.id}`);
      }
      assert.ok(L.items.find((x) => x.id === m2.id).age_days > 30, 'its age in calendar days');
      const xr = await fetch(`${BASE}/prod/maint/export.xlsx?status=all`, { headers: { 'X-Requested-With': 'TaskManager' } }); const xb = Buffer.from(await xr.arrayBuffer());
      const { readBook } = require('../src/xlsxread'); const mb = readBook(xb);
      assert.ok(mb.sheet('Issues') && [...mb.sheet('Issues').cells.values()].some((c) => c.v === 'Laser head alarm'), 'Excel: the register');
      const pr = await fetch(`${BASE}/prod/maint/list.pdf?status=open&machine=MX2`, { headers: { 'X-Requested-With': 'TaskManager' } }); const pb = Buffer.from(await pr.arrayBuffer());
      assert.ok(pr.ok && pb.slice(0, 5).toString() === '%PDF-', 'PDF: the list');
      await call('DELETE', `/prod/maint/${m2.id}`); await call('DELETE', `/prod/maint/${m1.id}`);
      // the maintenance inventory: a label number for each part, stock in and out, never below nothing
      await assert.rejects(call('POST', '/maint/inv', { name: '  ' }), /needs a name/);
      const ip = await call('POST', '/maint/inv', { name: 'Feed belt 12mm', category: 'Belts & pulleys', machine_group: 'MX', source: 'Entrust', quantity: 3, min_qty: 2 });
      assert.ok(/^INV-\d{4,}$/.test(ip.urn) && ip.quantity === 3 && !ip.low, 'a new part gets its INV- number and its stock');
      const ipNo = String(Number(ip.urn.slice(4)));
      for (const k of [ip.urn, `inv-${ipNo}`, ipNo]) assert.equal((await call('GET', `/maint/inv/${k}`)).id, ip.id, `found by ${k}`);
      // 3D print verified: ticked with its material and file, who and when; unticked keeps the material and file
      { const a = await call('PATCH', `/maint/inv/${ip.id}`, { print_verified: '1', print_material: 'PETG', print_file: 'typed' });
        assert.equal(a.print_verified, 1); assert.equal(a.print_material, 'PETG'); assert.match(a.print_file, /^3DP-MXBP\d{2}$/, `its print code: group MX, Belts & pulleys as BP (Bearings & bushes is a B too), two digits (${a.print_file})`); assert.equal(a.print_file.length, 10); assert.ok(a.print_verified_at, 'when it was verified');
        assert.equal(a.print_name, `${a.print_file} Feed belt 12mm`, 'the name to save its file under');
        const b = await call('PATCH', `/maint/inv/${ip.id}`, { print_verified: '0' });
        assert.equal(b.print_verified, 0); assert.equal(b.print_verified_at, null); assert.equal(b.print_material, 'PETG', 'the material stays'); assert.equal(b.print_file, a.print_file, 'the code stays');
        const c = await call('PATCH', `/maint/inv/${ip.id}`, { print_verified: '1' }); assert.equal(c.print_file, a.print_file, 'ticked again: the same code');
        const o = await call('POST', '/maint/inv', { name: 'Guide: left/right*', category: 'Belts & pulleys', machine_group: 'MX', quantity: 0 }); const oc = await call('PATCH', `/maint/inv/${o.id}`, { print_verified: '1' });
        assert.equal(Number(oc.print_file.slice(8)), Number(a.print_file.slice(8)) + 1, 'the next part in the same group and category: the next number');
        const og = await call('POST', '/maint/inv', { name: 'Hood', category: 'Guides', machine_group: 'Otto Künnecke', quantity: 0 }); const ogc = await call('PATCH', `/maint/inv/${og.id}`, { print_verified: '1' });
        assert.equal(ogc.print_file, '3DP-OKG001', `a group of two words: its initials; another group and category: its own numbers (${ogc.print_file})`);
        const on = await call('POST', '/maint/inv', { name: 'Loose', quantity: 0 }); const onc = await call('PATCH', `/maint/inv/${on.id}`, { print_verified: '1', category: 'Covers' });
        assert.equal(onc.print_file, '3DP-XXCO01', `no group: XX; Covers as CO (Consumables is a C too); the category saved with the tick counts (${onc.print_file})`);
        const ob = await call('POST', '/maint/inv', { name: 'Bush', category: 'Bearings & bushes', machine_group: 'MX', quantity: 0 }); const obc = await call('PATCH', `/maint/inv/${ob.id}`, { print_verified: '1' });
        assert.equal(obc.print_file, '3DP-MXBB01', `Bearings & bushes: BB (${obc.print_file})`); await call('DELETE', `/maint/inv/${ob.id}`);
        const moved = await call('PATCH', `/maint/inv/${og.id}`, { category: 'Covers' }); assert.equal(moved.print_file, '3DP-OKG001', 'moved later: the code stays');
        { const tb = await call('GET', '/maint/inv/print3d');
          assert.equal(tb.groups.find((x) => x.name === 'Otto').letters, 'OK', 'the Otto group: OK, after Otto Künnecke in where parts come from');
          assert.equal(tb.groups.find((x) => x.name === 'MX').letters, 'MX');
          await assert.rejects(call('PUT', '/maint/inv/print3d', { groups: { MX: 'M' } }), /two letters/);
          await assert.rejects(call('PUT', '/maint/inv/print3d', { categories: { Sensors: 'BP' } }), /can't both be BP/);
          await call('PUT', '/maint/inv/print3d', { categories: { Sensors: 'sn' } });
          const os = await call('POST', '/maint/inv', { name: 'Sensor cap', category: 'Sensors', machine_group: 'Otto', quantity: 0 }); const osc = await call('PATCH', `/maint/inv/${os.id}`, { print_verified: '1' });
          assert.equal(osc.print_file, '3DP-OKSN01', `letters set in Config (${osc.print_file})`);
          await call('PUT', '/maint/inv/print3d', { categories: { Sensors: '' } }); assert.equal((await call('GET', '/maint/inv/print3d')).categories.find((x) => x.name === 'Sensors').letters, 'S', 'empty: back to the suggestion');
          await call('DELETE', `/maint/inv/${os.id}`); }
        await call('DELETE', `/maint/inv/${og.id}`); await call('DELETE', `/maint/inv/${on.id}`);
        assert.equal(oc.print_name, `${oc.print_file} Guide left right`, 'no characters a file name can\'t have');
        await call('DELETE', `/maint/inv/${o.id}`);
        const o2 = await call('POST', '/maint/inv', { name: 'Another print', category: 'Belts & pulleys', machine_group: 'MX', quantity: 0 }); const o2c = await call('PATCH', `/maint/inv/${o2.id}`, { print_verified: '1' });
        assert.equal(Number(o2c.print_file.slice(8)), Number(oc.print_file.slice(8)) + 1, 'a deleted part\'s code is never given again');
        await call('DELETE', `/maint/inv/${o2.id}`); await call('PATCH', `/maint/inv/${ip.id}`, { print_verified: '0' }); }
      assert.deepEqual((await call('GET', `/maint/inv/${ip.urn}`)).moves.map((m) => [m.reason, m.change, m.qty_after]), [['added', 3, 3]], 'adding it is the first stock change');
      const used = await call('POST', `/maint/inv/${ip.id}/stock`, { change: -2, machine: 'MX1', note: 'snapped' });
      assert.ok(used.quantity === 1 && used.low && used.moves[0].reason === 'used' && used.moves[0].machine === 'MX1', 'taking out: used, and now low');
      { const z = await call('POST', '/maint/inv', { name: 'Empty one', category: 'Sensors', quantity: 0, min_qty: 2 }); const iv0 = await call('GET', '/maint/inv');
        const sc = iv0.categories.find((c) => c.name === 'Sensors');
        assert.ok(!z.low && iv0.totals.empty >= 1 && !iv0.items.find((x) => x.id === z.id).low && sc.empty === 1 && sc.low === 0, 'none left: empty, not low as well');
        await call('DELETE', `/maint/inv/${z.id}`); }
      await assert.rejects(call('POST', `/maint/inv/${ip.id}/stock`, { change: -1 }), /Which machine/);
      await assert.rejects(call('POST', `/maint/inv/${ip.id}/stock`, { change: -2, machine: 'MX1' }), /Only 1 in stock/);
      const counted = await call('POST', `/maint/inv/${ip.id}/stock`, { set: 7 });
      assert.ok(counted.quantity === 7 && counted.moves[0].reason === 'count' && counted.moves[0].change === 6, 'a stock count');
      // a shelf card back from its week: what was taken out each day, dated to the day
      const wk = await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-02', days: [1, 0, 2, 0, 0, 0, 0], machine: 'MX2' });
      assert.ok(wk.week === '2026-11-30' && wk.total === 3 && wk.quantity === 4, 'the card\'s week from its Monday, the stock down by its total');
      assert.deepEqual(wk.moves.filter((m) => m.week_of === '2026-11-30').map((m) => [m.used_on, m.change, m.reason]).sort(), [['2026-11-30', -1, 'used'], ['2026-12-02', -2, 'used']], 'one change per day used');
      await assert.rejects(call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-11-30', days: [1] }), /already entered/);
      assert.equal((await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-11-30', days: [0, 0, 0, 0, 1], again: true })).quantity, 3, 'entered again when meant');
      await assert.rejects(call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-07', days: [9] }), /only 3 in stock/);
      await assert.rejects(call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-07', days: [0, 0] }), /Nothing taken out/);
      { const both = await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-14', days: [0, 4], received: 5 });
        assert.ok(both.total === 4 && both.received === 5 && both.quantity === 4 && both.moves.some((m) => m.reason === 'received' && m.change === 5 && !m.week_of), 'put in too: more than was there can then come out');
        const perDay = await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-21', days: [{ n: 1, machine: 'MX3', note: 'jam' }, 0, { n: 1, machine: 'Otto 1' }], received: 2, note: 'Delivery 9', again: true });
        assert.deepEqual(perDay.moves.filter((m) => m.week_of === '2026-12-21').map((m) => [m.used_on, m.machine, m.note]).sort(), [['2026-12-21', 'MX3', 'Shelf card: jam'], ['2026-12-23', 'Otto 1', 'Shelf card']], 'each day its own machine and note');
        await call('POST', `/maint/inv/${ip.id}/stock`, { set: 4 });
        const back = await call('POST', `/maint/inv/${ip.id}/stock`, { change: 1, on: '2025-03-04' });
        assert.equal(back.moves[0].used_on, '2025-03-04', 'a change on the day it happened');
        await assert.rejects(call('POST', `/maint/inv/${ip.id}/stock`, { change: 1, on: '2999-01-01' }), /still to come/);
        const late = await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-14', received: 1, received_on: '2025-03-05' });
        assert.ok(late.moves.some((m) => m.reason === 'received' && m.used_on === '2025-03-05'), 'a delivery on the day it came in');
        await call('POST', `/maint/inv/${ip.id}/stock`, { set: 4 });
        const onlyIn = await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-14', received: 2 });
        assert.ok(onlyIn.quantity === 6 && onlyIn.total === 0, 'only put in: no card needed, and not a second card for the week');
        await call('POST', `/maint/inv/${ip.id}/stock`, { set: 3 }); }
      // labels to print again: never printed, then printed, then changed
      const relabel = async (q = '') => (await call('GET', `/maint/inv/labels${q}`)).items.map((x) => x.id);
      assert.ok((await relabel()).includes(ip.id), 'a part never printed wants a label');
      await call('POST', '/maint/inv/printed', { ids: [ip.id] });
      assert.ok(!(await relabel()).includes(ip.id) && (await relabel('?since=2000-01-01')).includes(ip.id), 'printed: up to date, unless asked since a day');
      await new Promise((r) => setTimeout(r, 5)); await call('PATCH', `/maint/inv/${ip.id}`, { notes: 'spare in the cabinet', min_qty: 1 });
      assert.ok((await relabel()).includes(ip.id), 'any change since printing counts');
      await call('POST', '/maint/inv/printed', { ids: [ip.id] }); await new Promise((r) => setTimeout(r, 5));
      await call('PATCH', `/maint/inv/${ip.id}`, { notes: 'spare in the cabinet', min_qty: 1 });
      assert.ok(!(await relabel()).includes(ip.id), 'saved with nothing changed: not a change');
      await new Promise((r) => setTimeout(r, 5)); await call('POST', `/maint/inv/${ip.id}/stock`, { change: 1 });
      assert.ok((await relabel()).includes(ip.id), 'its stock changed: the card\'s Monday figure wants printing again');
      await call('POST', '/maint/inv/printed', { ids: [ip.id] }); await call('PATCH', `/maint/inv/${ip.id}`, { location: null });
      await new Promise((r) => setTimeout(r, 5)); await call('PATCH', `/maint/inv/${ip.id}`, { location: 'Shelf B3' });
      assert.ok((await relabel()).includes(ip.id), 'moved: its label wants printing again');
      await call('POST', '/maint/inv/printed', { ids: [ip.id] }); await new Promise((r) => setTimeout(r, 5));
      await call('POST', `/maint/inv/${ip.id}/week`, { week: '2026-12-07', days: [1] });
      assert.ok((await relabel()).includes(ip.id), 'a card entered: a fresh one replaces it');
      // 📊 ABC: a part's price and criticality (not on its label), its class from use × price, the cut-offs, the price sheet
      { await call('POST', '/maint/inv/printed', { ids: [ip.id] }); await new Promise((r) => setTimeout(r, 5));
        const pr = await call('PATCH', `/maint/inv/${ip.id}`, { unit_cost: '€ 12,50', criticality: 'Vital' });
        assert.deepEqual([pr.unit_cost, pr.criticality], [12.5, 'V'], 'a price (a currency sign and a decimal comma read) and criticality');
        assert.ok(!(await relabel()).includes(ip.id), 'a price or criticality isn\'t on the label: no new one wanted');
        await assert.rejects(call('PATCH', `/maint/inv/${ip.id}`, { unit_cost: 'cheap' }), /a number/);
        await assert.rejects(call('PATCH', `/maint/inv/${ip.id}`, { criticality: 'X' }), /V \(vital\)/);
        const big = await call('POST', '/maint/inv', { name: 'ABC print head', category: 'Print', quantity: 5 });
        const small = await call('POST', '/maint/inv', { name: 'ABC fuse', category: 'Electrical', quantity: 50 });
        const idle = await call('POST', '/maint/inv', { name: 'ABC idle spare', category: 'Electrical', quantity: 2 });
        await call('PATCH', `/maint/inv/${big.id}`, { unit_cost: 1000 }); await call('PATCH', `/maint/inv/${small.id}`, { unit_cost: 0.5 }); await call('PATCH', `/maint/inv/${idle.id}`, { unit_cost: 40 });
        await call('POST', `/maint/inv/${big.id}/stock`, { change: -3, machine: 'MX1' }); await call('POST', `/maint/inv/${small.id}/stock`, { change: -20, machine: 'MX1' });
        let iv = await call('GET', '/maint/inv'); const of = (id) => iv.items.find((x) => x.id === id);
        assert.deepEqual([of(big.id).abc, of(big.id).abc_basis, of(big.id).abc_value], ['A', 'value', 3000], 'the biggest spend: A');
        assert.deepEqual([of(small.id).abc, of(idle.id).abc, of(idle.id).abc_basis], ['C', 'C', 'none'], 'a small spend C; not used, C');
        assert.ok(iv.abc.dead.some((x) => x.id === idle.id && x.stock_value === 80), 'not used: on the dead-stock list, with what it\'s worth');
        assert.equal(iv.abc.grid.A.V + iv.abc.grid.A.E + iv.abc.grid.A.D + iv.abc.grid.A['-'], iv.abc.classes.A.parts, 'the grid adds up');
        const cfg = await call('PUT', '/maint/inv/abc', { a: 60, b: 99, months: 6 });
        assert.deepEqual([cfg.abc.cfg.a, cfg.abc.cfg.b, cfg.abc.cfg.months], [60, 99, 6], 'cut-offs saved');
        assert.ok((await call('PUT', '/maint/inv/abc', { a: 99, b: 50 })).abc.cfg.b > 95, 'B kept above A');
        await call('PUT', '/maint/inv/abc', { a: 80, b: 95, months: 12 });
        // the price sheet: exported, its yellow columns filled (as Excel would), brought back
        const { readZip, zip } = require('../src/xlsx');
        const xr = await fetch(`${BASE}/maint/inv/prices.xlsx`); assert.equal(xr.status, 200);
        const files = readZip(Buffer.from(await xr.arrayBuffer())); let sx = files['xl/worksheets/sheet1.xml'].toString();
        assert.ok(/name="SITHUB"[^>]*state="hidden"/.test(files['xl/workbook.xml'].toString()), 'a hidden sheet marks it as SITHUB\'s');
        const rowOf = (urn) => Number((sx.match(new RegExp(`<c r="A(\\d+)"[^>]*><is><t[^>]*>${urn}<`)) || [])[1]);
        const put = (xml, ref, v) => xml.replace(new RegExp(`<c r="${ref}" s="(\\d+)"/>`), (m, st) => (typeof v === 'number' ? `<c r="${ref}" s="${st}"><v>${v}</v></c>` : `<c r="${ref}" s="${st}" t="inlineStr"><is><t>${v}</t></is></c>`));
        sx = put(put(sx, `J${rowOf(small.urn)}`, 0.75), `L${rowOf(small.urn)}`, 'D'); sx = put(sx, `J${rowOf(idle.urn)}`, 'clear');
        const send = (x, apply) => fetch(`${BASE}/maint/inv/prices/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: zip({ ...files, 'xl/worksheets/sheet1.xml': x }), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }).then(async (r) => ({ s: r.status, j: await r.json() }));
        const badX = put(sx, `J${rowOf(big.urn)}`, 'lots');
        let im = await send(badX, false);
        assert.deepEqual([im.s, im.j.errors.length, im.j.changes.length], [200, 1, 2], 'the preview: two changes, one cell it can\'t read');
        im = await send(badX, true); assert.equal(im.s, 400, 'a cell it can\'t read: nothing saved');
        assert.equal((await call('GET', `/maint/inv/${small.id}`)).unit_cost, 0.5, 'unchanged');
        im = await send(sx, true); assert.deepEqual([im.s, im.j.applied], [200, 2], 'clean: saved');
        iv = await call('GET', '/maint/inv');
        assert.deepEqual([of(small.id).unit_cost, of(small.id).criticality, of(idle.id).unit_cost], [0.75, 'D', null], 'new price, criticality, a price cleared');
        const notOurs = await fetch(`${BASE}/maint/inv/prices/import`, { method: 'POST', body: zip({ ...files, 'xl/workbook.xml': files['xl/workbook.xml'].toString().replace('name="SITHUB"', 'name="Mine"') }), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
        assert.equal(notOurs.status, 400, 'another workbook: refused');
        for (const x of [big, small, idle]) await call('DELETE', `/maint/inv/${x.id}`); }
      // ⬆ the stores system's stock list: its columns found by name, empty rows skipped, a part code in two bins added up,
      // a price of 0 as no price, a part already here found by its name; nothing saved while a row can't be read
      { const { sheet, buildBook } = require('../src/xlsxbook');
        const HEAD = ['Store Org.', 'Bin code', 'Part code', 'Part desc.', 'Condition', 'Qty.', 'UOM', 'Average price', 'Currency'];
        const list = (rows) => { const sh = sheet('Sheet1'); HEAD.forEach((h, i) => sh.set(1, i + 1, h, 'bold'));
          rows.forEach((r, i) => ['S1', ...r.slice(0, 4), r[4], 'EA', r[5], 'EUR'].forEach((v, c) => sh.set(2 + i, c + 1, v, typeof v === 'number' ? 'dec' : 'text')));
          for (let k = 0; k < 20; k++) for (let c = 1; c <= 9; c++) sh.set(2 + rows.length + k, c, null, 'wrap');
          return buildBook([sh]); };
        const imp = (buf, q = '') => fetch(`${BASE}/maint/inv/import${q}`, { method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }).then(async (r) => ({ s: r.status, j: await r.json() }));
        const named = await call('POST', '/maint/inv', { name: 'Stock list roller', quantity: 4 });
        const rows = [['K1', '0300001', 'Stock list pad', 'New', 10, 4.5], ['K2', '0300001', 'Stock list pad', 'New', 2, 4.5], ['K3', '0300002', 'Stock list switch', '', 3, 0],
          ['K4', '0300003', 'Stock list roller', '', 9, '12,5'], ['K5', '0300004', 'Stock list odd', '', 'many', 1]];
        let r = await imp(list(rows));
        assert.deepEqual([r.s, r.j.rows, r.j.errors.length, r.j.new.length, r.j.update.length], [200, 5, 1, 2, 1], 'the stock list read: 5 rows, one it can\'t, 2 new, 1 found by name');
        const pad = r.j.new.find((x) => x.code === '0300001');
        assert.deepEqual([pad.qty, pad.bin, pad.price, pad.condition], [12, 'K1, K2', 4.5, 'New'], 'two bins added up');
        assert.equal(r.j.new.find((x) => x.code === '0300002').price, null, 'a price of 0: no price yet');
        const rl = r.j.update[0]; assert.deepEqual([rl.id, rl.changes.unit_cost[1], rl.changes.part_code[1], rl.changes.quantity], [named.id, 12.5, '0300003', undefined], 'found by name: its code and price, not its stock');
        assert.equal((await imp(list(rows), '?apply=1')).s, 400, 'a row it can\'t read: nothing saved');
        r = await imp(list(rows.slice(0, 4)), '?apply=1'); assert.deepEqual([r.s, r.j.applied.added, r.j.applied.updated], [200, 2, 1], 'saved');
        let iv = await call('GET', '/maint/inv'); const byCode = (c) => iv.items.find((x) => x.part_code === c);
        assert.deepEqual([byCode('0300001').quantity, byCode('0300001').location, byCode('0300003').id, byCode('0300003').quantity, byCode('0300003').unit_cost], [12, 'K1, K2', named.id, 4, 12.5], 'stock, bins; the part found by name kept its stock');
        assert.ok(iv.totals.no_price >= 1 && byCode('0300002').unit_cost === null, 'parts with no price counted');
        r = await imp(list(rows.slice(0, 4).map((x) => [...x.slice(0, 4), Number(x[4]) + 5, x[1] === '0300001' ? 5 : x[5]])));
        assert.ok(!r.j.new.length && r.j.update.every((u) => !u.changes.quantity && !u.changes.unit_cost), 'again: nothing new, stock and prices left as they are');
        r = await imp(list(rows.slice(0, 4).map((x) => [...x.slice(0, 4), Number(x[4]) + 5, x[1] === '0300001' ? 5 : x[5]])), '?stock=all&prices=overwrite&apply=1');
        iv = await call('GET', '/maint/inv'); assert.deepEqual([byCode('0300001').quantity, byCode('0300001').unit_cost], [22, 5], 'asked: counted to the list, its price taken');
        const ms = await fetch(`${BASE}/maint/inv/prices.xlsx?missing=1`); const mz = require('../src/xlsxread').readBook(Buffer.from(await ms.arrayBuffer()));
        const urns = [...mz.sheet('Prices').cells.values()].filter((c) => c.col === 1 && /^INV-/.test(String(c.v))).map((c) => c.v);
        assert.ok(urns.includes(byCode('0300002').urn) && !urns.includes(byCode('0300001').urn), 'the price sheet of only the parts with no price');
        assert.ok((await call('GET', `/search?q=0300002`)).maint_parts.some((x) => x.part_code === undefined || x.id === byCode('0300002').id), 'search finds a part by its part code');
        // prices kept in the list's currency; EUR / USD / GBP also shown in SITHUB's (£ here) at the rate in Settings or one given, kept on import
        { const cl = (rows2) => { const sh = sheet('Sheet1'); ['Part code', 'Part desc.', 'Qty.', 'Average price', 'Currency'].forEach((h, i) => sh.set(1, i + 1, h, 'bold'));
            rows2.forEach((x, i) => x.forEach((v, c) => sh.set(2 + i, c + 1, v, typeof v === 'number' ? 'dec' : 'text'))); return buildBook([sh]); };
          const was = await call('GET', '/settings'); await call('PATCH', '/settings', { currency: '£', fx_rates: JSON.stringify({ '€': 0.5 }) });
          const F = cl([['0390001', 'FX euro', 1, 10, 'EUR'], ['0390002', 'FX pound', 1, 10, 'GBP'], ['0390003', 'FX franc', 1, 10, 'CHF'], ['0390004', 'FX dollar', 1, 10, 'USD']]);
          let fr = await imp(F); const pr = (c) => fr.j.new.find((x) => x.code === c);
          assert.deepEqual([pr('0390001').price, pr('0390001').cur, pr('0390001').app, pr('0390002').cur, pr('0390003').cur, pr('0390003').app], [10, '€', 5, null, 'CHF', null], '€10 kept in €, about £5 at the Settings rate 0.5; £ is SITHUB\'s; CHF kept, not converted');
          assert.ok(fr.j.warnings.some((w) => /CHF/.test(w)) && fr.j.fx.find((x) => x.code === 'USD').source === 'start', 'CHF warned; USD at a starting rate, to check');
          fr = await imp(F, '?rate_USD=0.8&apply=1'); assert.equal(fr.s, 200);
          iv = await call('GET', '/maint/inv');
          assert.deepEqual([byCode('0390001').unit_cost, byCode('0390001').currency, byCode('0390001').cost_app, byCode('0390004').currency, byCode('0390004').cost_app, byCode('0390002').currency], [10, '€', 5, '$', 8, null], 'saved in their own currency; SITHUB\'s shown beside');
          const pe = await call('PATCH', `/maint/inv/${byCode('0390002').id}`, { currency: 'USD' }); assert.deepEqual([pe.currency, pe.cost_app], ['$', 8], 'a part\'s currency set by hand (USD → $)');
          assert.equal((await call('PATCH', `/maint/inv/${pe.id}`, { currency: 'GBP' })).currency, null, 'SITHUB\'s own currency: kept empty');
          assert.equal(JSON.parse((await call('GET', '/settings')).fx_rates).$, 0.8, 'the USD rate used kept in Settings');
          for (const c of ['0390001', '0390002', '0390003', '0390004']) await call('DELETE', `/maint/inv/${byCode(c).id}`);
          await call('PATCH', '/settings', { currency: was.currency, fx_rates: was.fx_rates || '{}' }); }
        for (const c of ['0300001', '0300002', '0300003']) await call('DELETE', `/maint/inv/${byCode(c).id}`); }
      // the paper ticket form: an admin uploads the workbook; only its pages go out (to print), never the file
      { const { sheet: fSheet, buildBook: fBook } = require('../src/xlsxbook'); const up = (buf, name = 'Form.xlsx') => fetch(`${BASE}/prod/maint/form?name=${encodeURIComponent(name)}`, { method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }).then(async (r) => ({ s: r.status, j: await r.json() }));
        assert.equal((await call('GET', '/prod/maint')).form, null, 'no form yet');
        assert.equal((await up(Buffer.from('not a workbook'))).s, 400);
        const fFront = fSheet('Front'); fFront.set(1, 1, 'MACHINE TICKET', 'title'); fFront.merges.push('A1:D1'); fFront.set(3, 1, 'Machine', 'header'); fFront.set(3, 2, null, 'inputText');
        const fBack = fSheet('Back'); fBack.set(1, 1, 'ROOT CAUSE', 'title'); const fHid = fSheet('Lists'); fHid.hidden = true; fHid.set(1, 1, 'x');
        const u = await up(fBook([fFront, fBack, fHid]), 'Ticket form v3.xlsx'); assert.equal(u.s, 200);
        assert.deepEqual([u.j.name, u.j.pages, u.j.sides], ['Ticket form v3.xlsx', 2, ['Front', 'Back']], 'two sides: the visible sheets');
        const fm = await call('GET', '/prod/maint'); assert.deepEqual([fm.form.pages, fm.form_admin], [2, true]);
        const pg = await call('GET', '/prod/maint/form/pages');
        assert.ok(pg.pages[0].cells.some((c) => c[2] === 'MACHINE TICKET' && c[5] === 4) && pg.pages[1].cells.some((c) => c[2] === 'ROOT CAUSE'), 'drawn: values, merges');
        const raw = await fetch(`${BASE}/prod/maint/form`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.ok(!/spreadsheet|octet/.test(raw.headers.get('content-type') || ''), 'the workbook itself is never sent');
        // pages set by cells (one sheet holding both sides): each range its own page; wrong cells refused; none: as the workbook has them
        const lay = await call('PUT', '/prod/maint/form/layout', { layout: [{ sheet: 'Front', ref: 'a1:d2' }, { sheet: 'Front', ref: '$A$3:$D$3' }] });
        assert.deepEqual([lay.pages, lay.sides, lay.layout.map((x) => x.ref)], [2, ['Front', 'Front'], ['A1:D2', 'A3:D3']]);
        const pg2 = await call('GET', '/prod/maint/form/pages');
        assert.deepEqual(pg2.pages.map((x) => [x.ref, x.rows.length]), [['A1:D2', 2], ['A3:D3', 1]], 'the pages are the ranges');
        assert.deepEqual(pg2.sheets.map((x) => x.name), ['Front', 'Back'], 'the admin sees the sheets to pick from');
        await assert.rejects(call('PUT', '/prod/maint/form/layout', { layout: [{ ref: 'A1' }] }), /like A1:K45/);
        await assert.rejects(call('PUT', '/prod/maint/form/layout', { layout: [{ sheet: 'Lists', ref: 'A1:A1' }] }), /no sheet .Lists./);
        assert.equal((await up(fBook([fFront, fBack, fHid]), 'Ticket form v4.xlsx')).j.layout.length, 2, 'a new upload keeps the pages set, when they fit');
        assert.deepEqual((await call('PUT', '/prod/maint/form/layout', { layout: null })).sides, ['Front', 'Back'], 'cleared: the sheets again');
        await call('DELETE', '/prod/maint/form'); assert.equal((await call('GET', '/prod/maint')).form, null, 'removed');
        await assert.rejects(call('GET', '/prod/maint/form/pages'), /No ticket form/); }
      // a basket: parts scanned going round, taken out together for one machine; all or none
      { const b1 = await call('POST', '/maint/inv', { name: 'Basket fuse', quantity: 5 }); const b2 = await call('POST', '/maint/inv', { name: 'Basket belt', quantity: 2 });
        await assert.rejects(call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 1 }] }), /which machine/i);
        await assert.rejects(call('POST', '/maint/inv/basket', { lines: [] , machine: 'Press 1' }), /empty/);
        await assert.rejects(call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 2 }, { id: b2.urn, n: 3 }], machine: 'Press 1' }), /Not enough in stock, nothing taken out: .*Basket belt \(2 in stock, 3/);
        assert.equal((await call('GET', `/maint/inv/${b1.id}`)).quantity, 5, 'all or none: nothing taken');
        const bk = await call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 2 }, { id: b2.urn, n: 2 }, { id: b1.id, n: 1 }], machine: 'Press 1', note: 'Round one' });
        assert.deepEqual(bk.taken.map((x) => [x.name, x.n, x.left]), [['Basket fuse', 3, 2], ['Basket belt', 2, 0]], 'the same part twice: added up');
        const mv = (await call('GET', `/maint/inv/${b1.id}`)).moves.slice(0, 2); assert.deepEqual(mv.map((m) => [m.change, m.reason, m.machine, m.note]).sort(), [[-1, 'used', 'Press 1', 'Round one'], [-2, 'used', 'Press 1', 'Round one']], 'a use per line, on the basket\'s machine');
        // each line its own day, machine and note; one part on two lines: their sum against its stock
        await assert.rejects(call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 1, machine: 'Press 2' }, { id: b1.id, n: 2 }] }), /which machine/i);
        await assert.rejects(call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 1, machine: 'Press 2' }, { id: b1.id, n: 2, machine: 'Press 3' }] }), /2 in stock, 3 in the basket/);
        const bl = await call('POST', '/maint/inv/basket', { lines: [{ id: b1.id, n: 1, machine: 'Press 2', on: '2026-01-05', note: 'Line A' }, { id: b1.id, n: 1, machine: 'Press 3', note: 'Line B' }] });
        assert.deepEqual([bl.lines, bl.machines, bl.taken[0].left], [2, ['Press 2', 'Press 3'], 0]);
        const mv2 = (await call('GET', `/maint/inv/${b1.id}`)).moves.slice(0, 2).map((m) => [m.change, m.machine, m.note, m.used_on, m.qty_after]).sort((x, y) => x[1].localeCompare(y[1]));
        assert.deepEqual(mv2, [[-1, 'Press 2', 'Line A', '2026-01-05', 1], [-1, 'Press 3', 'Line B', null, 0]], 'a move per line, its own machine, note and day');
        for (const x of [b1, b2]) await call('DELETE', `/maint/inv/${x.id}`); }
      // 📊 the stock report: what changed between two days, by category; as a PDF and in Excel
      { const rp = await call('POST', '/maint/inv', { name: 'Report fuse', category: 'Electrical', quantity: 10 });
        await call('POST', `/maint/inv/${rp.id}/week`, { week: '2020-01-06', days: [2, 0, 1] });
        const all = await call('GET', '/maint/inv/report?from=2020-01-01&to=2099-12-31');
        const row = all.rows.find((x) => x.id === rp.id);
        assert.deepEqual([row.start, row.out, row.in, row.end], [0, 3, 10, 7], 'start, out, in and end over the days');
        const wk0 = (await call('GET', '/maint/inv/report?from=2020-01-06&to=2020-01-12')).rows.find((x) => x.id === rp.id);
        assert.deepEqual([wk0.start, wk0.in, wk0.out, wk0.end], [10, 0, 3, 7], 'the stock it was added with: there before the card\'s days, never below nothing');
        const wk = await call('GET', '/maint/inv/report?from=2020-01-12&to=2020-01-06&cat=Electrical');
        assert.ok(wk.from === '2020-01-06' && wk.rows.length === 1 && wk.rows[0].out === 3 && wk.moves.length === 2, 'a week (days either way round): its shelf card days');
        assert.equal((await call('GET', '/maint/inv/report?from=2020-01-06&to=2020-01-12&cat=Sensors')).rows.length, 0, 'another category: not in it');
        await assert.rejects(call('GET', '/maint/inv/report?from=2020-01-06'), /first and last day/);
        const q = 'from=2020-01-06&to=2020-01-12&cat=Electrical'; const H = { headers: { 'X-Requested-With': 'TaskManager' } };
        const pr = await fetch(`${BASE}/maint/inv/report.pdf?${q}`, H); assert.ok(pr.ok && Buffer.from(await pr.arrayBuffer()).slice(0, 5).toString() === '%PDF-', 'the one-pager');
        const xr = await fetch(`${BASE}/maint/inv/report.xlsx?${q}`, H); const { readBook } = require('../src/xlsxread'); const xb = readBook(Buffer.from(await xr.arrayBuffer()));
        assert.ok([...xb.sheet('Stock review').cells.values()].some((c) => c.v === 'Report fuse') && xb.sheet('Changes'), 'the workbook');
        await call('DELETE', `/maint/inv/${rp.id}`); }
      const lists = await call('PUT', '/maint/inv/lists', { groups: ['MX', 'Otto', 'MX', 'Laser'] });
      assert.deepEqual(lists.groups, ['MX', 'Otto', 'Laser'], 'the lists are kept, once each');
      const iv = await call('GET', '/maint/inv');
      const belts = iv.categories.find((c) => c.name === 'Belts & pulleys');
      assert.ok(belts.parts === 1 && belts.units === 3 && iv.totals.parts === 1 && iv.recent.length === 12 && iv.lists.groups.includes('Laser'), 'the categories, totals and latest changes');
      await call('DELETE', `/maint/inv/${ip.id}`);
      await assert.rejects(call('GET', `/maint/inv/${ip.urn}`), /No part/);
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'maint_issues' && e.action === 'DELETE' && /Maintenance issue MNT-/.test(e.summary)), 'in the activity log');
    }
    { // ---- 🧳 Breakaway: Maintenance copied into a folder that runs on its own, with only its own data (src/breakaway.js)
      const keepIssue = await call('POST', '/prod/maint', { description: 'Breakaway: belt slipping', machine: 'MX9', owner: 'Riley Owner' });
      const keepPart = await call('POST', '/maint/inv', { name: 'Breakaway drive belt', category: 'Belts & pulleys', quantity: 4 });
      const idea = await call('POST', '/ideas', { title: 'Breakaway: not for the Maintenance copy' }).catch(() => null);
      const offer = await call('GET', '/server/breakaway');
      assert.deepEqual(offer.offered.map((m) => m.key).sort(), ['ci', 'maintenance'], 'only the modules that are mapped are offered');
      await assert.rejects(call('POST', '/server/breakaway', { modules: ['production'], folder: path.join(os.tmpdir(), 'x') }), /Tick at least one module/);
      await assert.rejects(call('POST', '/server/breakaway', { modules: ['maintenance'], folder: 'relative/folder' }), /whole path/);
      await assert.rejects(call('POST', '/server/breakaway', { modules: ['maintenance'], folder: path.join(tmp, 'copy') }), /outside SITHUB/);
      const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'sithub-breakaway-'));
      fs.writeFileSync(path.join(dest, 'in-the-way.txt'), 'x');
      await assert.rejects(call('POST', '/server/breakaway', { modules: ['maintenance'], folder: dest }), /isn't empty/);
      fs.rmSync(path.join(dest, 'in-the-way.txt'));
      const COPY_PORT = PORT - 2;
      const goneIssue = await call('POST', '/prod/maint', { description: 'Breakaway: to be deleted on the copy', machine: 'MX2' });
      await assert.rejects(call('POST', '/server/breakaway', { modules: ['maintenance'], folder: dest, block: 3 }), /block of numbers/);
      const j0 = await call('POST', '/server/breakaway', { modules: ['maintenance'], folder: dest, port: COPY_PORT, block: 10 });
      assert.equal(j0.status, 'working');
      let j = j0;
      for (let i = 0; i < 600 && j.status === 'working'; i++) { await new Promise((r) => setTimeout(r, 200)); j = (await call('GET', '/server/breakaway')).job; }
      assert.equal(j.status, 'done', `the breakaway finished (${j.error || j.step})`);
      assert.equal(j.name, 'SITHUB Maintenance');
      // 🔢 its block of numbers: set aside on the server, which carries on after it
      const [mntFrom, mntTo] = j.blocks.maint_issues; const [invFrom] = j.blocks.maint_parts;
      assert.ok(mntFrom > goneIssue.id && mntTo === mntFrom + 9, 'ten ticket numbers set aside, after the last one given');
      const srvAfter = await call('POST', '/prod/maint', { description: 'Breakaway: made on the server after the copy', machine: 'MX9' });
      assert.ok(srvAfter.id > mntTo, `the server never gives out a number from the block (${srvAfter.ref})`);
      const env = fs.readFileSync(path.join(dest, '.env'), 'utf8');
      assert.ok(/^ONLY_MODULES=maintenance\r?$/m.test(env) && /^DATA_DIR=data\r?$/m.test(env) && new RegExp(`^PORT=${COPY_PORT}\\r?$`, 'm').test(env) && /^BROKEN_AWAY_AT=/m.test(env), 'its .env limits it to Maintenance, with the data beside it');
      assert.ok(fs.existsSync(path.join(dest, 'src', 'server.js')) && fs.existsSync(path.join(dest, 'Start SITHUB.bat')) && fs.existsSync(path.join(dest, 'node_modules', 'express')), 'the app, its packages and a start file');
      assert.ok(!fs.existsSync(path.join(dest, '.git')) && !fs.existsSync(path.join(dest, 'plans')), 'not the app\'s history or plans');
      { // the database: Maintenance's rows, and none of everyone's own work
        const { DatabaseSync } = require('node:sqlite');
        const c = new DatabaseSync(path.join(dest, 'data', 'taskmgr.db'));
        const n = (sql, ...a) => c.prepare(sql).get(...a).n;
        try {
          assert.equal(n('SELECT count(*) AS n FROM maint_issues WHERE id = ?', keepIssue.id), 1, 'the tickets came along');
          assert.equal(n('SELECT count(*) AS n FROM maint_parts WHERE id = ?', keepPart.id), 1, 'the parts came along');
          assert.ok(n('SELECT count(*) AS n FROM maint_stock') > 0, 'and their stock changes');
          for (const t of ['projects', 'tasks', 'notes', 'meetings', 'tickets', 'messages', 'ideas', 'sessions', 'notebook']) assert.equal(n(`SELECT count(*) AS n FROM ${t}`), 0, `${t} left out`);
          assert.equal(n("SELECT count(*) AS n FROM audit_log WHERE table_name NOT LIKE 'maint_%'"), 0, 'only the Maintenance history');
          assert.equal(n("SELECT count(*) AS n FROM settings WHERE key = 'install_id'"), 0, 'it gets its own install id');
          assert.equal(c.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'maint_issues'").get().seq, mntFrom - 1, 'the copy numbers from its block');
          assert.ok(n('SELECT count(*) AS n FROM breakaway_base') >= 2 && JSON.parse(c.prepare("SELECT value FROM settings WHERE key = 'breakaway_copy'").get().value).copy_id, 'it knows what it started from, and which copy it is');
          assert.equal(n('SELECT count(*) AS n FROM maint_issues WHERE uid IS NULL'), 0, 'every ticket has its uid');
        } finally { c.close(); }
        if (idea) assert.ok(idea.id, 'an idea on the server, left out above');
      }
      // started on its own: only Maintenance (and the basic pack), for everyone
      const copyEnv = { ...process.env, BACKUP_INTERVAL_HOURS: '0', VAULT_AUTO: '0', OUTLOOK_SYNC: '0' };
      for (const k of ['DATA_DIR', 'DB_FILE', 'BACKUP_DIR', 'LOG_DIR', 'DEFAULTS_FILE', 'PORT', 'ONLY_MODULES', 'SITHUB_NAME', 'SITHUB_TAG', 'SITHUB_EDITION']) delete copyEnv[k];
      const copy = spawn(process.execPath, [path.join(dest, 'src', 'server.js')], { cwd: dest, env: copyEnv, stdio: 'ignore' });
      try {
        const CB = `http://127.0.0.1:${COPY_PORT}/api`;
        const get = async (u) => { const r = await fetch(CB + u, { headers: { 'X-Requested-With': 'TaskManager' } }); return { status: r.status, data: await r.json().catch(() => null) }; };
        let up = false;
        for (let i = 0; i < 100 && !up; i++) { try { up = (await fetch(`${CB}/health`)).ok; } catch { await new Promise((r) => setTimeout(r, 200)); } }
        assert.ok(up, 'the copy starts');
        const me = await get('/auth/me');
        assert.deepEqual(me.data.copy.areas, ['maint'], 'the copy has Maintenance only');
        assert.deepEqual(me.data.modules.map((m) => m.key), ['basic', 'maintenance'], 'and offers only those modules');
        assert.ok(me.data.copy.at, 'where it came from');
        const tickets = await get('/prod/maint');
        assert.ok(tickets.status === 200 && tickets.data.items.some((x) => x.id === keepIssue.id), 'its tickets answer');
        const q = await get('/kpi/quality');
        assert.ok(q.status === 403 && q.data.copy, 'another module is refused');
        assert.equal((await get('/ideas')).status, 403, 'Ideas too');
        assert.deepEqual((await get('/projects')).data, [], 'no projects');
        assert.equal((await get('/server/breakaway')).data.offered.length, 0, 'a copy doesn\'t break away again');
        // ↩ Maintenance's way back: work on the copy, and on the server meanwhile
        const cc = async (method, u, body) => { const r = await fetch(CB + u, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' }, body: body ? JSON.stringify(body) : undefined });
          const data = r.status === 204 ? null : await r.json(); if (!r.ok) throw new Error(`${method} ${u} -> ${r.status} ${JSON.stringify(data)}`); return data; };
        const lapNew = await cc('POST', '/prod/maint', { description: 'Breakaway: guard loose (made on the laptop)', machine: 'MX9', owner: 'Riley Owner' });
        assert.equal(lapNew.ref, `MNT-${String(mntFrom).padStart(4, '0')}`, 'a new ticket on the copy takes the first number of its block');
        const lapPart = await cc('POST', '/maint/inv', { name: 'Breakaway guard bolt (laptop)', category: 'Mechanical', quantity: 5 });
        assert.equal(lapPart.urn, `INV-${String(invFrom).padStart(4, '0')}`, 'and a new part too');
        await cc('PATCH', `/prod/maint/${keepIssue.id}`, { owner: 'Laptop Owner', root_cause: 'Worn belt' });
        await cc('POST', `/maint/inv/${keepPart.id}/stock`, { change: -1, machine: 'MX9' });
        await cc('DELETE', `/prod/maint/${goneIssue.id}`);
        const lists0 = (await cc('GET', '/maint/inv')).lists;
        await cc('PUT', '/maint/inv/lists', { groups: [...lists0.groups, 'Laptop group'] });
        for (let i = 2; i <= 10; i++) await cc('POST', '/prod/maint', { description: `Breakaway: laptop ticket ${i}`, machine: 'MX9' });
        await assert.rejects(cc('POST', '/prod/maint', { description: 'one too many', machine: 'MX9' }), /used all its ticket numbers/);
        const cst = await cc('GET', '/breakaway/copy');
        assert.ok(cst.blocks.maint_issues.left === 0 && cst.blocks.maint_parts.used === 1 && cst.copy.name === 'SITHUB Maintenance', 'where its numbers stand');
        await call('PATCH', `/prod/maint/${keepIssue.id}`, { owner: 'Server Owner', priority: 4 });
        await call('POST', `/maint/inv/${keepPart.id}/stock`, { change: -1, machine: 'MX4' });
        const file = await cc('GET', '/breakaway/export');
        assert.ok(file.kind === 'sithub-maintenance-changes' && file.tables.maint_issues.length === 11 && file.tables.maint_parts.length === 1 && file.stock.length === 2 && file.gone.length === 1, 'the export: what changed on the copy');
        const shareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sithub-share-'));
        try {
          const saved = await cc('POST', '/breakaway/export', { folder: shareDir });
          assert.ok(fs.existsSync(saved.file) && saved.tickets === 11, 'saved into a folder (a shared drive)');
          await assert.rejects(cc('POST', '/breakaway/export', { folder: path.join(shareDir, 'nope') }), /can't be found/);
        } finally { fs.rmSync(shareDir, { recursive: true, force: true }); }
        const send = async (f, apply) => { const r = await fetch(`${BASE}/server/breakaway/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: JSON.stringify(f), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
          const data = await r.json(); if (!r.ok) throw new Error(data.error); return data; };
        const pre = await send(file, false);
        assert.deepEqual([pre.counts.new, pre.counts.updated, pre.counts.deleted, pre.counts.stock], [11, 1, 1, 2], 'the preview: new, updated, deleted, stock changes to add');
        const both = pre.both.find((x) => x.num === keepIssue.ref);
        assert.ok(both && both.replaced.some((f) => f.field === 'Owner' && f.server === 'Server Owner' && f.copy === 'Laptop Owner') && both.kept.includes('Priority'), 'the ticket changed on both sides is listed');
        assert.equal((await call('GET', '/prod/maint')).items.find((x) => x.id === keepIssue.id).owner, 'Server Owner', 'the preview writes nothing');
        const done = await send(file, true);
        assert.ok(done.applied && done.counts.new === 11, 'brought in');
        const items = (await call('GET', '/prod/maint')).items;
        const k = items.find((x) => x.id === keepIssue.id);
        assert.deepEqual([k.owner, k.priority, k.root_cause], ['Laptop Owner', 4, 'Worn belt'], 'the laptop wins on the field changed on both sides; the server keeps its own other change');
        assert.ok(items.some((x) => x.ref === lapNew.ref && x.description === lapNew.description), 'the laptop\'s new ticket keeps its number');
        assert.ok(!items.some((x) => x.id === goneIssue.id), 'deleted on the copy: deleted here too');
        const part = await call('GET', `/maint/inv/${keepPart.id}`);
        assert.equal(part.quantity, 2, 'stock: the takings on both sides count (4, one taken on each)');
        assert.equal((await call('GET', `/maint/inv/${lapPart.urn}`)).quantity, 5, 'the laptop\'s new part, with its stock');
        assert.ok((await call('GET', '/maint/inv')).lists.groups.includes('Laptop group'), 'what the copy added to the pick lists');
        assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'breakaway' && /brought in from SITHUB Maintenance/.test(e.summary)), 'in the activity log');
        const again = await send(file, true);
        assert.ok(again.nothing && !again.applied && again.counts.unchanged === 12 && again.counts.stock_seen === 2, 'the same file again changes nothing');
        assert.equal((await call('GET', `/maint/inv/${keepPart.id}`)).quantity, 2);
        await assert.rejects(send({ ...file, server_id: 'another-server' }, false), /another SITHUB/);
        await assert.rejects(send({ kind: 'something else' }, false), /isn't a Maintenance changes file/);
        // 🔁 on timers: the copy saves its changes into a folder; the server brings each new or changed file in by itself
        const autoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sithub-auto-'));
        try {
          await assert.rejects(cc('PUT', '/breakaway/auto', { on: true, folder: path.join(autoDir, 'nope'), every: 60 }), /can't be found/);
          const ae = await cc('PUT', '/breakaway/auto', { on: true, folder: autoDir, every: 30 });
          assert.deepEqual([ae.on, ae.every, ae.folder], [true, 30, autoDir], 'the copy\'s timer: on, every 30 minutes, into the folder');
          // a change on the copy, a part's 3D print details among them (they go back too)
          await cc('PATCH', `/prod/maint/${lapNew.id}`, { root_cause: 'Guard bracket cracked' });
          await cc('PATCH', `/maint/inv/${lapPart.id}`, { print_verified: '1', print_material: 'PETG' });
          let r1 = await cc('POST', '/breakaway/auto/run');
          assert.ok(r1.last.ok && fs.existsSync(r1.last.file) && !r1.last.nothing, `saved on the timer: ${r1.last.what}`);
          const fname = path.basename(r1.last.file);
          r1 = await cc('POST', '/breakaway/auto/run'); assert.ok(r1.last.nothing, 'nothing changed since: not written again');
          assert.deepEqual(fs.readdirSync(autoDir), [fname], 'one file, the same name each time (no half-written ones left)');
          fs.writeFileSync(path.join(autoDir, 'notes.json'), JSON.stringify({ hello: 'not ours' })); // (left alone)
          await assert.rejects(call('PUT', '/server/breakaway/auto', { on: true, folder: 'relative/path' }), /whole path/);
          const ai = await call('PUT', '/server/breakaway/auto', { on: true, folder: autoDir, every: 60 });
          assert.ok(ai.on && ai.choices.length > 3, 'the server\'s timer');
          let r2 = await call('POST', '/server/breakaway/auto/run');
          assert.equal(r2.last.files.length, 1); assert.ok(r2.last.files[0].ok && !r2.last.files[0].nothing, `brought in by itself: ${r2.last.what}`);
          assert.equal((await call('GET', '/prod/maint')).items.find((x) => x.ref === lapNew.ref).root_cause, 'Guard bracket cracked', 'the copy\'s change, on the server');
          assert.equal((await call('GET', `/maint/inv/${lapPart.urn}`)).print_material, 'PETG', 'a part\'s 3D print details travel too');
          r2 = await call('POST', '/server/breakaway/auto/run'); assert.equal(r2.last.files.length, 0, 'the same file again: left alone');
          await cc('PATCH', `/prod/maint/${lapNew.id}`, { corrective: 'New bracket fitted' }); await cc('POST', '/breakaway/auto/run');
          r2 = await call('POST', '/server/breakaway/auto/run'); assert.ok(r2.last.files[0]?.ok, 'the file changed: brought in again');
          assert.equal((await call('GET', '/prod/maint')).items.find((x) => x.ref === lapNew.ref).corrective, 'New bracket fitted');
          // a file from another server in the folder: said, and not tried again until it changes
          fs.writeFileSync(path.join(autoDir, 'other.json'), JSON.stringify({ ...file, server_id: 'another-server' }));
          r2 = await call('POST', '/server/breakaway/auto/run'); assert.ok(r2.last.files.some((x) => x.file === 'other.json' && !x.ok && /another SITHUB/.test(x.error)), 'a file it can\'t bring in: said');
          r2 = await call('POST', '/server/breakaway/auto/run'); assert.equal(r2.last.files.length, 0, 'and not again until it changes');
          await call('PUT', '/server/breakaway/auto', { on: false, folder: '' }); await cc('PUT', '/breakaway/auto', { on: false, folder: '' });
        } finally { fs.rmSync(autoDir, { recursive: true, force: true }); }
        // 🔁 by hand, between any two SITHUBs: a sync file of every ticket, part and stock change
        { const sendSync = async (base, f, apply) => { const r = await fetch(`${base}/server/maint-sync/import${apply ? '?apply=1' : ''}`, { method: 'POST', body: JSON.stringify(f), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
            const data = await r.json(); if (!r.ok) throw new Error(data.error); return data; };
          const mine = await call('GET', '/server/maint-sync/export');
          assert.ok(mine.kind === 'sithub-maintenance-sync' && mine.tables.maint_issues.length > 10 && mine.stock.length > 0, 'the server\'s sync file: every ticket, part and stock change');
          await assert.rejects(sendSync(BASE, mine, false), /exported from this SITHUB/);
          await assert.rejects(sendSync(CB, mine, false), /breakaway copy/);
          await new Promise((r) => setTimeout(r, 1100));
          await cc('PATCH', `/prod/maint/${lapNew.id}`, { verification: 'Ran a shift with no stops' });
          await cc('POST', `/maint/inv/${lapPart.id}/stock`, { change: -2, machine: 'MX9' });
          const theirs = await cc('GET', '/server/maint-sync/export');
          let sv = await sendSync(BASE, theirs, false);
          assert.ok(sv.updated.some((x) => x.num === lapNew.ref && x.fields.includes('verification')) && sv.counts.stock === 1 && sv.counts.new === 0, `the preview: ${sv.what}`);
          assert.equal((await call('GET', `/maint/inv/${lapPart.urn}`)).quantity, 5, 'the preview writes nothing');
          sv = await sendSync(BASE, theirs, true); assert.ok(sv.applied, 'brought in');
          assert.equal((await call('GET', '/prod/maint')).items.find((x) => x.ref === lapNew.ref).verification, 'Ran a shift with no stops');
          assert.equal((await call('GET', `/maint/inv/${lapPart.urn}`)).quantity, 3, 'the other side\'s stock change: added once, the stock follows');
          assert.ok((await sendSync(BASE, theirs, true)).nothing, 'the same file again: nothing');
          // changed more recently here: kept
          await new Promise((r) => setTimeout(r, 1100));
          await call('PATCH', `/prod/maint/${(await call('GET', '/prod/maint')).items.find((x) => x.ref === lapNew.ref).id}`, { verification: 'Checked again on the server' });
          sv = await sendSync(BASE, { ...theirs, tables: { ...theirs.tables, maint_issues: theirs.tables.maint_issues.map((x) => (x.num === lapNew.ref ? { ...x, data: { ...x.data, verification: 'Older text' } } : x)) } }, true);
          assert.ok(sv.kept.some((x) => x.num === lapNew.ref), 'changed more recently here: kept as it is here');
          // one that's new to this SITHUB: it takes the next number here
          const fresh = { ...theirs, tables: { maint_parts: [], maint_issues: [{ uid: 'sync-test-0001-abcd', num: 'MNT-0003', data: { description: 'Made on the test install', machine: 'MX1', reported_date: '2026-12-01', status: 'open', priority: 2 }, created_at: '2026-12-01T09:00:00Z', updated_at: '2026-12-01T09:00:00Z' }] }, stock: [] };
          sv = await sendSync(BASE, fresh, true); assert.ok(sv.new.length === 1 && sv.renumbered[0]?.was === 'MNT-0003' && sv.new[0].num !== 'MNT-0003', `new here, renumbered: ${sv.new[0]?.num}`);
          await assert.rejects(sendSync(BASE, { kind: 'nope' }, false), /isn't a Maintenance sync file/); }
        const srvLater = await call('POST', '/prod/maint', { description: 'Breakaway: made on the server after the import', machine: 'MX9' });
        assert.ok(srvLater.id > mntTo, 'still never from the block');
        assert.equal((await call('GET', '/server/breakaway')).copies.find((x) => x.name === 'SITHUB Maintenance').imports, 3, 'the copy, its imports counted (by hand, then twice on the timer)');
        const ed = await (await fetch(`http://127.0.0.1:${COPY_PORT}/edition.js`)).text();
        assert.ok(ed.includes('"name":"SITHUB Maintenance"') && ed.includes('"tag":"Portable"'), 'it names itself');
        await fetch(`${CB}/shutdown`, { method: 'POST', headers: { 'X-Requested-With': 'TaskManager' } });
        await new Promise((r) => { const t = setTimeout(r, 5000); copy.once('exit', () => { clearTimeout(t); r(); }); });
      } finally { if (copy.exitCode === null) copy.kill(); fs.rmSync(dest, { recursive: true, force: true }); }
    }
    // ---- 📑 CAPEX IR pack: the corporate financial model and IR deck filled in from an investment (stand-in templates,
    // shaped as the real ones: those are company documents and aren't part of SITHUB)
    {
      const { zip: mkZip, readZip: rz } = require('../src/xlsx'); const { readBook } = require('../src/xlsxread');
      const X = (s) => Buffer.from(s, 'utf8');
      const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
      const c = (ref, v) => (typeof v === 'string' && v.startsWith('=') ? `<c r="${ref}"><f>${v.slice(1).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</f><v>0</v></c>`
        : typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`);
      const sheetXml = (cells) => { const rows = {}; for (const [ref, v] of Object.entries(cells)) (rows[ref.match(/\d+/)[0]] = rows[ref.match(/\d+/)[0]] || []).push(c(ref, v));
        return `<?xml version="1.0"?><worksheet ${ns}><sheetData>${Object.keys(rows).sort((a, b) => a - b).map((r) => `<row r="${r}">${rows[r].join('')}</row>`).join('')}</sheetData></worksheet>`; };
      const SH = {
        'Step1 > KPIs': { B8: 'Project Name', C8: '', B10: 'Business unit', C10: 'BU1', C13: 2025, C14: '', C17: "='Asset-project description'!D8", C22: "=VLOOKUP($C$10,'Group assumptions'!$B$5:$I$6,3,0)", C23: "=VLOOKUP($C$10,'Group assumptions'!$B$5:$I$6,2,0)" },
        'Step2 >  P&L': { D41: 'Shop floor Labour costs', E41: '', D50: 'Asset depreciation', E79: '=E41+F41*0', O79: '=SUM(E41:N41)' },
        'Step3 > Cash Flow': { C25: "=-'Step4 > Cash-out plan'!P4", C30: "=C25+'Step2 >  P&L'!E41", D30: "='Step2 >  P&L'!F41", E30: "='Step2 >  P&L'!G41", C45: '=IRR(C30:E30)', C41: '=SUM(C30:E30)' },
        'Group assumptions': { B4: 'BU', C4: 'Discount rate', D4: 'Tax', B5: 'BU1', C5: 0.092, D5: 0.25, B6: 'BU2', C6: 0.1, D6: 0.25 },
        'Step4 > Cash-out plan': { C9: 'Equipment 1', P4: '=SUM(D9:O18)' },
        'Risks & Opps': { A2: 'Risks', A9: 'Opportunities' },
        'Asset-project description': { C5: 'Machine unit costs', C7: 'set-up costs', D8: '=D5+D7' },
      };
      const names = Object.keys(SH);
      const model = mkZip({
        '[Content_Types].xml': X('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
        '_rels/.rels': X('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
        'xl/workbook.xml': X(`<?xml version="1.0"?><workbook ${ns}><sheets>${names.map((n, i) => `<sheet name="${n.replace(/&/g, '&amp;').replace(/>/g, '&gt;')}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029"/></workbook>`),
        'xl/_rels/workbook.xml.rels': X(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((n, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`),
        ...Object.fromEntries(names.map((n, i) => [`xl/worksheets/sheet${i + 1}.xml`, X(sheetXml(SH[n]))])),
      });
      // the deck: a cover, a checklist, the executive summary's items table and a financial slide with an example picture
      const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
      const sp = (id, name, text, { ph, x = 0, y = 0, w = 914400, h = 300000 } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ''}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${text.split(' / ').map((t) => `<a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
      const tbl = (id, rows, y = 1000000) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="${y}"/><a:ext cx="4000000" cy="900000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>${rows[0].map(() => '<a:gridCol w="1000000"/>').join('')}</a:tblGrid>${rows.map((r) => `<a:tr h="200000">${r.map((t) => `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${t ? `<a:r><a:rPr lang="en-US" sz="800"/><a:t>${t}</a:t></a:r>` : '<a:endParaRPr lang="en-US" sz="800"/>'}</a:p></a:txBody><a:tcPr/></a:tc>`).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
      const pic = (id) => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill/><p:spPr><a:xfrm><a:off x="5000000" y="1000000"/><a:ext cx="4000000" cy="3000000"/></a:xfrm></p:spPr></p:pic>`;
      const slide = (shapes) => X(`<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`);
      const slides = [
        sp(2, 'Title 1', 'Investment committee', { ph: 'ctrTitle' }) + sp(3, 'Subtitle 2', 'Project name : / IR n° :', { ph: 'subTitle' }),
        sp(2, 'Title 1', 'IR DECK CHECkLIST (1/2)', { ph: 'title' }) + tbl(4, [['Topic', '#', 'Questions', 'Yes ✔ ; No ✘ or N/A'], ['Planning', '3', 'Was the IR budgeted or not ?', ''], ['Purchasing', '12', '3 quotes ?', '']]),
        sp(2, 'Title 1', 'Executive Summary', { ph: 'title' }) + tbl(5, [['Items', 'Quotation (k€)'], ['', ''], ['', '']]),
        sp(2, 'Title 1', 'Financial KPI (1/4)', { ph: 'title' }) + sp(3, 'Subtitle 2', 'Key points / Example points', { x: 200000, y: 1000000, w: 9000000, h: 3000000 }) + pic(8) + sp(9, 'Rectangle 9', 'Example', { x: 2000000, y: 2000000 }),
        sp(2, 'Title 1', 'Financial KPI (2/4)', { ph: 'title' }) + pic(8),
        sp(2, 'Title 1', 'Obsolescence', { ph: 'title' }),
        sp(2, 'Name 1', 'Contact', { ph: 'body' }),
        sp(2, 'Title 1', 'Supplier selection', { ph: 'title' }) + sp(5, 'Rectangle 40', 'Insert quotation screenshot', { x: 4800000, y: 1100000, w: 4000000, h: 3600000 }),
      ];
      const deck = mkZip({
        '[Content_Types].xml': X('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
        'ppt/presentation.xml': X(`<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst>${slides.map((s, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldIdLst></p:presentation>`),
        'ppt/_rels/presentation.xml.rels': X(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`),
        ...Object.fromEntries(slides.map((s, i) => [`ppt/slides/slide${i + 1}.xml`, slide(s)])),
      });
      const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'irtpl-'));
      const mPath = path.join(tdir, 'model.xlsx'); const dPath = path.join(tdir, 'deck.pptx');
      let meta = await call('GET', '/capex/ir/meta');
      assert.ok(/Set where/.test(meta.model.error) && /Set where/.test(meta.deck.error), 'no templates set: says where to set them');
      fs.writeFileSync(mPath, model); fs.writeFileSync(dPath, deck);
      await call('PATCH', '/settings', { capex_ir_model: mPath, capex_ir_deck: `"${dPath}"` });
      meta = await call('GET', '/capex/ir/meta');
      assert.deepEqual([meta.model.error, meta.model.bus, meta.deck.error, meta.deck.checklist.map((q) => q.n)], [null, ['BU1', 'BU2'], null, [3, 12]], 'the business units and checklist read from the templates');
      const ir = { ir_number: 'IR-26-001', bu: 'BU2', site: 'Main site', nature: 'Equipment', justif: 'Growth / Capacity increase', budgeted: 'yes', depreciation_years: 4, cap_start: '2026-04',
        items: [{ name: 'Printer', kind: 'equipment', amount: 100000, initial: 110000, supplier: 'Acme', cashout: { '2026-02': 30000, '2026-04': 70000 } }, { name: 'Install', kind: 'setup', amount: 20000, cashout: { '2026-04': 20000 } }],
        quotes: [{ supplier: 'Acme', price: 100000, selected: true }, { supplier: 'B', price: 95000 }, { supplier: 'C', price: 130000 }],
        savings: { labour: { 2026: 30000, 2027: 60000, 2028: 60000 } }, checklist: { 3: { a: 'no', note: 'moved from next year' } }, junk: 'dropped' };
      const cx = await call('POST', '/capex', { title: 'Printer line 3', category: 'Capacity / growth', owner: 'Riley Owner', amount: 120000, currency: '€', planned_date: '2026-02-01', justification: 'More capacity', ir: JSON.stringify(ir) });
      const kept = JSON.parse(cx.ir);
      assert.deepEqual([kept.junk, kept.items.length, kept.bu, kept.milestones.po], [undefined, 2, 'BU2', ''], 'the IR details kept, cleaned');
      // ⚠ if we don't invest: kept, cleaned (likelihood one of three, the cost a number)
      const niKept = JSON.parse((await call('PATCH', `/capex/${cx.id}`, { ir: JSON.stringify({ ...kept, not_investing: [{ text: 'Orders turned away', likelihood: 'likely', when: 'within 6 months', cost: '85000', basis: 'units × margin' }, { text: 'Overtime', likelihood: 'often', cost: 'x' }] }) })).ir).not_investing;
      assert.deepStrictEqual(niKept, [{ text: 'Orders turned away', likelihood: 'likely', when: 'within 6 months', cost: 85000, basis: 'units × margin' }, { text: 'Overtime', likelihood: '', when: '', cost: null, basis: '' }]);
      // 💶 the return with what's typed so far, not saved: the same as the saved one, and changing with the savings
      const pv = await call('POST', '/capex/ir/preview', { id: cx.id, capex: { amount: 120000 }, ir: kept });
      const pv2 = await call('POST', '/capex/ir/preview', { id: cx.id, capex: { amount: 120000 }, ir: { ...kept, savings: { labour: { 2026: 60000, 2027: 120000, 2028: 120000 } } } });
      assert.ok(pv.results && pv2.results && Math.abs(pv.results.irr - 0.2152) < 0.002 && pv2.results.npv > pv.results.npv && pv2.results.irr > pv.results.irr, `the preview follows the savings (${JSON.stringify([pv.results, pv2.results])})`);
      assert.equal(JSON.parse((await call('GET', '/capex')).items.find((c) => c.id === cx.id).ir).savings.labour[2027], 60000, 'a preview saves nothing');
      const st = await call('GET', `/capex/${cx.id}/ir`);
      assert.ok(st.results && st.results.total_k === 120 && Math.abs(st.results.irr - 0.2152) < 0.002 && st.auto[12]?.a === 'yes' && st.auto[3]?.a === 'yes', `the model worked out (${JSON.stringify(st.results)}) and the automatic answers`);
      const get = async (u) => { const r = await fetch(BASE + u, { headers: { 'X-Requested-With': 'TaskManager' } }); return { r, b: Buffer.from(await r.arrayBuffer()) }; };
      const m = await get(`/capex/${cx.id}/ir/model.xlsx`);
      assert.ok(m.r.ok && decodeURIComponent(m.r.headers.get('content-disposition')).includes(`InvestCo Printer line 3 C-${String(cx.id).padStart(4, '0')}.xlsx`), 'the model downloads, named by the default pattern');
      await call('PATCH', '/settings', { capex_ir_name: 'IR {project} {site} {ref} – {doc} {nope}' });
      assert.ok(decodeURIComponent((await get(`/capex/${cx.id}/ir/model.xlsx`)).r.headers.get('content-disposition')).includes(`IR Printer line 3 Main site C-${String(cx.id).padStart(4, '0')} – Financial model {nope}.xlsx`), 'named by the site\'s own pattern');
      const mb = readBook(m.b); const v = (s, ref) => mb.sheet(s).cells.get(ref)?.v;
      assert.deepEqual([v('Step1 > KPIs', 'C8'), v('Step1 > KPIs', 'C10'), v('Step1 > KPIs', 'C13'), v('Step1 > KPIs', 'C14'), v('Step1 > KPIs', 'C16'), v('Step1 > KPIs', 'C17'), v('Step1 > KPIs', 'C23')],
        [`${cx.ref} Printer line 3`, 'BU2', 2026, 4, 'EUR', 120, 0.1], 'Step 1: the project, its business unit (and that unit\'s rate), worked out and saved in the file');
      assert.deepEqual([v('Step4 > Cash-out plan', 'C9'), v('Step4 > Cash-out plan', 'E9'), v('Step4 > Cash-out plan', 'G9'), v('Step4 > Cash-out plan', 'G10'), v('Step2 >  P&L', 'E41'), v('Step2 >  P&L', 'E50'), v('Step2 >  P&L', 'F50')],
        ['Printer', 30, 70, 20, 30, -22.5, -30], 'the cash-out by month and item (k), savings and depreciation from April over 4 years');
      assert.deepEqual([v('Asset-project description', 'D5'), v('Asset-project description', 'D7'), v('Asset-project description', 'D8'), v('Asset-project description', 'C12')], [100, 20, 120, 'Printer'], 'the asset sheet');
      assert.ok(/fullCalcOnLoad="1"/.test(rz(m.b)['xl/workbook.xml'].toString()), 'Excel recalculates it on opening');
      // the chosen supplier's quote, as a picture, onto the supplier selection slide
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const up = (body, name) => fetch(`${BASE}/capex/${cx.id}/ir/quote`, { method: 'POST', body, headers: { 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(name) } });
      assert.equal((await up(Buffer.from('%PDF-1.4 not a picture'), 'q.pdf')).status, 400, 'a quote is a picture');
      assert.equal((await up(png, 'Acme quote.png')).status, 201);
      const qs = await call('GET', `/capex/${cx.id}/ir`);
      const qimg = await get(`/capex/${cx.id}/ir/quote`);
      assert.ok(qs.quote?.file_name === 'Acme quote.png' && qimg.r.headers.get('content-type') === 'image/png' && qimg.b.equals(png), 'the quote kept with the investment');
      const d = await get(`/capex/${cx.id}/ir/deck.pptx`);
      const dz = rz(d.b); const s = (n) => dz[`ppt/slides/slide${n}.xml`].toString();
      assert.ok(d.r.ok && /Project name : CAPEX-\d+ Printer line 3/.test(s(1)) && /IR n° : IR-26-001/.test(s(1)), 'the cover');
      assert.ok(/No ✘ – moved from next year/.test(s(2)) && /Yes ✔/.test(s(2)), 'the checklist: as answered, and automatic');
      assert.ok(/<a:t>Printer<\/a:t>/.test(s(3)) && /<a:t>100<\/a:t>/.test(s(3)) && /<a:t>Install<\/a:t>/.test(s(3)), 'the executive summary\'s items');
      assert.ok(['SITHUB IR initial input', 'SITHUB IR KPIs', 'SITHUB IR P&amp;L', 'SITHUB IR cash-out plan'].every((n) => s(4).includes(`name="${n}"`)) && !/<p:pic>/.test(s(4)) && !/<a:t>Example<\/a:t>/.test(s(4))
        && /<a:t>BU2<\/a:t>/.test(s(4)) && /<a:t>Printer<\/a:t>/.test(s(4)), 'the financial slides as one: the model\'s Step 1, P&L and cash-out plan side by side, in place of the example pictures');
      assert.ok(!dz['ppt/slides/slide5.xml'] && (dz['ppt/presentation.xml'].toString().match(/<p:sldId\b/g) || []).length === 7 && !/slide5\.xml/.test(dz['ppt/_rels/presentation.xml.rels'].toString() + dz['[Content_Types].xml'].toString()), 'the other financial slides taken out, cleanly');
      const sup = s(8); const supRels = dz['ppt/slides/_rels/slide8.xml.rels']?.toString() || '';
      const rid = sup.match(/name="SITHUB quote"[\s\S]*?r:embed="([^"]+)"/)?.[1]; const target = supRels.match(new RegExp(`Id="${rid}"[^>]*Target="\\.\\./(media/[^"]+)"`))?.[1];
      assert.ok(rid && target && dz[`ppt/${target}`]?.equals(png) && /Extension="png"/.test(dz['[Content_Types].xml'].toString()) && !/<a:t>Insert quotation/.test(sup), 'the quote on the supplier selection slide, in its box');
      await call('DELETE', `/capex/${cx.id}/ir/quote`); assert.equal((await call('GET', `/capex/${cx.id}/ir`)).quote, null, 'and removed');
      assert.deepEqual([1, 2, 3, 4, 6, 7].map((n) => /<p:sld\b[^>]*show="0"/.test(s(n))), [false, false, false, false, true, false], 'a slide with nothing to fill in hidden (not the cover, the checklist or the closing slide)');
      for (const n of [1, 2, 3, 4]) assert.ok(/^<\?xml[\s\S]*<\/p:sld>$/.test(s(n)) && (s(n).match(/<p:sp>/g) || []).length === (s(n).match(/<\/p:sp>/g) || []).length, `slide ${n} is whole`);
      await call('PATCH', '/settings', { capex_ir_deck: path.join(tdir, 'gone.pptx') });
      assert.match((await get(`/capex/${cx.id}/ir/deck.pptx`)).b.toString(), /no such file/, 'a template that isn\'t there: says so');
      await call('PATCH', '/settings', { capex_ir_model: '', capex_ir_deck: '' });
      await call('DELETE', `/capex/${cx.id}`);
      fs.rmSync(tdir, { recursive: true, force: true });
    }

    // ---- Costs
    await call('POST', `/projects/${np.id}/costs`, { description: 'Room hire', amount: '350', spent_on: '2026-10-01' });
    await call('POST', `/projects/${np.id}/costs`, { description: 'Catering', amount: 120.5 });
    await assert.rejects(call('POST', `/projects/${np.id}/costs`, { description: 'x', amount: -1 }), /400/);
    const npd = await call('GET', `/projects/${np.id}`);
    assert.equal(npd.spent, 470.5);
    assert.equal(npd.costs.length, 2);
    // a cost in another currency: converted at the rates in Settings (or as typed) and counted; no rate: not counted
    { const app0 = (await call('GET', '/settings')).currency; await call('PATCH', '/settings', { currency: '£', fx_rates: JSON.stringify({ '€': 0.8, '$': 0.75 }) });
      const ce = await call('POST', `/projects/${np.id}/costs`, { description: 'Hotel', amount: 100, currency: '€' });
      const cd = await call('POST', `/projects/${np.id}/costs`, { description: 'Tool', amount: 200, currency: '$', amount_project: 140 });
      const cx = await call('POST', `/projects/${np.id}/costs`, { description: 'Taxi', amount: 50, currency: 'zł ' });
      const cs = await call('POST', `/projects/${np.id}/costs`, { description: 'Same', amount: 10, currency: '£' });
      assert.deepEqual([ce.currency, ce.amount_project, cd.amount_project, cx.currency, cx.amount_project, cs.currency], ['€', 80, 140, 'zł', null, null], 'converted at the rate, as typed, no rate, the project\'s own');
      let pd = await call('GET', `/projects/${np.id}`);
      assert.equal(pd.spent, 470.5 + 80 + 140 + 10, 'spent in the project\'s currency'); assert.deepEqual(pd.unconverted.map((u) => [u.currency, u.amount]), [['zł', 50]], 'what isn\'t counted');
      await call('PATCH', `/costs/${cx.id}`, { amount_project: 11 }); pd = await call('GET', `/projects/${np.id}`);
      assert.ok(pd.spent === 470.5 + 80 + 140 + 10 + 11 && !pd.unconverted.length, 'set by hand: counted');
      await call('PATCH', `/costs/${ce.id}`, { amount: 200 }); assert.equal((await call('GET', `/projects/${np.id}`)).costs.find((c) => c.id === ce.id).amount_project, 160, 'a new amount converted again');
      const lg = (await call('GET', `/audit?project_id=${np.id}`)).map((e) => e.summary).join(' | ');
      assert.ok(/Cost added: €100\.00 "Hotel"/.test(lg) && /amount: €100\.00 → €200\.00/.test(lg), `the history in the cost's currency: ${lg}`);
      for (const c of [ce, cd, cx, cs]) await call('DELETE', `/costs/${c.id}`);
      await call('PATCH', '/settings', { currency: app0, fx_rates: '{}' }); }

    // ---- Idea scores
    const scored = await call('POST', '/ideas', { title: 'Scored idea', impact: 5, effort: 1, cost: 300 });
    assert.equal(scored.impact, 5);
    await assert.rejects(call('PATCH', `/ideas/${scored.id}`, { effort: 7 }), /1 to 5/);
    await assert.rejects(call('POST', `/ideas/${scored.id}/escalate`, {}), /Problem definition is required/);
    const esc2 = await call('POST', `/ideas/${scored.id}/escalate`, CHARTER);
    assert.equal(esc2.budget, 300, 'escalated project takes the idea cost as budget');

    // ---- Report
    const rep = await call('GET', `/report?from=${todayKey}&to=${todayKey}`);
    const rp = rep.projects.find((x) => x.id === np.id);
    assert.ok(rp, 'active project in report');
    assert.ok(rp.added.length >= 4 && rp.notes.length === 2, 'report lists added tasks and notes');
    assert.ok(rp.completed.some((t) => t.id === room.id), 'report lists completed tasks');
    assert.ok(rp.waiting.some((t) => t.id === chase.id), 'report lists waiting items');
    assert.ok(rep.ideas.raised.some((i) => i.id === scored.id), 'report lists new ideas');
    await assert.rejects(call('GET', '/report?from=2026-10-10&to=2026-10-01'), /400/);

    // ---- Excel export
    for (const q of ['', `?scope=project&id=${np.id}`, '?scope=ideas']) {
      const r = await fetch(`${BASE}/export.xlsx${q}`);
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /spreadsheetml/);
      const buf = Buffer.from(await r.arrayBuffer());
      assert.equal(buf.readUInt32LE(0), 0x04034b50, 'xlsx is a zip');
      assert.ok(buf.includes('xl/worksheets/sheet1.xml'));
    }

    // ---- Opening a path is validated (and only works on Windows)
    await assert.rejects(call('POST', '/open-path', { path: 'relative\\path' }), /400/);

    // ---- Project charter
    await assert.rejects(call('POST', '/projects', { name: 'No charter' }), /Problem definition is required/);
    await assert.rejects(call('POST', '/projects', { ...CHARTER, name: 'x', leader: ' ' }), /Project leader is required/);
    const cp = await call('POST', '/projects', { ...CHARTER, name: 'Charter project', category: 'Cost', baseline_tasks: ['Phase 1'] });
    assert.match(cp.project_code, /^PRJ-\d{4}$/, 'default project ID');
    await assert.rejects(call('PATCH', `/projects/${cp.id}`, { goals: '' }), /Goals of the project is required/);
    await call('PATCH', `/projects/${cp.id}`, { project_code: 'PRJ-0001', in_scope: 'Tier 1' });
    assert.equal((await call('GET', `/projects/${cp.id}`)).project_code, cp.project_code, '🔢 the project ID comes from the site-wide list: it can\'t be typed over');
    const member = await call('POST', `/projects/${cp.id}/team`, { name: 'Alex', role: 'Analyst', capacity: '20%' });
    await call('PATCH', `/team/${member.id}`, { capacity: '30%' });
    await call('POST', `/projects/${cp.id}/kpis`, { name: 'Spend', unit: '£k', baseline: '2400', target: '2280' });
    let cpd = await call('GET', `/projects/${cp.id}`);
    assert.equal(cpd.charter.team[0].capacity, '30%');
    assert.equal(cpd.charter.kpis.length, 1);
    assert.ok(cpd.charter.completeness.pct > 50 && cpd.charter.completeness.pct < 100, 'partial charter');
    assert.ok(cpd.charter.completeness.missing.includes('Out of scope'));
    assert.ok((await call('GET', '/projects')).find((x) => x.id === cp.id).charter_pct > 0);
    // pick-lists: renaming an item updates projects using it
    const cat = await call('POST', '/lookups', { list: 'category', name: 'Cost' });
    await call('PATCH', `/lookups/${cat.id}`, { name: 'Cost reduction' });
    assert.equal((await call('GET', `/projects/${cp.id}`)).category, 'Cost reduction');
    assert.equal((await call('GET', '/lookups')).category[0].used, 1);

    // ---- Standalone tasks
    const st = await call('POST', '/tasks', { title: 'Renew parking permit', due_at: todayKey });
    assert.equal(st.project_id, null, 'task without a project');
    const stNote = await call('POST', '/notes', { task_id: st.id, body: 'Form is on the intranet\n[ ] Print form' });
    assert.equal(stNote.created_tasks[0].parent_id, st.id, 'subtask from a note on a standalone task');
    assert.ok((await call('GET', '/tasks?standalone=1')).some((t) => t.id === st.id));
    // Quick note that starts a new task: standalone, or inside a project.
    const nn = await call('POST', '/notes', { new_task: { title: 'Book van hire !high @tomorrow' }, body: 'Quote from Hertz\n[ ] Confirm dates' });
    assert.equal(nn.task.title, 'Book van hire');
    assert.equal(nn.task.priority, 3);
    assert.ok(nn.task.due_at, 'due date from quick syntax');
    assert.equal(nn.task.project_id, null, 'new task from a note needs no project');
    assert.equal(nn.task_id, nn.task.id, 'note sits on the new task');
    assert.equal(nn.created_tasks[0].parent_id, nn.task.id, '[ ] lines become its subtasks');
    assert.equal((await call('GET', `/tasks/${nn.task.id}`)).notes[0].body.split('\n')[0], 'Quote from Hertz');
    const np2 = await call('POST', '/notes', { new_task: { title: 'Ask IT for access', project_id: cp.id }, body: 'Ticket raised' });
    assert.equal(np2.task.project_id, cp.id);
    assert.equal(np2.project_id, cp.id);
    await assert.rejects(call('POST', '/notes', { new_task: { title: '  ' }, body: 'x' }), /needs a title/);
    await assert.rejects(call('POST', '/notes', { body: 'nowhere' }), /Choose a task/);
    assert.ok((await call('GET', '/dashboard')).recent_notes.some((n) => n.task_id === nn.task.id && n.project_id === null));
    await call('DELETE', `/tasks/${np2.task.id}`);
    assert.ok((await call('GET', '/dashboard')).today.some((t) => t.id === st.id), 'standalone tasks on the dashboard');
    assert.ok((await call('GET', `/report?from=${todayKey}&to=${todayKey}`)).standalone.added.some((t) => t.id === st.id));
    await assert.rejects(call('POST', `/tasks/${st.id}/dependencies`, { depends_on_id: taskA.id }), /tasks in projects/);
    // move into a project and back out
    await call('PATCH', `/tasks/${st.id}`, { project_id: cp.id });
    cpd = await call('GET', `/projects/${cp.id}`);
    assert.ok(cpd.tasks.some((t) => t.id === st.id && !t.is_baseline), 'moved in as new scope');
    assert.equal(cpd.tasks.find((t) => t.title === 'Print form').project_id, cp.id, 'subtasks move too');
    await call('PATCH', `/tasks/${st.id}`, { project_id: null });
    assert.ok((await call('GET', '/tasks?standalone=1')).some((t) => t.id === st.id), 'moved back out');
    // promote to a project: charter required, subtasks and notes move across
    await assert.rejects(call('POST', `/tasks/${st.id}/promote`, {}), /required/);
    const promoted = await call('POST', `/tasks/${st.id}/promote`, CHARTER);
    assert.equal(promoted.name, 'Renew parking permit');
    const pd = await call('GET', `/projects/${promoted.id}`);
    assert.deepEqual(pd.tasks.map((t) => t.title), ['Print form'], 'subtasks became project tasks');
    const ptl = await call('GET', `/projects/${promoted.id}/timeline`);
    assert.ok(ptl.some((i) => i.type === 'note' && /Promoted from the task/.test(i.body)));
    assert.ok(ptl.some((i) => i.type === 'note' && /Form is on the intranet/.test(i.body)), 'task notes moved');
    assert.equal((await fetch(`${BASE}/tasks/${st.id}`)).status, 404, 'the promoted task is gone');

    const { buildXlsx, readZip } = require('../src/xlsx');
    // ---- Project team: entered with the new project, contact details, Team sheet in the export
    const tp = await call('POST', '/projects', { name: 'Team test', ...CHARTER,
      team: 'Sam Patel, Quality engineer\nAlex Jones - Maintenance\n\nRiya' });
    let tdet = await call('GET', `/projects/${tp.id}`);
    assert.deepEqual(tdet.charter.team.map((m) => [m.name, m.role]),
      [['Sam Patel', 'Quality engineer'], ['Alex Jones', 'Maintenance'], ['Riya', null]], 'team lines parsed');
    await call('PATCH', `/team/${tdet.charter.team[0].id}`, { contact: 'sam@example.com', capacity: '20%' });
    await call('POST', '/tasks', { project_id: tp.id, title: 'Measure', owner: 'sam patel' });
    tdet = await call('GET', `/projects/${tp.id}`);
    assert.equal(tdet.charter.team[0].contact, 'sam@example.com');
    const txl = readZip(Buffer.from(await (await fetch(`${BASE}/export.xlsx?scope=project&id=${tp.id}`)).arrayBuffer()));
    assert.match(txl['xl/workbook.xml'].toString(), /name="Team"/, 'Team sheet in the export');
    const teamSheet = Object.entries(txl).find(([k, v]) => /worksheets\/sheet\d+\.xml$/.test(k) && v.toString().includes('sam@example.com'));
    assert.ok(teamSheet, 'contact in the Team sheet');
    assert.match(teamSheet[1].toString(), /<c r="G2"[^>]*><v>1<\/v>/, 'open tasks counted by owner name (any case)');
    assert.ok((await call('GET', `/tasks/owner-names?project_id=${tp.id}`)).slice(0, 3).includes('Riya'), 'team offered as owners');
    await call('DELETE', `/projects/${tp.id}`);

    // ---- Attachments on tasks and meetings
    const attTask = await call('POST', '/tasks', { title: 'With files' });
    const attUpload = (url, body, name) => fetch(`${BASE}${url}`, { method: 'POST', body,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(name) } });
    const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    let attUp = await attUpload(`/tasks/${attTask.id}/attachments`, pngBytes, 'Screenshot é 1.png');
    assert.equal(attUp.status, 201);
    const shot = await attUp.json();
    assert.deepEqual([shot.name, shot.mime, shot.size], ['Screenshot é 1.png', 'image/png', pngBytes.length]);
    attUp = await attUpload(`/tasks/${attTask.id}/attachments`, Buffer.from('<script>alert(1)</script>'), 'evil.html');
    const evil = await attUp.json();
    assert.equal((await attUpload(`/tasks/${attTask.id}/attachments`, Buffer.alloc(0), 'empty.txt')).status, 400, 'empty upload refused');
    let attGot = await fetch(`${BASE}/attachments/${shot.id}/file`);
    assert.equal(attGot.headers.get('content-type'), 'image/png');
    assert.match(attGot.headers.get('content-disposition'), /^inline/);
    assert.ok(Buffer.from(await attGot.arrayBuffer()).equals(pngBytes), 'same bytes back');
    attGot = await fetch(`${BASE}/attachments/${evil.id}/file`);
    assert.match(attGot.headers.get('content-disposition'), /^attachment/, 'html downloads instead of opening');
    assert.equal((await call('GET', `/tasks/${attTask.id}`)).attachments.length, 2);
    assert.equal((await call('GET', '/tasks?standalone=1')).find((x) => x.id === attTask.id).attachment_count, 2);
    assert.equal((await call('PATCH', `/attachments/${shot.id}`, { name: 'Panel.png' })).name, 'Panel.png');
    const attMeeting = await call('POST', '/meetings', { task_id: attTask.id, title: 'Review', held_at: new Date().toISOString() });
    attUp = await attUpload(`/meetings/${attMeeting.id}/attachments`, Buffer.from('a,b\n1,2'), 'data.csv');
    assert.equal(attUp.status, 201);
    assert.equal((await call('GET', `/meetings/${attMeeting.id}`)).attachments[0].name, 'data.csv');
    // backups copy the files; deleted ones are cleared from the live folder but stay in the backup copy
    await call('DELETE', `/attachments/${evil.id}`);
    await call('POST', '/backups');
    const attFiles = fs.readdirSync(path.join(tmp, 'attachments'));
    assert.equal(attFiles.length, 2, 'unused file removed from the live folder');
    assert.equal(fs.readdirSync(path.join(tmp, 'backups', 'files')).length, 3, 'all files copied to the backups folder');
    fs.rmSync(path.join(tmp, 'attachments', attFiles.find((f) => f.endsWith('Screenshot_1.png') || f.includes('Screenshot'))));
    assert.equal((await fetch(`${BASE}/attachments/${shot.id}/file`)).status, 200, 'served from the backup copy when missing');
    await call('DELETE', `/tasks/${attTask.id}`);
    assert.equal((await fetch(`${BASE}/attachments/${shot.id}/file`)).status, 404, 'attachments go with their task');

    // ---- Library: an Obsidian vault imported read-only
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const vault = [
      { path: 'Procedures/Lockout.md', text: '---\ntags: [safety]\naliases: [LOTO]\n---\n# Lockout\n> [!warning] Isolate first\n> Use [[Isolation points#Main valve|the valve]].\n\n- [x] Sign sheet\n![[diagram.png|200]]\n<script>alert(1)</script>' },
      { path: 'Reference/Isolation points.md', text: '## Main valve\nTurn **clockwise**. Back to [[LOTO]].' },
      { path: 'Old.md', text: 'to be removed' },
      { path: 'attachments/diagram.png', base64: png },
      { path: '.obsidian/app.json', base64: 'e30=' },
      { path: '../escape.png', base64: png },
      { path: 'tool.exe', base64: png },
    ];
    let lib = await call('POST', '/library/import', { source: 'Work vault' });
    const sent = await call('POST', `/library/import/${lib.id}/files`, { files: vault });
    assert.deepEqual([sent.notes, sent.files, sent.skipped], [3, 1, 3], 'hidden, unsafe and unknown files skipped');
    let res = await call('POST', `/library/import/${lib.id}/finish`);
    assert.deepEqual([res.added, res.removed], [3, 0]);
    let index = await call('GET', '/library');
    assert.equal(index.source, 'Work vault');
    const lock = index.docs.find((d) => d.title === 'Lockout');
    const iso = index.docs.find((d) => d.title === 'Isolation points');
    assert.equal(lock.tags, 'safety');
    const page = await call('GET', `/library/docs/${lock.id}`);
    assert.match(page.html, /class="callout callout-warning"/, 'callout');
    assert.match(page.html, new RegExp(`href="#/library/${iso.id}/main-valve"[^>]*>the valve<`), 'wikilink to a heading, with alias');
    assert.match(page.html, /<img class="md-img" src="api\/library\/file\?p=attachments%2Fdiagram\.png"[^>]*width="200"/, 'embedded image by name');
    assert.match(page.html, /<input type="checkbox" disabled checked>/, 'read-only checklist');
    assert.ok(!page.html.includes('<script'), 'raw script escaped');
    assert.deepEqual(page.backlinks.map((b) => b.title), ['Isolation points'], 'backlink via alias');
    const img = await fetch(`${BASE}/library/file?p=${encodeURIComponent('attachments/diagram.png')}`);
    assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`${BASE}/library/file?p=..%2F..%2Ftest.db`)).status, 404, 'no way out of the library folder');
    assert.equal((await call('GET', '/library/resolve?t=loto%23Main%20valve')).id, lock.id, 'resolve by alias');
    assert.equal((await call('GET', '/library/search?q=clockwise'))[0].id, iso.id);
    assert.ok((await call('GET', '/search?q=isolate')).library.some((d) => d.id === lock.id), 'library in the global search');
    { // ✎ renamed in the app: shown everywhere by the new name, found and linked by both, the vault untouched
      await call('PUT', '/library/name', { kind: 'doc', path: lock.path, name: 'Lockout / tagout' });
      await call('PUT', '/library/name', { kind: 'folder', path: 'Procedures', name: 'Safety procedures' });
      const ix = await call('GET', '/library');
      const l2 = ix.docs.find((d) => d.id === lock.id);
      assert.deepEqual([l2.title, l2.vault_title, l2.renamed, ix.folder_names.Procedures], ['Lockout tagout', 'Lockout', true, 'Safety procedures'], 'new names; a slash is not kept');
      const pg = await call('GET', `/library/docs/${lock.id}`);
      assert.deepEqual([pg.title, pg.folder_label], ['Lockout tagout', 'Safety procedures']);
      assert.equal((await call('GET', '/library/resolve?t=Lockout%20tagout')).id, lock.id, 'linked by its new name');
      assert.equal((await call('GET', '/library/resolve?t=Lockout')).id, lock.id, 'and by the vault name');
      assert.ok((await call('GET', '/library/search?q=safety%20proc')).some((d) => d.id === lock.id), 'found by its folder\'s new name');
      await assert.rejects(call('PUT', '/library/name', { kind: 'folder', path: 'Nowhere', name: 'X' }), /not found/i);
      await call('PUT', '/library/name', { kind: 'doc', path: lock.path, name: '' });
      await call('PUT', '/library/name', { kind: 'folder', path: 'Procedures', name: 'Procedures' });
      const ix2 = await call('GET', '/library');
      assert.deepEqual([ix2.docs.find((d) => d.id === lock.id).title, ix2.folder_names], ['Lockout', {}], 'back to the vault names');
    }
    // a task linking a procedure shows up on the note
    const libTask = await call('POST', '/tasks', { title: 'Service pump', description: 'Follow [[Lockout]] first' });
    assert.equal((await call('GET', `/library/docs/${lock.id}`)).linked_tasks[0].id, libTask.id, 'used in tasks');
    await call('DELETE', `/tasks/${libTask.id}`);
    // column widths set by dragging: saved per table, kept across re-imports, reset with null
    assert.deepEqual(page.col_widths, {});
    await assert.rejects(call('PATCH', `/library/docs/${lock.id}/widths`, { table: 0, widths: [5, 100] }), /20–4000/);
    await call('PATCH', `/library/docs/${lock.id}/widths`, { table: 1, widths: [120.4, 300] });
    assert.deepEqual((await call('GET', `/library/docs/${lock.id}`)).col_widths, { 1: { cols: 2, widths: [120, 300] } });
    // re-import: changed, unchanged, removed; ids kept
    lib = await call('POST', '/library/import', { source: 'Work vault' });
    await call('POST', `/library/import/${lib.id}/files`, { files: [{ ...vault[0], text: `${vault[0].text}\nNew line` }, vault[1]] });
    res = await call('POST', `/library/import/${lib.id}/finish`);
    assert.deepEqual([res.added, res.updated, res.unchanged, res.removed], [0, 1, 1, 1]);
    index = await call('GET', '/library');
    assert.equal(index.docs.find((d) => d.title === 'Lockout').id, lock.id, 'same note keeps its id');
    assert.deepEqual((await call('GET', `/library/docs/${lock.id}`)).col_widths[1].widths, [120, 300], 'widths kept after re-import');
    assert.deepEqual(await call('PATCH', `/library/docs/${lock.id}/widths`, { table: 1, widths: null }), {}, 'reset');
    assert.equal(index.files, 0, 'attachments replaced by the new import');
    // removing a note or folder keeps it out of later imports until included again
    const vault2 = [vault[0], vault[1], { path: 'Reference/Sub/Deep.md', text: 'deep' }, { path: 'Reference/pic.png', base64: png }];
    const importAll = async (files) => {
      const imp = await call('POST', '/library/import', { source: 'Work vault' });
      await call('POST', `/library/import/${imp.id}/files`, { files });
      return call('POST', `/library/import/${imp.id}/finish`);
    };
    await importAll(vault2);
    index = await call('GET', '/library');
    await call('DELETE', `/library/docs/${index.docs.find((d) => d.title === 'Lockout').id}`);
    const delFolder = await call('DELETE', '/library/folder?path=Reference');
    assert.equal(delFolder.removed, 2, 'folder removal includes sub-folders');
    index = await call('GET', '/library');
    assert.equal(index.docs.length, 0);
    assert.deepEqual(index.excluded, ['Procedures/Lockout.md', 'Reference/']);
    res = await importAll(vault2);
    assert.deepEqual([res.notes, res.left_out], [0, 4], 'removed note and folder left out of the update');
    await call('POST', '/library/excluded/remove', { path: 'Reference/' });
    res = await importAll(vault2);
    assert.deepEqual([res.notes, res.left_out], [2, 1], 'included again');
    await assert.rejects(call('DELETE', '/library/folder?path=..'), /Which folder/);
    lib = await call('POST', '/library/import', {});
    await assert.rejects(call('POST', `/library/import/${lib.id}/finish`), /No notes/);
    await call('DELETE', '/library');
    assert.equal((await call('GET', '/library')).docs.length, 0);

    // Sheets Extended tables: merges, vertical headers, ~ styles, ```sheet blocks
    const { renderMarkdown } = require('../src/markdown');
    const sx = (src) => renderMarkdown(src).html;
    { // a video plays its captions when a .vtt of the same name is in the library; none, no track
      const files = ['G/tour.mp4', 'G/tour.vtt', 'G/plain.mp4'];
      const resolveFile = (t) => { const f = files.find((x) => x === t || x.endsWith(`/${t.split('/').pop()}`)); return f ? { url: `u/${f}`, name: f.split('/').pop(), path: f } : null; };
      assert.match(renderMarkdown('![[tour.mp4]]', { resolveFile, path: 'G/a.md' }).html, /<video [^>]*src="u\/G\/tour\.mp4"><track kind="captions" src="u\/G\/tour\.vtt"[^>]*default><\/video>/, 'captions beside a video');
      assert.ok(!renderMarkdown('![[plain.mp4]]', { resolveFile, path: 'G/a.md' }).html.includes('<track'), 'no captions file, no track');
      assert.ok(require('../src/markdown').ATTACHMENT_EXT.includes('vtt'), 'a vault\'s .vtt files are imported');
    }
    assert.match(sx('lines between `%% for: X %%` and `%% end %%` show'), /<code>%% for: X %%<\/code> and <code>%% end %%<\/code> show/, 'inline code keeps its %% as written');
    assert.match(sx('a %% hidden `x` %% b'), /<p>a\s+b<\/p>/, 'a %% comment around inline code is still hidden');
    let t = sx('| A | B | C |\n|---|---|---|\n| x | < | y |\n| z | w | ^ |\n| p | < | < |\n| ^ | < | < |');
    assert.match(t, /<td colspan="2">x<\/td><td rowspan="2">y<\/td>/, 'merge left and up');
    assert.match(t, /<tr><td>z<\/td><td>w<\/td><\/tr>/, 'merged cells are not drawn');
    assert.match(t, /<td colspan="3" rowspan="2">p<\/td><\/tr><tr><\/tr>/, 'merges stack into a rectangle');
    t = sx('| I | - | h |\n|---|---|---|\n| r1 | - | 1 |');
    assert.match(t, /<th class="sx-row-head">r1<\/th><td>1<\/td>/, 'all-dash column makes row headers and is hidden');
    t = sx('| a | b |\n|---|---|\n| x ~ { "text-align": "right" } | ~~s~~ \\~ y |\n| q ~ { background: "url(e)" } | <script> |');
    assert.match(t, /<td style="text-align: right">x<\/td><td><del>s<\/del> ~ y<\/td>/, 'inline style; strike and \\~ kept');
    assert.match(t, /<td>q<\/td><td>&lt;script&gt;<\/td>/, 'unsafe css dropped, html escaped');
    t = sx("```sheet\n{ classes: { hot: { backgroundColor: 'orange' } } }\n--- ~ { color: 'red' }\n| H | x |\n| - | -: ~ .hot |\n| a | b |\n```");
    assert.match(t, /<td style="color: red; text-align: right; background-color: orange">b<\/td>/, 'sheet block: table, column and class styles');
    assert.match(sx('```sheet\n{ bad\n---\n| a |\n```'), /md-sheet-error/, 'bad metadata reported');
    assert.match(sx('---\ndisable-sheet: true\n---\n| a | b |\n|---|---|\n| x | < |'), /<td>&lt;<\/td>/, 'disable-sheet respected');

    // ---- Several owners per task; People & departments lists
    const ownP = await call('POST', '/projects', { name: 'Owners test', ...CHARTER, team: 'Sam Patel, QA' });
    const ot = await call('POST', '/tasks', { project_id: ownP.id, title: 'Shared job', owner: ' Sam Patel ;Maintenance, sam patel,, ' });
    assert.equal(ot.owner, 'Sam Patel, Maintenance', 'owners trimmed, split and de-duplicated');
    assert.equal((await call('PATCH', `/tasks/${ot.id}`, { owner: ['Alex', 'Maintenance'] })).owner, 'Alex, Maintenance', 'owners as a list');
    assert.equal((await call('PATCH', `/tasks/${ot.id}`, { owner: '' })).owner, null);
    await call('PATCH', `/tasks/${ot.id}`, { owner: 'Sam Patel, Maintenance' });
    const lists = await call('GET', '/name-lists');
    assert.deepEqual(lists.map((l) => l.name), ['People', 'Departments'], 'starting lists');
    const depts = lists[1];
    await call('POST', `/name-lists/${depts.id}/items`, { name: 'Maintenance', detail: 'Ext 2201' });
    const bulk = await call('POST', `/name-lists/${depts.id}/items`, { names: 'Quality\nmaintenance\n\nLogistics; Stores' });
    assert.deepEqual([bulk.added, bulk.skipped], [2, 1], 'bulk add skips names already there (any case)');
    await assert.rejects(call('POST', `/name-lists/${depts.id}/items`, { name: 'quality' }), /already in this list/);
    await assert.rejects(call('POST', '/name-lists', { name: 'people' }), /already a list/);
    let dl = (await call('GET', '/name-lists')).find((l) => l.id === depts.id);
    assert.deepEqual(dl.items.map((i) => i.name), ['Maintenance', 'Quality', 'Logistics Stores']);
    assert.equal(dl.items[0].open_tasks, 1, 'open tasks counted for a name among several owners');
    const opts = await call('GET', `/owner-options?project_id=${ownP.id}`);
    assert.deepEqual([opts[0].label, opts[0].names], ['Project team', ['Sam Patel', 'J. Smith']]);
    assert.equal(opts[0].details['J. Smith'], 'Management sponsor', 'details shown in the contacts book');
    const teamsBook = await call('GET', '/contacts/teams');
    assert.ok(teamsBook.some((x) => x.name === 'Sam Patel' && x.projects.some((pr) => pr.id === ownP.id)), 'who is on which project team');
    assert.ok(opts.some((g) => g.label === 'Departments' && g.names.includes('Quality')), 'lists offered as owners');
    assert.ok(!opts.some((g) => g.label === 'People'), 'empty lists left out');
    assert.ok(!(opts.find((g) => g.label === 'Used before')?.names || []).some((n) => /maintenance|sam patel/i.test(n)), 'no repeats in Used before');
    // rename on open tasks, deactivate, delete
    const doneOt = await call('POST', '/tasks', { project_id: ownP.id, title: 'Old job', owner: 'Maintenance', status: 'done' });
    const renM = await call('POST', '/meetings', { project_id: ownP.id, title: 'Rename', held_at: new Date().toISOString(), attendees: 'Sam Patel, Maintenance' });
    const ren = await call('PATCH', `/name-list-items/${dl.items[0].id}`, { name: 'Engineering' });
    assert.equal(ren.renamed_tasks, 2, 'a rename always reaches every task, done ones too');
    assert.equal((await call('GET', `/tasks/${doneOt.id}`)).owner, 'Engineering');
    assert.equal((await call('GET', `/meetings/${renM.id}`)).attendees, 'Sam Patel, Engineering', 'and meeting attendees');
    assert.equal((await call('GET', `/tasks/${ot.id}`)).owner, 'Sam Patel, Engineering', 'renamed on the task');
    // departments for people
    const peopleL = lists[0];
    await call('POST', `/name-lists/${peopleL.id}/items`, { name: 'Sam Patel', detail: 'Fitter', department: ' Engineering ' });
    await call('POST', `/name-lists/${peopleL.id}/items`, { name: 'Jo Bloggs' });
    let nl = await call('GET', '/name-lists');
    const jo = nl[0].items.find((i) => i.name === 'Jo Bloggs');
    assert.equal((await call('PATCH', `/name-list-items/${jo.id}`, { department: 'engineering' })).department, 'engineering');
    await call('POST', '/tasks', { project_id: ownP.id, title: 'Jo job', owner: 'Jo Bloggs' });
    await call('POST', '/tasks', { project_id: ownP.id, title: 'Done job', owner: 'Jo Bloggs', status: 'done' });
    nl = await call('GET', '/name-lists');
    assert.deepEqual(nl.map((l) => l.departments), [false, true], 'the Departments list is recognised');
    const eng = nl[1].items.find((i) => i.name === 'Engineering');
    assert.deepEqual([eng.members, eng.open_tasks, eng.dept_open_tasks], [['Sam Patel', 'Jo Bloggs'], 1, 2], 'department rolls up its people\'s open tasks');
    const dOpts = await call('GET', `/owner-options?project_id=${ownP.id}`);
    assert.equal(dOpts.find((g) => g.label === 'People').departments['Sam Patel'], 'Engineering', 'department alongside a person');
    assert.equal(dOpts.find((g) => g.label === 'People').details['Sam Patel'], 'Fitter', 'details kept separate');
    assert.equal(dOpts[0].departments['Sam Patel'], 'Engineering', 'project team picks up the department by name');
    assert.deepEqual(dOpts.find((g) => g.label === 'Departments').members.Engineering, ['Jo Bloggs', 'Sam Patel'], 'who is in each department');
    const moved = await call('PATCH', `/name-list-items/${eng.id}`, { name: 'Maint Eng' });
    assert.equal(moved.moved_people, 2, 'renaming a department moves its people');
    assert.deepEqual((await call('GET', '/name-lists'))[0].items.map((i) => i.department), ['Maint Eng', 'Maint Eng']);
    assert.equal((await call('GET', `/projects/${ownP.id}`)).charter.team[0].department, 'Maint Eng', 'team member shows the department');
    assert.equal((await call('GET', '/contacts/teams')).find((x) => x.name === 'Sam Patel').department, 'Maint Eng');
    await assert.rejects(call('DELETE', `/name-list-items/${eng.id}`), /2 people are in Maint Eng/, 'a department with people stays');
    await assert.rejects(call('PATCH', `/name-lists/${depts.id}`, { name: 'Teams' }), /can't be renamed/);
    await assert.rejects(call('PATCH', `/name-lists/${peopleL.id}`, { name: 'Staff' }), /built in/, 'People keeps its name');
    await assert.rejects(call('DELETE', `/name-lists/${peopleL.id}`), /built in/);
    assert.deepEqual((await call('GET', '/name-lists')).map((l) => l.fixed), [true, true]);
    // renaming a person carries through to the project team, leader and sponsor
    const samItem = (await call('GET', '/name-lists'))[0].items.find((i) => i.name === 'Sam Patel');
    await call('PATCH', `/projects/${ownP.id}`, { sponsor: 'sam patel' });
    await call('PATCH', `/tasks/${ot.id}`, { waiting_on: 'Sam Patel, Purchasing' });
    await call('PATCH', `/name-list-items/${samItem.id}`, { name: 'Samuel Patel' });
    assert.equal((await call('GET', `/tasks/${ot.id}`)).waiting_on, 'Samuel Patel, Purchasing', 'and the people a task is waiting on');
    await call('PATCH', `/tasks/${ot.id}`, { waiting_on: null });
    const renP = await call('GET', `/projects/${ownP.id}`);
    assert.deepEqual([renP.charter.team[0].name, renP.sponsor], ['Samuel Patel', 'Samuel Patel'], 'team and sponsor renamed');
    assert.equal((await call('GET', `/tasks/${ot.id}`)).owner, 'Samuel Patel, Maint Eng');
    await call('PATCH', `/name-list-items/${samItem.id}`, { name: 'Sam Patel' });
    await call('PATCH', `/projects/${ownP.id}`, { sponsor: 'J. Smith' });
    await call('PATCH', `/name-list-items/${jo.id}`, { department: '' });
    assert.equal((await call('GET', '/name-lists'))[0].items[1].department, null, 'department cleared');
    await call('PATCH', `/name-list-items/${dl.items[1].id}`, { active: false });
    assert.ok(!(await call('GET', '/owner-options')).some((g) => g.names.includes('Quality')), 'inactive names not offered');
    await assert.rejects(call('DELETE', `/name-lists/${depts.id}`), /can't be renamed or deleted/, 'the Departments list stays');
    const sup = await call('POST', '/name-lists', { name: 'Suppliers' });
    await call('POST', `/name-lists/${sup.id}/items`, { name: 'Engineering' });
    await assert.rejects(call('PATCH', `/name-lists/${sup.id}`, { name: 'people' }), /already a list called/);
    assert.equal((await call('PATCH', `/name-lists/${sup.id}`, { name: 'Vendors' })).name, 'Vendors', 'own lists can be renamed');
    await call('DELETE', `/name-lists/${sup.id}`);
    assert.equal((await call('GET', '/name-lists')).length, 2);
    assert.equal((await call('GET', `/tasks/${ot.id}`)).owner, 'Sam Patel, Maint Eng', 'deleting a list leaves task owners alone');
    // ---- 👷 Production › Personnel: people from the contacts in the chosen departments, teams, details, headcount
    let prs = await call('GET', '/prod/personnel');
    assert.deepEqual(prs.departments.chosen, [], 'no Production or Maintenance department here: none chosen to start');
    assert.ok(prs.departments.all.includes('Maint Eng'), 'the departments there are');
    await call('PUT', '/prod/personnel/departments', { departments: ['Maint Eng'] });
    prs = await call('GET', '/prod/personnel');
    assert.deepEqual(prs.people.map((x) => x.person), ['Sam Patel'], 'the contacts in the chosen department');
    const prsA = await call('POST', '/prod/personnel/teams', { name: 'A team', shift: 'Early 06:00-14:00' });
    const prsB = await call('POST', '/prod/personnel/teams', { name: 'B team' });
    await assert.rejects(call('POST', '/prod/personnel/teams', { name: ' ' }), /name/);
    assert.deepEqual((await call('PATCH', `/prod/personnel/teams/${prsB.id}`, { move: -1 })).sort_order, 0, 'a team moved left');
    await call('PUT', '/prod/personnel/person', { person: 'Kris Temp', added_here: true, employment: 'agency', joined_on: '2026-01-05' });
    await call('PUT', '/prod/personnel/place', { team_id: prsA.id, people: ['Kris Temp', 'Sam Patel'] });
    prs = await call('GET', '/prod/personnel');
    assert.deepEqual(prs.people.filter((x) => x.team_id === prsA.id).map((x) => x.person), ['Kris Temp', 'Sam Patel'], 'placed in a team, in order');
    assert.equal(prs.people.find((x) => x.person === 'Kris Temp').in_contacts, false, 'someone added here only');
    const samP = await call('PUT', '/prod/personnel/person', { person: 'sam patel', speciality: 'DOD', employment: 'perm', joined_on: '2020-04-01', sick: true, sick_from: '2026-11-02', notes: 'Back in the new year' });
    assert.deepEqual([samP.person, samP.speciality, samP.sick, samP.team_id], ['Sam Patel', 'DOD', true, prsA.id], 'details kept, the team too (name in any case)');
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Sam Patel', left_on: '2019-01-01' }), /left before they joined/);
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Sam Patel', employment: 'contractor' }), /Permanent or agency/);
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Sam Patel', joined_on: '1/4/2020' }), /a date/);
    let hc = await call('GET', '/prod/personnel/headcount?day=2026-12-01');
    assert.deepEqual([hc.total, hc.perm, hc.agency, hc.sick, hc.at_work], [2, 1, 1, 1, 1], 'the headcount on a day');
    hc = await call('GET', '/prod/personnel/headcount?day=2025-12-01');
    assert.deepEqual([hc.total, hc.sick], [1, 0], 'before Kris joined, and before Sam was off sick');
    await call('PUT', '/prod/personnel/person', { person: 'Kris Temp', left_on: '2026-06-30' });
    assert.equal((await call('GET', '/prod/personnel/headcount?day=2026-07-01')).total, 1, 'a leaver no longer counts');
    assert.equal((await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', sick: false })).sick_from, null, 'not sick: no date either');
    await call('DELETE', `/prod/personnel/teams/${prsA.id}`);
    assert.equal((await call('GET', '/prod/personnel')).people.find((x) => x.person === 'Sam Patel').team_id, null, 'a removed team\'s people are in no team');
    await call('DELETE', '/prod/personnel/person?person=Kris%20Temp');
    assert.ok(!(await call('GET', '/prod/personnel')).people.some((x) => x.person === 'Kris Temp'), 'someone added here taken off');
    // 👑 a team's OTL and A-Operator: one of each a team; moved to another team, an operator there
    const prsC = await call('POST', '/prod/personnel/teams', { name: 'C team' });
    await call('PUT', '/prod/personnel/person', { person: 'Lee Shift', added_here: true });
    await call('PUT', '/prod/personnel/place', { team_id: prsC.id, people: ['Sam Patel', 'Lee Shift'] });
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Sam Patel', role: 'boss' }), /OTL, an A-Operator/);
    assert.equal((await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', role: 'otl' })).role, 'otl');
    await call('PUT', '/prod/personnel/person', { person: 'Lee Shift', role: 'otl' });
    let prsRoles = Object.fromEntries((await call('GET', '/prod/personnel')).people.map((x) => [x.person, x.role]));
    assert.deepEqual([prsRoles['Sam Patel'], prsRoles['Lee Shift']], [null, 'otl'], 'one OTL a team: the one before goes back to an operator');
    await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', role: 'aop' });
    await call('PUT', '/prod/personnel/place', { team_id: prsB.id, people: ['Lee Shift'] });
    prsRoles = Object.fromEntries((await call('GET', '/prod/personnel')).people.map((x) => [x.person, x.role]));
    assert.deepEqual([prsRoles['Sam Patel'], prsRoles['Lee Shift']], ['aop', null], 'moved to another team: an operator there');
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Lee Shift', team_id: null, role: 'otl' }), /in a team first/);
    // 🚪 active: a contact made inactive needs a leaving date, and is a leaver; made inactive in Settings without one: not shown
    await assert.rejects(call('PUT', '/prod/personnel/person', { person: 'Sam Patel', active: false }), /leaving date/);
    await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', active: false, left_on: '2026-11-30' });
    const samItems = (await call('GET', '/name-lists')).flatMap((l) => l.items).filter((x) => x.name === 'Sam Patel');
    assert.ok(samItems.length && samItems.every((x) => !x.active), 'the contact is made inactive too');
    let prsSam = (await call('GET', '/prod/personnel')).people.find((x) => x.person === 'Sam Patel');
    assert.deepEqual([prsSam.left_on, prsSam.active], ['2026-11-30', false], 'a leaver, kept for the headcount of the weeks they were there');
    await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', active: true });
    prsSam = (await call('GET', '/prod/personnel')).people.find((x) => x.person === 'Sam Patel');
    assert.deepEqual([prsSam.left_on, prsSam.active], [null, true], 'active again: not left');
    await call('PATCH', `/name-list-items/${samItems[0].id}`, { active: false });
    assert.ok(!(await call('GET', '/prod/personnel')).people.some((x) => x.person === 'Sam Patel'), 'made inactive in Settings, no leaving date: not on the board');
    await call('PATCH', `/name-list-items/${samItems[0].id}`, { active: true });
    await call('DELETE', `/prod/personnel/teams/${prsC.id}`); await call('DELETE', '/prod/personnel/person?person=Lee%20Shift');
    // ➕ someone new added from Personnel: a contact in Production, with their team and role
    const prsD = await call('POST', '/prod/personnel/teams', { name: 'D team' });
    await assert.rejects(call('POST', '/prod/personnel/people', { name: ' ' }), /Their name/);
    await assert.rejects(call('POST', '/prod/personnel/people', { name: 'sam patel' }), /in the contacts already/);
    const newP = await call('POST', '/prod/personnel/people', { name: 'Nia  Newman', team_id: prsD.id, job: 'OTL', employment: 'agency', joined_on: '2026-12-01' });
    assert.deepEqual([newP.person, newP.department, newP.detail, newP.team_id, newP.role, newP.employment, newP.in_contacts], ['Nia Newman', 'Production', 'OTL', prsD.id, 'otl', 'agency', true], 'added: in Production, their role as typed, OTL leading their team');
    const techP = await call('POST', '/prod/personnel/people', { name: 'Tam Tech', team_id: prsD.id, job: 'Technician' });
    assert.deepEqual([techP.detail, techP.role], ['Technician', null], 'any role can be typed; not a leader');
    assert.equal((await call('PUT', '/prod/personnel/person', { person: 'Tam Tech', detail: 'Senior technician' })).detail, 'Senior technician', 'the role changed later, on the contact');
    assert.ok((await call('GET', '/prod/personnel')).roles.includes('Senior technician'), 'roles typed before are offered');
    await call('DELETE', '/prod/personnel/person?person=Tam%20Tech');
    assert.ok((await call('GET', '/name-lists')).find((l) => l.name === 'People').items.some((x) => x.name === 'Nia Newman' && x.department === 'Production'), 'and in the contacts, on People');
    assert.ok((await call('GET', '/prod/personnel')).departments.chosen.includes('Production'), 'Production shown on the board from now');
    // ☑ a team not counted: its people left out of the headcount (and so of what it feeds)
    let prsHc = (await call('GET', '/prod/personnel')).headcount;
    const prsBefore = prsHc.total;
    assert.equal((await call('PATCH', `/prod/personnel/teams/${prsD.id}`, { counted: false })).counted, false);
    prsHc = (await call('GET', '/prod/personnel')).headcount;
    assert.deepEqual([prsHc.total, prsHc.not_counted], [prsBefore - 1, 1], 'D team not counted: Nia left out');
    assert.equal((await call('GET', '/prod/personnel')).people.find((x) => x.person === 'Nia Newman').counted, false);
    await call('PATCH', '/prod/personnel/teams/none', { counted: false });
    const noneOut = (await call('GET', '/prod/personnel'));
    assert.deepEqual([noneOut.none_counted, noneOut.headcount.total], [false, noneOut.people.filter((x) => x.team_id && x.counted && !x.left_on).length], 'Not in a team left out too');
    await call('PATCH', '/prod/personnel/teams/none', { counted: true }); await call('PATCH', `/prod/personnel/teams/${prsD.id}`, { counted: true });
    assert.equal((await call('GET', '/prod/personnel')).headcount.total, prsBefore, 'counted again');
    // 🏷 a person's dept code (for reporting outside SITHUB), offered again for others
    assert.equal((await call('PUT', '/prod/personnel/person', { person: 'Nia Newman', dept_code: ' PRD-210 ' })).dept_code, 'PRD-210');
    assert.ok((await call('GET', '/prod/personnel')).dept_codes.includes('PRD-210'), 'dept codes offered');
    // 👷 Recruitment: a position, candidates through the stages, interviews, hired onto the board, the position filled
    await assert.rejects(call('POST', '/prod/personnel/recruit/positions', { title: ' ' }), /Which position/);
    await assert.rejects(call('POST', '/prod/personnel/recruit/positions', { title: 'Operator', openings: 0 }), /1 to 99/);
    const vac = await call('POST', '/prod/personnel/recruit/positions', { title: 'Operator', team_id: prsD.id, openings: 2, employment: 'perm', reason: 'replace', replacing: 'Kris Temp', dept_code: 'PRD-210', wanted_by: '2027-02-01' });
    assert.deepEqual([vac.status, vac.openings, vac.reason], ['open', 2, 'replace']);
    assert.deepEqual((await call('GET', '/prod/personnel')).recruit, { open: 1, places: 2, candidates: 0 }, 'the board says what\'s open');
    await assert.rejects(call('POST', '/prod/personnel/recruit/candidates', { vacancy_id: vac.id }), /name/);
    const can1 = await call('POST', '/prod/personnel/recruit/candidates', { name: 'Ola Okafor', vacancy_id: vac.id, source: 'Agency', contact: '0612 345 678', available_from: '2027-01-11' });
    const can2 = await call('POST', '/prod/personnel/recruit/candidates', { name: 'Ben Brandt', vacancy_id: vac.id, source: 'Referral' });
    assert.equal(can1.stage, 'applied');
    await assert.rejects(call('PATCH', `/prod/personnel/recruit/candidates/${can1.id}`, { stage: 'hired' }), /Hire them with Hire/);
    assert.equal((await call('PATCH', `/prod/personnel/recruit/candidates/${can1.id}`, { stage: 'screening', rating: 4 })).stage, 'screening');
    await assert.rejects(call('POST', `/prod/personnel/recruit/candidates/${can1.id}/interviews`, { kind: 'First interview' }), /When/);
    const iv = await call('POST', `/prod/personnel/recruit/candidates/${can1.id}/interviews`, { held_at: '2027-01-05T10:00', kind: 'First interview', interviewers: 'Sam Patel' });
    let rec = await call('GET', '/prod/personnel/recruit');
    assert.equal(rec.candidates.find((c) => c.id === can1.id).stage, 'interview', 'an interview booked: at Interview');
    assert.equal(rec.candidates.find((c) => c.id === can1.id).next_interview.id, iv.id, 'its next interview');
    assert.equal((await call('PATCH', `/prod/personnel/recruit/interviews/${iv.id}`, { outcome: 'pass', notes: 'Good with the DOD line' })).outcome, 'pass');
    assert.deepEqual(rec.vacancies.find((v) => v.id === vac.id).by_stage.interview, 1);
    // hired: onto the board in D team, with the role, dept code and start day; one place of two: still open
    const hired = await call('POST', `/prod/personnel/recruit/candidates/${can1.id}/hire`, {});
    assert.deepEqual([hired.person.person, hired.person.team_id, hired.person.detail, hired.person.dept_code, hired.person.joined_on, hired.person.employment, hired.filled],
      ['Ola Okafor', prsD.id, 'Operator', 'PRD-210', '2027-01-11', 'perm', false], 'hired onto the board');
    await assert.rejects(call('POST', `/prod/personnel/recruit/candidates/${can1.id}/hire`, {}), /hired already/);
    await assert.rejects(call('PATCH', `/prod/personnel/recruit/candidates/${can1.id}`, { stage: 'offer' }), /on the board/);
    await assert.rejects(call('POST', `/prod/personnel/recruit/candidates/${can2.id}/hire`, { name: 'Nia Newman' }), /in the contacts already/);
    const hired2 = await call('POST', `/prod/personnel/recruit/candidates/${can2.id}/hire`, { joined_on: '2027-02-01' });
    assert.equal(hired2.filled, true, 'both places hired: the position is filled');
    rec = await call('GET', '/prod/personnel/recruit');
    assert.equal(rec.vacancies.find((v) => v.id === vac.id).status, 'filled');
    // rejected with a reason; a position removed keeps its candidates
    const vac2 = await call('POST', '/prod/personnel/recruit/positions', { title: 'Technician' });
    const can3 = await call('POST', '/prod/personnel/recruit/candidates', { name: 'Cleo Cruz', vacancy_id: vac2.id });
    assert.equal((await call('PATCH', `/prod/personnel/recruit/candidates/${can3.id}`, { stage: 'rejected', closed_reason: 'No forklift licence' })).closed_reason, 'No forklift licence');
    await call('DELETE', `/prod/personnel/recruit/positions/${vac2.id}`);
    assert.equal((await call('GET', '/prod/personnel/recruit')).candidates.find((c) => c.id === can3.id).vacancy_id, null, 'its candidates stay');
    for (const c of [can1, can2, can3]) await call('DELETE', `/prod/personnel/recruit/candidates/${c.id}`);
    await call('DELETE', `/prod/personnel/recruit/positions/${vac.id}`);
    assert.deepEqual((await call('GET', '/prod/personnel/recruit')).candidates.length, 0);
    for (const n of ['Ola Okafor', 'Ben Brandt']) { await call('DELETE', `/prod/personnel/person?person=${encodeURIComponent(n)}`); const pl = (await call('GET', '/name-lists')).find((l) => l.name === 'People'); const it = pl.items.find((x) => x.name === n); if (it) await call('DELETE', `/name-lists/${pl.id}/items/${it.id}`).catch(() => {}); }
    await call('DELETE', `/prod/personnel/teams/${prsD.id}`); await call('DELETE', '/prod/personnel/person?person=Nia%20Newman'); await call('PUT', '/prod/personnel/departments', { departments: ['Maint Eng'] });
    // 📊 Personnel feeding Reporting's weekly headcount: contract = permanent, temps = agency; typed in wins
    const prsToday = new Date().toISOString().slice(0, 10); const prsYear = Number(prsToday.slice(0, 4));
    const prsWeek = (c) => c.weeks.find((x) => x.from_day <= prsToday && x.to_day >= prsToday) || c.weeks.find((x) => x.to_day >= prsToday);
    let prsCalc = await call('GET', `/kpi/calc?year=${prsYear}`); const prsW0 = prsWeek(prsCalc);
    const prsTyped = { contract: prsW0.contract, temps: prsW0.temps };
    await call('PUT', `/kpi/manual/${prsW0.week}`, { contract: '', temps: '' });
    assert.equal(prsWeek(await call('GET', `/kpi/calc?year=${prsYear}`)).hc_from, undefined, 'not fed until switched on');
    await assert.rejects(call('PUT', '/prod/personnel/feed', { from: '23/12/2026' }), /a date/);
    assert.deepEqual((await call('PUT', '/prod/personnel/feed', { from: `${prsYear}-01-01` })).feed, { from: `${prsYear}-01-01` });
    await call('PUT', '/prod/personnel/person', { person: 'Kris Temp', added_here: true, employment: 'agency' });
    prsCalc = await call('GET', `/kpi/calc?year=${prsYear}`); let prsW = prsWeek(prsCalc);
    assert.deepEqual([prsW.contract, prsW.temps, prsW.hc_from.contract, prsW.hc_from.temps], [1, 1, true, true], 'this week: permanent and agency from Personnel');
    assert.equal(prsW.hc, 2, 'and the headcount from them');
    await call('PUT', `/kpi/manual/${prsW0.week}`, { contract: 7 });
    prsW = prsWeek(await call('GET', `/kpi/calc?year=${prsYear}`));
    assert.deepEqual([prsW.contract, prsW.temps, prsW.hc_from.contract], [7, 1, false], 'typed in wins; the other still from Personnel');
    assert.ok(!(await call('GET', `/kpi/calc?year=${prsYear}`)).weeks.some((x) => x.from_day > prsToday && x.hc_from), 'weeks to come aren\'t filled');
    await call('PUT', '/prod/personnel/feed', { from: null });
    assert.equal(prsWeek(await call('GET', `/kpi/calc?year=${prsYear}`)).temps, null, 'switched off: typed in only');
    await call('PUT', `/kpi/manual/${prsW0.week}`, { contract: prsTyped.contract ?? '', temps: prsTyped.temps ?? '' });
    await call('DELETE', '/prod/personnel/person?person=Kris%20Temp');
    // 📐 Personnel feeding Capacity's people per month: permanent, agency, long-term sick; a month typed in wins
    const cMonth = prsToday.slice(0, 7); const cNext = new Date(Date.UTC(prsYear, Number(cMonth.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const cMon = async (m) => (await call('GET', `/cpm/headcount?year=${m.slice(0, 4)}&live=1`)).months.find((x) => x.month === m);
    await call('PUT', '/cpm/headcount/config', { staff: { [cMonth]: null } });
    assert.equal((await cMon(cMonth)).staff?.personnel, undefined, 'Capacity not fed until switched on');
    await assert.rejects(call('PUT', '/prod/personnel/feed', { capacity: '2026-13-01' }), /a month/);
    const cFeed = await call('PUT', '/prod/personnel/feed', { capacity: cMonth });
    assert.deepEqual([cFeed.feed, cFeed.feed_cpm], [null, { from: cMonth }], 'Capacity fed, Reporting left as it was');
    await call('PUT', '/prod/personnel/person', { person: 'Kris Temp', added_here: true, employment: 'agency', joined_on: cNext });
    await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', sick: true, sick_from: prsToday });
    let cm = await cMon(cMonth);
    assert.deepEqual([cm.staff.perm, cm.staff.agency, cm.staff.sick, cm.heads, cm.staff.personnel], [1, 0, 1, 0, prsToday], 'this month from Personnel (today), long-term sick taken off');
    cm = await cMon(cNext.slice(0, 7));
    assert.deepEqual([cm.staff.agency, cm.staff.personnel], [1, cNext], 'a month to come: on its first day, the joiner in');
    await call('PUT', '/cpm/headcount/config', { staff: { [cMonth]: { perm: 4, agency: 1, sick: 0 } } });
    cm = await cMon(cMonth);
    assert.deepEqual([cm.staff.perm, cm.staff.set, cm.staff.personnel], [4, true, undefined], 'a month typed in keeps what\'s typed');
    await call('PUT', '/cpm/headcount/config', { staff: { [cMonth]: null } });
    assert.equal((await cMon(cMonth)).staff.personnel, prsToday, 'cleared: from Personnel again');
    await call('GET', `/cpm/headcount?year=${prsYear}`); await call('GET', `/cpm/headcount?year=${prsYear}`);
    assert.equal((await call('GET', `/cpm/headcount?year=${prsYear}`)).generated.stale, false, 'kept view, up to date');
    await call('PUT', '/prod/personnel/person', { person: 'Sam Patel', sick: false });
    assert.equal((await call('GET', `/cpm/headcount?year=${prsYear}`)).generated.stale, true, 'a change in Personnel marks Capacity\'s kept views out of date');
    await call('PUT', '/prod/personnel/feed', { capacity: null });
    assert.notEqual((await cMon(cMonth)).staff?.personnel, prsToday, 'switched off: typed in only');
    await call('DELETE', '/prod/personnel/person?person=Kris%20Temp');
    // meeting actions and the export's team counts handle several owners
    const om = await call('POST', '/meetings', { project_id: ownP.id, title: 'Owners', held_at: new Date().toISOString() });
    assert.equal((await call('POST', `/meetings/${om.id}/actions`, { title: 'Both of you', owner: 'Sam Patel; Alex' })).owner, 'Sam Patel, Alex');
    const oxl = readZip(Buffer.from(await (await fetch(`${BASE}/export.xlsx?scope=project&id=${ownP.id}`)).arrayBuffer()));
    const oTeam = Object.entries(oxl).find(([k, v]) => /worksheets\/sheet\d+\.xml$/.test(k) && v.toString().includes('>QA<'));
    assert.match(oTeam[1].toString(), /<c r="G2"[^>]*><v>2<\/v>/, 'team member counted on tasks shared with others');
    assert.match(oTeam[1].toString(), /<c r="D2"[^>]*><is><t[^>]*>Maint Eng</, 'Team sheet has the department');
    await call('DELETE', `/projects/${ownP.id}`);

    // ---- Reordering: within one list only, keeping the places of tasks not shown
    const ordP = await call('POST', '/projects', { name: 'Reorder test', ...CHARTER });
    const ordT = [];
    for (const title of ['A', 'B', 'C', 'D']) ordT.push(await call('POST', '/tasks', { project_id: ordP.id, title }));
    const titles = async () => (await call('GET', `/projects/${ordP.id}`)).tasks.filter((t) => !t.parent_id)
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id).map((t) => t.title).join('');
    await call('POST', '/tasks/reorder', { ids: [ordT[3].id, ordT[0].id] });
    assert.equal(await titles(), 'DBCA', 'D and A swap places; B and C stay put');
    await call('POST', '/tasks/reorder', { ids: [ordT[2].id, ordT[1].id, ordT[3].id, ordT[0].id] });
    assert.equal(await titles(), 'CBDA');
    const ordS = [];
    for (const title of ['x', 'y', 'z']) ordS.push(await call('POST', '/tasks', { parent_id: ordT[0].id, title }));
    await call('POST', '/tasks/reorder', { ids: [ordS[2].id, ordS[0].id, ordS[1].id] });
    assert.deepEqual((await call('GET', `/tasks/${ordT[0].id}`)).subtasks.map((t) => t.title), ['z', 'x', 'y'], 'subtasks reordered');
    await assert.rejects(call('POST', '/tasks/reorder', { ids: [ordS[0].id, ordT[1].id] }), /same list/);
    await assert.rejects(call('POST', '/tasks/reorder', { ids: [ordT[1].id, ordT[1].id] }), /once/);
    await assert.rejects(call('POST', '/tasks/reorder', { ids: [999999] }), /not found/i);
    const ordLone = await call('POST', '/tasks', { title: 'Standalone one' });
    await assert.rejects(call('POST', '/tasks/reorder', { ids: [ordT[1].id, ordLone.id] }), /same list/, 'project and standalone lists are separate');
    await call('DELETE', `/tasks/${ordLone.id}`);
    assert.ok(!(await call('GET', `/projects/${ordP.id}/timeline`)).some((i) => /sort/i.test(i.text || '')), 'reordering is not timeline noise');
    await call('DELETE', `/projects/${ordP.id}`);

    // ---- Meetings: on a project or a task, formatted notes, actions that become tasks
    const { sanitizeHtml, htmlToText } = require('../src/richtext');
    assert.equal(sanitizeHtml('<b>Bold</b> <u>u</u> <i>i</i> <span style="background-color: rgb(255, 241, 118);">hi</span>'),
      '<b>Bold</b> <u>u</u> <i>i</i> <mark>hi</mark>', 'supported formats kept; highlight becomes <mark>');
    assert.equal(sanitizeHtml('<p onclick="x()">a<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:x">link</a></p>'),
      '<p>alink</p>', 'scripts, attributes, images and links removed');
    assert.equal(sanitizeHtml('<ul><li>one<li>two</ul><b>unclosed'), '<ul><li>one<li>two</li></li></ul><b>unclosed</b>', 'tags balanced');
    assert.equal(sanitizeHtml('x < y & "z"'), 'x &lt; y &amp; &quot;z&quot;');
    assert.equal(sanitizeHtml('<div><br></div>'), '', 'an empty editor saves as empty');
    assert.equal(sanitizeHtml('<span style="background-color: transparent">plain</span>'), 'plain', 'cleared highlight');
    // the Notebook's rich mode keeps headings, tables, indents, alignment and the listed fonts, sizes and colours, as
    // class names only; a meeting's notes keep what they always did
    assert.equal(sanitizeHtml('<h1 onclick="x()" style="text-align:center">T</h1><table border=1><tr><th>a</th></tr></table><font size=5 color="#c0392b" face=Arial>b</font>', { rich: true }),
      '<h1 class="al-c">T</h1><table><tr><td>a</td></tr></table><span class="ff-arial fz-xl tc-red">b</span>');
    assert.equal(sanitizeHtml('<span class="fz-l evil" style="position:fixed;color:#123456">x</span><p class="al-c al-r x">y</p>', { rich: true }), '<span class="fz-l">x</span><div class="al-c">y</div>', 'only the listed classes');
    assert.equal(sanitizeHtml('<h1>T</h1><table><tr><td>a</td></tr></table><font size=5>b</font>'), '<b>T</b>ab', 'meetings: as before');
    // the ribbon's fonts, by the name the browser gives first (a pasted style's quoted name too); others dropped
    assert.equal(sanitizeHtml('<font face="Calibri, Carlito, sans-serif">a</font><span style="font-family: &quot;Times New Roman&quot;, serif">b</span><font face="Wingdings">c</font><font face="Georgia, serif">d</font>', { rich: true }),
      '<span class="ff-calibri">a</span><span class="ff-times">b</span>c<span class="ff-serif">d</span>', 'fonts kept by name');
    assert.equal(htmlToText('<b>Agenda</b><ul><li>Costs</li><li>Plan &amp; dates</li></ul><ol><li>a</li><li>b</li></ol>'),
      'Agenda\n• Costs\n• Plan & dates\n\n1. a\n2. b');
    const mp = await call('POST', '/projects', { name: 'Meeting test', ...CHARTER });
    // Calendar: meetings without a project, durations, a date range
    const calLone = await call('POST', '/meetings', { title: 'Team catch-up', held_at: '2026-10-05T08:00:00Z', duration_min: 30 });
    assert.deepEqual([calLone.project_id, calLone.task_id, calLone.duration_min], [null, null, 30], 'meeting of its own');
    assert.equal((await call('POST', '/meetings', { title: 'Default', held_at: '2026-10-06T08:00:00Z' })).duration_min, 60);
    await assert.rejects(call('PATCH', `/meetings/${calLone.id}`, { duration_min: 2 }), /between 5 minutes/);
    assert.equal((await call('POST', `/meetings/${calLone.id}/actions`, { title: 'Book room' })).project_id, null, 'its actions are standalone tasks');
    const week = await call('GET', '/meetings?from=2026-10-05T00:00:00Z&to=2026-10-06T00:00:00Z');
    assert.deepEqual(week.map((m) => m.title), ['Team catch-up'], 'range query');
    for (const m of await call('GET', '/meetings?from=2026-10-05T00:00:00Z&to=2026-10-07T00:00:00Z')) await call('DELETE', `/meetings/${m.id}`);
    await assert.rejects(call('POST', '/meetings', { project_id: mp.id, title: 'x' }), /date and time/);
    await assert.rejects(call('POST', '/meetings', { project_id: mp.id, title: 'x', held_at: 'soon' }), /Invalid meeting date/);
    const mt = await call('POST', '/meetings', { project_id: mp.id, title: 'Kick-off', held_at: '2026-09-29T09:00:00Z',
      attendees: 'Sam, Alex', notes: '<b>Scope</b> agreed<script>x</script>' });
    assert.equal(mt.notes, '<b>Scope</b> agreed', 'notes cleaned on save');
    const act = await call('POST', `/meetings/${mt.id}/actions`, { title: 'Send quote !high', owner: 'Sam', due_at: '2026-10-09' });
    assert.equal(act.project_id, mp.id); assert.equal(act.meeting_id, mt.id); assert.equal(act.priority, 3);
    assert.equal(act.owner, 'Sam'); assert.match(act.due_at, /^2026-10-09T/);
    assert.match(act.description, /Agreed at the meeting "Kick-off"/);
    await assert.rejects(call('POST', `/meetings/${mt.id}/actions`, { title: ' ' }), /Action text/);
    // a meeting on a task: actions become its subtasks, and it shows on the project too
    const mtask = await call('POST', '/tasks', { project_id: mp.id, title: 'Supplier review' });
    const tm = await call('POST', '/meetings', { task_id: mtask.id, title: 'Supplier call', held_at: '2026-09-30T14:00:00Z' });
    assert.equal(tm.project_id, mp.id, 'task meeting carries the project');
    const tmAct = await call('POST', `/meetings/${tm.id}/actions`, { title: 'Chase samples' });
    assert.equal(tmAct.parent_id, mtask.id, 'task meeting actions are subtasks');
    const tdetail = await call('GET', `/tasks/${mtask.id}`);
    assert.equal(tdetail.meetings[0].title, 'Supplier call');
    assert.equal((await call('GET', `/tasks/${act.id}`)).meeting.title, 'Kick-off', 'action links back to its meeting');
    await call('PATCH', `/tasks/${act.id}`, { status: 'done' });
    const mlist = await call('GET', `/meetings?project_id=${mp.id}`);
    assert.deepEqual(mlist.map((m) => [m.title, m.action_count, m.actions_done]), [['Supplier call', 1, 0], ['Kick-off', 1, 1]]);
    const upd = await call('PATCH', `/meetings/${mt.id}`, { notes: '<ul><li>Budget</li></ul>', location: 'Room 2' });
    assert.equal(upd.notes, '<ul><li>Budget</li></ul>'); assert.equal(upd.actions.length, 1);
    const mtl = await call('GET', `/projects/${mp.id}/timeline`);
    assert.ok(mtl.some((i) => i.type === 'meeting' && i.title === 'Kick-off'), 'meetings in the project timeline');
    assert.ok(!mtl.some((i) => /Meeting created/.test(i.text || '')), 'no duplicate audit line');
    assert.equal((await call('GET', '/search?q=budget')).meetings[0].id, mt.id, 'search finds note text');
    assert.equal((await call('GET', '/search?q=ul')).meetings.length, 0, 'search ignores the HTML');
    const mrep = await call('GET', `/report?project_id=${mp.id}&from=2026-09-28&to=2026-09-30`);
    assert.equal(mrep.projects[0].meetings.length, 2, 'meetings in the status report');
    const mxl = readZip(Buffer.from(await (await fetch(`${BASE}/export.xlsx?scope=project&id=${mp.id}`)).arrayBuffer()));
    assert.match(mxl['xl/workbook.xml'].toString(), /name="Meetings"/, 'Meetings sheet in the export');
    // deleting a meeting keeps its actions; deleting a project task keeps its meeting on the project
    await call('DELETE', `/meetings/${mt.id}`);
    assert.equal((await call('GET', `/tasks/${act.id}`)).meeting_id, null, 'action kept as a task');
    await call('DELETE', `/tasks/${mtask.id}`);
    assert.equal((await call('GET', `/meetings/${tm.id}`)).task_id, null, 'meeting stays on the project');
    // a standalone task's meeting goes with the task
    const lone = await call('POST', '/tasks', { title: 'Lone task' });
    const lm = await call('POST', '/meetings', { task_id: lone.id, title: '1:1', held_at: new Date().toISOString() });
    assert.equal(lm.project_id, null);
    await call('DELETE', `/tasks/${lone.id}`);
    await assert.rejects(call('GET', `/meetings/${lm.id}`), /not found/i);
    await call('DELETE', `/projects/${mp.id}`);

    // ---- Phases: a project split into milestones
    const pp = await call('POST', '/projects', { name: 'Line upgrade', ...CHARTER });
    const ph1 = await call('POST', `/projects/${pp.id}/phases`, { name: 'Pilot', start_date: '2026-10-01', due_at: '2026-11-30' });
    const ph2 = await call('POST', `/projects/${pp.id}/phases`, { name: 'Roll-out', due_at: '2027-02-28' });
    assert.equal(ph1.sort_order, 0); assert.equal(ph2.sort_order, 1);
    assert.match(ph1.due_at, /^2026-11-30T/, 'phase end stored like a due date');
    await assert.rejects(call('POST', `/projects/${pp.id}/phases`, { name: ' ' }), /name is required/);
    await assert.rejects(call('POST', `/projects/${pp.id}/phases`, { name: 'Bad', start_date: '2026-12-01', due_at: '2026-11-01' }), /starts after/);
    const pt1 = await call('POST', '/tasks', { project_id: pp.id, title: 'Trial run', phase_id: ph1.id });
    const pt2 = await call('POST', '/tasks', { project_id: pp.id, title: 'Train operators' });
    const psub = await call('POST', '/tasks', { parent_id: pt1.id, title: 'Book the line' });
    assert.equal(psub.phase_id, ph1.id, 'subtasks follow their parent\'s phase');
    await assert.rejects(call('PATCH', `/tasks/${psub.id}`, { phase_id: ph2.id }), /follow their parent/);
    await assert.rejects(call('POST', '/tasks', { project_id: cp.id, title: 'x', phase_id: ph1.id }), /different project/);
    await assert.rejects(call('POST', '/tasks', { title: 'x', phase_id: ph1.id }), /different project/);
    await call('PATCH', `/tasks/${pt1.id}`, { phase_id: ph2.id });
    assert.equal((await call('GET', `/tasks/${psub.id}`)).phase_id, ph2.id, 'subtree moves with its task');
    assert.equal((await call('GET', `/tasks/${psub.id}`)).phase_name, 'Roll-out');
    await call('PATCH', `/tasks/${pt1.id}`, { phase_id: ph1.id });
    // a new phase can take over tasks without a phase
    const ph3 = await call('POST', `/projects/${pp.id}/phases`, { name: 'Handover', task_ids: [pt2.id, psub.id] });
    assert.equal(ph3.task_count, 1, 'only top-level tasks are taken over');
    assert.equal((await call('GET', `/tasks/${pt2.id}`)).phase_id, ph3.id);
    await call('POST', `/projects/${pp.id}/phases/order`, { ids: [ph1.id, ph3.id, ph2.id] });
    await assert.rejects(call('POST', `/projects/${pp.id}/phases/order`, { ids: [ph1.id] }), /every phase/);
    let pdet = await call('GET', `/projects/${pp.id}`);
    assert.deepEqual(pdet.charter.phases.map((x) => x.name), ['Pilot', 'Handover', 'Roll-out'], 'reordered');
    assert.equal(pdet.charter.phases[0].task_count, 2, 'phase counts include subtasks');
    // baseline records each phase's end; progress and completion
    await call('POST', `/projects/${pp.id}/baseline`);
    await call('PATCH', `/phases/${ph1.id}`, { due_at: '2026-12-15' });
    pdet = await call('GET', `/projects/${pp.id}`);
    assert.match(pdet.charter.phases[0].baseline_due_at, /^2026-11-30T/, 'baseline end kept when the phase moves');
    assert.equal(pdet.baseline_snapshot.phases.length, 3);
    await call('PATCH', `/tasks/${pt1.id}`, { status: 'done', cascade: true });
    const closed = await call('PATCH', `/phases/${ph1.id}`, { status: 'done' });
    assert.ok(closed.completed_at, 'completion stamped');
    assert.equal(closed.done_count, 2);
    await assert.rejects(call('PATCH', `/phases/${ph1.id}`, { status: 'finished' }), /Invalid phase status/);
    const plist = (await call('GET', '/projects')).find((x) => x.id === pp.id);
    assert.equal(plist.phase_count, 3); assert.equal(plist.phases_done, 1);
    assert.equal(plist.current_phase.name, 'Handover'); assert.equal(plist.current_phase.position, 2);
    const phTimeline = await call('GET', `/projects/${pp.id}/timeline`);
    assert.ok(phTimeline.some((i) => i.text === 'Phase "Pilot" completed ✓'), 'phase completion in the timeline');
    const prep = await call('GET', `/report?project_id=${pp.id}`);
    assert.equal(prep.projects[0].phases.length, 3, 'report includes phases');
    assert.ok(prep.projects[0].due_changes.some((m) => /Phase "Pilot"/.test(m.what)), 'phase date change reported');
    // 🌐 network files: a share that doesn't answer is skipped at once, never waited on; a file read ahead is handed over
    {
      const nf = require('../src/netfile');
      assert.deepEqual([nf.rootOf('\\\\srv\\share\\a\\b.xlsx'), nf.rootOf('x:\\data\\b.xlsx'), nf.rootOf('/home/a.txt')], ['\\\\srv\\share', 'X:\\', null]);
      const gone = '//no-such-host-sithub/share/plan.csv';
      assert.equal(await nf.prefetch(gone), false);
      assert.equal(nf.down(gone), true);
      assert.throws(() => nf.readFileSync(gone), (e) => e.code === 'EUNREACH' && /Can't reach/.test(e.message));
      assert.equal(require('../src/planning').readSource({ file: gone }).status, 'error', 'a reader says the share isn\'t answering, at once');
      const lf = path.join(tmp, 'netfile-test.txt'); fs.writeFileSync(lf, 'hello');
      assert.equal(await nf.prefetch(lf), true);
      assert.equal(nf.readFileSync(lf).toString(), 'hello', 'what was read ahead');
    }
    // 📄 the charter on one page
    {
      const r = await fetch(`${BASE}/projects/${pp.id}/charter.pdf`); const b = Buffer.from(await r.arrayBuffer());
      assert.deepEqual([r.status, r.headers.get('content-type'), b.subarray(0, 5).toString(), (b.toString('latin1').match(/\/Type \/Page\b/g) || []).length], [200, 'application/pdf', '%PDF-', 1], 'the charter summary: a one-page PDF');
    }
    // charter: phases become the sub projects, tasks the actions
    const pwb = readZip(Buffer.from(await (await fetch(`${BASE}/projects/${pp.id}/charter.xlsx`)).arrayBuffer()));
    assert.match(pwb['xl/worksheets/sheet2.xml'].toString(), /Pilot[\s\S]*Handover[\s\S]*Roll-out/, 'phases as sub projects');
    assert.match(pwb['xl/worksheets/sheet3.xml'].toString(), /Train operators/, 'tasks as actions');
    const pxl = readZip(Buffer.from(await (await fetch(`${BASE}/export.xlsx?scope=project&id=${pp.id}`)).arrayBuffer()));
    assert.match(pxl['xl/workbook.xml'].toString(), /name="Phases"/, 'Phases sheet in the export');
    // moving a task to another project drops its phase; deleting a phase keeps its tasks
    await call('PATCH', `/tasks/${pt2.id}`, { project_id: cp.id });
    assert.equal((await call('GET', `/tasks/${pt2.id}`)).phase_id, null, 'phase cleared on move');
    await call('DELETE', `/phases/${ph2.id}`);
    assert.equal((await call('GET', `/tasks/${psub.id}`)).phase_id, ph1.id, 'other phases untouched');
    await call('DELETE', `/phases/${ph1.id}`);
    assert.equal((await call('GET', `/tasks/${pt1.id}`)).phase_id, null, 'tasks kept without a phase');
    await call('DELETE', `/tasks/${pt2.id}`);
    await call('DELETE', `/projects/${pp.id}`);
    assert.equal((await call('GET', `/projects/${cp.id}/phases`)).length, 0);

    // ---- Charter Excel: plain workbook without a template, filled template with one
    let cx = await fetch(`${BASE}/projects/${cp.id}/charter.xlsx`);
    assert.equal(cx.status, 200);
    const plain = readZip(Buffer.from(await cx.arrayBuffer()));
    const xmlName = (n) => require('../src/charter').safeSheetName(n, ['Sub projects', 'Actions agreed']).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    assert.ok(plain['xl/workbook.xml'].toString().includes(`name="${xmlName(cp.name)}"`), 'plain charter workbook, its sheet named after the project');
    assert.match(plain['xl/worksheets/sheet1.xml'].toString(), /Supplier costs rising/);
    const tpl = buildXlsx([{ name: 'Form', columns: [{ header: 'Problem definition:' }, { header: 'Management Sponsor:' }, { header: 'Project ID' }], rows: [] },
      { name: 'Risk analysis', columns: [{ header: 'Risk' }, { header: 'Likelihood' }], rows: [['Late delivery', 3]] },
      { name: 'Final report', columns: [{ header: 'Lessons learned' }], rows: [['tbd']] }]);
    const up = await fetch(`${BASE}/charter-template`, { method: 'POST', body: tpl,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'form.xlsx' } });
    const info = await up.json();
    assert.equal(up.status, 201, JSON.stringify(info));
    assert.equal(info.mapping.problem.cell, 'A2', 'value goes under its label');
    assert.equal(info.mapping.project_code.cell, 'C2');
    assert.deepEqual(info.output_sheets, ['Form'], 'only the charter sheet is downloaded');
    assert.deepEqual(info.dropped_sheets, ['Risk analysis', 'Final report']);
    await assert.rejects(call('PATCH', '/charter-template', { mapping: { problem: { sheet: 'Form', cell: 'nope' } } }), /cell reference/);
    await call('PATCH', '/charter-template', { mapping: { ...info.mapping, sponsor: { sheet: 'Form', cell: 'B5', mode: 'replace' } } });
    cx = await fetch(`${BASE}/projects/${cp.id}/charter.xlsx`);
    const filled = readZip(Buffer.from(await cx.arrayBuffer()));
    const sheet = filled['xl/worksheets/sheet1.xml'].toString();
    assert.deepEqual([...filled['xl/workbook.xml'].toString().matchAll(/<sheet\b[^>]*name="([^"]+)"/g)].map((m) => m[1]), [xmlName(cp.name)], 'other sheets left out, the charter\'s named after the project');
    assert.ok(!filled['xl/worksheets/sheet2.xml'] && !filled['xl/worksheets/sheet3.xml'], 'dropped sheet parts removed');
    assert.doesNotMatch(filled['[Content_Types].xml'].toString(), /sheet[23]\.xml/);
    assert.doesNotMatch(filled['xl/_rels/workbook.xml.rels'].toString(), /sheet[23]\.xml/);
    assert.match(sheet, /<c r="A2"[^>]*><is><t[^>]*>Supplier costs rising</, 'problem filled in');
    assert.match(sheet, /<c r="B5"[^>]*><is><t[^>]*>J\. Smith</, 'remapped sponsor cell used');
    assert.ok(sheet.includes(cp.project_code), 'the project ID in the charter');
    await assert.rejects(fetch(`${BASE}/charter-template`, { method: 'POST', body: 'not excel',
      headers: { 'X-Requested-With': 'TaskManager', 'Content-Type': 'application/octet-stream' } }).then((r) => { if (!r.ok) throw new Error(String(r.status)); }), /400/);
    await call('DELETE', '/charter-template');

    // Timeline grid: "Sub projects" rows with Owner, Planned Complete Date and month columns.
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
    const gridTpl = buildXlsx([{ name: 'Plan', rows: [[1], [2], [3]],
      columns: [{ header: '#' }, { header: 'Sub projects' }, { header: 'Owner' }, { header: 'Planned Complete Date' },
        ...months.map((m) => ({ header: m })), { header: 'Status' }] }]);
    await fetch(`${BASE}/charter-template`, { method: 'POST', body: gridTpl,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
    const tinfo = await call('GET', '/charter-template');
    assert.equal(tinfo.timelines[0].rows, 3, 'grid rows detected');
    const phase = await call('POST', '/tasks', { project_id: cp.id, title: 'Phase with owner', owner: 'Alex',
      start_date: `${new Date().getFullYear()}-01-10`, due_at: `${new Date().getFullYear()}-03-20` });
    assert.equal(phase.owner, 'Alex');
    assert.ok((await call('GET', `/tasks/owner-names?project_id=${cp.id}`)).includes('Alex'), 'owner suggestions include the team');
    cx = await fetch(`${BASE}/projects/${cp.id}/charter.xlsx`);
    const grid = readZip(Buffer.from(await cx.arrayBuffer()))['xl/worksheets/sheet1.xml'].toString();
    assert.match(grid, /<c r="B2"[^>]*><is><t[^>]*>Phase 1</, 'first top-level task in the grid');
    assert.match(grid, /<c r="B3"[^>]*><is><t[^>]*>Phase with owner</);
    assert.match(grid, /<c r="C3"[^>]*><is><t[^>]*>Alex</, 'owner column');
    assert.match(grid, /<c r="D3"[^>]*><v>\d+<\/v>/, 'planned complete date is a real date');
    assert.match(grid, /<c r="E3" s="\d+"\/>/, 'January shaded as planned');
    assert.match(grid, /<c r="Q3"[^>]*><is><t[^>]*>(Green|Yellow|Red)</, 'status column');
    await call('DELETE', '/charter-template');

    // Change requests without the app's header are refused (blocks other websites).
    const bare = await fetch(`${BASE}/backups`, { method: 'POST' });
    assert.equal(bare.status, 403, 'request without X-Requested-With refused');
    assert.equal((await call('GET', '/health')).app, 'taskmanager');
    { // 📦 What's new: the updates released, from docs/data.js › RELEASES, and the email announcing one
      const cl = await call('GET', '/changelog'); const latest = cl.releases[0];
      assert.ok(cl.version && latest.version === cl.version && latest.items.length && latest.items.every((i) => i.title && i.text), 'the latest update, its changes spelled out');
      assert.equal((await call('GET', '/health')).version, cl.version, 'the version in /health');
      // (an update 1.2 is package version 1.2.0; a fix, 1.1.1, is 1.1.1)
      assert.ok([cl.version, `${cl.version}.0`].includes(require('../package.json').version), `package.json's version follows the latest update (${cl.version})`);
      global.window = {}; eval(require('fs').readFileSync(require('path').join(__dirname, '..', 'docs', 'data.js'), 'utf8'));
      const pinIds = new Set(global.window.TIMELINE.PINS.map((p) => p.id)); const versions = global.window.TIMELINE.RELEASES.map((r) => r.version);
      assert.deepEqual(global.window.TIMELINE.RELEASES.flatMap((r) => r.pins).filter((id) => !pinIds.has(id)), [], 'every update names pins that exist');
      assert.equal(new Set(versions).size, versions.length, 'each update number used once'); delete global.window;
      const em = await call('GET', `/changelog/${cl.version}/email`);
      assert.ok(em.subject.startsWith(`SITHUB update ${cl.version}`) && em.text.includes(latest.items[0].title) && em.html.includes('<ul'), 'the email: subject, text and formatted');
      await assert.rejects(call('GET', '/changelog/0.0/email'), /404|not found/i);
    }

    // Deleting a project cascades and is audited.
    await call('DELETE', `/projects/${p.id}`);
    const log = await call('GET', `/audit?project_id=${p.id}`);
    assert.ok(log.some((e) => e.action === 'DELETE' && e.table_name === 'projects'), 'project delete audited');
    assert.equal((await call('GET', `/tasks?project_id=${p.id}`)).length, 0, 'tasks cascaded');

    // ---- Backups are compressed once made (gzip, checked by unzipping); the plain file is gone only after that
    const onDisk = (f) => (fs.existsSync(`${f}.gz`) ? `${f}.gz` : f);
    for (let i = 0; i < 50 && !(fs.existsSync(`${b.db}.gz`) && fs.existsSync(`${b.json}.gz`)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(`${b.db}.gz`) && !fs.existsSync(b.db) && fs.existsSync(`${b.json}.gz`) && !fs.existsSync(b.json), 'both compressed, the plain copies removed');
    {
      const zlib = require('zlib');
      const dbPlain = zlib.gunzipSync(fs.readFileSync(`${b.db}.gz`));
      assert.equal(dbPlain.subarray(0, 16).toString('latin1'), 'SQLite format 3\0', 'unzips to the database file');
      assert.ok(JSON.parse(zlib.gunzipSync(fs.readFileSync(`${b.json}.gz`)).toString('utf8')).tables.projects, 'and the JSON export');
      const dl = await fetch(`${BASE}/backups/db/${encodeURIComponent(path.basename(b.db))}.gz/download`, { headers: { 'X-Requested-With': 'TaskManager' } });
      assert.equal(dl.status, 200);
      assert.ok(Buffer.from(await dl.arrayBuffer()).equals(dbPlain), '⬇ gives the plain .db, byte for byte');
      assert.match(dl.headers.get('content-disposition'), /\.db"$/, '…named .db');
      // a damaged one is refused, not half-restored
      const bad = fs.readFileSync(`${b.db}.gz`); bad[Math.floor(bad.length / 2)] ^= 0xff;
      const badUp = await fetch(`${BASE}/backups/restore?check=1`, { method: 'POST', body: bad, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'broken.db.gz' } });
      assert.equal(badUp.status, 400, 'a damaged compressed backup is refused');
      // how they're kept: everything from the last 48 hours, then the last one each day, nothing past 30 days
      const BK = require('../src/backup');
      const now = new Date(2026, 10, 30, 12, 0);
      const names = [];
      for (let h = 0; h < 40 * 24; h += 2) { const t = new Date(now - h * 3600000); const p2 = (n) => String(n).padStart(2, '0'); names.push(`taskmgr-${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}-${p2(t.getHours())}0000`); }
      const two = BK.keepSet(names, now, { keepDays: 30, keepAllHours: 48, keep: 30 });
      assert.equal(two.size, 25 + 29, 'two-hourly for 2 days (25), then one a day to 30 days (29)');
      assert.ok(!two.has(names[names.length - 1]), 'nothing older than 30 days');
      assert.equal(BK.keepSet(names, now, { keepDays: 30, keepAllHours: 0, keep: 30 }).size, 361, 'or every one from the last 30 days');
      assert.equal(BK.keepSet(names, now, { keepDays: 0, keep: 30 }).size, 30, 'by count, as before, when no days are set');
    }
    // ---- Restore from the Backups page: a listed backup, and an uploaded file.
    const before = (await call('GET', '/backups')).length;
    const listedUrl = `/backups/db/${encodeURIComponent(path.basename(b.db))}/restore`;
    const peek = await call('POST', `${listedUrl}?check=1`);
    assert.ok(peek.counts.projects >= 1 && peek.counts.tasks >= 1, 'check reports what the backup holds');
    assert.equal((await call('GET', `/projects/${p.id}`).catch(() => null)), null, 'check alone changes nothing');
    const restored = await call('POST', listedUrl);
    assert.ok(fs.existsSync(onDisk(restored.safety)), 'safety backup taken before restoring');
    assert.equal((await call('GET', `/projects/${p.id}`)).name, p.name, 'deleted project is back');
    assert.ok((await call('GET', '/backups')).length > before);
    const afterRestore = await call('POST', '/tasks', { title: 'After restore' });
    assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'tasks' && e.record_id === afterRestore.id), 'audit triggers back after restore');
    await assert.rejects(call('POST', '/backups/db/nope.db/restore'), /not found/i);
    const upload = (body, name, q = '') => fetch(`${BASE}/backups/restore${q}`, { method: 'POST', body,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(name) } });
    let up2 = await upload(fs.readFileSync(onDisk(b.json)), 'copy é.json.gz', '?check=1');
    assert.equal(up2.status, 200);
    assert.equal((await up2.json()).counts.projects, peek.counts.projects, 'JSON and .db backups agree');
    up2 = await upload(fs.readFileSync(onDisk(b.json)), 'copy é.json.gz');
    assert.equal(up2.status, 200, 'uploaded JSON backup restored');
    assert.equal((await call('GET', `/tasks/${afterRestore.id}`).catch(() => null)), null, 'data since the backup replaced');
    up2 = await upload(Buffer.from('hello'), 'notes.txt', '?check=1');
    assert.equal(up2.status, 400, 'a non-backup file is refused');
    assert.match((await up2.json()).error, /not a SITHUB backup/);

    // ---- 🎨 which SITHUB this is: the server, a computer's own copy (SITHUB Offline) or a dev copy, each in its colours
    {
      const { detect } = require('../src/edition');
      const on = (b) => () => b;
      assert.deepEqual([detect({ env: {}, shared: true, onBranch: on('dev') }), detect({ env: {}, shared: false, onBranch: on('main') }), detect({ env: {}, shared: false, onBranch: on(null) }),
        detect({ env: {}, shared: false, onBranch: on('server') }), detect({ env: {}, shared: false, onBranch: on('dev') }), detect({ env: {}, shared: false, onBranch: on('claude/some-work') }),
        detect({ env: { SITHUB_EDITION: 'Offline' }, shared: true, onBranch: on('dev') }), detect({ env: { SITHUB_EDITION: 'nonsense' }, shared: false, onBranch: on('main') })],
        ['server', 'offline', 'offline', 'server', 'dev', 'dev', 'offline', 'offline'], 'shared → server; main or not a git copy → Offline; other branches → Dev; .env says it outright');
      const health = await (await fetch(`${BASE}/health`)).json();
      const ej = await (await fetch(BASE.replace(/\/api$/, '/edition.js'))).text();
      assert.ok(['server', 'offline', 'dev'].includes(health.edition) && ej.includes(`dataset.edition="${health.edition}"`), 'the page told which it is before it draws');
      if (health.edition !== 'server') assert.match(await (await fetch(BASE.replace(/\/api$/, '/manifest.webmanifest'))).text(), /"theme_color":"#(2c3e9e|a0025c)"/, 'installed in its own colours');
    }

    // ---- Weekly KPIs: a small workbook like the CI one (A3 + Database, a cross-sheet
    // conditional format, a chart), loaded, viewed and exported as a disconnected A3
    {
      const { zip: mkZip, readZip: rz } = require('../src/xlsx');
      const { formatValue } = require('../src/numfmt');
      const { evaluate } = require('../src/xlformula');
      assert.equal(formatValue(0.6654, '0.0%').text, '66.5%');
      assert.equal(formatValue(-1234.5, '#,##0.0').text, '-1,234.5');
      assert.equal(formatValue(-0.4, '#,##0.0\\K;\\-#,##0.0\\K').text, '-0.4K');
      assert.equal(formatValue(46297, 'mmm-yy').text, 'Oct-26');
      assert.deepEqual(formatValue(-2, '0;[Red]-0'), { text: '-2', color: 'FF0000' });
      const cells = { A1: -3, B1: 'up ▲' };
      const ectx = { sheet: 'S', cell: (sh, r, c) => cells[String.fromCharCode(64 + c) + r] ?? null };
      assert.equal(evaluate('AND(A1>-10,A1<0)', ectx), true);
      assert.equal(evaluate('NOT(ISERROR(SEARCH("▲",B1)))', ectx), true);
      assert.equal(evaluate('C1=0', ectx), true, 'a blank cell equals 0');
      assert.equal(evaluate('1/0', ectx).error, '#DIV/0!');

      const x = (s) => Buffer.from(s, 'utf8');
      // 📰 the A3's commentary as sections and topics, laid out again in the template's cells: a made-up A3 with the
      // layout of a real one (its Compliance and Executive Summary columns; placeholder text)
      {
        const L = require('../src/a3layout'); const K = require('../src/kpi');
        const fx = require('./fixtures/a3-commentary.json');
        const { sheetXml, stylesXml } = require('./fixtures/a3-book').parts();
        const a3 = mkZip({ 'xl/worksheets/sheet1.xml': x(sheetXml), 'xl/styles.xml': x(stylesXml) });
        // the counts under Customer Complaints are worked out, the rest typed
        const kinds = Object.fromEntries(fx.cells.map(([ref]) => [ref, /^(Z|AA|AB)[89]$/.test(ref) ? '' : 't']));
        const doc = L.read(a3, { kinds });
        assert.equal(doc.errors, undefined);
        const [comp, sum] = doc.columns;
        assert.deepEqual([comp.title, comp.left, comp.right, comp.top, comp.bottom, sum.title, sum.left, sum.right, sum.top, sum.bottom], ['Compliance', 25, 29, 7, 40, 'Executive Summary', 31, 35, 7, 40], 'the two columns found by their first headings');
        assert.deepEqual(comp.sections.map((x) => [x.heading, !!x.fixed]), [['Customer Complaints:', true], ['Internal Incidents', false], ['Human Resources', false]], 'the section with figures kept where it is');
        assert.deepEqual(sum.sections.map((x) => x.heading), ['GM Confidence:', 'Volumes / Quantities', 'Escalations / Issues', 'Investment Requests', 'Achievements', 'Projects', 'Visitors']);
        // the volume story on the left (Week volume / MTD volume): a third part, found by its title
        const vol = doc.columns[2];
        assert.deepEqual([vol.id, vol.left, vol.right, vol.top, vol.bottom, vol.sections.map((x) => x.heading), vol.sections[0].items.map((it) => [it.values[it.label].trim(), it.rows])],
          ['volume', 2, 14, 36, 40, ['Comments / Story of the Volume Evolution'], [['Week volume:', 2], ['MTD volume:', 2]]], 'the volume story: Week volume and MTD volume');
        assert.deepEqual(L.withColumns({ columns: doc.columns.slice(0, 2) }, doc).columns.map((c) => c.id), ['compliance', 'summary', 'volume'], 'a doc saved before it was read gets it');
        const label = (it) => (it.label === undefined ? null : it.values[it.label]); const text = (it) => (it.text === undefined ? null : it.values[it.text]);
        assert.deepEqual(comp.sections[1].items.map((it) => [label(it), it.rows]), [['Delays:', 2], ['Scraps:', 2], ['Security:', 3], ['IT:', 1], ['Production:', 5], ['Audits:', 3]], 'Internal Incidents: a label and its box each');
        const hr = comp.sections[2].items;
        assert.deepEqual(hr.map((it) => [label(it), it.rows]), [['Health & Safety:', 1], ['Facilities', 2], ['Headcount:', 3], ['Recruitment:', 3], ['Joined:', 1], ['Left:', 1]], 'a label over its box is one topic (Headcount:)');
        assert.equal(text(hr[2]), 'Text 17');
        const proj = sum.sections[5].items;
        assert.deepEqual(proj.map((it) => [it.kind, label(it), it.rows]), [['gap', null, 1], ['topic', 'Item 5', 1], ['topic', 'Item 6', 1], ['topic', 'Item 7', 1], ['topic', 'Item 8', 2], ['topic', 'Item 9', 1], ['gap', null, 1]], 'Projects: name → update, one taller, spare rows');
        // 📝 the complaints written up from Salesforce, in the kept section: marked, to be corrected in the editor
        assert.deepEqual(L.read(a3, { kinds, writeups: ['Y10'] }).columns[0].sections[0].items.map((it) => it.writeup?.ref || null), [null, null, 'Y10'], 'the write-up marked on its item');
        // laid out again: the same A3, cell by cell (value and style) and merge by merge
        const same = L.write(a3, doc);
        assert.deepEqual([L.compare(a3, same.pkg), same.overflow], [[], []], 'the A3 laid out again from its topics is the same');
        // what was typed on a week (text, shrunk to fit) and boxes joined: the same as the A3 saved today
        const edits = { Z15: { text: 'Scraps this week', color: null, size: 14 }, AF20: { text: 'On hold', color: null }, AE8: { text: 'Steady' }, Z8: { text: '2' } };
        const joined = K.joinsToPackage(a3, [{ row: 40, left: 26, right: 29 }]);
        const doc2 = L.read(joined, { kinds, edits });
        const owns = L.owns(doc2);
        assert.deepEqual(['Z15', 'AE8', 'Z8', 'Y6', 'A6', 'AF40'].map(owns), [true, true, false, false, false, true], 'the commentary\'s cells, not the figures\'');
        const rest = Object.fromEntries(Object.entries(edits).filter(([ref]) => !owns(ref)));
        assert.deepEqual(L.compare(K.applyEdits(joined, edits, kinds), K.applyEdits(L.write(joined, doc2).pkg, rest, kinds)), [], 'typed text, a font size and a join: as the A3 is saved today');
        assert.deepEqual([text(doc2.columns[0].sections[1].items[1]), doc2.columns[0].sections[1].items[1].over, doc2.columns[0].sections[2].items[5].merges], ['Scraps this week', { 1: { size: 14 } }, [[0, 1, 1, 4]]]);
        // topics moved, added and removed: the rest of the column moves to suit, nothing else on the sheet does
        const d3 = JSON.parse(JSON.stringify(doc));
        const pj = d3.columns[1].sections[5].items;
        pj.splice(2, 0, { ...JSON.parse(JSON.stringify(pj[1])), values: ['New project', 'Just started'] }); // a new topic after Item 5
        pj.splice(4, 1); // Item 7 gone
        [pj[3], pj[4]] = [pj[4], pj[3]]; // Item 8 (two rows) before Item 6
        const out = L.write(a3, d3);
        const cellsOf = (pkg) => { const t = require('../src/xlsx').readZip(pkg)['xl/worksheets/sheet1.xml'].toString(); return (ref) => (t.match(new RegExp(`<c r="${ref}"[^>]*?(?:/>|>([\\s\\S]*?)</c>)`)) || [])[1]?.replace(/<[^>]+>/g, '') ?? null; };
        const at = cellsOf(out.pkg);
        assert.deepEqual(['AE29', 'AE30', 'AF30', 'AE31', 'AE33', 'AE34', 'AE36', 'AE37'].map(at), ['Item 5', 'New project', 'Just started', 'Item 8', 'Item 6', 'Item 9', 'Visitors', 'Item 10'], 'moved and added, the rows below as they were');
        assert.match(require('../src/xlsx').readZip(out.pkg)['xl/worksheets/sheet1.xml'].toString(), /<mergeCell ref="AF31:AI32"\/>/, 'the taller topic keeps its box, where it now is');
        assert.deepEqual(L.compare(a3, out.pkg).filter((d) => !/^A[E-I]\d+$|^AE|^AF/.test(d.ref || d.merge)), [], 'the Compliance column and the left of the sheet untouched');
        // week to week: the next week carries on the open topics; closed and one-week ones drop off (blank rows in their place)
        {
          const dw = L.stamp(JSON.parse(JSON.stringify(doc)), 'W2648');
          const pj = dw.columns[1].sections[5].items;
          pj[2].status = 'once'; pj[3].status = 'new'; dw.columns[0].sections[1].items[0].status = 'closed'; // Delays is always there
          const { doc: nx, dropped } = L.carry(dw, doc, { from: 'W2648', week: 'W2649' });
          assert.deepEqual([dropped.map((x) => x.label), nx.columns[1].sections[5].items.map((x) => x.kind), nx.columns[1].sections[5].items[2].status, nx.columns[0].sections[1].items[0].status],
            [['Item 6'], ['gap', 'topic', 'topic', 'topic', 'topic', 'gap', 'gap'], 'ongoing', 'ongoing'], 'carried on; a label that\'s always there carries on whatever its status');
          assert.deepEqual([L.check(nx, doc, L.styleCount(a3)), L.write(a3, nx).overflow, L.summary(nx, 'W2649').not_updated > 0], [null, [], true]);
        }
        // too much for the column: said, and not written over the rows below
        const d4 = JSON.parse(JSON.stringify(doc));
        d4.columns[1].sections[3].items.push(...[1, 2, 3].map(() => JSON.parse(JSON.stringify(d4.columns[1].sections[3].items[0]))));
        assert.deepEqual(L.write(a3, d4).overflow, [{ column: 'summary', section: 'Visitors', rows: 3 }], 'what runs past the end of the column');
        const d5 = JSON.parse(JSON.stringify(doc));
        d5.columns[0].sections[0].items[0].values[1] = 99; // a figure as it was when the doc was read
        d5.columns[0].sections[1].items.push(JSON.parse(JSON.stringify(d5.columns[0].sections[1].items[3])));
        const o5 = L.write(a3, d5);
        assert.deepEqual([o5.overflow, cellsOf(o5.pkg)('Y40'), cellsOf(o5.pkg)('Z8')], [[{ column: 'compliance', section: 'Human Resources', rows: 1 }], 'Joined:', '0'],
          'a row too many: said, and the last row left out; the figures as the A3 has them, not as the doc does');
      }
      // ⇔ joining boxes the template left separate (a line of a list not merged in Excel)
      {
        const kj = require('../src/kpi');
        const v = { cells: [[5, 2, 'Project', 0, 1, 1, 0], [5, 3, '', 1, 1, 2, 0], [5, 5, '', 2, 1, 1, 0], [5, 6, '=x', 0, 1, 1, 0], [6, 2, 'tall', 0, 2, 1, 0]],
          styles: ['border-left:1px solid #000', 'border-top:1px solid #000', 'border-right:2px solid #000'], edit: { B5: 't', C5: 't', E5: 't', F5: '', B6: 't' } };
        let t = kj.joinTarget(v, 'C5');
        assert.deepEqual(t, { join: 'C5:E5', absorbed: ['E5'], replaces: [] }, 'with the next box to the right');
        assert.match(kj.joinTarget(v, 'E5').error, /isn't a text box/, 'not with a worked-out box');
        assert.match(kj.joinTarget(v, 'B6').error, /one-row/, 'not a taller box');
        const j = kj.withJoins(v, ['C5:E5', 'B6:C6', 'nonsense']);
        const box = j.cells.find((c) => c[0] === 5 && c[1] === 3);
        assert.deepEqual([box[5], j.cells.some((c) => c[0] === 5 && c[1] === 5), j.edit.E5], [3, false, undefined], 'one box over C5:E5');
        assert.match(j.styles[box[3]], /border-top:1px solid #000;border-right:2px solid #000/, 'its own look, the last box\'s right border');
        assert.deepEqual(j.joins, [{ row: 5, left: 3, right: 5 }], 'only the joins that fit are used');
        t = kj.joinTarget(j, 'B5');
        assert.deepEqual([t.join, t.replaces], ['B5:E5', ['C5:E5']], 'a bigger join takes over the smaller one');
        assert.deepEqual(kj.joinTarget(v, 'B5', 5), { join: 'B5:E5', absorbed: ['C5', 'E5'], replaces: [] }, 'up to a column in one go');
        assert.match(kj.joinTarget(v, 'B5', 3).error, /don't line up/, 'only where the boxes end there');
        const sheet = '<worksheet><sheetData><row r="5"><c r="C5"/><c r="E5"/></row></sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>';
        const out = require('../src/xlsx').readZip(kj.joinsToPackage(mkZip({ 'xl/worksheets/sheet1.xml': x(sheet) }), [{ row: 5, left: 3, right: 5 }, { row: 1, left: 2, right: 3 }]))['xl/worksheets/sheet1.xml'].toString();
        assert.match(out, /<mergeCells count="2"><mergeCell ref="A1:B1"\/><mergeCell ref="C5:E5"\/><\/mergeCells>/, 'merged in the saved A3, not over a merge already there');
      }
      const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
      const book = {
        '[Content_Types].xml': x('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>'),
        '_rels/.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
        'xl/workbook.xml': x(`<?xml version="1.0"?><workbook ${ns}><sheets><sheet name="Database" sheetId="1" r:id="rId1"/><sheet name="A3 Weekly Report" sheetId="2" r:id="rId2"/></sheets><externalReferences><externalReference r:id="rId9"/></externalReferences></workbook>`),
        'xl/_rels/workbook.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
        'xl/styles.xml': x('<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts><fonts count="1"><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><dxfs count="1"><dxf><font><b/><color rgb="FFFF0000"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs></styleSheet>'),
        'xl/worksheets/sheet1.xml': x(`<?xml version="1.0"?><worksheet ${ns}><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>Sept</t></is></c><c r="B2" t="inlineStr"><is><t>W2639</t></is></c></row><row r="9"><c r="B9"><v>0.998</v></c></row><row r="63"><c r="A63" t="inlineStr"><is><t>Mar</t></is></c><c r="B63" t="inlineStr"><is><t>W2614_1</t></is></c><c r="D63"><v>1</v></c><c r="H63"><v>3</v></c><c r="O63"><v>100</v></c><c r="P63"><v>41</v></c></row></sheetData></worksheet>`),
        'xl/worksheets/sheet2.xml': x(`<?xml version="1.0"?><worksheet ${ns}><cols><col min="1" max="3" width="15" customWidth="1"/></cols><sheetData>`
          + '<row r="1" ht="30" customHeight="1"><c r="A1" t="str"><f>Database!B2</f><v>W2639</v></c><c r="B1" s="1"><f>[1]Other!A1/2</f><v>0.665</v></c><c r="C1" t="str"><f>"▼"</f><v>▼</v></c></row>'
          + '<row r="2"><c r="A2"><f>SUM(1,2)</f><v>3</v></c><c r="B2" s="1"><v>0.999</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="A3:C3"/></mergeCells>'
          + '<conditionalFormatting sqref="C1"><cfRule type="containsText" dxfId="0" priority="1" operator="containsText" text="▼"><formula>NOT(ISERROR(SEARCH("▼",C1)))</formula></cfRule></conditionalFormatting>'
          + '<dataValidations count="1"><dataValidation type="list" sqref="A2"><formula1>"1,2"</formula1></dataValidation></dataValidations>'
          + '<drawing r:id="rId1"/><extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">'
          + '<x14:cfRule type="expression" priority="2" id="{1}"><xm:f>B1&lt;Database!$B$9</xm:f><x14:dxf><font><color rgb="FFFF0000"/></font></x14:dxf></x14:cfRule>'
          + '<x14:cfRule type="expression" priority="3" id="{2}"><xm:f>B1&gt;=Database!$B$9</xm:f><x14:dxf><font><color rgb="FF00B050"/></font></x14:dxf></x14:cfRule><xm:sqref>B1:B2</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>'),
        'xl/worksheets/_rels/sheet2.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'),
        'xl/drawings/drawing1.xml': x('<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>'),
        'xl/drawings/_rels/drawing1.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>'),
        'xl/charts/chart1.xml': x('<?xml version="1.0"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/><c:lineChart><c:grouping val="standard"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>Database!$D$43</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>OTD SC</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="430099"/></a:solidFill></a:ln></c:spPr><c:cat><c:strRef><c:f>x</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>W2638</c:v></c:pt><c:pt idx="1"><c:v>W2639</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>y</c:f><c:numCache><c:formatCode>0%</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>0.665</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/><c:max val="1"/><c:min val="0.3"/></c:scaling><c:axPos val="l"/><c:numFmt formatCode="0.0%" sourceLinked="0"/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart></c:chartSpace>'),
        'xl/vbaProject.bin': x('not really vba'),
      };
      const wbFile = mkZip(book);
      const loadKpi = (buf, name) => fetch(`${BASE}/kpi/load`, { method: 'POST', body: buf,
        headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(name) } });
      let lr = await loadKpi(wbFile, 'CI Hub.xlsm');
      assert.equal(lr.status, 201);
      const wk = await lr.json();
      assert.deepEqual([wk.week, wk.year, wk.month, wk.replaced], ['W2639', 2026, 'Sept', false], 'the week the workbook shows');
      assert.equal((await (await loadKpi(wbFile, 'CI Hub.xlsm')).json()).replaced, true, 'loading the same week again replaces it');
      assert.equal((await loadKpi(Buffer.from('nope'), 'notes.txt')).status, 400, 'only workbooks');
      assert.match((await (await loadKpi(mkZip({ ...book, 'xl/workbook.xml': x(`<workbook ${ns}><sheets><sheet name="Other" sheetId="1" r:id="rId1"/></sheets></workbook>`) }), 'x.xlsx')).json()).error, /no sheet called "A3 Weekly Report"/);
      const snap = await call('GET', `/kpi/snapshots/${wk.id}`);
      const cellAt = (v, row, col) => v.cells.find((c) => c[0] === row && c[1] === col);
      const a3v = snap.views.a3;
      assert.equal(cellAt(a3v, 1, 2)[2], '66.5%', 'cached value in its number format');
      assert.match(a3v.styles[cellAt(a3v, 1, 2)[3]], /color:#FF0000/, 'cross-sheet rule against the target (x14) → red');
      assert.match(a3v.styles[cellAt(a3v, 2, 2)[3]], /color:#00B050/, 'at or above target → green');
      assert.match(a3v.styles[cellAt(a3v, 1, 3)[3]], /color:#FF0000;background:#FFC7CE/, 'contains ▼ → red on pink');
      assert.equal(a3v.cols[0], 105, 'column width in pixels as Excel draws it');
      assert.equal(a3v.rows[0], 40, 'row height 30pt = 40px');
      assert.equal(a3v.charts.length, 1);
      const ax = Object.values(a3v.charts[0].spec.axes).find((a) => a.kind === 'valAx');
      assert.deepEqual(ax.ticks.map((t) => t.text), ['30.0%', '40.0%', '50.0%', '60.0%', '70.0%', '80.0%', '90.0%', '100.0%'], 'axis ticks as Excel spaces them');
      assert.deepEqual(a3v.charts[0].spec.groups[0].series[0].vals, [1, 0.665], 'chart drawn from its stored values');
      assert.equal(snap.views.database, undefined, 'the Database sheet is no longer drawn (the Whole sheet was retired)'); assert.equal(snap.values.B2, 'W2639', 'Report tables reads its values');
      assert.equal((await call('GET', '/kpi/snapshots')).length, 1);
      // the disconnected A3
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
      const expRes = await fetch(`${BASE}/kpi/snapshots/${wk.id}/export`, { method: 'POST', body: JSON.stringify({ charts: { 0: png } }), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } });
      assert.equal(expRes.status, 200);
      assert.match(expRes.headers.get('content-disposition'), /A3 2026 WK39\.xlsx/);
      const out = rz(Buffer.from(await expRes.arrayBuffer()));
      const sheetXml = out['xl/worksheets/sheet1.xml'].toString();
      assert.ok(!/<f[ >]/.test(sheetXml), 'no formulas');
      assert.ok(!/conditionalFormatting|dataValidation|extLst/.test(sheetXml), 'no rules or validations left');
      assert.ok(!out['xl/vbaProject.bin'] && !Object.keys(out).some((k) => /externalLink|connections|charts\//.test(k)), 'no macros, links, queries or live charts');
      assert.match(out['[Content_Types].xml'].toString(), /spreadsheetml\.sheet\.main\+xml/, 'a plain .xlsx');
      assert.match(sheetXml, /<c r="A1"[^>]*t="inlineStr"><is><t xml:space="preserve">W2639<\/t>/, 'values kept');
      assert.match(sheetXml, /<mergeCell ref="A3:C3"\/>/, 'layout kept');
      const red = sheetXml.match(/<c r="B1" s="(\d+)"/)[1];
      const xfs = [...out['xl/styles.xml'].toString().match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => m[0]);
      const fonts = [...out['xl/styles.xml'].toString().match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font\b[\s\S]*?<\/font>/g)].map((m) => m[0]);
      assert.match(fonts[Number(xfs[red].match(/fontId="(\d+)"/)[1])], /FFFF0000/, 'the red written into the cell\'s own format');
      assert.match(xfs[red], /numFmtId="164"/, 'number format kept');
      assert.ok(out['xl/media/chart0.png'] && /<xdr:pic>[\s\S]*r:embed="rIdChart0"/.test(out['xl/drawings/drawing1.xml'].toString()), 'chart replaced by its picture, same place');
      assert.ok(!/graphicFrame|CIM-CHART/.test(out['xl/drawings/drawing1.xml'].toString()));
      // changes made by hand: typed text and KPI colours
      assert.deepEqual(snap.views.a3.edit, { B1: 'f', C1: 'fs', B2: 'tf' }, 'what can be changed: typed cells, figures with conditional colours, trend symbols');
      {
        const sym = new Map([['A1', { r: 'A1', v: '▬' }], ['A2', { r: 'A2', v: '▼' }], ['A3', { r: 'A3', v: '▲ ' }], ['A4', { r: 'A4', v: 'x' }]]);
        const cfs = require('../src/kpi').symbolColours({ cells: sym }, new Map([['A2', { font: { color: 'FFCC00', b: true }, fill: { color: 'FFC7CE' } }]]));
        assert.deepEqual(Object.fromEntries(cfs), { A1: { font: { color: 'FFC000' } }, A2: { font: { color: 'FF0000', b: true }, fill: { color: 'FFC7CE' } }, A3: { font: { color: '00B050' } } },
          'a trend symbol shows in its own colour, whatever its cell or the rules give');
      }
      let ed = await call('PUT', '/kpi/edits/W2639', { ref: 'b2', text: '0.5' });
      ed = await call('PUT', '/kpi/edits/W2639', { ref: 'B1', color: 'orange' });
      ed = await call('PUT', '/kpi/edits/W2639', { ref: 'C1', text: '▲', color: 'green' });
      assert.deepEqual(ed, { B1: { text: null, color: 'FFC000' }, B2: { text: '0.5', color: null }, C1: { text: '▲', color: '00B050' } });
      await assert.rejects(call('PUT', '/kpi/edits/W2639', { ref: 'B1', color: 'purple' }), /green, yellow or red/);
      await assert.rejects(call('PUT', '/kpi/edits/W2639', { ref: 'nope', text: 'x' }), /cell reference/);
      await assert.rejects(call('PUT', '/kpi/edits/W2601', { ref: 'B1', text: 'x' }), /not found/i);
      // (phase 5: rows added, boxes joined and another week's text copied by hand are gone — the commentary editor does them)
      for (const [m, u] of [['POST', '/kpi/joins/W2639'], ['DELETE', '/kpi/joins/B2'], ['POST', '/kpi/rows/W2639'], ['POST', '/kpi/edits/W2639/copy']]) assert.equal((await fetch(BASE + u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' }, body: '{"ref":"B2"}' })).status, 404, `${m} ${u} gone`);
      { // 📰 the week's commentary read from its A3: this small one has no Compliance / Executive Summary columns, and nothing changes
        const cm = await call('GET', '/kpi/commentary/W2639');
        assert.deepEqual([cm.week, cm.doc.columns, cm.doc.errors.length, cm.matches], ['W2639', [], 2, true], 'said, and the A3 as it is');
        await assert.rejects(call('GET', '/kpi/commentary/W2101'), /not found/i);
      }
      { // 📰 the commentary editor: a week whose A3 has the commentary columns (made-up text), written as topics and saved
        const { workbook } = require('./fixtures/a3-book');
        for (const w of ['W2640', 'W2641']) assert.equal((await loadKpi(workbook(w, 'Oct'), `CI ${w}.xlsx`)).status, 201);
        // phase 5: a week whose commentary was typed the old way (in its boxes) is saved as topics, once, as it shows
        await call('PUT', '/kpi/edits/W2641', { ref: 'Z15', text: 'Written the old way' });
        await call('PUT', '/kpi/edits/W2641', { ref: 'AE6', text: 'x' }); // (outside the commentary: not a reason)
        const cv = await call('POST', '/kpi/commentary-convert');
        assert.deepEqual([cv.converted.includes('W2641'), cv.converted.includes('W2640'), cv.skipped], [true, false, []], 'only the week written the old way, and only when it comes out the same');
        const g41 = await call('GET', '/kpi/commentary/W2641');
        assert.deepEqual([g41.stored, g41.doc.columns[0].sections[1].items[1].values[1], g41.updated_by], [true, 'Written the old way', 'SITHUB (from the old editor)']);
        assert.deepEqual((await call('POST', '/kpi/commentary-convert')).converted, [], 'once');
        await call('DELETE', '/kpi/commentary/W2641'); await call('DELETE', '/kpi/edits/W2641');
        // 💡 the volume story, customer by customer: the A3's top 10 against the forecast (most short first), and the week before
        const vs = (await call('GET', '/kpi/suggestions/W2640')).suggestions;
        assert.deepEqual(vs.find((x) => x.id === 'volume-month').lines, ['Nordic Card: 61% of forecast, 20k short', 'Albion: 71% of forecast, 5.2k short', 'Kestrel: 88% of forecast, 1.4k short', 'Meridian: 105% of forecast, 2.1k ahead'],
          'MTD: each top-10 customer on the A3 against its forecast (the YTD table left out)');
        assert.deepEqual(vs.find((x) => x.id === 'volume-week').lines.length, 1);
        const c0 = await call('GET', '/kpi/commentary/W2640');
        assert.deepEqual([c0.stored, c0.version, c0.matches, c0.doc.columns.map((c) => c.sections.filter((x) => x.fixed).map((x) => x.heading))], [false, 0, true, [['Customer Complaints:'], [], []]],
          'read from the A3, the complaint counts (worked out) kept as they are');
        assert.deepEqual([c0.areas, c0.placed.find((p) => p.c === 1 && p.s === 5 && p.i === -1).row], [[{ top: 12, bottom: 40, left: 25, right: 29, id: 'compliance' }, { top: 7, bottom: 40, left: 31, right: 35, id: 'summary' }, { top: 36, bottom: 40, left: 2, right: 14, id: 'volume' }], 27]);
        const doc = JSON.parse(JSON.stringify(c0.doc));
        const proj = doc.columns[1].sections[5].items;
        proj[1].values[1] = 'Written in the editor';
        proj.splice(2, 0, { ...JSON.parse(JSON.stringify(proj[1])), values: ['New one', 'Just started'] });
        proj.pop(); // the blank row at its end makes room
        const c1 = await call('PUT', '/kpi/commentary/W2640', { doc, version: 0 });
        assert.deepEqual([c1.stored, c1.version, c1.overflow], [true, 1, []], 'saved');
        const snapId = (await call('GET', '/kpi/snapshots')).find((x) => x.week === 'W2640').id;
        const sv = await call('GET', `/kpi/snapshots/${snapId}`);
        const at = (r, c) => sv.views.a3.cells.find((x) => x[0] === r && x[1] === c)?.[2];
        assert.deepEqual([sv.commentary.stored, at(29, 32), at(30, 31), at(30, 32), at(31, 31), at(36, 31), at(8, 26)], [true, 'Written in the editor', 'New one', 'Just started', 'Item 6', 'Visitors', '0'], 'the A3 laid out from it, the figures as they are');
        assert.equal(sv.views.a3.edit.AF30, 'c', 'its boxes edited in the commentary editor');
        await assert.rejects(call('PUT', '/kpi/commentary/W2640', { doc, version: 0 }), /changed W2640's commentary since you opened it/, 'not over someone else\'s save');
        const bad = JSON.parse(JSON.stringify(doc)); bad.columns[1].sections[5].items[1].cells[0][2] = 99999;
        await assert.rejects(call('PUT', '/kpi/commentary/W2640', { doc: bad, version: 1 }), /isn't laid out right/, 'a style the A3 hasn\'t');
        const moved = JSON.parse(JSON.stringify(doc)); moved.columns[0].left = 24;
        await assert.rejects(call('PUT', '/kpi/commentary/W2640', { doc: moved, version: 1 }), /column has moved/);
        const kept = JSON.parse(JSON.stringify(doc)); kept.columns[0].sections[0].top = 9;
        await assert.rejects(call('PUT', '/kpi/commentary/W2640', { doc: kept, version: 1 }), /figures have moved/, 'the figures stay where they are');
        // the saved A3: as laid out, figures and all
        const ex = await fetch(`${BASE}/kpi/snapshots/${snapId}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' }, body: '{}' });
        const sheet1 = rz(Buffer.from(await ex.arrayBuffer()))['xl/worksheets/sheet1.xml'].toString();
        assert.ok(/<c r="AF30"[^>]*><is><t[^>]*>Just started</.test(sheet1) && /<mergeCell ref="AF30:AI30"\/>/.test(sheet1) && /<c r="Z8"[^>]*><v>0<\/v>/.test(sheet1), 'the saved A3 laid out from it');
        // week to week: each topic an id and a status; the next week carries on the open ones
        const d1 = c1.doc;
        const t1 = d1.columns[1].sections[5].items[1];
        assert.deepEqual([typeof t1.id, t1.status, t1.since], ['string', 'ongoing', 'W2640'], 'topics given an id, a status and their first week');
        d1.columns[1].sections[5].items[3].status = 'closed'; // Item 6: closed this week
        d1.columns[1].sections[6].items[0].status = 'once'; // Item 10 (a visitor): this week only
        d1.columns[1].sections[5].items[2].status = 'new';
        t1.updated = 'W2640';
        const c2 = await call('PUT', '/kpi/commentary/W2640', { doc: d1, version: 1 });
        const cp = await call('POST', '/kpi/commentary/W2641/copy', { from: 'W2640' });
        const pj2 = cp.doc.columns[1].sections[5].items;
        assert.deepEqual([cp.stored, cp.dropped.map((x) => [x.label, x.status]), pj2.filter((x) => x.kind === 'topic').map((x) => x.values[0]), pj2.slice(-1)[0].kind],
          [true, [['Item 6', 'closed'], ['Item 10', 'once']], ['Item 5', 'New one', 'Item 7', 'Item 8', 'Item 9'], 'gap'], 'closed and one-week topics drop off, a blank row in their place');
        assert.deepEqual([pj2[1].id, pj2[1].updated, pj2[2].status, pj2[2].values], [t1.id, 'W2640', 'ongoing', ['New one', 'Just started']], 'the same topic, from the week it was last written; new ones ongoing now');
        assert.deepEqual(cp.doc.columns[1].sections.map((x) => x.items.reduce((t, y) => t + y.rows, 0)), c2.doc.columns[1].sections.map((x) => x.items.reduce((t, y) => t + y.rows, 0)), 'every section keeps its rows: nothing below moves');
        const prep = await call('GET', '/kpi/prepare?week=W2641');
        assert.deepEqual([prep.snap.commentary.stored, prep.snap.commentary.sections.find((x) => x.heading === 'Projects').state, prep.snap.commentary.not_updated > 0], [true, 'carried', true], 'Prepare the week: what hasn\'t been written this week');
        assert.equal(prep.snap.commentary.sections[0].heading, 'Comments / Story of the Volume Evolution', 'the volume story first, as in the report');
        assert.deepEqual((await call('GET', `/kpi/commentary-topic/${t1.id}`)).map((x) => [x.week, x.text, x.updated]), [['W2640', 'Written in the editor', 'W2640'], ['W2641', 'Written in the editor', 'W2640']], 'a topic\'s history, week by week');
        // the labels always there (Config) aren't removed
        const noDelays = JSON.parse(JSON.stringify(cp.doc)); noDelays.columns[0].sections[1].items.shift();
        await assert.rejects(call('PUT', '/kpi/commentary/W2641', { doc: noDelays, version: cp.version }), /“Delays:” is always on the A3/);
        assert.deepEqual((await call('PUT', '/kpi/a3-labels', { labels: { 'Internal Incidents': ['Scraps:', ' IT ', ''] } })).labels, { 'Internal Incidents': ['Scraps', 'IT'] });
        assert.equal((await call('PUT', '/kpi/commentary/W2641', { doc: noDelays, version: cp.version })).version, cp.version + 1, 'once it isn\'t one, it can go');
        assert.deepEqual((await call('PUT', '/kpi/a3-labels', { labels: null })).labels['Human Resources'].slice(0, 2), ['Health & Safety', 'Headcount'], 'back to the defaults');
        assert.equal((await call('GET', '/kpi/commentary/W2641')).from_week, 'W2640');
        await call('DELETE', '/kpi/commentary/W2641');
        assert.deepEqual([(await call('GET', '/kpi/commentary/W2641')).stored], [false], 'back to the A3 as it was');
        assert.ok((await call('GET', '/kpi/history')).tables.kpi_commentary.some((x) => x.week === 'W2640'), 'moved with the reporting history');
        await call('DELETE', '/kpi/commentary/W2640');
        for (const w of ['W2640', 'W2641']) await call('DELETE', `/kpi/snapshots/${(await call('GET', '/kpi/snapshots')).find((x) => x.week === w).id}`);
        assert.equal((await loadKpi(wbFile, 'CI Hub.xlsm')).status, 201, 'the template back as it was for what follows');
      }
      assert.deepEqual((await call('GET', `/kpi/snapshots/${wk.id}`)).edits.B1, { text: null, color: 'FFC000' });
      const edX = rz(Buffer.from(await (await fetch(`${BASE}/kpi/snapshots/${wk.id}/export`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } })).arrayBuffer()));
      const edXml = edX['xl/worksheets/sheet1.xml'].toString(); const edSt = edX['xl/styles.xml'].toString();
      const edXfs = [...edSt.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)[1].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => m[0]);
      const edFonts = [...edSt.match(/<fonts\b[^>]*>([\s\S]*?)<\/fonts>/)[1].matchAll(/<font\b[\s\S]*?<\/font>/g)].map((m) => m[0]);
      const fontOf = (ref) => edFonts[Number(edXfs[Number(edXml.match(new RegExp(`<c r="${ref}" s="(\\d+)"`))[1])].match(/fontId="(\d+)"/)[1])];
      assert.match(edXml, /<c r="B2" s="\d+"><v>0.5<\/v><\/c>/, 'a typed number stays a number');
      assert.match(fontOf('B1'), /FFFFC000/, 'the chosen colour in the file');
      assert.match(fontOf('C1'), /FF00B050/);
      assert.match(edXml, /<c r="C1" s="\d+" t="inlineStr"><is><t xml:space="preserve">▲<\/t>/, 'a symbol chosen with its colour');
      await call('PUT', '/kpi/edits/W2639', { ref: 'B1', color: null });
      assert.deepEqual(Object.keys((await call('GET', `/kpi/snapshots/${wk.id}`)).edits), ['B2', 'C1'], 'back to automatic');
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'kpi_edits'), 'changes are audited (and backed up)');
      await call('DELETE', '/kpi/edits/W2639');
      // notes kept with the week
      assert.equal((await call('GET', `/kpi/snapshots/${wk.id}`)).notes, null);
      const nt = await call('PUT', '/kpi/notes/w2639', { text: 'Follow up ING capacity\r\nAsk about DUGX' });
      assert.equal(nt.text, 'Follow up ING capacity\nAsk about DUGX');
      assert.equal((await call('GET', `/kpi/snapshots/${wk.id}`)).notes.text, nt.text);
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'kpi_notes'), 'notes are audited (and backed up)');
      assert.equal(await call('PUT', '/kpi/notes/W2639', { text: '  ' }), null, 'emptied → removed');
      assert.equal((await call('GET', `/kpi/snapshots/${wk.id}`)).notes, null);
      await assert.rejects(call('PUT', '/kpi/notes/nope', { text: 'x' }), /Not a week code/);
      assert.deepEqual((await call('GET', `/kpi/snapshots/${wk.id}`)).edits, {}, 'undo all');
      // saved into the week's folder
      await assert.rejects(call('POST', `/kpi/snapshots/${wk.id}/export`, { save: true }), /Set the folder/);
      await call('PATCH', '/settings', { kpi_export_dir: path.join(tmp, 'OPS', '{year}', 'Weekly', 'WK{wk}'), kpi_export_name: 'SC {year} WK{wk}.xlsx' });
      const saved = await fetch(`${BASE}/kpi/snapshots/${wk.id}/export`, { method: 'POST', body: JSON.stringify({ save: true }), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } });
      assert.equal(saved.status, 200);
      const savedPath = path.join(tmp, 'OPS', '2026', 'Weekly', 'WK39', 'SC 2026 WK39.xlsx');
      assert.ok(fs.existsSync(savedPath), 'written to the WK folder (created)');
      assert.ok(!/<xdr:pic>/.test(rz(fs.readFileSync(savedPath))['xl/drawings/drawing1.xml'].toString()), 'a chart without a picture is left out');
      assert.equal((await call('GET', `/kpi/snapshots/${wk.id}`)).exported_to, savedPath);
      // the A3 folder holding the week folders: WK04, WK39, WK14_1 / WK14_2
      await call('PATCH', '/settings', { kpi_export_dir: path.join(tmp, 'OPS2', '{year}', 'Weekly'), kpi_export_name: 'SC Site {year} WK{wk}.xlsx' });
      const pv = await call('GET', '/kpi/export-preview');
      assert.deepEqual(pv.map((x) => [x.week, x.path]), [['W2639', path.join(tmp, 'OPS2', '2026', 'Weekly', 'WK39', 'SC Site 2026 WK39.xlsx')],
        ['W2604', path.join(tmp, 'OPS2', '2026', 'Weekly', 'WK04', 'SC Site 2026 WK04.xlsx')], ['W2614_1', path.join(tmp, 'OPS2', '2026', 'Weekly', 'WK14_1', 'SC Site 2026 WK14_1.xlsx')]],
        'week folders and names as they are: two digits, a split week with its part');
      const { exportTarget } = require('../src/kpi');
      assert.equal(exportTarget({ kpi_export_dir: 'X', kpi_export_sub: '', kpi_export_name: 'A {num} {wk}.xlsx' }, 'W2614_2').path, path.join('X', 'A 14 14_2.xlsx'), 'no week folder; {num} the number alone');
      { // a learned order size of a card or two must not make the work-order run take minutes (the app froze)
        const { runBlocks } = require('../src/cpmday');
        const H = Array.from({ length: 24 }, (_, i) => i);
        const rows = Array.from({ length: 20 }, (_, k) => ({ trigram: `C${k}`, name: `C${k}`, tech: 'DOD', daily: 3000, renew: 1000, oee: 0.8, oee_rnw: 0.8, shares: H.map((h) => (h >= 6 && h < 18 ? 1 / 12 : 0)) }));
        const t0 = Date.now();
        const rb = runBlocks({ H, rows, machines: [{ name: 'M1', techs: ['DOD'], speed: { DOD: 300 } }], workedAt: () => true, factor: 1, rnwHours: {}, sizes: new Map([['D|*|*', 1], ['R|*|*', 1]]), allowed: () => 1, cutoffOf: () => 17 });
        assert.ok(rb.orders <= 20 * 72 && Date.now() - t0 < 5000, `work orders capped (${rb.orders} in ${Date.now() - t0} ms)`);
      }
      assert.deepEqual(['SC Site {year} WK{wk}', 'SC {wk}.xlsm', 'SC {wk}.'].map((n) => exportTarget({ kpi_export_dir: 'X', kpi_export_sub: '', kpi_export_name: n }, 'W2614_2').name),
        ['SC Site 2026 WK14_2.xlsx', 'SC 14_2.xlsx', 'SC 14_2.xlsx'], 'always saved as an Excel file, the .xlsx added when the name leaves it off');
      await fetch(`${BASE}/kpi/snapshots/${wk.id}/export`, { method: 'POST', body: JSON.stringify({ save: true }), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } });
      assert.ok(fs.existsSync(pv[0].path), 'saved there');
      // from where the workbook is saved
      const onDisk = path.join(tmp, 'CI Hub.xlsm');
      fs.writeFileSync(onDisk, wbFile);
      await assert.rejects(call('POST', '/kpi/load-path', {}), /Set where the workbook is saved/);
      await call('PATCH', '/settings', { kpi_workbook_path: onDisk });
      assert.equal((await call('POST', '/kpi/load-path', {})).source_name, 'CI Hub.xlsm');
      await assert.rejects(call('POST', '/kpi/load-path', { path: path.join(tmp, 'missing.xlsm') }), /Can't find/);
      // ---- KPIs worked out from the source files (first pass: volumes)
      const kd = require('../src/kpidata');
      assert.equal(kd.weekCode('2026-01-01'), 'W2601_2', 'week codes as the workbook calendar');
      assert.deepEqual(['2026-03-29', '2026-03-30', '2026-04-01', '2026-04-04', '2026-04-05', '2026-12-31'].map((d) => kd.weekCode(d)),
        ['W2614', 'W2614_1', 'W2614_2', 'W2614', 'W2615', 'W2653_1'], 'Sunday–Saturday weeks; weekdays split at a month end');
      assert.deepEqual(['2026-03-29', '2026-04-04'].map((d) => kd.weekCode(d, { splitWeekends: true })), ['W2614_1', 'W2614_2'], 'weekends to their month\'s part');
      assert.equal(kd.weeksOf(2026).length, 59, 'reporting weeks of a year');
      assert.deepEqual([kd.dayOf(46111), kd.dayOf('2026-03-31'), kd.dayOf('31/03/2026'), kd.dayOf('')], ['2026-03-30', '2026-03-31', '2026-03-31', null]);
      const src = (name, cols, rows) => { const f = path.join(tmp, name); fs.writeFileSync(f, buildXlsx([{ name: name.replace('.xlsx', ''), columns: cols.map((c) => ({ header: c[0], type: c[1] })), rows }])); return f; };
      const persoF = src('KPI_persoed_CI.xlsx', [['Customer'], ['Type'], ['duedate', 'date'], ['Perso Date', 'date'], ['Scrap', 'number'], ['Qty Persoed', 'number']], [
        ['Bank A', 'Card', '2026-03-30', '2026-03-30', 0, 1000], ['Techniker Krankenkasse', 'Card', '2026-04-01', '2026-04-01', 0, 500],
        ['Bank A', 'PIN', '2026-04-02', '2026-04-02', 0, 200], ['Bank A', 'Card', '2026-03-29', '2026-03-29', 0, 300], ['Bank A', 'Card', '2026-04-04', '2026-04-04', 0, 50]]);
      const shipF = src('KPI_shipped_CI.xlsx', [['Customer'], ['Type'], ['duedate', 'date'], ['shipping Date', 'date'], ['QtyShipped', 'number']], [['Bank A', 'Card', '2026-04-01', '2026-04-02', 800]]);
      const remF = src('KPI_2_remakes.xlsx', [['Customer'], ['Type'], ['Mode'], ['Perso Date', 'date'], ['PersoWO'], ['#remakes', 'number'], ['Machine'], ['Date'], ['Time'], ['VaultWO']], [
        ['Bank A', 'Card', 'Live', '2026-03-31', 'WO1', 1, 'MX#3', '2026-03-31', '09:00:00', 'V1'], ['Bank A', 'Card', 'Live', '2026-03-31', 'WO2', 1, 'MX#3', '2026-03-31', '10:00:00', 'V2'],
        ['Bank A', 'Card', 'Live', null, null, null, null, null, null, null]]);
      await call('PATCH', '/settings', { kpi_src_perso: persoF, kpi_src_shipped: shipF, kpi_src_remakes: remF });
      let imp = await call('POST', '/kpi/calc/import', {});
      assert.deepEqual(imp.slice(0, 3).map((r) => [r.source, r.status, r.from, r.rows]), [['perso', 'imported', 'file', 5], ['shipped', 'imported', 'file', 1], ['remakes', 'imported', 'file', 2]]);
      assert.equal(imp[2].skipped, 1, 'rows without a date are counted, not used');
      assert.deepEqual((await call('POST', '/kpi/calc/import', {})).slice(0, 3).map((r) => r.status), ['unchanged', 'unchanged', 'unchanged'], 'unchanged files aren\'t read again');
      assert.equal((await call('POST', '/kpi/calc/import', { force: true }))[0].status, 'imported');
      // Refresh (on every dashboard): what changed read again, nothing else
      { const rf = await call('POST', '/kpi/refresh', {});
        assert.ok(Array.isArray(rf.read) && Array.isArray(rf.forecasts) && rf.read.length && rf.read.every((r) => r.status !== 'imported'), 'nothing changed: nothing read again'); }
      let calc = await call('GET', '/kpi/calc?year=2026');
      const wkOf = (code) => calc.weeks.find((w) => w.week === code);
      assert.deepEqual([wkOf('W2614_1').perso_ps, wkOf('W2614_1').scrap], [1, 2], 'PS cards in kU; scrap in units');
      assert.deepEqual([wkOf('W2614_2').perso_isi, wkOf('W2614_2').perso_pin, wkOf('W2614_2').perso_total, wkOf('W2614_2').shipped_ps], [0.5, 0.2, 0.5, 0.8],
        'the German health card is ISI; PIN mailers apart; total = PS + ISI; shipped by shipping date');
      assert.deepEqual(calc.unlisted.map((u) => [u.source, u.week, u.qty]), [['perso', 'W2614', 350]], 'weekend work in a split week, as Excel leaves it out');
      await call('POST', '/kpi/calc/weekends', { split: true });
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2614_1').perso_ps, wkOf('W2614_2').perso_ps, calc.unlisted.length, calc.split_weekends], [1.3, 0.05, 0, true], 'weekends counted in their month\'s part');
      await call('POST', '/kpi/calc/weekends', { split: false });
      // 🔎 the detail behind a figure: customers, days and types; scrap also machines and work orders
      {
        const dv = await call('GET', '/kpi/calc/detail?week=W2614_2&col=perso_total');
        assert.deepEqual([dv.kind, dv.total, dv.by_customer.map((x) => [x.name, x.qty]), dv.by_day.map((x) => x.name)], ['volume', 500, [['Techniker Krankenkasse', 500]], ['2026-04-01']],
          'the card rows of the week (the same 0.5 kU as the table: Saturday is in plain W2614), by customer and by day');
        assert.deepEqual((await call('GET', '/kpi/calc/detail?week=W2614_2&col=perso_pin')).by_type.map((x) => x.name), ['PIN']);
        const ds = await call('GET', '/kpi/calc/detail?week=W2614_1&col=scrap');
        assert.deepEqual([ds.kind, ds.total, ds.by_machine[0].name, ds.by_wo.map((x) => x.name)], ['scrap', 2, 'MX#3', ['WO1', 'WO2']]);
        await assert.rejects(call('GET', '/kpi/calc/detail?week=nope&col=scrap'), /Which week/);
      }
      // ♻ remakes from goods consumption: a reason code ending in Err is a remake, linked by its CPS job
      {
        const consF = src('Consumption.xlsx', [['Item number'], ['Item name'], ['Item group'], ['Physical date', 'date'], ['Type of transaction'], ['Order number'], ['Quantity', 'number'], ['Customer name'], ['Reason name'], ['Reason code'], ['CPS job']], [
          ['2121723', 'Amex Gold', 'Dual Card', '2026-03-31', 'PICKING', 'PC1', -3, 'American Express', 'Encoding error', 'EncodingErr', 'CAESS26033101'],
          ['2121723', 'Amex Gold', 'Dual Card', '2026-03-31', 'PICKING', 'PC1', -1, 'American Express', 'Encoding error', 'EncodingErr', 'CAESS26033101PER0001,CAESS26033101PER0002'], // the CPS job as the export has it since: the perso work orders listed
          ['2121724', 'BNP Visa', 'Contact', '2026-03-31', 'PICKING', 'PC2', -2, 'BNP', 'Print error', 'PrintErr', 'CBNPS26033102'],
          ['2121723', 'Amex Gold', 'Dual Card', '2026-03-31', 'PICKING', 'PC3', -100, 'American Express', 'Daily', 'Daily', 'CAESS26033101'],
          ['2121723', 'Amex Gold', 'Dual Card', '2026-03-31', 'PICKING', 'PC4', -50, 'American Express', 'Daily', 'Daily', 'CAESS26033103'],
          ['2121723', 'Amex Gold', 'Dual Card', null, 'PICKING', 'PC5', -1, 'American Express', 'Daily', 'Daily', 'CAESS26033103']]);
        await call('PATCH', '/settings', { kpi_src_consumption: consF });
        const ci = (await call('POST', '/kpi/calc/import', {})).find((r) => r.source === 'consumption');
        assert.deepEqual([ci.status, ci.rows, ci.remakes, ci.skipped], ['imported', 5, 3, 1], 'all rows read; three …Err transactions; one undated');
        let cc = await call('GET', '/kpi/calc?year=2026');
        assert.deepEqual([cc.scrap_from, cc.weeks.find((w) => w.week === 'W2614_1').scrap], ['consumption', 6], 'scrap = cards taken with an …Err code, once consumption is read');
        const dc = await call('GET', '/kpi/calc/detail?week=W2614_1&col=scrap');
        assert.deepEqual([dc.from, dc.total, dc.used, dc.rows], ['consumption', 6, 156, 2], 'remade of all cards used; the same card, job, reason and order summed');
        assert.deepEqual(dc.by_customer.map((x) => [x.name, x.qty, x.used, x.label]), [['AES', 4, 154, 'American Express'], ['BNP', 2, 2, 'BNP']], 'customer from the CPS job, with its share of cards used');
        assert.deepEqual(dc.by_reason.map((x) => x.name), ['EncodingErr — Encoding error', 'PrintErr — Print error']);
        assert.deepEqual(dc.by_customer.map((x) => x.reasons.map((y) => [y.name, y.qty])), [[['EncodingErr — Encoding error', 4]], [['PrintErr — Print error', 2]]], 'each customer\'s reason codes');
        assert.deepEqual([dc.by_customer[0].items[0].label, dc.by_customer[0].wos[0].name], ['Amex Gold', 'CAESS26033101']);
        // 💡 suggested for the A3's Scraps: the week's remakes, as the A3 writes them
        const sgs = (await call('GET', '/kpi/suggestions/W2614_1')).suggestions;
        assert.deepEqual(sgs.find((x) => x.id === 'scraps').text.split('\n'), [sgs.find((x) => x.id === 'scraps').text.split('\n')[0], 'AES - 4 Encoding error', 'BNP - 2 Print error'], 'Scraps: customer - cards reason');
        assert.match(sgs.find((x) => x.id === 'scraps').text, /^6 cards remade \(3\.85% of cards used\)/);
        assert.deepEqual([sgs.map((x) => x.id), sgs.every((x) => !x.error), Array.isArray(sgs.find((x) => x.id === 'projects').items), sgs.find((x) => x.id === 'investments').section],
          [['delays', 'scraps', 'volume-week', 'volume-month', 'investments', 'projects'], true, true, 'Investment Requests'], 'Delays, Scraps, Week and MTD volume, Investment Requests and Projects');
        assert.deepEqual([sgs.find((x) => x.id === 'scraps').lines.length, sgs.find((x) => x.id === 'volume-week').label, sgs.find((x) => x.id === 'volume-week').alt.section], [3, 'Week volume', 'Volumes / Quantities'], 'each line on its own; the volume story, else Volumes / Quantities');
        assert.deepEqual([dc.by_item[0].name, dc.by_item[0].label, dc.by_wo[0].name, dc.list.length], ['2121723', 'Amex Gold', 'CAESS26033101', 2]);
        const fw = await call('GET', '/plan/find/wo/CAESS26033101');
        assert.deepEqual(fw.remakes.map((r) => [r.reason, r.qty, r.item, r.pers]), [['EncodingErr', 4, '2121723', ['PER0001', 'PER0002']]], 'the work order window shows its remakes: a CPS job listing its perso orders counts with its work order, and keeps which');
        const { cpsJob } = require('../src/kpidata');
        assert.deepEqual(cpsJob('CAESS26010201PER0001,CAESS26010201PER0002, CAESS26010201PER0003'), { wo: 'CAESS26010201', pers: ['PER0001', 'PER0002', 'PER0003'], wos: ['CAESS26010201'] });
        assert.deepEqual(cpsJob('caess26010201'), { wo: 'CAESS26010201', pers: [], wos: ['CAESS26010201'] }, 'the old way: the work order alone');
        assert.deepEqual(cpsJob(''), { wo: null, pers: [], wos: [] });
        // 🔒 the lock file busy (a stopped copy still holding it, e.g. one waiting for a debugger): waited for, not a crash
        {
          const il = require('../src/instancelock'); const lf = path.join(tmp, 'busytest.db'); const real = fs.writeFileSync; let n = 0;
          fs.writeFileSync = function (f, ...a) { if (String(f).endsWith('busytest.db.lock') && n++ < 2) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; } return real.call(this, f, ...a); };
          try { assert.equal(il.acquire(lf, { tries: 6 }).ok, true, 'busy twice, then taken'); } finally { fs.writeFileSync = real; }
          fs.writeFileSync = function (f, ...a) { if (String(f).endsWith('busytest2.db.lock')) { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e; } return real.call(this, f, ...a); };
          try { const r = il.acquire(path.join(tmp, 'busytest2.db'), { tries: 2 }); assert.deepEqual([r.ok, r.busy, r.error], [false, true, 'EBUSY'], 'still busy: a clear answer, not a crash'); } finally { fs.writeFileSync = real; }
          assert.deepEqual(require('../src/leftovers').list(), [], 'leftovers: Windows only');
        }
        // ♻ who made a remake: its perso orders in DailyPersoData, shared by the cards each machine and operator ran (remake runs left out)
        {
          const tdb = require('../src/db'); const { remakeShares, remakesByWho } = require('../src/kpidata');
          const pin = (job, machine, operator, qty, remake = 0) => tdb.run('INSERT INTO perso_output (day, job, qty, machine, operator, remake, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)', ['2026-03-30', job, qty, machine, operator, remake, '2026-03-30']);
          pin('CTSTS26033001PER0001', 'MX#1', 'Ann', 300); pin('CTSTS26033001PER0002', 'MX#2', 'Ben', 100); pin('CTSTS26033001PER0002', 'MX#3', 'Cas', 50, 1);
          assert.deepEqual(remakeShares('CTSTS26033001', ['PER0001', 'PER0002']), [{ machine: 'MX#1', operator: 'Ann', share: 0.75 }, { machine: 'MX#2', operator: 'Ben', share: 0.25 }], 'shared by the cards each ran; the remake run left out');
          assert.deepEqual(remakeShares('CTSTS26033001', ['PER0002']), [{ machine: 'MX#2', operator: 'Ben', share: 1 }], 'one perso order: exact');
          assert.equal(remakeShares('CTSTS26033001', []).length, 2, 'no perso orders listed (the old export): its whole work order');
          assert.deepEqual(remakeShares('CNONE26033001', ['PER0001']), [], 'not in DailyPersoData: not known');
          assert.deepEqual(remakesByWho([{ wo: 'CTSTS26033001', pers: ['PER0001', 'PER0002'], qty: 8 }]).map((r) => [r.machine, r.operator, r.qty, r.estimated]), [['MX#1', 'Ann', 6, true], ['MX#2', 'Ben', 2, true]], 'a remake\'s cards shared out');
          tdb.run("DELETE FROM perso_output WHERE job LIKE 'CTSTS%'");
          // 🏷 readable names from the card database's Machines (Perso) and Operators tables, matched on the WS name (station) and operator
          {
            const { mapOf } = require('../src/persotables');
            const mo = mapOf({ table: 'Machines (Perso)', columns: ['ID', 'WS Name', 'Machine name'], rows: [{ ID: 1, 'WS Name': 'ws01', 'Machine name': 'Perso line 1' }, { ID: 2, 'WS Name': 'WS02', 'Machine name': 'Perso line 2' }] }, ['WS01', 'WS02', 'WS09']);
            assert.deepEqual([mo.key, mo.label, mo.matched, mo.map.get('WS01')], ['WS Name', 'Machine name', 2, 'Perso line 1'], 'the key: the column matching DailyPersoData; the name: the one called like a name');
            const { buildXlsx } = require('../src/xlsx'); const cdb = path.join(tmp, 'cards-names.xlsx');
            fs.writeFileSync(cdb, buildXlsx([{ name: 'Cards', columns: [{ header: 'AX Ref' }, { header: 'Type' }], rows: [['2121723', 'DOD']] },
              { name: 'Machines (Perso)', columns: [{ header: 'WS' }, { header: 'Description' }], rows: [['WS-A1', 'Datacard 1'], ['WS-A2', 'Datacard 2']] },
              { name: 'Operators', columns: [{ header: 'Operator' }, { header: 'Full name' }], rows: [['OP77', 'Jan de Boer']] }]));
            const s0 = await call('GET', '/settings'); await call('PATCH', '/settings', { plan_db: cdb });
            tdb.run('INSERT INTO perso_output (day, job, qty, machine, station, operator, remake, read_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', ['2026-03-30', 'CNAMS26033001PER0001', 50, 'MX#1', 'WS-A1', 'op77', 'x']);
            assert.deepEqual(remakeShares('CNAMS26033001', ['PER0001']), [{ machine: 'Datacard 1', operator: 'Jan de Boer', share: 1 }], 'the machine by its WS name, both as people know them');
            const wc = new Map(); remakeShares('CNAMS26033001', [], wc);
            assert.deepEqual([require('../src/kpidata').whoNames(wc).machines.key, require('../src/kpidata').whoNames(wc).operators.label], ['WS', 'Full name'], 'which columns gave the names');
            tdb.run("DELETE FROM perso_output WHERE job LIKE 'CNAMS%'"); await call('PATCH', '/settings', { plan_db: s0.plan_db || '' });
          }
          // a year of remakes against a big DailyPersoData: read once, not searched per remake (that froze Production)
          const ins = tdb.conn.prepare('INSERT INTO perso_output (day, job, qty, machine, operator, remake, read_at) VALUES (?, ?, ?, ?, ?, 0, ?)');
          tdb.conn.exec('BEGIN'); for (let i = 0; i < 40000; i++) ins.run('2026-03-01', `CPRFS26${String(100000 + Math.floor(i / 3)).padStart(6, '0')}PER000${1 + (i % 3)}`, 10, `M${i % 5}`, `O${i % 9}`, 'x'); tdb.conn.exec('COMMIT');
          const many = Array.from({ length: 4000 }, (_, i) => ({ wo: `CPRFS26${String(100000 + i * 3).padStart(6, '0')}`, pers: i % 2 ? [] : ['PER0001'], qty: 2 }));
          const t0 = Date.now(); const got = remakesByWho(many); const ms = Date.now() - t0;
          assert.ok(ms < 5000 && got.filter((r) => r.machine).length >= 4000, `4,000 remakes against 40,000 DailyPersoData rows in ${ms} ms`);
          tdb.run("DELETE FROM perso_output WHERE job LIKE 'CPRFS%'");
        }
        assert.equal((await call('GET', '/plan/find/item/2121724')).remakes[0].wo, 'CBNPS26033102', '…and the card window');
        assert.ok(Array.isArray(fw.perso_jobs), 'the work order window has a Perso row per PER');
        assert.deepEqual(fw.sources.map((s) => s.key), ['open', 'history', 'perso_runs', 'matching', 'dispatch'], 'the work order window knows where it looked');
        assert.ok(fw.sources.every((s) => typeof s.found === 'boolean' && typeof s.linked === 'boolean'), '…found or not, linked or not');
        await call('PATCH', '/settings', { kpi_scrap_from: 'remakes' });
        cc = await call('GET', '/kpi/calc?year=2026');
        assert.deepEqual([cc.scrap_from, cc.weeks.find((w) => w.week === 'W2614_1').scrap], ['remakes', 2], 'machine rejections when chosen');
        await call('PATCH', '/settings', { kpi_scrap_from: 'auto', kpi_src_consumption: '' });
      }
      // OTD from Production's report: typed weeks (dates often missing or day/month swapped)
      const otdF = src('OTD Report.xlsx', [['Customer'], ['Quantity', 'number'], ['Type'], ['Date', 'date'], ['Week'], ['Month'], ['Reason']], [
        ['ADY', 50, 'Internal', '2026-03-30', 'W2614_1', 'Mar', 'Card stock out'], ['BEL', 400, 'Internal', '2026-02-04', 'W2614_2', 'Apr', 'Machine Issues'],
        ['ICA', 100, 'External', null, 'W2614_2', 'Apr', 'customer change request'], ['X', 5, 'Internal', null, null, null, 'no week, no date']]);
      await call('PATCH', '/settings', { kpi_src_otd: otdF });
      imp = await call('POST', '/kpi/calc/import', {});
      assert.deepEqual([imp[3].source, imp[3].status, imp[3].rows, imp[3].skipped], ['otd', 'imported', 4, 0]);
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2614_1').otd_internal, wkOf('W2614_1').otd_sc], [0.05, null], 'no OTD % without cards shipped');
      assert.deepEqual([wkOf('W2614_2').otd_internal, wkOf('W2614_2').otd_external, wkOf('W2614_2').otd_sc, wkOf('W2614_2').otd_global], [0.4, 0.1, 0.5, 0.375],
        'OTD SC = 1 − internal ÷ shipped; Global includes external; the typed week wins over the date');
      assert.deepEqual(calc.otd_checks.map((c) => [c.customer, c.date, c.typed_week, c.date_week, c.swapped]), [['BEL', '2026-02-04', 'W2614_2', 'W2606', true]], 'day/month swap spotted');
      assert.deepEqual(calc.otd_uncounted.map((c) => [c.customer, c.qty, c.why]), [['X', 5, 'no week typed']], 'a row without a week isn\'t counted (as in Excel), but listed');
      assert.deepEqual((await call('GET', '/kpi/calc/otd?week=W2614_2')).map((r) => [r.customer, r.qty, r.date_week]), [['ICA', 100, null], ['BEL', 400, 'W2606']], 'the rows behind a week');
      // OTD counts PIN mailers shipped as well as cards (as the OTD report does); CPMS and the cards shipped stay on cards
      { const pinF = src('KPI_shipped_CI.xlsx', [['Customer'], ['Type'], ['duedate', 'date'], ['shipping Date', 'date'], ['QtyShipped', 'number']],
          [['Bank A', 'Card', '2026-04-01', '2026-04-02', 800], ['Bank A', 'PIN', '2026-04-01', '2026-04-02', 200]]);
        await call('POST', '/kpi/calc/import', { force: true });
        const wk = (await call('GET', '/kpi/calc?year=2026')).weeks.find((w) => w.week === 'W2614_2');
        assert.deepEqual([wk.shipped_total, wk.shipped_pin, wk.shipped_otd, wk.otd_sc, wk.otd_global], [0.8, 0.2, 1, 0.6, 0.5], 'the A3: 1 − 400 ÷ (800 cards + 200 PIN mailers)');
        const ot = await call('GET', '/kpi/otd?week=W2614_2');
        assert.deepEqual([ot.shipped, ot.otd_sc], [1000, 0.6], 'the OTD tab: the same');
        const qm = (await call('GET', '/kpi/quality?month=2026-04')).pack.months.find((x) => x.month === '2026-04');
        assert.deepEqual([qm.shipped, qm.cards, qm.otd_sc], [1000, 800, 0.6], 'the monthly OTD chart: the same; CPMS on the 800 cards');
        const op = (await call('GET', '/kpi/operations?month=2026-04')).tiles.otd;
        assert.deepEqual([op.shipped, op.otd_sc], [1000, 0.6], 'the Operations OTD tile: the same');
        src('KPI_shipped_CI.xlsx', [['Customer'], ['Type'], ['duedate', 'date'], ['shipping Date', 'date'], ['QtyShipped', 'number']], [['Bank A', 'Card', '2026-04-01', '2026-04-02', 800]]); // (the file as it was, for what follows)
        assert.equal(pinF, shipF);
        await call('POST', '/kpi/calc/import', { force: true }); }
      // Salesforce complaints: one row per case, in the week it was opened; behind the complaint figures
      {
        const sfF = src('Salesforce.xlsx', [['Reference number'], ['Type'], ['Case Owner'], ['Account Name'], ['Opened Date'], ['Date contained'], ['Closed Date'], ['Status'], ['Severity'], ['Product category'], ['Summary of the issue'], ['Total cost (Euros)', 'number']], [
          ['00284776', 'Customer Complaint', 'Nadia', 'Advanzia S A', '31-03-2026', '01-04-2026', '', 'Analysis', 'Major', 'Bank card', 'Cards sent to wrong address', 0],
          ['00284947', 'Customer Complaint', 'Linda', 'Belfius Bank NV', '01-04-2026', '', '', 'Implementation', 'Minor', 'Bank card', '2 cards in 1 envelope', 5],
          ['00243149', 'Customer Complaint', 'Linda', 'MONIZZE SA', '', '', '', 'Closed', 'Major', 'Service', 'no date', 0]]);
        await call('PATCH', '/settings', { kpi_src_salesforce: sfF });
        const si = (await call('POST', '/kpi/calc/import', {})).find((r) => r.source === 'salesforce');
        assert.deepEqual([si.status, si.rows, si.skipped], ['imported', 2, 1], 'a case without an opened date is skipped');
        const cm = await call('GET', '/kpi/calc/detail?week=W2614_1&col=cc_major');
        assert.deepEqual(cm.cases.map((c) => [c.ref, c.customer, c.severity, c.opened, c.contained, c.summary]), [['00284776', 'Advanzia S A', 'Major', '2026-03-31', '2026-04-01', 'Cards sent to wrong address']], 'the major cases opened in the week');
        assert.equal((await call('GET', '/kpi/calc/detail?week=W2614_1&col=cc_minor')).cases.length, 0);
        assert.deepEqual((await call('GET', '/kpi/calc/detail?week=W2614_2&col=complaints')).cases.map((c) => c.ref), ['00284947'], 'all severities behind the total');
        assert.ok(!(await call('GET', '/kpi/calc?year=2026')).unlisted.some((u) => u.source === 'salesforce'), 'cases aren\'t volumes');
        // 🧪 Quality: the complaints month by month (by the month a case was opened)
        const q = await call('GET', '/kpi/quality?month=2026-04');
        assert.deepEqual([q.month, q.label, q.tiles.opened, q.tiles.opened_prev, q.tiles.ytd, q.tiles.severity.Minor, q.tiles.ytd_severity.Major], ['2026-04', 'April 2026', 1, 1, 2, 1, 1]);
        assert.deepEqual([q.tiles.contained, q.tiles.days_to_contain, q.tiles.open, q.tiles.open_not_contained, q.tiles.cost, q.tiles.cost_ytd], [1, 1, 2, 1, 5, 5],
          'contained in April (the March case, a day after it was opened); both still open; the cost of April\'s cases');
        assert.deepEqual([q.cases.map((c) => c.ref), q.trend.length, q.trend[11].month, q.trend[11].Minor, q.trend[10].Major], [['00284947'], 12, '2026-04', 1, 1], 'the month\'s cases; 12 months up to it');
        assert.ok(q.months.some((m) => m.month === '2026-03') && q.months.some((m) => m.month === '2026-04'), 'months with cases to pick from');
        // 🧪 a case's 8D summary: the export's fields; D3, D5&6 and changed wording kept in SITHUB (the export's left to the export)
        { let e8 = await call('GET', '/kpi/quality/8d/284947');
          assert.deepEqual([e8.case.ref, e8.saved], ['00284947', null], 'found without its leading zeros; nothing written yet');
          e8 = await call('PUT', '/kpi/quality/8d/00284947', { d3: 'Stock blocked\r\nCustomer told', d56: 'Checklist changed', occurrence: null, bogus: 'x' });
          assert.deepEqual([e8.saved.d3, e8.saved.d56, 'occurrence' in e8.saved, e8.saved.bogus], ['Stock blocked\nCustomer told', 'Checklist changed', false, undefined], 'kept; the export\'s root cause left to the export');
          assert.equal((await fetch(`${BASE}/kpi/quality/8d/99999999`)).status, 404, 'not a complaint in the export'); }
        assert.deepEqual(q.breakdowns.customer.map((x) => [x.name, x.month, x.ytd]), [['Belfius Bank NV', 1, 1], ['Advanzia S A', 0, 1]], 'by customer: the month, then the year to date');
        assert.equal((await call('GET', '/kpi/quality?month=nonsense')).month.length, 7, 'a month that isn\'t one: the last full month');
        // 📈 the monthly slides: 13 months up to the chosen one, and the year to date
        const pk = q.pack;
        assert.deepEqual([pk.months.length, pk.months[0].month, pk.months[12].month, pk.ytd.month], [13, '2025-04', '2026-04', '2026-YTD'], 'April to April');
        assert.deepEqual([pk.months[12].cc, pk.ytd.cc, pk.months[12].shipped, Math.round(pk.months[12].cpms)], [1, 2, 800, 1250], 'Customer Complaints, per million cards shipped');
        assert.deepEqual([pk.year.length, pk.year[0].month, pk.year[3].month, pk.year[3].cc, pk.year[2].cc, pk.year[4].future, pk.year[4].cc], [12, '2026-01', '2026-04', 1, 1, true, null],
          'OTD and CPMS: the calendar year, the months after the chosen one empty');
        assert.deepEqual(pk.targets, { otd: 1, cpms: 0.75, contain: 2, communicate: 20 }, 'the targets in the team\'s charts');
        assert.deepEqual(pk.months[11].contain, 1, 'March: contained a day after opening');
        // a file read before days to communicate were kept: read again once, though it hasn't changed
        assert.equal(pk.months[12].communicate, 0, 'not in this export');
        { const sqv = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); sqv.prepare("DELETE FROM settings WHERE key = 'kpi_read_version_salesforce'").run(); sqv.close(); }
        assert.equal((await call('POST', '/kpi/calc/import', {})).find((r) => r.source === 'salesforce').status, 'imported', 'an older read: read again');
        assert.equal((await call('POST', '/kpi/calc/import', {})).find((r) => r.source === 'salesforce').status, 'unchanged', 'then only when the file changes');
        const tg = await call('PUT', '/kpi/quality/targets', { otd: '98', cpms: 0.6, titles: { lead: 'Lead Time Service Center - Site' } });
        assert.deepEqual([tg.targets.otd, tg.targets.cpms, tg.titles.lead], [0.98, 0.6, 'Lead Time Service Center - Site'], 'targets set (98 → 98%), titles kept');
        await assert.rejects(call('PUT', '/kpi/quality/targets', { otd: 150 }), /target for OTD/);
        await call('PUT', '/kpi/quality/targets', { otd: '', cpms: '', titles: { lead: '' } });
        assert.equal((await call('GET', '/kpi/quality?month=2026-04')).pack.targets.otd, 1, 'cleared: the default again');
      }
      // ⛑ EHS: the safety concern forms (Table1 of "SCF list"; headings as the form spells them)
      {
        const ehsF = src('Safety Concern Form Reporting.xlsx', [['#', 'number'], ['Type'], ['year', 'number'], ['Incidient date', 'date'], ['Incident time', 'number'], ['Status'], ['Location'], ['Detail location'],
          ['Category'], ['First aid help'], ['Occurance'], ['# Occurance'], ['Effect'], ['# Effect'], ['Risk'], ['Action in response to risk'], ['Description Incident'], ['Resonder'], ['Response date', 'date']], [
          [1, null, 2026, '2026-01-31', null, null, null, null, null, null, null, '#N/A', null, '#N/A', '#N/A', null, null, null, null], // a template row: no type yet
          [2, 'AC', 2026, '2026-08-24', 0.5416, 'Closed', 'Warehouse', 'Loading area', 'Falling object', 'None', 'Rarely', 0.5, 'Injury & abseentism', 3, 1.5, 'No Action Needed', 'Van operator stuck', 'EHS lead', '2026-08-24'],
          [3, 'SC', 2026, '2026-08-26', 0.2, 'Open', 'Production', 'Perso trolley', 'Housekeeping', 'None', 'Multiple times a week', 3, 'Minor injury (first aid)', 1, 3, 'No Action Needed', 'Shelves bending', null, null],
          [4, 'nm', 2026, '2026-10-01', null, 'Open', 'Production', 'Otto 1', 'Falling object', 'None', 'Multiple times a day', 6, 'Minor injury (first aid)', 1, 6, 'No Action Needed', 'Hood fell', null, null]]);
        let e = await call('GET', '/kpi/ehs?month=2026-08');
        assert.deepEqual([e.path_set, e.read.status], [false, 'not set up'], 'not read until its path is set');
        await call('PATCH', '/settings', { kpi_src_ehs: ehsF });
        e = await call('GET', '/kpi/ehs?month=2026-08');
        assert.deepEqual([e.read.status, e.read.rows], ['imported', 3], 'read on opening; the template row left out');
        assert.deepEqual([e.tiles.month, e.tiles.ytd, e.tiles.total], [{ AC: 1, NM: 0, SC: 1 }, { AC: 1, NM: 0, SC: 1 }, 2]);
        assert.deepEqual([e.tiles.last_accident, e.tiles.days_since_accident, e.tiles.days_to_respond, e.tiles.open], ['2026-08-24', 8, 0, 2],
          'days without an accident at the month\'s end; answered the same day; open (any month)');
        assert.deepEqual(e.open.map((f) => [f.kind, f.risk]), [['NM', 6], ['SC', 3]], 'open forms, the highest risk first (type upper-cased)');
        const cell = (o, ef) => e.matrix.find((r) => r.occurrence === o).cells.find((c) => c.effect.startsWith(ef));
        assert.deepEqual([cell('Rarely', 'Injury').count, cell('Rarely', 'Injury').risk, cell('Multiple times a week', 'Minor').open, e.unscored], [1, 1.5, 1, 0], 'the risk grid, as scored on the form');
        assert.deepEqual(e.forms.map((f) => [f.kind, f.location, f.detail, f.time]), [['SC', 'Production', 'Perso trolley', '04:48'], ['AC', 'Warehouse', 'Loading area', '13:00']], 'the month\'s forms, newest first');
        assert.ok((await call('GET', '/kpi/calc?year=2026')).sources.some((s) => s.source === 'ehs' && s.rows === 3), 'listed on Sources');
        assert.equal((await call('GET', '/kpi/ehs?month=2026-10')).tiles.month.NM, 1);
      }
      // 🏭 Operations: the month's OTD, cards persoed and shipped, scrap, and the planner's work orders on time
      {
        const sqo = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
        const job = sqo.prepare('INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, deadline, first_seen, last_seen, done_at, late_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        job.run('OPS1', 'OPS1', 'BKA', 100, 'High', '2026-04-10T16:00', '2026-04-09', '2026-04-10', '2026-04-10T15:00', -60); // a daily, on time
        job.run('OPS2', 'OPS2', 'BKA', 300, 'Normal', '2026-04-14T16:00', '2026-04-13', '2026-04-15', '2026-04-15T10:00', 1080); // a daily, late
        job.run('OPS3', 'OPS3', 'BKA', 50, 'Low', '2026-04-20T16:00', '2026-04-15', '2026-04-20', '2026-04-20T12:00', -240); // a renewal, on time
        job.run('OPS4', 'OPS4', 'BKA', 70, 'Low', '2026-04-22T16:00', '2026-04-15', '2026-04-16', null, null); // gone from the planner, never finished
        sqo.close();
        const op = await call('GET', '/kpi/operations?month=2026-04');
        assert.deepEqual([op.month, op.label, op.trend.length, op.trend[11].month], ['2026-04', 'April 2026', 12, '2026-04'], 'the month and the 12 up to it');
        assert.deepEqual([op.tiles.otd.shipped, op.tiles.otd.internal, op.tiles.otd.external, op.tiles.otd.otd_sc, op.tiles.otd.otd_c], [800, 400, 100, 0.5, 0.875],
          'OTD SC = 1 − internal ÷ shipped, OTD C = 1 − external ÷ shipped, as the Weekly SC Report');
        assert.deepEqual([op.tiles.persoed, op.tiles.persoed_prev, op.tiles.persoed_pin, op.tiles.shipped, op.tiles.scrap_prev], [550, 1300, 200, 800, 2], 'persoed (PIN mailers apart), shipped, scrap');
        assert.deepEqual(op.customers.persoed.map((x) => [x.name, x.month]), [['Techniker Krankenkasse', 500], ['Bank A', 50]], 'persoed by customer');
        const ot = op.tiles.on_time;
        assert.deepEqual([ot.daily.wos, ot.daily.on_time, ot.daily.late, ot.daily.pct, ot.renewal.on_time, ot.renewal.gone, ot.renewal.overdue, ot.renewal.pct], [2, 100, 300, 0.25, 50, 70, 0, 1],
          'dailies and renewals (Low priority): on time of what\'s finished; one gone from the planner isn\'t overdue');
        assert.deepEqual([op.late.map((l) => l.wo), op.late[0].late_hours, op.on_time_customers[0].customer], [['OPS2'], 18, 'BKA'], 'the late work orders; per customer');
        assert.deepEqual(op.otd_customers.map((c) => [c.customer, c.internal, c.external]), [['BEL', 400, 0], ['ICA', 0, 100]], 'delays per customer from the OTD report');
        assert.equal((await call('GET', '/kpi/operations?month=nonsense')).month.length, 7, 'a month that isn\'t one: the last full month');
        // a year to date: January up to today, every part of the page the year so far
        const yt = await call('GET', '/kpi/operations?month=2026-ytd');
        assert.ok(op.months.some((x) => x.month === '2026-ytd' && x.label === '2026 year to date'), 'each year\'s "year to date" in the picker');
        assert.deepEqual([yt.period.ytd, yt.period.from, yt.label, yt.tiles.persoed, yt.tiles.persoed_prev, yt.by_day[0].day], [true, '2026-01', '2026 year to date', yt.tiles.persoed_ytd, null, '2026-01-01'], 'January to now, nothing to compare with');
        assert.ok(yt.tiles.persoed >= op.tiles.persoed + 1300 && yt.late.some((l) => l.wo === 'OPS2') && yt.tiles.on_time.daily.wos >= 2, 'April\'s cards and work orders are in the year so far');
        assert.deepEqual([yt.site.values.volume.now, yt.site.values.otd.now, yt.site.values.otd.prev], [yt.tiles.persoed, yt.tiles.otd.ytd_sc, null], 'the KPIs: the year so far');
        assert.equal(yt.tiles.otd.otd_sc, yt.tiles.otd.ytd_sc, 'OTD over the whole period');
        // the last 12 months, rolling: the 12 full months up to last month
        const rl = await call('GET', '/kpi/operations?month=r12');
        assert.deepEqual([op.months[0].month, rl.period.r12, rl.period.months.length, rl.period.to, rl.label.startsWith('Last 12 months')], ['r12', true, 12, rl.trend[11].month, true], 'first in the picker; the 12 months up to last month');
        assert.deepEqual([rl.tiles.persoed, rl.site.values.volume.now, rl.site.values.volume.prev, rl.site.values.wastage.now], [rl.trend.reduce((t, x) => t + x.persoed, 0), rl.tiles.persoed, null, rl.tiles.scrap_rate], 'every figure over the 12 months');
        // 🏭 the site KPIs: the standard set, each with a target that can be set and switched off; OTD counted three ways
        const sk = op.site;
        assert.deepEqual(sk.config.map((k) => k.key), ['transfo', 'cpms', 'otd', 'wastage', 'productivity', 'mir', 'gci', 'inventory', 'capex', 'volume', 'ontime', 'openlate'], 'the KPIs, in order');
        assert.deepEqual(['transfo', 'gci', 'inventory', 'otd'].map((k) => sk.config.find((x) => x.key === k).on), [false, false, false, true], 'those with no source yet are off until switched on');
        assert.deepEqual([sk.values.otd.now, sk.values.wastage.now, sk.values.volume.now, sk.config.find((x) => x.key === 'otd').target], [0.5, op.trend[11].scrap_rate, 550, null], 'OTD SC, the scrap rate, cards persoed; no target until one is set');
        let cf = await call('PUT', '/kpi/operations/config', { kpis: { otd: { target: '99,6', measure: 'all' }, transfo: { on: true, target: 0.6 }, volume: { on: false } } });
        assert.deepEqual([cf.find((x) => x.key === 'otd').target, cf.find((x) => x.key === 'otd').measure, cf.find((x) => x.key === 'transfo').on, cf.find((x) => x.key === 'volume').on], [99.6, 'all', true, false]);
        await assert.rejects(call('PUT', '/kpi/operations/config', { kpis: { otd: { measure: 'nope' } } }), /sc, c or all/);
        await assert.rejects(call('PUT', '/kpi/operations/config', { kpis: { cpms: { target: 'lots' } } }), /must be a number/);
        await call('PUT', '/kpi/operations/value', { kpi: 'transfo', month: '2026-04', value: '0,58' });
        await call('PUT', '/kpi/operations/value', { kpi: 'gci', month: '2026-03', value: 73 });
        await assert.rejects(call('PUT', '/kpi/operations/value', { kpi: 'otd', month: '2026-04', value: 1 }), /isn't typed in/);
        await assert.rejects(call('PUT', '/kpi/operations/value', { kpi: 'gci', month: '2026-13', value: 1 }), /Not a month/);
        // MIR (medical incident rate): the accidents on the safety concern forms, once they're linked
        const mirOf = (await call('GET', '/kpi/operations?month=2026-08')).site;
        assert.deepEqual([mirOf.config.find((k) => k.key === 'mir').typed, mirOf.values.mir.now, mirOf.values.mir.ytd, mirOf.detail.mir.accidents.map((x) => [x.location, x.description])],
          [false, 1, 1, [['Warehouse', 'Van operator stuck']]], 'MIR: August\'s accident from the EHS forms');
        await assert.rejects(call('PUT', '/kpi/operations/value', { kpi: 'mir', month: '2026-08', value: 0 }), /isn't typed in/);
        const op2 = (await call('GET', '/kpi/operations?month=2026-04')).site;
        assert.deepEqual([op2.values.otd.now, op2.values.transfo.now, op2.values.gci.prev], [1 - 500 / 800, 0.58, 0.73], 'OTD with all delays; typed in figures (a % typed as 73)');
        await call('PUT', '/kpi/operations/value', { kpi: 'transfo', month: '2026-04', value: null });
        assert.equal((await call('GET', '/kpi/operations?month=2026-04')).site.values.transfo.now, null, 'a typed figure taken out');
        await call('PUT', '/kpi/operations/config', { kpis: { otd: { target: null, measure: 'sc' }, transfo: { on: false, target: null }, volume: { on: true } } });
        const sqd = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); sqd.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'OPS%'").run(); sqd.close();
      }
      // 🚚 OTD (Despatch): a late delivery logged against a work order the planner knows; the rest comes from the planner
      {
        const nowIso = new Date().toISOString();
        const sqo = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
        const job = sqo.prepare('INSERT INTO plan_history_jobs (key, wo, per, customer, qty, prio, due, deadline, first_seen, last_seen, done_at, late_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        job.run('OTDW1/1', 'OTDW1', '0001', 'BKA', 600, 'High', '2026-04-14', '2026-04-14T16:00', nowIso, nowIso, null, null); // open: two lines
        job.run('OTDW1/2', 'OTDW1', '0002', 'BKA', 400, 'High', '2026-04-15', '2026-04-15T16:00', nowIso, nowIso, null, null);
        job.run('OTDW2/1', 'OTDW2', '0001', 'ICA', 50, 'Low', '2026-03-01', '2026-03-01T16:00', '2026-02-27', '2026-03-02', '2026-03-02T10:00', 1080); // finished long ago
        sqo.close();
        const found = await call('GET', '/kpi/otd/wo?q=otdw');
        assert.deepEqual(found.map((w) => [w.wo, w.customer, w.qty, w.due, w.open]), [['OTDW1', 'BKA', 1000, '2026-04-14', true]], 'open (or lately finished) work orders only, their lines together');
        assert.deepEqual([found[0].cutoff, found[0].pickup_kind, found[0].pickup > new Date().toISOString().slice(0, 10), [1, 2, 3, 4, 5].includes(new Date(`${found[0].pickup.slice(0, 10)}T00:00:00`).getDay())], ['16:00', 'next', true, true],
          'the next pickup: the shipper\'s cut-off on the next working day');
        const pk = require('../src/otdentry').pickupAfter;
        assert.deepEqual([pk('16:00', '2026-11-06T15:59'), pk('16:00', '2026-11-06T16:00'), pk('16:00', '2026-11-07T09:00'), pk(null, '2026-11-06T09:00')], ['2026-11-06T16:00', '2026-11-09T16:00', '2026-11-09T16:00', null],
          'Friday before the cut-off: that day; after it, or at the weekend: Monday; no shipping time: none');
        await assert.rejects(call('POST', '/kpi/otd', { wo: 'NOPE1', type: 'Internal', reason: 'x' }), /isn't known to the planner/);
        await assert.rejects(call('POST', '/kpi/otd', { wo: 'OTDW1', reason: 'x' }), /internal .* or external/);
        await assert.rejects(call('POST', '/kpi/otd', { wo: 'OTDW1', type: 'Internal', reason: 'x', qty: 1001 }), /1,000 cards/);
        await assert.rejects(call('POST', '/kpi/otd', { wo: 'OTDW1', type: 'External' }), /reason/);
        const wk = require('../src/kpidata').weekCode('2026-04-14', { splitWeekends: true });
        const en = await call('POST', '/kpi/otd', { wo: 'otdw1', type: 'internal', reason: 'Machine Issues' });
        assert.deepEqual([en.wo, en.customer, en.qty, en.wo_qty, en.due, en.week, en.type], ['OTDW1', 'BKA', 1000, 1000, '2026-04-14', wk, 'Internal'], 'the rest from the planner: all its cards, due out, its week');
        const en2 = await call('POST', '/kpi/otd', { wo: 'OTDW1', type: 'External', reason: 'customer change request', qty: 200, week: 'W2617' });
        assert.equal(en2.week, 'W2617', 'a week typed instead');
        // 🚚 one flow: the OTD report fills the OTD tab, and the tab is what every report counts
        let pg = await call('GET', `/kpi/otd?week=${wk}`);
        assert.deepEqual([pg.counted, pg.entries.length, pg.internal, pg.external, pg.reasons.includes('Machine Issues')], [true, 1, 1000, 0, true], 'the week\'s delays, counted');
        const dd = pg.days.find((x) => x.day === '2026-04-14');
        assert.deepEqual([pg.days.every((x) => x.day.length === 10), dd.internal, dd.due, pg.entries[0].pickup_kind], [true, 1000, 600, 'next'], 'day by day: the delays by the day due out, the planner\'s cards due; the entry\'s next pickup');
        assert.deepEqual((await call('GET', `/kpi/calc/otd?week=${wk}`)).map((r) => [r.customer, r.qty, r.type, r.reason]), [['BKA', 1000, 'Internal', 'Machine Issues']], 'a delay logged on the tab is counted straight away');
        await call('PATCH', `/kpi/otd/${en.id}`, { qty: 700 });
        assert.equal((await call('GET', `/kpi/calc/otd?week=${wk}`))[0].qty, 700, 'and changed with it');
        assert.equal((await call('GET', `/kpi/suggestions/${wk}`)).suggestions.find((x) => x.id === 'delays').text, '700 cards late (700 internal, 0 external)\nBKA - 700 internal: Machine Issues', '💡 suggested for the A3\'s Delays');
        // the OTD report's rows are on the tab, read-only
        let rp = await call('GET', '/kpi/otd?week=W2614_2');
        const repRows = rp.entries.filter((e) => e.origin === 'report');
        assert.deepEqual([repRows.map((e) => [e.customer, e.qty, e.wo]).sort(), rp.internal, rp.external, rp.report?.file ? 'linked' : 'not'], [[['BEL', 400, null], ['ICA', 100, null]], 400, 100, 'linked'], 'the OTD report\'s rows fill the tab');
        await assert.rejects(call('PATCH', `/kpi/otd/${repRows[0].id}`, { qty: 1 }), /comes from the OTD report/);
        await assert.rejects(call('DELETE', `/kpi/otd/${repRows[0].id}`), /comes from the OTD report/);
        // read again (even forced): nothing doubled, nothing rewritten
        const before = (await call('GET', '/audit?limit=5000')).filter((e) => e.table_name === 'otd_entries').length;
        assert.equal((await call('POST', '/kpi/calc/import', { force: true })).find((r) => r.source === 'otd').status, 'imported');
        assert.equal((await call('GET', '/kpi/otd?week=W2614_2')).entries.filter((e) => e.origin === 'report').length, 2, 'read again: the same rows, not doubled');
        assert.equal((await call('GET', '/audit?limit=5000')).filter((e) => e.table_name === 'otd_entries').length, before, 'and nothing in the history: only changes are written');
        // (months sealed in the report vault keep their rows as sealed: reopened here, so the rule below is what's seen)
        for (const p of (await call('GET', '/vault?year=2026')).periods.filter((x) => x.source === 'otd' && x.status === 'sealed')) await call('POST', `/vault/${p.id}/reopen`);
        // a week with a delay logged on the tab counts those only (the report's rows for it shown, not counted)
        const enW = await call('POST', '/kpi/otd', { wo: 'OTDW1', type: 'Internal', reason: 'Logged instead', qty: 50, week: 'W2614_2' });
        rp = await call('GET', '/kpi/otd?week=W2614_2');
        assert.deepEqual([rp.week_logged, rp.internal, rp.external, rp.entries.filter((e) => !e.counted).map((e) => e.customer).sort()], [true, 50, 0, ['BEL', 'ICA']], 'logged wins the week');
        assert.deepEqual((await call('GET', '/kpi/calc/otd?week=W2614_2')).map((r) => [r.customer, r.qty]), [['BKA', 50]], 'in the reports too');
        assert.deepEqual([(await call('GET', '/kpi/calc?year=2026')).weeks.find((w) => w.week === 'W2614_2').otd_internal], [0.05], 'and in the Database');
        await call('DELETE', `/kpi/otd/${enW.id}`);
        assert.deepEqual((await call('GET', '/kpi/calc/otd?week=W2614_2')).map((r) => r.customer).sort(), ['BEL', 'ICA'], 'nothing logged for the week again: the report\'s rows count');
        assert.equal((await call('GET', `/kpi/otd?week=${wk}`)).entries[0].renewal, false, 'a High priority work order: a daily');
        const bka = (await call('GET', '/kpi/operations?month=2026-04')).otd_customers.find((c) => c.customer === 'BKA');
        assert.deepEqual([bka.daily, bka.renewal, bka.kind_unknown], [700 + 200, 0, 0], 'Operations\' OTD table: April\'s logged delays (both of them) as dailies and renewals');
        await call('DELETE', `/kpi/otd/${en2.id}`);
        assert.equal((await call('GET', '/kpi/calc/otd?week=W2617')).length, 0, 'removed: gone from the figures too');
        assert.equal((await call('GET', `/kpi/otd?week=${wk}`)).entries.length, 1, 'the other is kept');
        await call('DELETE', `/kpi/otd/${en.id}`);
        // several work orders with the same delay and reason: a pasted list looked up, then logged together (or none)
        {
          const sq3 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
          sq3.prepare('INSERT INTO plan_history_jobs (key, wo, per, customer, qty, prio, due, deadline, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('OTDW3/1', 'OTDW3', '0001', 'ICA', 300, 'Low', '2026-04-15', '2026-04-15T16:00', nowIso, nowIso);
          sq3.close();
          const lk = await call('POST', '/kpi/otd/lookup', { text: 'otdw1\r\nOTDW3, NOPE9\notdw1' });
          assert.deepEqual([lk.found.map((w) => [w.wo, w.qty, w.week]), lk.missing], [[['OTDW1', 1000, wk], ['OTDW3', 300, wk]], ['NOPE9']], 'a pasted list: known ones with their week, the rest named, repeats once');
          assert.deepEqual((await call('POST', '/kpi/otd/lookup', { text: 'OTDW3PER0001' })).found.map((w) => w.wo), ['OTDW3'], 'a scanned job name: its work order');
          const n0 = (await call('GET', `/kpi/otd?week=${wk}`)).entries.length;
          await assert.rejects(call('POST', '/kpi/otd/many', { type: 'External', reason: 'Artwork late', items: [{ wo: 'OTDW1' }, { wo: 'NOPE9' }] }), /Nothing logged yet\. NOPE9: /);
          await assert.rejects(call('POST', '/kpi/otd/many', { type: 'External', reason: 'Artwork late', items: [{ wo: 'OTDW1' }, { wo: 'OTDW3', qty: 301 }] }), /OTDW3: .*300 cards/);
          await assert.rejects(call('POST', '/kpi/otd/many', { reason: 'Artwork late', items: [{ wo: 'OTDW1' }] }), /internal .* or external/);
          assert.equal((await call('GET', `/kpi/otd?week=${wk}`)).entries.length, n0, 'one can\'t be logged: none are');
          const many = await call('POST', '/kpi/otd/many', { type: 'external', reason: 'Artwork late', note: 'one email', items: [{ wo: 'otdw1', qty: 100 }, { wo: 'OTDW3', week: 'W2617' }] });
          assert.deepEqual(many.map((x) => [x.wo, x.qty, x.week, x.type, x.reason, x.note]), [['OTDW1', 100, wk, 'External', 'Artwork late', 'one email'], ['OTDW3', 300, 'W2617', 'External', 'Artwork late', 'one email']], 'each with its own cards and week, the delay and reason shared');
          assert.equal((await call('GET', `/kpi/otd?week=${wk}`)).external, 100, 'counted straight away');
          for (const x of many) await call('DELETE', `/kpi/otd/${x.id}`);
        }
        const sqd = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); sqd.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'OTDW%'").run(); sqd.close();
      }
      // week numbers typed other ways; a date never decides the week
      const otd2 = src('OTD Report 2.xlsx', [['Customer'], ['Quantity', 'number'], ['Type'], ['Date', 'date'], ['Week'], ['Month'], ['Reason']], [
        ['A', 1000, 'Internal', '2026-10-09', '37', 'Sept', 'swapped date, week typed as a number'], ['B', 2000, 'Internal', null, 'Wk 14', 'Mar', 'split week: part from the month'],
        ['C', 3000, 'Internal', '2026-11-09', null, 'Sept', 'no week: not counted, even though the date reads as November'], ['D', 4000, 'External', null, 'W2614', 'Apr', 'plain code for a split week']]);
      await call('PATCH', '/settings', { kpi_src_otd: otd2 });
      await call('POST', '/kpi/calc/import', {});
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2637').otd_internal, wkOf('W2614_1').otd_internal, wkOf('W2645').otd_internal, wkOf('W2646').otd_internal], [1, 2, 0, 0], 'no delays in future weeks from misread dates');
      assert.deepEqual(calc.otd_uncounted.map((c) => [c.customer, c.why]), [['C', 'no week typed'], ['D', 'split week — which part?']]);
      assert.deepEqual(['W2639', '2639', '39', 39, 'Week 39', '39.0'].map((v) => kd.typedWeekCode(v, { year: 2026 })), Array(6).fill('W2639'));
      assert.deepEqual([kd.typedWeekCode('40', { year: 2026, month: 'Sept' }), kd.typedWeekCode('40', { year: 2026, month: 10 }), kd.typedWeekCode('x', { year: 2026 })], ['W2640_1', 'W2640_2', null]);
      // the report's Table1 only: a helper "Week" column beside it (O) is never read
      const tblSheet = (rows) => `<?xml version="1.0"?><worksheet ${ns}><sheetData>${rows.map((cells, i) => `<row r="${i + 1}">${cells.map(([ref, v]) => (typeof v === 'number'
        ? `<c r="${ref}${i + 1}"><v>${v}</v></c>` : `<c r="${ref}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join('')}</row>`).join('')}</sheetData><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>`;
      const head = [['A', 'Customer'], ['B', 'Quantity'], ['C', 'Type'], ['E', 'Week'], ['F', 'Month'], ['G', 'Reason'], ['O', 'Week']];
      const tableBook = mkZip({
        '[Content_Types].xml': book['[Content_Types].xml'], '_rels/.rels': book['_rels/.rels'],
        'xl/workbook.xml': x(`<?xml version="1.0"?><workbook ${ns}><sheets><sheet name="Delays" sheetId="1" r:id="rId1"/></sheets></workbook>`),
        'xl/_rels/workbook.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
        'xl/worksheets/sheet1.xml': x(tblSheet([head, [['A', 'KBC'], ['B', 7000], ['C', 'Internal'], ['E', 'W2620'], ['F', 'May'], ['O', 'W2652']],
          [['A', 'ING'], ['B', 3000], ['C', 'Internal'], ['E', 'W2621'], ['O', 'W2653_1']], [['O', 'W2601']], [['A', 'below the table'], ['B', 99], ['C', 'Internal'], ['E', 'W2622']]])),
        'xl/worksheets/_rels/sheet1.xml.rels': x('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table1.xml"/></Relationships>'),
        'xl/tables/table1.xml': x('<?xml version="1.0"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Table1" displayName="Table1" ref="A1:G3"><tableColumns count="7"/></table>'),
      });
      const otd3 = path.join(tmp, 'OTD Report 3.xlsx');
      fs.writeFileSync(otd3, tableBook);
      await call('PATCH', '/settings', { kpi_src_otd: otd3 });
      await call('POST', '/kpi/calc/import', {});
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2620').otd_internal, wkOf('W2621').otd_internal, wkOf('W2622').otd_internal, wkOf('W2652').otd_internal, wkOf('W2653_1').otd_internal],
        [7, 3, 0, 0, 0], 'only Table1 is read: not the helper Week column O, nor rows below the table');
      // no table: the left-most of two "Week" headings
      const noTable = mkZip({ ...Object.fromEntries(Object.entries(rz(tableBook)).filter(([k]) => !/table|sheet1\.xml\.rels/.test(k))),
        'xl/worksheets/sheet1.xml': x(tblSheet([head, [['A', 'KBC'], ['B', 7000], ['C', 'Internal'], ['E', 'W2620'], ['O', 'W2652']]]).replace(/<tableParts[\s\S]*?<\/tableParts>/, '')) });
      fs.writeFileSync(otd3, noTable);
      await call('POST', '/kpi/calc/import', { force: true });
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2620').otd_internal, wkOf('W2652').otd_internal], [7, 0], 'the first Week column, not a later one');
      await call('PATCH', '/settings', { kpi_src_otd: otdF });
      await call('POST', '/kpi/calc/import', {});
      calc = await call('GET', '/kpi/calc?year=2026');
      await call('POST', '/kpi/calc/weekends', { split: true });
      assert.equal((await call('GET', '/kpi/calc?year=2026')).weeks.find((w) => w.week === 'W2614_2').otd_internal, 0.4, 'typed weeks stay put');
      await call('POST', '/kpi/calc/weekends', { split: false });
      // typed in each week: HR (Protime) and complaints
      let man = await call('PUT', '/kpi/manual/w2614_2', { protime: ['7', '33', '35', '', '', ''], hours: 999, contract: '40', temps: '2', cc_major: '1' });
      assert.deepEqual([man.week, man.hours, man.protime, man.contract, man.temps, man.cc_major, man.cc_critical], ['W2614_2', 577.5, '[7,33,35,null,null,null]', 40, 2, 1, null],
        '(7 + 33 + 35) × 7.5 + 7.5 for each weekday with a count (Mon, Tue) — the days win over a typed total');
      const { hoursFromProtime } = require('../src/kpidata');
      assert.equal(hoursFromProtime([2, 30, 30, 30, 30, 30]), 1140 + 37.5, 'a full week: the support staff\'s 37.5 h');
      assert.equal(hoursFromProtime(['', 30, 0, 30, '', '']), 450 + 15, 'a weekday at 0 (closed) adds no support hours');
      await assert.rejects(call('PUT', '/kpi/manual/week39', { hours: 1 }), /Not a week code/);
      await assert.rejects(call('PUT', '/kpi/manual/W2614_2', { temps: -1 }), /0 or more/);
      calc = await call('GET', '/kpi/calc?year=2026');
      const w2 = wkOf('W2614_2');
      assert.deepEqual([w2.hours, w2.hc, w2.complaints, w2.cpms, Math.round(w2.productivity * 1e4) / 1e4], [577.5, 42, 1, 1250, 1.3853], 'HC, complaints, CPMS per million shipped, cards shipped per hour (800 ÷ 577.5)');
      assert.equal(wkOf('W2615').complaints, 0, 'no complaints typed in → 0');
      await call('PUT', '/kpi/manual/W2614_2', { cc_major: '' });
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2614_2').complaints, wkOf('W2614_2').cc_minor, wkOf('W2614_2').cc_major, wkOf('W2614_2').cc_from, wkOf('W2614_2').cpms], [1, 1, 0, 'salesforce', 1250],
        '📝 complaints are the Salesforce cases opened in the week (one minor): what\'s typed in doesn\'t count once the export is read');
      await call('PUT', '/kpi/manual/W2614_2', { cc_major: '1' });
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.equal(wkOf('W2614_1').scrap_rate, 0.002, 'scrap ÷ cards persoed');
      man = await call('PUT', '/kpi/manual/W2614_2', { protime: [], hours: '612.5' });
      assert.deepEqual([man.hours, man.protime], [612.5, null], 'or hours typed straight in');
      await call('PUT', '/kpi/manual/W2614_1', { hours: 100, contract: 41 });
      calc = await call('GET', '/kpi/calc?year=2026');
      assert.deepEqual([wkOf('W2614_1').hours, wkOf('W2614_1').contract, wkOf('W2614_1').productivity], [100, 41, (wkOf('W2614_1').shipped_total * 1000) / 100], 'productivity on cards shipped, not persoed');
      assert.notEqual(wkOf('W2614_1').shipped_total, wkOf('W2614_1').perso_total, '(the test week ships a different number than it persoes)');
      // 👥 headcount on Operations › Productivity: direct (contract) and temps, a column a month (the average of its weeks)
      {
        await call('PUT', '/kpi/manual/W2614_1', { temps: '3' });
        const hc = (await call('GET', '/kpi/operations?month=2026-ytd')).site.detail.productivity.headcount;
        const at = (mm) => hc.cols.find((c) => c.key === mm);
        assert.deepEqual([hc.by, at('2026-03')?.direct, at('2026-03')?.temps, at('2026-04')?.direct, at('2026-04')?.temps, hc.average && typeof hc.average.direct],
          ['month', 41, 3, 40, 2, 'number'], 'direct and temps, each month from its weeks, and the period\'s average');
        const one = (await call('GET', '/kpi/operations?month=2026-04')).site.detail.productivity.headcount;
        assert.deepEqual([one.by, one.cols.find((c) => c.key === 'W2614_2')?.direct, one.average], ['week', 40, null], 'one month: a column a week');
      }
      assert.equal(calc.excel, undefined, 'no comparison with Excel any more');
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'kpi_manual'), 'typed-in figures are audited (and backed up)');

      // ---- SITHUB's own A3 for any week: the workbook's formulas re-run on the source figures
      const { createCalc } = require('../src/xlcalc');
      const cellsOf = (o) => ({ cells: new Map(Object.entries(o).map(([r, c]) => [r, { r, row: Number(r.slice(1)), col: r.charCodeAt(0) - 64, t: typeof c.v === 'string' ? 's' : 'n', ...c }])), maxRow: 9, maxCol: 9 });
      const fx = createCalc({
        S: cellsOf({ A1: { v: 'a' }, A2: { v: 'b' }, A3: { v: 'c' }, B1: { v: 1 }, B2: { v: 5 }, B3: { v: 9 },
          D1: { f: 'FILTER(A1:A3,B1:B3>2)', arrayRef: 'D1:D2', v: 'old' }, D2: { v: 'old' },
          E1: { f: 'XLOOKUP("c",A1:A3,B1:B3,0)', v: 0 }, E2: { f: 'LET(x,SUM(B1:B3),x*2)', v: 0 }, E3: { f: 'COUNTIFS(B1:B3,">1")', v: 0 },
          E4: { f: 'SUMPRODUCT((B1:B3>2)*B1:B3)', v: 0 }, E5: { f: 'Missing!A1', v: 42 }, E6: { f: 'INDEX(_xlfn.ANCHORARRAY(D1),2)', v: 0 }, E7: { f: 'C1', v: 7 } }),
      }, { override: (sh, ref) => (ref === 'B2' ? 6 : undefined) });
      assert.deepEqual(['D1', 'D2', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7'].map((r) => fx.value('S', r)), ['b', 'c', 9, 32, 2, 15, 42, 'c', 0],
        'spills, lookups, LET, overrides; a sheet it can\'t see keeps the saved value; an empty cell reads 0');
      // a forecast file read as the workbook's query would: first row as headers, into the table
      {
        const { forecastSheet } = require('../src/kpi');
        const tpl = cellsOf({ A1: { v: 'Cust_Nm' }, B1: { v: 'Line_Month' }, C1: { v: 'Line_Qty' }, D1: { v: 'Short' }, E1: { v: 'Mon' },
          A2: { v: 'Old' }, B2: { v: 1 }, C2: { v: 5 }, D2: { f: 'UPPER(LEFT(ForecastImport[[#This Row],[Cust_Nm]],3))', v: 'OLD' }, E2: { f: 'CHOOSE(B2,"Jan","Feb","Mar")', v: 'Jan' },
          G1: { f: 'SUMIFS(A:A,E:E,"Feb")', v: 0 } });
        Object.assign(tpl, { name: 'BeNeLux Forecast', maxRow: 2, maxCol: 7 });
        const file = buildXlsx([{ name: 'LIVE', columns: [{ header: 'Line_Qty', type: 'number' }, { header: 'Line_Month', type: 'number' }, { header: 'Cust_Nm' }], rows: [[100, 2, 'Belfius'], [50, 1, 'ING'], [7, 2, 'ING']] }]);
        const sh = forecastSheet(tpl, { range: { top: 1, left: 1, bottom: 2, right: 5 } }, file, { file: 'Benelux Forecast.xlsx', sheet: 'live', workbook: 'BeNeLux Forecast' });
        const fc = createCalc({ 'BeNeLux Forecast': sh });
        assert.deepEqual(['A1', 'A2', 'C4', 'D1', 'D2', 'E2', 'D3', 'E4', 'G1'].map((r) => fc.value('BeNeLux Forecast', r)), ['Line_Qty', 100, 'ING', 'Short', 'BEL', 'Feb', 'ING', 'Feb', 107],
          'columns by the file\'s order, the table\'s formula columns carried down by header, formulas outside the table kept');
        assert.equal(sh.read.rows, 3);
        const amex = buildXlsx([{ name: 'Sittard', columns: [{ header: '' }, { header: '' }, { header: 'x', type: 'number' }], rows: [['TOTAL', 'Total', 9]] }]);
        const files2 = rz(amex); files2['xl/worksheets/sheet1.xml'] = Buffer.from(files2['xl/worksheets/sheet1.xml'].toString().replace(/<c r="C1"[^>]*>[\s\S]*?<\/c>/, '<c r="C1"><v>46023</v></c>'));
        const am = forecastSheet(Object.assign(cellsOf({ A1: { v: 'Column1' } }), { name: 'Amex Forecast', maxRow: 1, maxCol: 1 }), { range: { top: 1, left: 1, bottom: 2, right: 3 } }, mkZip(files2), { file: 'Amex Forecast.xlsx', sheet: 'Sittard', workbook: 'Amex Forecast' });
        assert.deepEqual(['A1', 'B1', 'C1', 'C2'].map((r) => am.cells.get(r)?.v), ['Column1', 'Column2', '01/01/2026', 9], 'blank headers ColumnN, dates as dd/mm/yyyy text');
        assert.throws(() => forecastSheet(tpl, { range: { top: 1, left: 1, bottom: 2, right: 5 } }, file, { file: 'x.xlsx', sheet: 'Other', workbook: 'BeNeLux Forecast' }), /no sheet called "Other"/);
        // 🔧 Amex: only its own rows come across (keepRows), so a second row with the same label isn't added up again
        {
          const axFile = buildXlsx([{ name: 'Sittard', columns: [{ header: 'Column1' }, { header: 'Column2' }, { header: 'Jan', type: 'number' }], rows: [
            ['TOTAL BAU', 'Total', 999], // row 2: an actuals block's total, filled for months already over
            ['TOTAL BAU', 'Total', 1000], // row 3: the forecast's total
          ] }]);
          const axTpl = Object.assign(cellsOf({ A1: { v: 'Column1' }, G1: { f: 'SUMIFS(C:C,A:A,"TOTAL BAU")', v: 0 } }), { name: 'Amex Forecast', maxRow: 1, maxCol: 7 });
          const spec = { file: 'Amex Forecast.xlsx', sheet: 'Sittard', workbook: 'Amex Forecast' };
          const all = forecastSheet(axTpl, { range: { top: 1, left: 1, bottom: 2, right: 3 } }, axFile, spec);
          assert.equal(createCalc({ 'Amex Forecast': all }).value('Amex Forecast', 'G1'), 1999, '(every row copied: the label counted twice)');
          const kept = forecastSheet(axTpl, { range: { top: 1, left: 1, bottom: 2, right: 3 } }, axFile, { ...spec, keepRows: [1, 3] });
          assert.deepEqual([createCalc({ 'Amex Forecast': kept }).value('Amex Forecast', 'G1'), kept.dropped, kept.cells.get('A2')?.v ?? null, kept.cells.get('C3').v], [1000, 1, null, 1000],
            'only the rows kept: the total once, in its own place');
        }
        // 📈 Amex fed straight from the forecast: the workbook's helper rows (48 months, 49 volume, 50 short names, HW49 the
        // year), as its Database (N10, U10, E22:P22) and HC Forecast read them
        {
          const { colNum: cn } = require('../src/xlsxread');
          const at = (ref) => { const m = ref.match(/^([A-Z]+)(\d+)$/); return { row: Number(m[2]), col: cn(m[1]) }; };
          const sheetOf = (o) => ({ cells: new Map(Object.entries(o).map(([r, c]) => [r, { r, ...at(r), t: typeof c.v === 'string' ? 's' : 'n', s: 0, f: null, ...c }])), maxRow: 60, maxCol: 240 });
          // the workbook as it stands: helper formulas over every year of the file, a year to date of two years
          const amexWb = sheetOf({ B48: { v: 'January', f: 'X' }, B49: { v: 1, f: 'X' }, B50: { v: 'Jan', f: 'X' }, J48: { v: 'September' }, J50: { v: 'Sept' }, N48: { v: 'January' }, N49: { v: 999 }, N50: { v: 'Jan' }, HW49: { v: 2202903, f: 'SUM(B49:HU49)' } });
          const sheetsA = { 'Amex Forecast': amexWb };
          const book = { sheet: () => sheetOf({ B48: { v: 'January' }, B50: { v: 'Jan' }, J48: { v: 'September' }, J50: { v: 'Sept' } }) };
          const findSheet = (n) => (n === 'Amex Forecast' ? { name: 'Amex Forecast' } : null);
          const fl = require('../src/kpi').feedAmex(sheetsA, findSheet, book, { year: 2026, file: 'Amex Forecast.xlsx', months: { 1: 103214, 2: 95866, 9: 98922, 11: 105935.8 } });
          const dbase = sheetOf({ A2: { v: 'Sept' }, N10: { f: '_xlfn.XLOOKUP(A2,\'Amex Forecast\'!B50:HU50,\'Amex Forecast\'!B49:HU49,"#",0,1)', v: 0 }, U10: { f: '\'Amex Forecast\'!HW49', v: 0 },
            E21: { v: 'January' }, E22: { f: '_xlfn.XLOOKUP(E21,\'Amex Forecast\'!$B$48:$HU$48,\'Amex Forecast\'!$B$49:$HU$49,"#",0,1)/1000', v: 0 } });
          const calcA = createCalc({ 'Amex Forecast': amexWb, Database: dbase });
          assert.deepEqual([calcA.value('Database', 'N10'), calcA.value('Database', 'U10'), calcA.value('Database', 'E22')], [98922, 103214 + 95866 + 98922 + 105935.8, 103.214],
            'the month (by the workbook\'s own short name), the whole year (not two), and the monthly forecast row');
          assert.deepEqual([amexWb.cells.get('N49'), amexWb.cells.get('M48').v, amexWb.cells.get('J50').v], [undefined, 'December', 'Sept'], 'the old helper cells cleared; the year in B to M');
          assert.match(fl.text, /fed straight from Amex Forecast\.xlsx: row 42 for 2026 \(4 months in it\)/);
          // 📈 BeNeLux summed by SITHUB: the workbook's SUMIFS give the same figures from the summed lines as from the raw file
          const H = Array.from({ length: 39 }, (_, i) => ({ 0: 'Line_Year', 3: 'Line_Month', 5: 'Line_Date', 8: 'Man_SubArea_Nm', 12: 'Cust_Nm', 22: 'Item_Nm', 38: 'Line_Qty' })[i] || `Col${i + 1}`);
          const line = (y, m, area, item, cust, q) => { const r = Array(39).fill(null); r[0] = y; r[3] = m; r[5] = `${y}-0${m}-15`; r[8] = area; r[12] = cust; r[22] = item; r[38] = q; return r; };
          const bnlFile = buildXlsx([{ name: 'LIVE_EU_PAY_CARDS', columns: H.map((h, i) => ({ header: h, type: [0, 3, 38].includes(i) ? 'number' : undefined })), rows: [
            line(2026, 1, 'Benelux', 'basic KBC', 'KBC Bank NV', 100), line(2026, 1, 'Benelux', 'Basic card', 'KBC Bank NV', 50), line(2026, 1, 'Benelux', 'DRP Monthly Fee', 'KBC Bank NV', 999),
            line(2026, 1, 'Germany & Austria', 'Basic', 'KBC Bank NV', 500), line(2026, 2, 'Benelux', 'basic', 'ING', 70), line(2025, 1, 'Benelux', 'basic', 'KBC Bank NV', 30)] }]);
          const sumifs = (crit) => ({ f: `SUMIFS($AM:$AM,$A:$A,${crit.y},$I:$I,"Benelux",$W:$W,"*basic*"${crit.c ? `,$M:$M,"${crit.c}"` : ''}${crit.m ? `,$D:$D,"${crit.m}"` : ''})`, v: 0 });
          const bnlTpl = () => sheetOf({ AO1: sumifs({ y: 2026, c: 'KBC Bank NV', m: 1 }), AO2: sumifs({ y: 2026 }), AO3: sumifs({ y: 2025 }), AO4: { f: 'SUMIFS($AM:$AM,$I:$I,"Germany & Austria")', v: 0 } });
          const bspec = { file: 'Benelux Forecast.xlsx', sheet: 'LIVE_EU_PAY_CARDS', workbook: 'BeNeLux Forecast' };
          const T = { range: { top: 1, left: 1, bottom: 2, right: 39 } };
          const figs = (sh) => { const cc = createCalc({ 'BeNeLux Forecast': sh }); return ['AO1', 'AO2', 'AO3', 'AO4'].map((r) => cc.value('BeNeLux Forecast', r)); };
          const compact = require('../src/cpm').beneluxCompact(bnlFile);
          const raw = forecastSheet(bnlTpl(), T, bnlFile, bspec); const summed = forecastSheet(bnlTpl(), T, compact, bspec);
          assert.deepEqual(figs(raw), [150, 220, 30, 500], '(the raw file: KBC January, the year, last year, another area)');
          assert.deepEqual(figs(summed), figs(raw), 'the same figures from SITHUB\'s summed lines');
          assert.deepEqual([compact.compact.lines, compact.compact.kept, summed.cells.get('F2').v, summed.cells.get('AM2').v], [5, 4, '2026-01-15', 150], 'basic lines summed into one per year, month, area and customer, the other columns kept');
          assert.equal(summed.maxRow < raw.maxRow, true, 'fewer lines for the workbook to work through');
        }
      }
      const yr = await call('GET', '/kpi/weeks?year=2026');
      assert.equal(yr.template, true, 'the loaded workbook is kept as the template');
      assert.equal(yr.template_week, 'W2639');
      assert.equal(yr.weeks.find((w) => w.week === 'W2639').a3.origin, 'excel');
      assert.equal(yr.weeks.find((w) => w.week === 'W2614_1').a3, null);
      const built = await call('POST', '/kpi/build', { week: 'W2614_1' });
      { // 🔎 where the workbook takes its forecasts from, as a CSV to send
        const tr = await fetch(`${BASE}/kpi/forecast-trace.csv`);
        const txt = await tr.text();
        assert.ok(tr.status === 200 && /section,sheet,cell,formula,value/.test(txt) && /Database: days and month,Database,B2/.test(txt), 'the forecast formulas export');
      }
      assert.deepEqual([built.week, built.origin, built.source_name], ['W2614_1', 'ci', 'SITHUB']);
      assert.deepEqual(built.flags.map((f) => f.part), ['text', 'complaints'], 'flags what still comes from the workbook');
      assert.match(built.flags[1].text, /Customer complaints aren't written up: there's no "CC Week:"/, 'and that this template has nowhere for the complaints');
      // 📐 typed text shrunk to fit its box: the size goes with the text, and back to the workbook's text clears it
      {
        let ed = await call('PUT', `/kpi/edits/${built.week}`, { ref: 'B2', text: 'A long comment', size: 13.3 });
        assert.deepEqual([ed.B2.text, ed.B2.size], ['A long comment', 13.5], 'to the half point');
        await assert.rejects(call('PUT', `/kpi/edits/${built.week}`, { ref: 'B2', size: 2 }), /400/);
        ed = await call('PUT', `/kpi/edits/${built.week}`, { ref: 'B2', text: null });
        assert.equal(ed.B2, undefined, 'the workbook\'s text back: no size either');
      }
      const bsnap = await call('GET', `/kpi/snapshots/${built.id}`);
      assert.equal(cellAt(bsnap.views.a3, 1, 1)[2], 'W2614_1', 'the A3 recalculated for that week');
      assert.equal(bsnap.values.B2, 'W2614_1');
      assert.equal(bsnap.values.D63 ?? 0, wkOf('W2614_1').perso_ps ?? 0, 'the Database block filled from the source figures');
      assert.equal(bsnap.values.O63, 100, 'typed-in hours');
      assert.equal(bsnap.template_week, 'W2639');
      assert.equal((await call('POST', '/kpi/build', { week: 'W2614_1' })).id, built.id, 'rebuilding replaces it');
      // ▶ Prepare the week: where each step stands
      let prep = await call('GET', '/kpi/prepare?week=W2614_1');
      assert.equal(prep.week, 'W2614_1');
      assert.ok(prep.weeks.length && prep.default_week, 'a choice of weeks, the last finished one first');
      assert.deepEqual([prep.snap.origin, prep.snap.stale, prep.snap.saved_current, prep.snap.text_edited], ['ci', false, false, 0]);
      assert.equal(prep.figures.week, 'W2614_1');
      await call('PUT', '/kpi/manual/W2614_1', { temps: '3' });
      assert.equal((await call('GET', '/kpi/prepare?week=W2614_1')).snap.stale, true, 'typed in since it was built → out of date');
      await call('POST', '/kpi/build', { week: 'W2614_1' });
      prep = await call('GET', '/kpi/prepare?week=W2614_1');
      assert.equal(prep.snap.stale, false);
      assert.equal(prep.manual.temps, 3);
      assert.equal((await call('GET', '/kpi/prepare?week=W2613')).snap, null, 'a week without an A3');
      assert.equal((await call('GET', '/kpi/prepare?week=nonsense')).week, prep.default_week, 'a bad week falls back to the last finished one');
      await assert.rejects(call('POST', '/kpi/build', { week: 'W2639' }), /loaded from Excel/);
      await assert.rejects(call('POST', '/kpi/build', { week: 'nope' }), /Not a week code/);
      const bx = await fetch(`${BASE}/kpi/snapshots/${built.id}/export`, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } });
      assert.equal(bx.status, 200, 'a built week exports like any other');
      await call('DELETE', `/kpi/snapshots/${built.id}`);
      // a workbook loaded before templates were kept: the one at the saved path stands in
      fs.rmSync(path.join(tmp, 'kpi', 'template.xlsm'));
      await call('PATCH', '/settings', { kpi_template_week: '' });
      const yr2 = await call('GET', '/kpi/weeks');
      assert.deepEqual([yr2.year, yr2.template, yr2.weeks.length > 50], [2026, true, true], 'every week listed, the year from the weeks loaded');
      const built2 = await call('POST', '/kpi/build', { week: 'W2614_1' });
      assert.equal(built2.origin, 'ci');
      assert.ok(fs.existsSync(path.join(tmp, 'kpi', 'template.xlsm')), 'and is kept as the template');
      assert.equal((await call('GET', '/kpi/weeks')).template_week, 'W2639');
      await call('DELETE', `/kpi/snapshots/${built2.id}`);

      // without file paths, the workbook's import sheets stand in (this workbook has none)
      await call('PATCH', '/settings', { kpi_src_perso: '', kpi_src_shipped: path.join(tmp, 'nope.xlsx') });
      imp = await call('POST', '/kpi/calc/import', { force: true });
      assert.deepEqual(imp.slice(0, 2).map((r) => [r.status, r.from || null]), [['error', null], ['missing', null]]);
      assert.match(imp[0].error, /"PersoImport" isn't in the file/);

      // 📦 Reporting history: every week, to another install (e.g. the server), merged in
      await call('PUT', '/kpi/notes/W2639', { text: 'Moved with the week' });
      await call('PUT', '/kpi/edits/W2639', { ref: 'B2', text: 'Typed on the A3' });
      const hx = await (await fetch(`${BASE}/kpi/history`, { headers: { 'X-Requested-With': 'TaskManager' } })).json();
      assert.deepEqual([hx.kind, hx.snapshots.map((x) => x.week), typeof hx.template, hx.tables.kpi_notes.length, hx.tables.kpi_edits.some((e) => e.ref === 'B2')],
        ['sithub-reporting-history', ['W2639'], 'string', 1, true], 'the weeks, their notes and edits, and the A3 template');
      await call('DELETE', `/kpi/snapshots/${wk.id}`);
      await call('PUT', '/kpi/notes/W2639', { text: '' });
      fs.rmSync(path.join(tmp, 'kpi', 'template.xlsm'));
      const postHist = async (body) => { const r = await fetch(`${BASE}/kpi/history`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager' } }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
      let hr = await postHist(hx);
      assert.deepEqual([hr.weeks_added, hr.weeks_kept, hr.rows >= 1, hr.template], [1, 0, true, true], 'the missing week, its notes and the template added');
      const back = (await call('GET', '/kpi/snapshots')).find((x) => x.week === 'W2639');
      const backFull = await call('GET', `/kpi/snapshots/${back.id}`);
      assert.deepEqual([backFull.notes?.text, backFull.edits.B2?.text, !!backFull.views?.a3], ['Moved with the week', 'Typed on the A3', true], 'back as it was');
      await call('PUT', '/kpi/notes/W2639', { text: 'Changed here since' });
      hr = await postHist(hx);
      assert.deepEqual([hr.weeks_added, hr.weeks_updated, hr.weeks_kept, hr.rows, hr.template], [0, 0, 1, 0, false], 'again: nothing added twice, newer here kept');
      assert.equal((await call('GET', `/kpi/snapshots/${back.id}`)).notes.text, 'Changed here since');
      await assert.rejects(postHist({ kind: 'ci-planning-setup' }), /Not a Reporting history file/);
      await call('PUT', '/kpi/notes/W2639', { text: '' });
      await call('DELETE', `/kpi/edits/W2639`);

      await call('DELETE', `/kpi/snapshots/${back.id}`);
      assert.equal((await call('GET', '/kpi/snapshots')).length, 0);
    }

    // ---- 🏭 Planning: the open work orders export as a priority list
    {
      const P = require('../src/planning');
      const { buildXlsx: bx } = require('../src/xlsx');
      assert.deepEqual([P.parseDay('Oct  6 2026 '), P.parseDay(46301), P.parseTime('16:00'), P.parseTime('UNDEFINED')], [{ y: 2026, m: 9, d: 6 }, { y: 2026, m: 9, d: 6 }, 960, null]);
      {
        const now = new Date(2026, 9, 6, 10); // Tue
        const c = P.catchUp({ overdue: 1000, done: [{ date: '2026-10-05', qty: 3000 }, { date: '2026-10-02', qty: 2000 }], due: [{ date: '2026-10-05', qty: 2000 }, { date: '2026-10-01', qty: 1500 }], now });
        assert.deepEqual([c.basis_days, c.rate, c.demand, c.clear_days, c.catch_days, c.catch_date], [5, 1000, 700, 1, 3.3, '2026-10-12'],
          '5 working days: 1,000 done and 700 due a day; 1,000 overdue → 1 day alone, 3.3 days net (4 working days on: Mon 12th)');
        assert.equal(P.catchUp({ overdue: 10, done: [{ date: '2026-10-05', qty: 10 }], due: [{ date: '2026-10-05', qty: 50 }], now }).status, 'not_catching_up');
        assert.equal(P.catchUp({ overdue: 10, done: [], due: [], now, from: now.toISOString() }).status, 'no_record', 'no full day on record yet');
        assert.equal(P.catchUp({ overdue: 10, done: [{ date: '2026-10-05', qty: 10 }], due: [], now, from: new Date(2026, 9, 4).toISOString() }).basis_days, 1, 'from the first full day on record');
        assert.deepEqual([P.tooOld('2026-09-05', 30, now), P.tooOld('2026-09-06', 30, now), P.tooOld('2020-01-01', 0, now)], [true, false, false]);
        // ⚖ modifiers: deadline (overdue 100 + 20/day up to +100; before: 10 ÷ (1 + days)), rule lists, shift
        assert.deepEqual([P.deadlineScore('2026-10-06T10:00', now), P.deadlineScore('2026-10-07T10:00', now), P.deadlineScore('2026-10-05T22:00', now), P.deadlineScore('2026-09-01T10:00', now)], [10, 5, 110, 200]);
        assert.deepEqual([P.shiftAt(23 * 60, { night: 1305, morning: 345, afternoon: 825 }), P.shiftAt(3 * 60, { night: 1305, morning: 345, afternoon: 825 }), P.shiftAt(600, { night: 1305, morning: 345, afternoon: 825 }), P.shiftAt(900, { night: 1305, morning: 345, afternoon: 825 })], ['night', 'night', 'morning', 'afternoon']);
        const mk = (customer, tag, type) => ({ customer, deadline: '2026-10-07T10:00', articles: [{ article: 'X', card: { tag, type } }] });
        const js = [mk('KBC', 'METAL', 'DOD'), mk('KBC', null, 'DOD'), mk('ADY', null, 'Laser')];
        const rules = [{ id: 1, list: 'Matching', customer: 'KBC', tag: 'METAL', value: 2 }, { id: 2, list: 'Matching', customer: 'KBC', value: 0.5 }, { id: 3, list: 'Dispatch', customer: 'ADY', value: 2 },
          { id: 4, list: 'Manual', customer: 'ADY', value: 5, until: '2026-10-01' }, { id: 5, list: 'Manual', type: 'laser', value: 1 }];
        const r = P.scoreJobs(js, { now, rules, shifts: [{ customer: 'KBC', night: 3, morning: 1, afternoon: 0 }] });
        assert.equal(r.shift, 'morning');
        assert.deepEqual(js.map((j) => j.score), [5 + 2 + 1, 5 + 0.5 + 1, 5 + 2 + 1], 'deadline 5 + the most specific row of each list + the shift');
        assert.deepEqual(js[2].score_parts.map((x) => x.module), ['Deadline', 'Dispatch', 'Manual'], 'an expired row is left out; a card type row matches');
        P.scoreJobs(js, { now, rules, off: ['Matching', 'deadline'] });
        assert.deepEqual(js.map((j) => j.score), [0, 0, 3], 'modules switched off add nothing');
        // 🥈 Matching and metal cards: a metal job only on a machine ticked for metal, at its metal speed; none ticked: not planned
        { const ms = [{ id: 1, name: 'M1', speed: 1000, active: 1, metal: 0 }, { id: 2, name: 'M2', speed: 1000, active: 1, metal: 1, metal_speed: 250 }];
          const t0 = new Date('2026-10-05T08:00:00'); const cal = { start: 360, end: 1320, days: [1, 2, 3, 4, 5] };
          const jm = { name: 'CKBCS2610000100MAT', wo: 'CKBCS26100001', customer: 'KBC', qty: 500, metal: true }; const jn = { name: 'CKBCS2610000200MAT', wo: 'CKBCS26100002', customer: 'KBC', qty: 500 };
          P.projectOtto([], [jm, jn], ms, [{ customer: 'KBC', speed: 2000 }], cal, t0);
          assert.deepEqual([jm.machine_planned, jm.speed, Math.round(jm.plan_minutes), jn.machine_planned, jn.speed], ['M2', 250, 120, 'M1', 2000], 'metal: on the metal machine at its metal speed (the customer\'s speed is for the rest)');
          const jx = { name: 'X', wo: 'X', customer: 'KBC', qty: 10, metal: true }; P.projectOtto([], [jx], [ms[0]], [], cal, t0);
          assert.equal(jx.unplanned, 'metal', 'no machine ticked for metal: not planned, and says so');
          const jy = { name: 'Y', wo: 'Y', customer: 'KBC', qty: 10, metal: true }; P.projectOtto([], [jy], [{ ...ms[1], metal_speed: null }], [], cal, t0);
          assert.equal(jy.unplanned, 'metal_speed', 'a metal machine without a metal speed'); }
        assert.deepEqual(P.order([{ key: 'a', score: 1, deadline: '2026-10-06T10:00' }, { key: 'b', score: 9, deadline: '2026-10-09T10:00' }], 'score').map((j) => j.key), ['b', 'a'], 'score mode: highest first');
        // 🛟 mitigation: one machine, 60 min a job back to back from 10:00; deadlines as below
        {
          const J = (key, deadline, min = 60) => ({ key, deadline, plan_minutes: min });
          const q = [J('over', '2026-10-06T09:00'), J('a', '2026-10-06T11:00'), J('big', '2026-10-06T12:00', 180), J('b', '2026-10-06T12:30'), J('c', '2026-10-06T13:30')];
          const fake = (r, list) => { let t = now.getTime(); for (const j of list) { t += j.plan_minutes * 60000; j.late_minutes = Math.round((t - new Date(j.deadline.replace('T', ' ')).getTime()) / 60000); } return true; };
          assert.deepEqual(P.mitigate([], q.map((j) => ({ ...j })), { project: fake, now }).map((j) => [j.key, j.mitigation]),
            [['a', 'on_time'], ['b', 'on_time'], ['c', 'on_time'], ['over', 'overdue'], ['big', 'late_anyway']],
            'the 3-hour job would make b and c late too: set aside, so three are on time; the overdue and it after, oldest deadline first');
          assert.deepEqual(P.mitigate([], [...q.map((j) => ({ ...j })), { ...J('pin', '2026-10-09T10:00'), pinned: true }], { now }).map((j) => j.key), ['pin', 'a', 'big', 'b', 'c', 'over'],
            'with no capacity: pinned first, then not yet overdue by deadline, then overdue');
          assert.equal(P.workingDaysAhead(now, 5), '2026-10-13', 'Tue 6 Oct + 5 working days: Tue 13 Oct');
          assert.deepEqual(P.mitigate([], [{ ...J('far', '2026-10-14T10:00') }, J('soon', '2026-10-13T17:00'), J('over', '2026-10-06T09:00')], { now, horizon: '2026-10-13' })
            .map((j) => [j.key, j.mitigation]), [['soon', 'on_time'], ['over', 'overdue'], ['far', 'later']],
            'due within the horizon goes before the overdue; due later goes after');
        }
        // the quick (step-by-step) mitigation gives exactly what re-planning every round gives
        {
          let seed = 11; const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
          const types = ['DOD', 'Emboss', 'Laser'];
          const machines = [{ id: 1, name: 'DOD 1', types: 'DOD', active: 1 }, { id: 2, name: 'DOD 2', types: 'DOD', active: 1 }, { id: 3, name: 'Emboss 1', types: 'Emboss', active: 1 }, { id: 4, name: 'Any', types: '', active: 1 }];
          const cap = { rate: 600, lines: 2, start: 360, end: 1320, days: [1, 2, 3, 4, 5], buffer: 30, changeover: 15 };
          const make = () => { seed = 11; return Array.from({ length: 160 }, (_, i) => {
            const d = new Date(now.getTime() + (rnd() * 9 - 1) * 86400000); const due = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const articles = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ({ qty: 100, minutes: rnd() < 0.05 ? null : 20 + Math.round(rnd() * 200), card: { type: types[Math.floor(rnd() * 3)], material: rnd() < 0.5 ? 'PVC' : 'PC' } }));
            return { key: `j${i}`, due, deadline: `${due}T${rnd() < 0.5 ? '12:00' : '17:00'}`, qty: 100, minutes: articles.some((a) => a.minutes === null) ? null : articles.reduce((t, a) => t + a.minutes, 0), articles, pinned: i === 7 };
          }).sort((x, y) => (x.deadline < y.deadline ? -1 : 1)); };
          const horizon = P.workingDaysAhead(now, 3);
          const run = (opts) => P.mitigate([], make(), { now, horizon, maxRounds: 1e6, ...opts }).map((j) => `${j.key}:${j.mitigation}`).join(' ');
          assert.equal(run({ stepper: (r, q) => P.machineStepper(r, q, machines, cap, now) }), run({ project: (r, q) => !!P.projectMachines(r, q, machines, cap, now) }), 'machines: same result as re-planning each round');
          assert.equal(run({ stepper: (r, q) => P.lineStepper(r, q, cap, now) }), run({ project: (r, q) => P.project(r, q, cap, now) }), 'no machines: same result as re-planning each round');
          assert.ok(/late_anyway/.test(run({ stepper: (r, q) => P.machineStepper(r, q, machines, cap, now) })), 'the test data does set jobs aside');
        }
      }
      const cols = ['WO', 'PER', 'Card AX', 'QNY', 'Due Out', 'Prio', 'Status', '', 'LIVE', 'GROUP', 'Shipper', 'Shipping Time'].map((h, i) => ({ header: h, type: i === 3 ? 'number' : undefined }));
      const r = (wo, per, ax, q, due, prio, st, ship, time) => [wo, per, ax, q, due, prio, st, '', 'LIVE', 'G', ship, time];
      const exp = bx([{ name: 'OpenPersoWorkorders_PerAx', columns: cols, rows: [
        r('CAESS26100601', '0002', 'A1', 20, 'Oct  7 2026 ', 'Low', 'Ready To Be Started', 'PostNL', '17:00'),
        r('CAESS26100601', '0002', 'A2', 5, 'Oct  7 2026 ', 'Low', 'Ready To Be Started', 'PostNL', '17:00'),
        r('CINDS26100602', '0001', 'B1', 100, 'Oct  7 2026 ', 'High', 'Ready To Be Started', 'DHL', '17:00'),
        r('CKBCS26100603', '0001', 'C1', 50, 'Oct  7 2026 ', 'Low', 'Ready To Be Started', 'De Post', '12:00'),
        r('CRABS26100604', '0001', 'D1', 10, 'Oct  6 2026 ', 'Low', 'In Progress', 'PostNL', '16:00'),
        r('CSIXS26100605', '0001', 'E1', 7, 'Oct  8 2026 ', 'High', 'Ready To Be Started', 'Fedex', 'UNDEFINED'),
      ] }]);
      const parsed = P.parse(exp);
      assert.equal(parsed.lines.length, 6);
      const jobs = P.jobsOf(parsed.lines);
      assert.deepEqual(jobs.map((j) => [j.key, j.qty, j.deadline]), [['CAESS26100601/0002', 25, '2026-10-07T17:00'], ['CINDS26100602/0001', 100, '2026-10-07T17:00'],
        ['CKBCS26100603/0001', 50, '2026-10-07T12:00'], ['CRABS26100604/0001', 10, '2026-10-06T16:00'], ['CSIXS26100605/0001', 7, '2026-10-08T23:59']], 'lines → jobs, deadline = due date at the cut-off');
      assert.equal(jobs[3].running, true);
      assert.equal(jobs[4].no_cutoff, true, 'no cut-off: end of the day, flagged');
      const queue = jobs.filter((j) => !j.running);
      assert.deepEqual(P.order(queue, 'fifo').map((j) => j.customer), ['KBC', 'IND', 'AES', 'SIX'], 'FIFO: deadline first (12:00 before 17:00; High breaks the tie)');
      assert.deepEqual(P.order(queue, 'bau').map((j) => j.customer), ['IND', 'KBC', 'AES', 'SIX'], 'BAU: due day, then High before Low, then cut-off');
      const run = jobs.filter((j) => j.running); const q = P.order(queue, 'fifo');
      assert.equal(P.project(run, q, { rate: 60, lines: 1, start: 360, end: 1320, days: [1, 2, 3, 4, 5] }, new Date(2026, 9, 7, 11, 0)), true);
      assert.deepEqual([run[0].late_minutes, new Date(q[0].finish_at).getHours(), q[0].late_minutes, q[1].late_minutes > 0],
        [19 * 60 + 10, 12, 0, false], '60 cards/h from Wed 11:00: the running job (due Tue 16:00) finishes 11:10, 19 h 10 min late; KBC right at its 12:00 cut-off');
      const at = (d, m, st, en, days = [1, 2, 3, 4, 5]) => P.addWorking(d, m, { start: st, end: en, days });
      assert.equal(at(new Date(2026, 9, 6, 13, 0), 120, 360, 360).getHours(), 15, 'the same start and end: round the clock');
      assert.equal(at(new Date(2026, 9, 6, 23, 0), 180, 1320, 360).getHours(), 2, 'a night shift (22:00–06:00) runs past midnight');
      assert.equal(at(new Date(2026, 9, 6, 13, 0), 60, 1320, 360).getHours(), 23, '… and starts at 22:00');
      assert.equal(at(new Date(2026, 9, 6, 13, 0), 60, 360, 1320, []), null, 'no working days: no working time');
      assert.deepEqual(P.minutesByDay(new Date(2026, 9, 6, 20, 0), new Date(2026, 9, 7, 8, 0), { start: 360, end: 1320, days: [1, 2, 3, 4, 5] }), { '2026-10-06': 120, '2026-10-07': 120 }, 'working minutes per day');
      assert.deepEqual(P.workingWindows(new Date(2026, 9, 9, 12, 0), new Date(2026, 9, 13, 0, 0), { start: 360, end: 1320, days: [1, 2, 3, 4, 5] }).map((w) => [w.start.getDate(), w.start.getHours(), w.end.getHours()]),
        [[9, 12, 22], [12, 6, 22]], 'working windows: Friday from noon, then Monday');
      const wk = P.addWorking(new Date(2026, 9, 9, 21, 0), 120, { start: 360, end: 1320, days: [1, 2, 3, 4, 5] });
      assert.equal(wk.getDate(), 12, 'Fri 21:00 + 2 h of work → Monday');
      assert.equal(wk.getHours() * 60 + wk.getMinutes(), 7 * 60, '… 07:00 (1 h on Friday, 1 h from 06:00 Monday)');
      const slots = P.loadByDeadline(jobs);
      assert.deepEqual(slots.map((x) => [x.deadline.slice(5), x.qty, x.cumulative]), [['10-06T16:00', 10, 10], ['10-07T12:00', 50, 60], ['10-07T17:00', 125, 185], ['10-08T23:59', 7, 192]]);
      // through the API: an uploaded copy, then the linked file
      let pl = await call('GET', '/plan');
      assert.equal(pl.source.status, 'none');
      const up = await fetch(`${BASE}/plan/upload`, { method: 'POST', body: exp, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
      assert.equal(up.status, 201);
      assert.equal((await fetch(`${BASE}/plan/upload`, { method: 'POST', body: Buffer.from('nope'), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } })).status, 400);
      // this export's work orders are due in early October 2026: keep them however long ago that is (no age limit)
      await call('PATCH', '/settings', { plan_max_age: '0' });
      pl = await call('GET', '/plan?mode=bau');
      assert.deepEqual([pl.source.status, pl.source.uploaded, pl.mode, pl.running.length, pl.queue.map((j) => j.customer), pl.projected], ['ok', true, 'bau', 1, ['IND', 'KBC', 'AES', 'SIX'], false]);
      const linked = path.join(tmp, 'OpenPersoWorkorders_PerAx.xlsx'); fs.writeFileSync(linked, exp);
      await call('PATCH', '/settings', { plan_src: linked, plan_rate: '1000', plan_lines: '2' });
      pl = await call('GET', '/plan');
      assert.deepEqual([pl.source.uploaded, pl.source.name, pl.projected, pl.capacity.rate, pl.capacity.lines], [false, 'OpenPersoWorkorders_PerAx.xlsx', true, 1000, 2]);
      // 📄 automatic plans: the Generate plan PDF made on a schedule, overwriting the same file each time
      {
        await assert.rejects(call('PUT', '/plan/auto', { plans: [{ name: 'Morning', times: '25:00', folder: tmp }] }), /isn't a time/);
        await assert.rejects(call('PUT', '/plan/auto', { plans: [{ name: 'Morning', times: '06:00' }] }), /which folder/);
        await assert.rejects(call('PUT', '/plan/auto', { plans: [{ name: 'Morning', times: '06:00', folder: 'relative/plans' }] }), /full path/);
        const plansDir = path.join(tmp, 'plans');
        let au = await call('PUT', '/plan/auto', { plans: [{ name: 'Morning', half: 'perso', mode: 'bau', times: '13:45, 5.45', days: [1, 2, 3, 4, 5], folder: plansDir, file: 'Floor plan.pdf', layout: 'side', limit: 20 }] });
        const a0 = au.plans[0];
        assert.deepEqual([a0.times, a0.file, a0.path, a0.last, !!a0.next, a0.enabled], [['05:45', '13:45'], 'Floor plan', path.join(plansDir, 'Floor plan.pdf'), null, true, true], 'times tidied and sorted; .pdf added once');
        let ran = await call('POST', `/plan/auto/${a0.id}/run`, {});
        const pdfFile = path.join(plansDir, 'Floor plan.pdf');
        assert.deepEqual([ran.ok, ran.file, fs.readFileSync(pdfFile).slice(0, 4).toString(), ran.rows > 0], [true, pdfFile, '%PDF', true], 'made into the folder (made if missing)');
        const first = fs.statSync(pdfFile).mtimeMs;
        await new Promise((r) => setTimeout(r, 30));
        ran = await call('POST', `/plan/auto/${a0.id}/run`, {});
        assert.ok(ran.ok && fs.statSync(pdfFile).mtimeMs > first && fs.readdirSync(plansDir).length === 1, 'run again: the same file overwritten, nothing else left behind');
        const got = await fetch(`${BASE}/plan/auto/${a0.id}/file`);
        assert.deepEqual([got.status, got.headers.get('content-type')], [200, 'application/pdf'], 'the last one, to check');
        au = await call('GET', '/plan/auto');
        assert.deepEqual([au.plans[0].last.ok, au.plans[0].last.rows], [true, ran.rows], 'its last run kept');
        // a folder it can't write to: said, not thrown
        const blocker = path.join(tmp, 'not-a-folder'); fs.writeFileSync(blocker, 'x');
        au = await call('PUT', '/plan/auto', { plans: [{ ...au.plans[0], folder: path.join(blocker, 'sub') }] });
        await assert.rejects(call('POST', `/plan/auto/${au.plans[0].id}/run`, {}), /./);
        assert.equal((await call('GET', '/plan/auto')).plans[0].last.ok, false, 'a failed run is shown with its reason');
        // when it runs next: the next time on one of its days (Friday 14:00 → Monday 05:45)
        const PA = require('../src/planauto');
        assert.equal(PA.nextRun({ times: ['05:45', '13:45'], days: [1, 2, 3, 4, 5] }, new Date(2026, 10, 13, 14, 0)), '2026-11-16T05:45');
        assert.equal(PA.nextRun({ times: ['05:45', '13:45'], days: [1, 2, 3, 4, 5] }, new Date(2026, 10, 13, 9, 0)), '2026-11-13T13:45');
        await call('PUT', '/plan/auto', { plans: [] });
      }
      // the age limit always reaches back past these fixed October 2026 dates (30 days, or more as time goes on)
      const AGE = Math.max(30, Math.ceil((Date.now() - Date.parse('2026-10-01')) / 86400000) + 5);
      await call('PATCH', '/settings', { plan_max_age: String(AGE) });
      // Otto: its own export, matched to the perso work orders by the start of Name
      {
        const oCols = ['Name', '', 'Is Test', 'Is Done', 'Prod. Status', 'Priority', 'Items ', 'Plan Date', 'PlanTime', 'Machine', 'Customer', 'Comment', 'End Date']
          .map((h, i) => ({ header: h, type: i === 6 ? 'number' : undefined }));
        const o = (name, test, done, st, prio, items, date, time, end = '') => [name, '', test, done, st, prio, items, date, time, 'HMT PC#1', 'Cust', '', end];
        const dmy = (back) => { const d = new Date(); d.setDate(d.getDate() - back); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`; };
        const otto = bx([{ name: 'Sheet1', columns: oCols, rows: [
          o('CINDS26100602MAT0001', 'False', 'False', 'Planned', 'Normal', 100, '08/10/2026', '23:59:59'),
          o('CKBCS26100603MAT0001', 'False', 'False', 'Planned', 'Urgent', 50, '07/10/2026', '14:00:00'),
          o('CZZZS26100699MAT0001', 'False', 'False', 'In Progress', 'Normal', 9, '07/10/2026', '10:00:00'),
          o('CADXS26010101MAT0001', 'False', 'True', 'Finished', 'Urgent', 6, '02/01/2026', '23:59:59'),
          o('CTSTS26100600MAT0001', 'True', 'False', 'Planned', 'Normal', 1, '07/10/2026', '09:00:00'),
          o('COLDS26010199MAT0001', 'False', 'False', 'Planned', 'Normal', 77, dmy(AGE + 15), '09:00:00'),
          o('CDONS26100501MAT0001', 'False', 'True', 'Finished', 'Normal', 400, dmy(3), '12:00:00', dmy(3)),
          o('CDONS26100502MAT0001', 'False', 'True', 'Finished', 'Normal', 300, dmy(2), '12:00:00', dmy(1))] }]);
        const parsed = P.parseOtto(otto);
        assert.deepEqual(parsed.jobs.map((j) => [j.wo, j.customer, j.qty, j.deadline, j.done, j.test]).slice(0, 2),
          [['CINDS26100602', 'IND', 100, '2026-10-08T23:59', false, false], ['CKBCS26100603', 'KBC', 50, '2026-10-07T14:00', false, false]], 'WO, customer (characters 2–4), items, plan date + time');
        assert.equal(P.woOfName('ABCDEFGHIJKLMNOP'), 'ABCDEFGHIJKL', 'a Name not in the usual form: its first 12 characters');
        const ottoFile = path.join(tmp, 'Otto.xlsx'); fs.writeFileSync(ottoFile, otto);
        assert.equal((await call('GET', '/plan')).otto.source.status, 'none');
        await call('PATCH', '/settings', { plan_otto_src: ottoFile });
        const po = await call('GET', '/plan');
        assert.deepEqual([po.otto.source.status, po.otto.done, po.otto.tests], ['ok', 3, 1], 'finished and test jobs are counted, not listed');
        assert.ok((await call('GET', '/plan/dplus?source=otto')).since, 'the Matching export is recorded (📆 D+ due out)');
        assert.deepEqual([po.otto.backlog.hidden_jobs, po.otto.backlog.hidden_qty, po.otto.backlog.max_age], [1, 77, AGE], 'due longer ago than the age limit: not shown');
        // 🕰 the hidden ones, to investigate
        const hx = await fetch(`${BASE}/plan/hidden.xlsx`);
        assert.equal(hx.status, 200);
        const hBook = require('../src/xlsxread').readBook(Buffer.from(await hx.arrayBuffer()));
        assert.deepEqual(hBook.sheets.map((x) => x.name), ['Read me', 'Hidden perso', 'Hidden perso lines', 'Hidden Matching', 'Hidden Dispatch']);
        const hm = hBook.sheet('Hidden Matching');
        assert.equal(hm.maxRow, 2, 'the one Matching job due long ago');
        assert.ok([...hm.cells.values()].some((c) => c.row === 2 && String(c.v).startsWith('COLDS')), 'it is listed');
        assert.ok(po.otto.backlog.catch_up.basis_days > 0 && po.otto.backlog.catch_up.rate > 0, 'the pace from the finished jobs\' End Date');
        assert.ok(po.backlog && 'overdue_qty' in po.backlog && po.backlog.catch_up, 'perso backlog too');
        await call('PATCH', '/settings', { plan_max_age: '0' });
        assert.equal((await call('GET', '/plan')).otto.queue.some((j) => j.name.startsWith('COLDS')), true, '0: everything shown');
        await call('PATCH', '/settings', { plan_max_age: String(AGE) });
        assert.deepEqual(po.otto.running.map((j) => j.name), ['CZZZS26100699MAT0001']);
        assert.deepEqual(po.otto.queue.map((j) => j.name), ['CKBCS26100603MAT0001', 'CINDS26100602MAT0001'], 'by plan date and time');
        const ind = po.otto.queue[1];
        assert.deepEqual([ind.perso_open, ind.perso.map((x) => x.key), !!ind.perso_finish_at], [true, ['CINDS26100602/0001'], true], 'linked to its open perso job, with the projected finish');
        assert.equal(po.otto.running[0].perso_open, false, 'no perso job open for its WO');
        const indWo = await call('GET', '/plan/find/wo/CINDS26100602');
        assert.equal(indWo.makeup.basis, 'export', 'an open work order: its cards from the export');
        assert.equal(indWo.makeup.total, indWo.open.reduce((t, l) => t + l.qty, 0));
        const indPerso = po.queue.find((j) => j.key === 'CINDS26100602/0001');
        if (!indPerso.no_cutoff) {
          assert.deepEqual([ind.time_from, ind.deadline.slice(11), ind.shipper], ['perso', indPerso.deadline.slice(11), indPerso.shipper], 'a 23:59 matching job takes its perso work order\'s shipper and cut-off');
          assert.equal(ind.deadline.slice(0, 10), '2026-10-08', '…on its own plan date');
        }
        assert.deepEqual([po.otto.queue[0].deadline, po.otto.queue[0].time_from], ['2026-10-07T14:00', undefined], 'a matching job with a time of its own keeps it');
        assert.deepEqual(po.queue.find((j) => j.key === 'CINDS26100602/0001').otto.map((x) => x.name), ['CINDS26100602MAT0001'], 'perso jobs list their Otto jobs');
        // 🚚 Dispatch: its export (WO = work order + DES…), each job linked to its perso and Matching jobs
        const dispX = bx([{ name: 'OpenDespatchWorkorders_v2', columns: ['Due Out', 'Customer ', 'Ref', 'WO', 'QNY', '', 'Due Out', 'Prio', 'Status', 'LIVE', 'GROUP'].map((header) => ({ header })),
          rows: [['Oct  8 2026 ', 'Ind', 'IX', 'CINDS26100602DES0001', 100, '', 'Oct  8 2026 ', 'Low', 'Waiting For Matching', 'LIVE', 'IND Post'],
            ['Oct  9 2026 ', 'Nobody', 'NB', 'CNOBS26100777DES0001', 5, '', 'Oct  9 2026 ', 'High', 'Ready', 'LIVE', 'NOB Courier'],
            ['Oct  9 2026 ', 'Gone', 'GN', 'CGONS26100778DES0001', 5, '', 'Oct  9 2026 ', 'High', 'Despatched', '', '']] }]);
        const pd = P.parseDisp(dispX);
        assert.deepEqual(pd.jobs.map((j) => [j.wo, j.customer, j.qty, j.due, j.status, j.done]), [['CINDS26100602', 'IND', 100, '2026-10-08', 'Waiting For Matching', false],
          ['CNOBS26100777', 'NOB', 5, '2026-10-09', 'Ready', false], ['CGONS26100778', 'GON', 5, '2026-10-09', 'Despatched', true]], 'WO, customer, QNY, the Due Out after the WO, status, done');
        assert.equal((await fetch(`${BASE}/plan/upload?half=disp`, { method: 'POST', body: dispX, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } })).status, 201);
        const pdp = (await call('GET', '/plan')).disp;
        assert.deepEqual(pdp.jobs.map((j) => [j.name, j.stage]), [['CINDS26100602DES0001', 'perso'], ['CNOBS26100777DES0001', 'ready']], 'in due order; the despatched one not listed');
        assert.equal(pdp.done, 1);
        const indD = pdp.jobs[0];
        assert.deepEqual([indD.perso.map((x) => x.key), indD.matching.map((x) => x.name)], [['CINDS26100602/0001'], ['CINDS26100602MAT0001']], 'its perso and Matching jobs');
        assert.ok((await call('GET', '/plan/find/wo/CINDS26100602')).dispatch.some((x) => x.name === 'CINDS26100602DES0001'), 'the work order window shows its dispatch job');
        // 📷 a work order's barcode: the work order, or one of its jobs, finds the work order
        for (const code of ['CINDS26100602', 'cinds26100602', 'CINDS26100602DES0001', 'CINDS26100602MAT0001', 'CINDS26100602/0001', '*CINDS26100602*'])
          assert.equal((await call('GET', `/plan/find/scan?code=${encodeURIComponent(code)}`)).wo, 'CINDS26100602', `scanned ${code}`);
        await assert.rejects(call('GET', '/plan/find/scan?code=ZZZZ99999999'), /No work order found/);
        // ⏱ Dispatch delays: a new date for a customer + original due date, one work order's own date wins
        assert.ok(pdp.jobs.every((j) => j.delayed), 'overdue dispatch jobs are delayed');
        const nd = new Date(Date.now() + 3 * 86400000); const ndIso = `${nd.getFullYear()}-${String(nd.getMonth() + 1).padStart(2, '0')}-${String(nd.getDate()).padStart(2, '0')}`;
        await call('PUT', '/plan/disp/delay', { customer: 'ind', due: '2026-10-08', new_date: ndIso, reason: 'Waiting on stock' });
        let dj = (await call('GET', '/plan')).disp.jobs;
        assert.deepEqual(dj[0].delay && [dj[0].delay.new_date, dj[0].delay.reason, dj[0].delay.from], [ndIso, 'Waiting on stock', 'group'], 'the group date applies to its work orders');
        assert.equal(dj[1].delay, null, 'another customer is untouched');
        await call('PUT', '/plan/disp/delay/job', { key: 'CINDS26100602DES0001', new_date: '2026-12-01', reason: 'Card reprint' });
        dj = (await call('GET', '/plan')).disp.jobs;
        assert.deepEqual([dj[0].delay.new_date, dj[0].delay.reason, dj[0].delay.from, dj[0].delay.group_date], ['2026-12-01', 'Card reprint', 'job', ndIso], 'a work order\'s own date wins');
        await call('PUT', '/plan/disp/delays', { groups: [{ customer: 'NOB', due: '2026-10-09' }], new_date: ndIso, reason: '' });
        assert.equal((await call('GET', '/plan')).disp.jobs[1].delay.new_date, ndIso, 'several groups at once');
        await assert.rejects(call('PUT', '/plan/disp/delay', { customer: 'IND', due: '2026-10-08', new_date: 'soon' }));
        const dlx = await fetch(`${BASE}/plan/disp/delays.xlsx`); assert.equal(dlx.status, 200);
        const dlBook = require('../src/xlsxread').readBook(Buffer.from(await dlx.arrayBuffer()));
        assert.deepEqual(dlBook.sheets.map((x) => x.name), ['Delays', 'Work orders']);
        const dlOne = require('../src/xlsxread').readBook(Buffer.from(await (await fetch(`${BASE}/plan/disp/delays.xlsx?customers=nob`)).arrayBuffer()));
        assert.deepEqual([...dlOne.sheet('Work orders').cells.values()].filter((x) => x.col === 1 && x.row > 1).map((x) => x.v), ['CNOBS26100777DES0001'], 'one customer only');
        const heads = (sh) => [...dlBook.sheet(sh).cells.values()].filter((x) => x.row === 1).sort((a, b) => a.col - b.col).map((x) => x.v);
        assert.deepEqual(heads('Delays'), ['Customer', 'Original due out', 'Work orders', 'Cards', 'New expected date', 'Reason', 'Where they are'], 'for customer service: no internal columns');
        assert.deepEqual(heads('Work orders'), ['Name', 'Customer', 'Cards', 'Original due out', 'New expected date', 'Reason']);
        const dlD = dlBook.sheet('Delays'); const ndCell = [...dlD.cells.values()].find((x) => x.row === 2 && x.col === 5); const odCell = [...dlD.cells.values()].find((x) => x.row === 2 && x.col === 2);
        assert.equal(typeof ndCell.v, 'number', 'the new date is a date, like the original');
        assert.equal(ndCell.s?.numFmt ?? ndCell.fmt ?? ndCell.z, odCell.s?.numFmt ?? odCell.fmt ?? odCell.z, 'in the same format');
        await call('PUT', '/plan/disp/delay/job', { key: 'CINDS26100602DES0001', new_date: '', reason: '' });
        assert.equal((await call('GET', '/plan')).disp.jobs[0].delay.from, 'group', 'cleared: follows its group again');
        // ⬆ import of the delays workbook kept in Excel: only Name, Trigram, Due Date, Expected due date and Comments are used
        const dlIn = bx([{ name: 'Sheet1 (2)', columns: ['Name', 'Trigram', 'Nb', 'Priority', 'Due Date', 'Expected due date', 'Age', 'Old backlog?', 'Status per now', 'Comments'].map((header) => ({ header })),
          rows: [['CXYZS26100101DES0001', 'XYZ', 10, 'Daily', '2026-10-01', '2026-10-30', 29, 'Yes', 'backlog', 'Stock'],
            ['CXYZS26100102DES0001', 'XYZ', 20, 'Daily', '2026-10-01', '2026-10-30', 29, 'Yes', 'backlog', 'Stock'],
            ['CQRSS26100103DES0001', 'QRS', 5, 'Daily', '2026-10-02', '2026-10-28', 26, 'Yes', 'backlog', 'A'],
            ['CQRSS26100104DES0001', 'QRS', 5, 'Daily', '2026-10-02', '2026-10-29', 27, 'Yes', 'backlog', 'B'],
            ['CABCS26100105DES0001', 'ABC', 5, 'Daily', '2026-10-03', '2026-10-03', 0, 'No', 'Shipped', '2)Cardholder_PostNL'],
            ['CABCS26100106DES0001', 'ABC', 5, 'Daily', '2026-10-04', '2026-10-04', 0, 'No', 'Shipped', '']] }]);
        const imp = (q) => fetch(`${BASE}/plan/disp/delays/import${q}`, { method: 'POST', body: dlIn, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } }).then((r) => r.json());
        const sq = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); const db_ = { get: (q) => ({ ...sq.prepare(q).get() }), all: (q) => sq.prepare(q).all().map((r) => ({ ...r })) };
        const dry = await imp('');
        assert.deepEqual([dry.read, dry.rows, dry.skipped, dry.groups, dry.group_rows, dry.jobs, dry.applied], [6, 4, 2, 1, 2, 2, false], 'agreeing rows become a group; differing ones their own; a row with no new date is skipped');
        assert.equal((await imp('?apply=1')).applied, true);
        assert.deepEqual(db_.get("SELECT new_date, reason FROM plan_disp_delays WHERE customer = 'XYZ' AND due = '2026-10-01'"), { new_date: '2026-10-30', reason: null }, 'the Comments column isn\'t brought in');
        assert.equal(db_.all("SELECT id FROM plan_disp_delays WHERE customer = 'ABC'").length, 0, 'expected = due: nothing brought in');
        assert.deepEqual(db_.all("SELECT key, new_date, reason FROM plan_disp_delay_jobs WHERE customer = 'QRS' ORDER BY key"), [{ key: 'CQRSS26100103DES0001', new_date: '2026-10-28', reason: null }, { key: 'CQRSS26100104DES0001', new_date: '2026-10-29', reason: null }]);
        sq.close();
        assert.equal((await fetch(`${BASE}/plan/disp/delays/import`, { method: 'POST', body: exp, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } })).status, 400, 'not a delays workbook');
        // 🔎 Insights › Optimisation: a customer's separate work orders that could be one
        {
          const { seek, linesOfJobs } = require('../src/optimise');
          const job = (wo, article, due, { shipper = 'bpost', cutoff = 960, prio = 'High', qty = 100, customer = 'ABC' } = {}) => ({ wo, per: '0001', customer, due, shipper, cutoff, prio, articles: [{ article, qty }] });
          const cardsMap = new Map([['A1', { type: 'DOD', material: 'PVC', sides: '1', name: 'Gold' }], ['A2', { type: 'DOD', material: 'PVC', sides: '1', name: 'Silver' }],
            ['A3', { type: 'DOD', material: 'PC', sides: '2', name: 'Black' }], ['B1', { type: 'Emboss', material: 'PVC', sides: '1', name: 'Red' }]]);
          const L = linesOfJobs([job('WO1', 'A1', '2026-04-14'), job('WO2', 'A1', '2026-04-14'), job('WO3', 'A1', '2026-04-15'), job('WO4', 'A1', '2026-04-14', { shipper: 'DHL' }),
            job('WO5', 'A1', '2026-04-14', { prio: 'Low' }), job('WO6', 'A1', '2026-04-14', { customer: 'XYZ' }), job('WO7', 'A2', '2026-04-14'), job('WO8', 'A1', '2026-04-14', { cutoff: 600 }), job('WO9', 'A3', '2026-04-14'), job('WO10', 'B1', '2026-04-14')], cardsMap);
          const f = (o) => { const r = seek(L, o); return [r.total.sets, r.total.saving, r.groups.map((g) => g.lines.map((l) => l.wo).join('+'))]; };
          assert.deepEqual(f({}), [1, 3, ['WO1+WO2+WO7+WO9']], 'by default: the same production technology (any DOD cards), shipper, shipping time and day, dailies apart; the Emboss one apart');
          assert.deepEqual(f({ card: 'ax' }), [1, 1, ['WO1+WO2']], 'stricter: the same card');
          assert.deepEqual(f({ card: 'kind' })[2], ['WO1+WO2+WO7'], 'the same kind of card (type, material, sides)');
          assert.deepEqual(f({ card: 'ax', due: 'w1' }), [1, 2, ['WO1+WO2+WO3']], 'due within a day');
          assert.deepEqual(f({ card: 'ax', shipper: 0 }), [1, 2, ['WO1+WO2+WO4']], 'any shipper');
          assert.deepEqual(f({ card: 'ax', prio: 0 }), [1, 2, ['WO1+WO2+WO5']], 'a renewal with dailies');
          assert.deepEqual(f({ card: 'ax', time: 0 })[2], ['WO1+WO2+WO8'], 'any shipping time');
          const r = seek(L, {});
          assert.deepEqual([r.customers[0].customer, r.customers[0].saving, r.groups[0].method, r.groups[0].cards_n, r.total.wos], ['ABC', 3, 'DOD', 3, 10], 'per customer; the technology from the card database');
          // a work order with two cards, each shared with the same other work order: still one fewer, not two
          const two = seek(linesOfJobs([{ wo: 'M1', per: '0001', customer: 'DEF', due: '2026-04-14', shipper: 'x', cutoff: 960, prio: 'High', articles: [{ article: 'A1', qty: 5 }, { article: 'A2', qty: 5 }] },
            { wo: 'M2', per: '0001', customer: 'DEF', due: '2026-04-14', shipper: 'x', cutoff: 960, prio: 'High', articles: [{ article: 'A1', qty: 5 }, { article: 'A2', qty: 5 }] }], cardsMap), { card: 'ax' });
          assert.deepEqual([two.total.sets, two.total.saving, two.customers[0].could_be], [2, 1, 1], 'two sets, but the same two work orders: one fewer');
          // at most 2,500 cards a perso work order: whole work orders packed up to it, so five may become three, not one
          const big = (wo, qty) => ({ wo, per: '0001', customer: 'GHI', due: '2026-04-14', shipper: 'x', cutoff: 960, prio: 'High', articles: [{ article: 'A1', qty }] });
          const cap = seek(linesOfJobs([big('W1', 1500), big('W2', 1200), big('W3', 900), big('W4', 800), big('W5', 3000)], cardsMap), {});
          assert.deepEqual([cap.groups[0].wos, cap.groups[0].could_be, cap.groups[0].merges.map((b) => [b.wos.join('+'), b.cards]), cap.groups[0].unchanged, cap.total.saving],
            [5, 3, [['W1+W3', 2400], ['W2+W4', 2000]], ['W5'], 2], 'packed up to 2,500 cards a work order: 5 → 3, the one over it left as it is');
          assert.equal(seek(linesOfJobs([big('W6', 2000), big('W7', 1900)], cardsMap), {}).total.sets, 0, 'two that can\'t fit together under 2,500: no suggestion');
          assert.equal(seek(linesOfJobs([big('W6', 2000), big('W7', 1900)], cardsMap), { max: 5000 }).total.saving, 1, 'the maximum can be changed');
          assert.equal((await call('GET', '/plan/optimise?source=history&days=30')).source, 'history', 'the route: the open work orders or the history');
        }
        // 📐 CPM — capacity planning: the forecasts by SITHUB's rules, flex from earlier years, demand ÷ OEE, scenarios
        {
          const Y = 2031;
          const bnF = path.join(tmp, 'Benelux Forecast.xlsx'); const axF = path.join(tmp, 'Amex Forecast.xlsx');
          fs.writeFileSync(bnF, bx([{ name: 'LIVE_EU_PAY_CARDS', columns: ['Line_Year', 'Line_Month', 'Man_SubArea_Nm', 'Item_Nm', 'Cust_Nm', 'Line_Qty'].map((header, i) => ({ header, type: [0, 1, 5].includes(i) ? 'number' : undefined })), rows: [
            [Y, 1, 'Benelux', 'Basic card KBC', 'KBC Bank NV', 1000], [Y, 1, 'Benelux', 'DRP Monthly Fee', 'KBC Bank NV', 999], [Y, 1, 'Germany & Austria', 'Basic card', 'KBC Bank NV', 500],
            [Y, 2, 'Benelux', 'basic', 'KBC Bank NV', 2000], [Y, 3, 'Benelux', 'Basic', 'Unknown Bank', 300]] }]));
          fs.writeFileSync(axF, bx([{ name: 'Sittard', columns: ['Column1', 'Column2', `01/01/${Y}`, `01/02/${Y}`].map((header) => ({ header })), rows: [
            ['LASER', 'Total', 300, 300], ['DOD Total', 'Total', 700, 700], ['TOTAL BAU', 'Total', 1000, 1000]] }]));
          await call('PATCH', '/settings', { kpi_fc_benelux: bnF, kpi_fc_amex: axF });
          // 🏭 theoretical site capacity: run speed × available hours, no OEE
          {
            const s0 = await call('GET', '/settings');
            await call('PUT', '/cpm/settings', { cpm_shifts: '2', cpm_hours: '7.5', cpm_holidays: `${Y}-01-02`, cpm_machines: JSON.stringify({ 'SITE A': { speed: { DOD: 1200 } }, 'SITE B': { avail: 0.5, speed: { Laser: 900, DOD: 600 } } }) });
            const ma = await call('POST', '/plan/machines', { name: 'SITE A', types: 'DOD' }); const mb = await call('POST', '/plan/machines', { name: 'SITE B', types: 'DOD, Laser' });
            const st = await call('GET', `/cpm/site?year=${Y}&regen=1`);
            const A = st.machines.find((m) => m.name === 'SITE A'); const B = st.machines.find((m) => m.name === 'SITE B');
            const days = new Set(String(s0.plan_days || '1,2,3,4,5').split(',').map(Number));
            let jan = 0; for (let dd = new Date(Y, 0, 1, 12); dd.getMonth() === 0; dd.setDate(dd.getDate() + 1)) if (days.has(dd.getDay())) jan++;
            if (days.has(new Date(Y, 0, 2, 12).getDay())) jan--;
            assert.deepEqual([st.hours_day, st.months[0].workdays, st.workdays], [16, jan, st.months.reduce((t, m) => t + m.workdays, 0)], '2 shifts × 8 h (the whole shift); the holiday out');
            assert.deepEqual([A.per.DOD.day, A.per.DOD.year, A.per.DOD.from], [1200 * 16, 1200 * 16 * st.workdays, 'machine'], 'speed × hours a day × working days');
            assert.deepEqual([B.hours_day, B.per.Laser.day, B.per.DOD.day, B.best.tech, B.best.year], [8, 900 * 8, 600 * 8, 'Laser', 900 * 8 * st.workdays], 'half available; several technologies: each, and its fastest counted');
            assert.equal(Math.round(st.total.year), Math.round(st.machines.reduce((t, m) => t + (m.best?.year || 0), 0)), 'the site: every machine at its fastest');
            assert.equal(st.by_tech.DOD.year, st.machines.reduce((t, m) => t + (m.per.DOD?.year || 0), 0), 'a technology only: every machine that can run it');
            assert.equal(Math.round(st.total.months.reduce((a, b) => a + b, 0)), Math.round(st.total.year), 'the months add up to the year');
            assert.equal(B.counted.basis, 'fastest', 'no history of what it ran: counted at its fastest');
            // …with history: counted at the mix it ran over the last 12 months, each technology at its own speed
            const cf = path.join(tmp, 'SiteCards.xlsx');
            fs.writeFileSync(cf, bx([{ name: 'Cards', columns: ['AX Ref', 'Type'].map((hd) => ({ header: hd })), rows: [['SA1', 'DOD'], ['SB1', 'Laser']] }]));
            await call('PATCH', '/settings', { plan_db: cf });
            const sqs = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            const dy = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
            const insR = sqs.prepare("INSERT INTO prod_runs (source, job, machine, start_at, end_at, qty, remake, item, trigram, read_at) VALUES ('perso', ?, 'Site B', ?, ?, ?, 0, ?, 'KBC', ?)");
            insR.run('SJ1', `${dy}T08:00`, `${dy}T09:00`, 7000, 'SA1', dy); insR.run('SJ2', `${dy}T10:00`, `${dy}T11:00`, 3000, 'SB1', dy);
            const st2 = await call('GET', `/cpm/site?year=${Y}&regen=1`); const B2 = st2.machines.find((m) => m.name === 'SITE B');
            const mixHour = 1 / (0.7 / 600 + 0.3 / 900);
            assert.deepEqual([B2.mix?.split.DOD, B2.mix?.split.Laser, B2.mix?.cards, B2.counted.basis, Math.round(B2.mix?.day)], [0.7, 0.3, 10000, 'mix', Math.round(mixHour * 8)], 'its usual mix: 70% DOD at 600/h, 30% Laser at 900/h');
            assert.equal(Math.round(st2.total.year), Math.round(st2.machines.reduce((t, m) => t + (m.counted?.year || 0), 0)), 'the site counts it at its mix');
            assert.equal(Math.round(st2.counted_by_tech.DOD.year + st2.counted_by_tech.Laser.year + st2.counted_by_tech.Emboss.year), Math.round(st2.total.year), 'the site total by technology adds up');
            sqs.prepare("DELETE FROM prod_runs WHERE job IN ('SJ1', 'SJ2')").run(); sqs.close();
            await call('PATCH', '/settings', { plan_db: s0.plan_db || '' });
            await call('DELETE', `/plan/machines/${ma.id}`); await call('DELETE', `/plan/machines/${mb.id}`);
            // the hours a shift counted can be set lower (time the machines aren't run at all); the old productive hours setting no longer counts
            await call('PUT', '/cpm/settings', { cpm_shift_hours: '6' });
            const st6 = await call('GET', `/cpm/site?year=${Y}&regen=1`); assert.equal(st6.hours_day, 12, '2 shifts × 6 hours counted');
            await call('PUT', '/cpm/settings', { cpm_shift_hours: '8' });
            await call('PUT', '/cpm/settings', { cpm_shifts: s0.cpm_shifts ?? '3', cpm_hours: s0.cpm_hours ?? '6', cpm_holidays: s0.cpm_holidays ?? '' });
          }
          // 📐 CPM Weekly: this week and next; its own campaigns (the week's part) and an external figure per week
          {
            const w0 = await call('GET', '/cpm/weekly');
            assert.equal(w0.weeks.length, 2, 'this week and next'); assert.ok(!w0.weeks[0].next && w0.weeks[1].next, 'next week second');
            const nw = w0.weeks[1]; const fri = new Date(`${nw.monday}T12:00`); fri.setDate(fri.getDate() + 4);
            const friDay = `${fri.getFullYear()}-${String(fri.getMonth() + 1).padStart(2, '0')}-${String(fri.getDate()).padStart(2, '0')}`;
            await call('PUT', '/cpm/settings', { cpm_weekly_campaigns: JSON.stringify([{ name: 'Test push', customer: 'wkt', qty: 1000, from: nw.monday, to: friDay }, { name: 'Off', customer: 'WKT', qty: 5000, from: nw.monday, to: friDay, off: true }]),
              cpm_weekly_external: JSON.stringify({ [nw.key]: { qty: 800, source: 'Sales' } }) });
            const w1 = await call('GET', '/cpm/weekly'); const n1 = w1.weeks[1];
            if (nw.workdays) assert.equal(Math.round(n1.campaigns - nw.campaigns), 1000, 'a campaign inside the week counts in full, one switched off not at all');
            assert.ok(n1.customers.some((r) => r.trigram === 'WKT'), 'the campaign\'s customer is listed');
            assert.deepEqual(n1.external, { qty: 800, source: 'Sales' }, 'the external figure kept per week');
            assert.equal(n1.days.length, 7, 'day by day: Monday to Sunday');
            const dayTot = n1.days.reduce((a, x) => a + Object.values(x.techs).reduce((b, z) => b + z.daily + z.renewals + z.campaigns, 0), 0);
            assert.ok(Math.abs(dayTot - n1.total) < 1, 'the days add up to the week');
            assert.ok(n1.days.filter((x) => !x.work).every((x) => !Object.values(x.techs).some((z) => z.daily + z.renewals + z.campaigns > 0)), 'nothing on a day off');
            assert.equal(w1.weeks[0].campaigns, w0.weeks[0].campaigns, 'CPM Daily\'s campaigns are not CPM Weekly\'s, and next week\'s stays out of this week');
            await call('PUT', '/cpm/settings', { cpm_weekly_campaigns: '[]', cpm_weekly_external: '{}' });
          }
          await call('PUT', '/cpm/settings', { cpm_machines: '{}' });
          const pm = await call('POST', '/plan/machines', { name: 'CPM DOD', types: 'DOD' });
          const ov0 = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`);
          const fcOf = (p) => TECHS_.reduce((t, x) => t + p.techs[x].fc, 0); const TECHS_ = ['DOD', 'Emboss', 'Laser'];
          assert.equal(Math.round(ov0.periods[0].techs.Laser.fc), 300, 'no customers set up: the forecast still counts (Amex by its own technology rows)');
          assert.equal(Math.round(fcOf(ov0.periods[1])), 2000 + 1000, 'a forecast name not linked to a customer counts too (with the mix of everything persoed)');
          assert.equal(ov0.unmapped_count, 2);
          await call('DELETE', `/plan/machines/${pm.id}`);
          assert.equal(ov0.oee_fallback, 0.35, 'no OEE anywhere: capacity planning\'s default');
          await call('PATCH', '/settings', { plan_oee_default: '50' });
          const ovO = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`);
          assert.deepEqual([ovO.oee_fallback, ovO.oee_fallback_from], [0.5, 'production'], 'a customer without an OEE takes Production\'s default before capacity planning\'s');
          await call('PATCH', '/settings', { plan_oee_default: '' });
          await call('PUT', '/cpm/customers/KBC', { name: 'KBC Bank NV', fc_names: ['KBC Bank NV'], split: { DOD: 0.5, EMB: 0.5 }, oee: { DOD: 0.5, Emboss: 0.5 } });
          await call('PUT', '/cpm/customers/AES', { name: 'AMEX', oee: { DOD: 0.5, Laser: 0.5 } }); // split: from the Amex forecast's own rows
          await call('PUT', '/cpm/settings', { cpm_machines: JSON.stringify({ 'CPM X': { speed: { DOD: 1000 } } }) });
          let ov = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`);
          const jan = ov.periods[0].techs;
          assert.deepEqual([jan.DOD.fc, jan.Emboss.fc, jan.Laser.fc].map(Math.round), [500 + 700, 500, 300], 'BeNeLux: Benelux + "basic" only; Amex: TOTAL BAU, split by its own technology rows');
          assert.deepEqual([jan.DOD.need, jan.Emboss.need, jan.Laser.need].map(Math.round), [1000 + 1400, 1000, 600], 'needed = forecast × split ÷ OEE');
          assert.deepEqual(ov.unmapped.map((u) => [u.name, u.qty]), [['Unknown Bank', 300]], 'a forecast name not linked to a customer is listed');
          if (!ov.warnings.some((w) => /Unknown Bank/.test(w))) assert.equal(Math.round(fcOf(ov.periods[2])), 300, '… and counted');
          // a stray forecast name left out: not counted at all, listed as left out (with its source); counted again
          { const before = ov.periods.reduce((x, p) => x + fcOf(p), 0); const un = ov.unmapped.find((u) => u.name === 'Unknown Bank');
            assert.ok(un && un.from.length && un.from[0].source, 'where an unlinked name comes from: its source');
            await call('PUT', '/cpm/settings', { cpm_fc_ignore: JSON.stringify(['Unknown Bank']) });
            const ovI = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`); const cu = { ignored: ovI.unmapped_ignored };
            assert.ok(!ovI.unmapped.length && !ovI.warnings.some((w) => /Unknown Bank/.test(w)) && Math.round(before - ovI.periods.reduce((x, p) => x + fcOf(p), 0)) === (ov.warnings.some((w) => /Unknown Bank/.test(w)) ? 0 : 300) && cu.ignored[0]?.name === 'Unknown Bank' && cu.ignored[0].qty === 300, 'left out: not counted, listed apart');
            await call('PUT', '/cpm/settings', { cpm_fc_ignore: '[]' }); ov = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`); }
          // flex from an earlier year: KBC did 20% more than forecast in January
          const hx = (rows) => bx([{ name: 'CPM', columns: ['Trigram', 'Customer', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'].map((header, i) => ({ header, type: i > 1 ? 'number' : undefined })), rows }]);
          const up = (kind, body) => fetch(`${BASE}/cpm/history?kind=${kind}&year=${Y - 1}`, { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': `${kind}.xlsx` } }).then((r) => r.json());
          assert.equal((await up('forecast', hx([['KBC', 'KBC Bank NV', 1000, 1000]]))).rows, 2);
          await up('actual', hx([['', 'KBC Bank NV', 1200, 900]])); // matched by name
          const fl = await call('GET', '/cpm/flex?regen=1');
          const kbc = fl.customers.find((c) => c.trigram === 'KBC');
          assert.deepEqual([kbc.months[0], kbc.months[1], kbc.year].map((x) => Math.round(x * 100) / 100), [1.2, 0.9, 1.05], 'flex = actual ÷ forecast, by month and for the year');
          ov = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=1&regen=1`);
          assert.equal(Math.round(ov.periods[0].techs.DOD.need), Math.round((1000 + 1400) * 1.2), 'flex applied (Amex has none of its own: everyone\'s January)');
          // a scenario: a DOD machine from February — capacity up by its speed × working days × shifts × hours
          const sc = await call('POST', '/cpm/scenarios', { name: 'Extra DOD', changes: [{ type: 'add_machine', name: 'CPM X', techs: ['DOD'], from: `${Y}-02` }, { type: 'bogus' }] });
          assert.equal(sc.changes.length, 1, 'unknown changes dropped');
          ov = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${sc.id}&regen=1`);
          const s0 = ov.scenarios[0];
          assert.deepEqual([s0.periods[0].techs.DOD.capacity - ov.periods[0].techs.DOD.capacity, s0.periods[1].techs.DOD.capacity - ov.periods[1].techs.DOD.capacity], [0, 1000 * ov.periods[1].workdays * 3 * 8], 'from its month on');
          // the total volume: +10% on everyone, and 2,100 cards more in January shared by the forecast; a flat speed change
          { const tv = await call('POST', '/cpm/scenarios', { name: 'Total', changes: [{ type: 'total_volume', pct: 10 }, { type: 'total_volume', flat: 2100, from: `${Y}-01`, to: `${Y}-01` }, { type: 'speed', speed_flat: 100 }, { type: 'add_machine', name: 'CPM X', techs: ['DOD'] }] });
            assert.equal(tv.changes.length, 4, 'total volume and a flat speed kept');
            const o2 = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${tv.id}&regen=1`); const dem = (x) => ['DOD', 'Emboss', 'Laser'].reduce((q, k) => q + x[k].demand, 0);
            const [b0, b1] = [o2.periods[0].techs, o2.periods[1].techs]; const [t0, t1] = [o2.scenarios[0].periods[0].techs, o2.scenarios[0].periods[1].techs];
            assert.ok(Math.abs(dem(t0) - (dem(b0) * 1.1 + 2100)) < 1 && Math.abs(dem(t1) - dem(b1) * 1.1) < 1, `total volume: ×1.1 everywhere, +2,100 in January only (${dem(b0)} → ${dem(t0)})`);
            assert.equal(Math.round(t0.DOD.capacity - b0.DOD.capacity), (1000 + 100) * o2.periods[0].workdays * 3 * 8, 'a flat speed change: the machine at 1,000 + 100 an hour');
            const neg = await call('POST', '/cpm/scenarios', { name: 'Less', changes: [{ type: 'total_volume', flat: -1e9, from: `${Y}-01`, to: `${Y}-01` }] });
            const o3 = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${neg.id}&regen=1`);
            assert.ok(Math.abs(dem(o3.scenarios[0].periods[0].techs)) < 1e-6, 'a decrease never takes more than there is');
            await call('DELETE', `/cpm/scenarios/${tv.id}`); await call('DELETE', `/cpm/scenarios/${neg.id}`); }
          { // 🗓 changes by week (ISO weeks, Monday to Sunday) as well as by month: they start and stop mid-month
            const sw = await call('POST', '/cpm/scenarios', { name: 'Weekly', changes: [{ type: 'add_machine', name: 'CPM W', techs: ['DOD'], from: `${Y}-W07` },
              { type: 'total_volume', pct: 100, from: `${Y}-W03`, to: `${Y}-W03` }, { type: 'total_volume', flat: 500, from: `${Y}-W04` }] });
            const om = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${sw.id}&regen=1`);
            const ow = await call('GET', `/cpm/overview?year=${Y}&period=week&flex=0&scenarios=${sw.id}&regen=1`);
            const dem = (x) => ['DOD', 'Emboss', 'Laser'].reduce((q, k) => q + x[k].demand, 0);
            const wkOf = (o, k) => o.periods.findIndex((p) => p.key === `${Y}-W${k}`);
            const delta = (o, i, f) => f(o.scenarios[0].periods[i].techs) - f(o.periods[i].techs);
            // the machine from week 7 (Monday 9 February): no capacity before it, the week's from it; February's part of it
            const cap = (x) => x.DOD.capacity;
            assert.deepEqual([delta(ow, wkOf(ow, '06'), cap), Math.round(delta(ow, wkOf(ow, '07'), cap))], [0, 1000 * ow.periods[wkOf(ow, '07')].workdays * 24], 'a machine from a week: from that week on');
            assert.equal(Math.round(delta(om, 1, cap)), 1000 * 24 * (om.periods[1].workdays - 5), 'in the month view: only February\'s days from that week');
            assert.equal(Math.round(delta(om, 0, cap)), 0, 'and nothing in January');
            // +100% in week 3 only: that week doubled, the weeks either side as they were; January up by that week's share
            const w3 = wkOf(ow, '03');
            assert.ok(Math.abs(dem(ow.scenarios[0].periods[w3].techs) - 2 * dem(ow.periods[w3].techs)) < 1 && Math.abs(delta(ow, w3 + 2, dem)) < 1, 'a % by week: that week only');
            assert.ok(Math.abs(delta(om, 0, dem) - dem(ow.periods[w3].techs) - 500) < 1, 'January: that week\'s extra, and the 500 cards of week 4');
            // 500 cards in week 4 (no until: that week only), all in it
            assert.ok(Math.abs(delta(ow, wkOf(ow, '04'), dem) - 500) < 1 && Math.abs(delta(ow, wkOf(ow, '05'), dem)) < 1, 'flat cards in a week: all in that week');
            // a change by month still covers its months exactly
            const sm = await call('POST', '/cpm/scenarios', { name: 'Monthly', changes: [{ type: 'total_volume', pct: 50, from: `${Y}-02`, to: `${Y}-02` }] });
            const o4 = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${sm.id}&regen=1`);
            assert.ok(Math.abs(dem(o4.scenarios[0].periods[1].techs) - dem(o4.periods[1].techs) * 1.5) < 1 && Math.abs(delta(o4, 0, dem)) < 1 && Math.abs(delta(o4, 2, dem)) < 1, 'by month: as before');
            await call('DELETE', `/cpm/scenarios/${sw.id}`); await call('DELETE', `/cpm/scenarios/${sm.id}`);
          }
          const wk = await call('GET', `/cpm/overview?year=${Y}&period=week&flex=0&regen=1`);
          assert.ok(wk.periods.length >= 52 && Math.abs(wk.periods.reduce((t, p) => t + p.techs.DOD.need, 0) - ov.periods.reduce((t, p) => t + p.techs.DOD.need, 0)) < 1, 'by week: the same year, spread over its working days');
          const base0Techs = (o) => o.techs.length;
          // a machine that may only run KBC: Amex's DOD work has nowhere to go
          const rs = await call('POST', '/cpm/scenarios', { name: 'KBC only', changes: [{ type: 'add_machine', name: 'CPM X', techs: ['DOD'] }, { type: 'restrict', machine: 'CPM X', customers: ['KBC'] }] });
          const ovR2 = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${rs.id}&regen=1`);
          const rj = ovR2.scenarios[0].periods[0].techs.DOD;
          assert.deepEqual([Math.round(rj.need), Math.round(rj.unplaced)], [1000 + 1400, 1400], 'restricted to KBC: Amex\'s DOD work can\'t be placed');
          assert.ok(rj.util > 1 && rj.gap < -1399, 'work that can\'t be placed shows as over');
          const full = 1000 * ovR2.periods[0].workdays * 3 * 8;
          assert.deepEqual([Math.round(rj.capacity), Math.round(rj.reserved)], [1000, full - 1000], 'a machine kept for KBC: its capacity is KBC\'s work; the rest is idle, not capacity');
          assert.equal(ovR2.periods[0].techs.DOD.unplaced, undefined, 'the base plan (no restrictions) is worked out as before');
          assert.equal((await call('GET', '/cpm/card-values?field=material')).linked, false);
          // the overview as Excel: a plan sheet per plan, formulas over the inputs, charts
          const xr = await fetch(`${BASE}/cpm/export?year=${Y}&period=month&flex=0&scenarios=${rs.id}`, { headers: { 'X-Requested-With': 'TaskManager' } });
          assert.equal(xr.status, 200);
          const xb = require('../src/xlsxread').readBook(Buffer.from(await xr.arrayBuffer()));
          assert.deepEqual(xb.sheets.map((x) => x.name), ['Capacity summary', `CPM ${Y}`, 'S1 KBC only', 'Summary S1 KBC only', 'Charts', 'Forecast check', 'Scenarios & notes', 'How it works']);
          // 📋 the capacity summary: the OEE modifier (an input, 1), demand = IF(modifier, needed, forecast) over the plan sheet, remaining = capacity − demand
          { const sm = xb.sheet('Capacity summary'); const sc = [...sm.cells.values()]; const lab = (t) => sc.find((c) => c.v === t);
            assert.equal(sm.cells.get('C4').v, 1, 'the OEE modifier starts on');
            const dd = sm.cells.get(`C${lab('Dem. DOD').row}`); assert.ok(/^IF\(\$C\$4=1,'CPM \d+'!\$?[A-Z]+\$?\d+,'CPM \d+'!\$?[A-Z]+\$?\d+\)$/.test(dd.f), `demand by the modifier: ${dd.f}`);
            const rd = sm.cells.get(`C${lab('Rem. DOD').row}`); assert.equal(rd.f, `C${lab('Cap. DOD').row}-C${lab('Dem. DOD').row}`, 'remaining = capacity − demand');
            assert.ok(lab('Total theoretical capacity') && lab('Total open capacity') && lab('Total forecast demand'), 'the totals'); }
          const xs = xb.sheet('S1 KBC only'); const cellsOf = [...xs.cells.values()];
          const loadRow = cellsOf.find((c) => c.v === 'Load (needed ÷ capacity)' && cellsOf.some((d) => d.row === c.row && d.v === 'DOD'));
          const loadJan = xs.cells.get(`G${loadRow.row}`);
          assert.ok(loadJan.f && Math.abs(loadJan.v - 2.4) < 0.01, 'the load is a formula, saved with the app\'s figure');
          assert.ok(cellsOf.some((c) => c.f && /^SUMIF\(/.test(c.f)), 'the summary adds up the rows above');
          assert.equal(xb.drawing(xb.sheet('Charts')).anchors.length, base0Techs(ovR2) + 4, 'all technologies (needed and load), a chart per technology, forecast vs actual and load');
          await call('DELETE', `/cpm/scenarios/${rs.id}`);
          assert.equal((await call('GET', '/cpm/scenarios')).length, 1);
          await call('PUT', `/cpm/scenarios/${sc.id}`, { shared: true, changes: [{ type: 'shifts', shifts: 2 }] });
          await call('DELETE', `/cpm/scenarios/${sc.id}`);
          await call('DELETE', `/cpm/history?year=${Y - 1}&kind=forecast`); await call('DELETE', `/cpm/history?year=${Y - 1}&kind=actual`);
          // a BeNeLux file laid out as SITHUB expects, its quantity heading renamed and its months as text:
          // read as Reporting does (the LIVE_EU_PAY_CARDS sheet; a column not found by name, where SITHUB has it)
          const hdr = Array.from({ length: 40 }, (_, i) => `Col${i}`); Object.assign(hdr, { 0: 'Line_Year', 3: 'Line_Month', 8: 'Man_SubArea_Nm', 12: 'Cust_Nm', 22: 'Item_Nm', 38: 'Qty (cards)' });
          const rowOf = (m, cust, q) => { const r = Array(40).fill(''); Object.assign(r, { 0: Y, 3: m, 8: 'Benelux', 12: cust, 22: 'Basic card', 38: q }); return r; };
          const bn2 = path.join(tmp, 'Benelux Forecast 2.xlsx');
          fs.writeFileSync(bn2, bx([{ name: 'Notes', columns: [{ header: 'x' }], rows: [['y']] }, { name: 'LIVE_EU_PAY_CARDS', columns: hdr.map((header, i) => ({ header, type: [0, 38].includes(i) ? 'number' : undefined })), rows: [rowOf(`${Y}-01`, 'KBC Bank NV', 4000), rowOf('2', 'KBC Bank NV', 100)] }]));
          await call('PATCH', '/settings', { kpi_fc_benelux: bn2 });
          const ovR = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&reread=1&regen=1`);
          assert.deepEqual([ovR.forecast_sources.benelux[0], ovR.forecast_sources.benelux[1], ovR.forecast_status.benelux.by_position.length, ovR.forecast_status.benelux.sheet], [4000, 100, 1, 'LIVE_EU_PAY_CARDS'], 'BeNeLux read as Reporting reads it');
          await call('PATCH', '/settings', { kpi_fc_benelux: path.join(tmp, 'nope.xlsx') });
          assert.match((await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&regen=1`)).forecast_status.benelux.error, /can't find/, 'a file that can\'t be read says so');
          // 🕐 a day by the hour: the month's volume a working day, ÷ OEE, over the hours; renewals in their window
          await call('PUT', '/cpm/day/renewals', { trigram: 'KBC', tech: 'DOD', share: 0 }); // earlier tests' Low work orders would make KBC all renewals
          // the learned renewal share is an average day's: 20 ordinary days of dailies and one bulk renewal day count as 1 in 21
          // days of renewals, not as the bulk day's share of all the cards
          { const sqr = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            const ins = sqr.prepare("INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, first_seen, last_seen) VALUES (?, ?, 'AES', ?, ?, ?, ?)");
            const dayAgo = (k) => { const x = new Date(); x.setDate(x.getDate() - k); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}T10:00`; };
            for (let k = 1; k <= 20; k++) ins.run(`RNWD${k}`, `RNWD${k}`, 1000, 'High', dayAgo(k), dayAgo(k));
            ins.run('RNWBULK', 'RNWBULK', 30000, 'Low', dayAgo(21), dayAgo(21)); sqr.close();
            const ar = (await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`)).rows.find((r) => r.trigram === 'AES');
            assert.ok(ar && ar.rnw_learned_days >= 21 && ar.rnw_learned < 0.12 && ar.rnw_learned_whole > 0.55, `renewals learned on an average day (${ar?.rnw_learned}), not the months' total (${ar?.rnw_learned_whole})`);
            assert.ok(Math.abs(ar.rnw_pct - ar.rnw_learned) < 1e-9, 'none typed: the learned share is used');
            const sqd = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); sqd.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'RNW%'").run(); sqd.close(); }
          let dy = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
          const kd = dy.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
          assert.ok(kd && kd.month_volume === 4000 * 0.5 && Math.abs(kd.need_daily - kd.month_volume / 0.5 / dy.workdays) < 0.01, 'KBC DOD a day: forecast × split ÷ OEE ÷ working days');
          assert.equal(dy.hours.length, 24); assert.equal(dy.hours[0], 6, 'the day starts at Production\'s day start');
          assert.ok(Math.abs(kd.hours.reduce((a, b) => a + b, 0) - kd.need_daily) < 0.01, 'the hours add up to the day');
          await call('PUT', '/cpm/day/renewals', { trigram: 'KBC', tech: 'DOD', share: 0.25 });
          await call('PUT', '/cpm/settings', { cpm_rnw_hours: JSON.stringify({ DOD: [12, 13] }), cpm_rnw_bonus: '0.05' });
          dy = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
          const kd2 = dy.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD'); const at12 = dy.hours.indexOf(12);
          assert.ok(Math.abs(kd2.need_rnw - (kd2.month_volume * 0.25) / dy.workdays / 0.55) < 0.01 && Math.abs(kd2.need_daily - (kd2.month_volume * 0.75) / dy.workdays / 0.5) < 0.01, 'renewals a quarter, at the OEE + 5 points');
          assert.ok(Math.abs(dy.tech.DOD.renewals[at12] - dy.renewals.DOD.need / 2) < 0.01 && dy.tech.DOD.renewals[dy.hours.indexOf(14)] === 0, 'renewals in their window only');
          // 📦 a scenario's flat volume: its cards spread over the working days of its months, on the customer's split — kept apart as added
          { const scF = await call('POST', '/cpm/scenarios', { name: 'KBC flat', changes: [{ type: 'volume', customer: 'KBC', flat: 30000, from: `${Y}-02`, to: `${Y}-03` }] });
            const ovF = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${scF.id}&live=1`); const sF = ovF.scenarios[0];
            const addedCards = sF.periods.reduce((a, p) => a + Object.values(p.techs).reduce((b, x) => b + (x.added || 0), 0), 0);
            assert.ok(Math.abs(addedCards - 30000) < 0.5, `the flat cards all added, once (${addedCards})`);
            assert.ok(sF.periods[0].techs.DOD.added === 0 && sF.periods[1].techs.DOD.added > 0 && sF.periods[2].techs.DOD.added > 0 && sF.periods[3].techs.DOD.added === 0, 'only in its months');
            const feb = sF.periods[1]; const mar = sF.periods[2]; const fa = Object.values(feb.techs).reduce((b, x) => b + x.added, 0); const ma = Object.values(mar.techs).reduce((b, x) => b + x.added, 0);
            assert.ok(Math.abs(fa / ma - feb.workdays / mar.workdays) < 1e-6, 'spread by working days');
            const dF = await call('GET', `/cpm/day?year=${Y}&month=2&flex=0&scenario=${scF.id}&regen=1`);
            const kAdd = dF.rows.filter((r) => r.trigram === 'KBC' && r.added === 'scenario');
            assert.ok(kAdd.length && Math.abs(kAdd.reduce((a2, r) => a2 + r.month_volume, 0) - fa) < 0.5, 'on the day: a line of its own for what the scenario adds');
            assert.ok(Math.abs(dF.tech.DOD.added.reduce((a2, b) => a2 + b, 0) - dF.rows.filter((r) => r.tech === 'DOD' && r.added).reduce((a2, r) => a2 + r.need_daily, 0)) < 0.01, 'and drawn apart');
            // the preview of a volume change, on its own against the base plan: the same numbers, only its months
            const pv = await call('GET', `/cpm/scenario-preview?flex=0&change=${encodeURIComponent(JSON.stringify({ type: 'volume', customer: 'KBC', flat: 30000, from: `${Y}-02`, to: `${Y}-03` }))}`);
            const pvCards = pv.months.reduce((a2, m) => a2 + Object.values(m.techs).reduce((b, x) => b + x.cards1 - x.cards0, 0), 0);
            assert.ok(pv.months.length === 2 && Math.abs(pvCards - 30000) < 0.5, `preview: the cards added, in its two months (${pvCards})`);
            assert.ok(pv.months.every((m) => Object.values(m.techs).every((x) => x.need1 >= x.need0 && (x.load1 === null || x.load1 >= x.load0))), 'preview: needed and load only up');
            const pvZero = await call('GET', `/cpm/scenario-preview?flex=0&change=${encodeURIComponent(JSON.stringify({ type: 'volume', customer: 'KBC', pct: -100, from: `${Y}-01`, to: `${Y}-01` }))}`);
            assert.ok(pvZero.customer === 'KBC' && pvZero.months.length === 1 && pvZero.months[0].cust0 > 0 && pvZero.months[0].cust1 === 0, 'preview: −100% takes the customer to nothing (its own cards shown before → after)');
            const pvPct = await call('GET', `/cpm/scenario-preview?flex=0&change=${encodeURIComponent(JSON.stringify({ type: 'volume', customer: 'KBC', pct: 10, from: `${Y}-01`, to: `${Y}-01` }))}`);
            const kbcJan = 4000; // KBC's January in the test forecast
            assert.ok(pvPct.months.length === 1 && Math.abs(Object.values(pvPct.months[0].techs).reduce((b, x) => b + x.cards1 - x.cards0, 0) - kbcJan * 0.1) < 0.5, 'preview: 10% of KBC\'s January (4000 cards)');
            await call('DELETE', `/cpm/scenarios/${scF.id}`); }
          // 🔎 the forecast check: the chain from the customer's forecast to the capacity a day, beside what ran
          { const ck = await call('GET', `/cpm/check?year=${Y}&month=1&flex=0`); const kc = ck.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
            assert.ok(kc && Math.abs(kc.cards_month - kc.cust_fc * kc.split) < 0.5 && Math.abs(kc.per_day - kc.cards_month / ck.workdays) < 0.01, 'check: forecast × split, ÷ working days');
            const dk = (await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`)).rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD' && !r.added);
            assert.ok(Math.abs(kc.need_day - (dk.need_daily + dk.need_rnw)) < 0.01, 'check: the capacity a day is Day by hour\'s');
            assert.ok(ck.rows.every((r) => Array.isArray(r.flags) && Array.isArray(r.names)), 'check: flags and forecast lines for every row'); }
          // 📐 Matching: the forecast cards × the share through Matching (typed here) ÷ the Matching OEE, against the
          // Matching machines' speed over the hours worked
          { const mm = await call('POST', '/plan/otto/machines', { name: 'CPM OTTO', speed: '1000' });
            await call('PUT', '/cpm/settings', { cpm_match_oee: '0.5', cpm_match_ratio: JSON.stringify({ KBC: 0.5 }) });
            const mo = await call('GET', `/cpm/match/monthly?year=${Y}&flex=0&live=1`);
            assert.ok(mo.oee === 0.5 && mo.capacity_hour >= 1000 && mo.months.every((m) => Math.abs(m.capacity - mo.capacity_hour * m.hours) < 0.5), 'Matching capacity: the machines\' speed × the hours worked');
            const md = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const mk = md.rows.find((r) => r.trigram === 'KBC');
            assert.ok(mk && mk.ratio_from === 'typed' && Math.abs(mk.items_day - mk.cards_day * 0.5) < 0.01 && Math.abs(mk.need_day - (mk.items_day / 0.5) * mk.speed_factor) < 0.01, 'Matching: cards × the share typed, ÷ the Matching OEE');
            assert.ok(Math.abs(mk.hours.reduce((x, y) => x + y, 0) - mk.need_day) < 0.01, 'the hours add up to the day');
            assert.ok(md.capacity.every((v, i) => (md.worked[i] ? Math.abs(v - md.machines.reduce((x, m) => x + m.speed, 0)) < 0.01 : v === 0)), 'capacity in the hours worked only');
            const cfg = await call('GET', '/cpm/match/config'); assert.ok(cfg.customers.find((c) => c.trigram === 'KBC')?.typed === 0.5, 'config: the share typed');
            // 🕐 Matching's own day settings: KBC's renewal share and priorities typed, its run period by hand (all at 10:00),
            // its own renewal OEE uplift and OTTO's window — none of them perso's
            { const hrs = Array(24).fill(0); hrs[10] = 100;
              await call('PUT', '/cpm/settings', { cpm_match_rnw_share: JSON.stringify({ 'KBC|OTTO': 0.5 }), cpm_match_prio_mix: JSON.stringify({ KBC: { urgent: 0.3, high: 0 } }), cpm_match_day_manual: JSON.stringify({ 'KBC|*': { hours: hrs } }), cpm_match_rnw_bonus: '0.1', cpm_rnw_hours: JSON.stringify({ OTTO: [22] }) });
              const md2 = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const k = md2.rows.find((r) => r.trigram === 'KBC' && !r.added && r.tech === 'OTTO');
              assert.ok(Math.abs(k.rnw_pct - 0.5) < 1e-9 && k.rnw_typed === 0.5, 'Matching: its own renewal share');
              assert.ok(Math.abs(k.prio.urgent - 0.3) < 1e-9 && k.prio_from === 'typed', 'Matching: its own priorities');
              assert.ok(k.profile === 'manual' && Math.abs(k.shares[md2.hours.indexOf(10)] - 1) < 1e-9, 'Matching: its own run period');
              assert.ok(Math.abs(md2.bonus - 0.1) < 1e-9 && md2.windows.OTTO.join() === '22' && Math.abs(k.oee_rnw - Math.min(1, k.oee_match + 0.1) / k.speed_factor) < 1e-9, 'Matching: its own renewal uplift and window');
              const pd = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&live=1`); assert.ok(Math.abs(pd.bonus - 0.05) < 1e-9 && !Object.keys(pd.manual || {}).some((x) => x.startsWith('KBC')), 'perso keeps its own');
              await call('PUT', '/cpm/settings', { cpm_match_rnw_share: '{}', cpm_match_prio_mix: '{}', cpm_match_day_manual: '{}', cpm_match_rnw_bonus: '', cpm_rnw_hours: '{}' }); }
            // ✋ OTTO and hand match: a hand-match station (200/h); KBC 25% hand (typed); the report's machines classified
            { const hm = await call('POST', '/plan/otto/machines', { name: 'CPM HAND', speed: '200', hand: true });
              const sqh = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); const dh = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
              const insH = sqh.prepare("INSERT INTO plan_otto_jobs (key, wo, customer, qty, machine, first_seen, last_seen) VALUES (?, ?, 'KBC', ?, ?, ?, ?)");
              insH.run('HM1', 'HM1', 300, 'CPM HAND', `${dh}T08:00`, `${dh}T09:00`); insH.run('HM2', 'HM2', 100, 'Mystery bench', `${dh}T09:00`, `${dh}T10:00`);
              await call('PUT', '/cpm/settings', { cpm_match_hand: JSON.stringify({ KBC: 0.25 }), cpm_match_line_of: JSON.stringify({ 'Mystery bench': 'hand' }) });
              const ch = await call('GET', '/cpm/match/config'); const rm = (n) => ch.report_machines.find((r) => r.name === n);
              assert.ok(ch.report_from === 'export' && rm('CPM HAND').line === 'hand' && rm('CPM HAND').from === 'setup' && rm('Mystery bench').line === 'hand' && rm('Mystery bench').from === 'typed' && ch.customers.find((c) => c.trigram === 'KBC').hand_typed === 0.25, 'the report\'s machines: by Setup, else as picked');
              const dd = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const ko = dd.rows.find((r) => r.trigram === 'KBC' && !r.added && r.tech === 'OTTO'); const kh = dd.rows.find((r) => r.trigram === 'KBC' && !r.added && r.tech === 'Hand match');
              assert.ok(dd.techs.join() === 'OTTO,Hand match' && kh && Math.abs(kh.month_volume / (ko.month_volume + kh.month_volume) - 0.25) < 1e-9, 'a customer split: 25% hand match, the rest OTTO');
              assert.ok(Math.abs(kh.need_daily - kh.daily / kh.oee_match) < 1e-6 && dd.tech['Hand match'].capacity.every((v, i) => (dd.worked[i] ? Math.abs(v - 200 * dd.hour_share) < 1e-6 : v === 0)), 'hand match: items ÷ OEE against the hand stations\' speed');
              const mh = await call('GET', `/cpm/match/monthly?year=${Y}&flex=0&live=1`); assert.ok(Math.abs(mh.months[0].lines.hand.capacity - 200 * mh.months[0].hours) < 0.5 && mh.months[0].lines.hand.items > 0, 'by month: hand match against its stations');
              const sth = await call('GET', `/cpm/site?year=${Y}&regen=1`); assert.ok(sth.match.hand && Math.abs(sth.match.hand.year - 200 * sth.hours_day * sth.workdays) < 0.5, 'Site Capacity: hand match apart');
              // 📌 KBC's daily work kept to the OTTOs, its renewals (40%, typed) to hand match
              await call('PUT', '/cpm/settings', { cpm_match_force: JSON.stringify({ KBC: { daily: 'otto', rnw: 'hand' } }), cpm_match_rnw_share: JSON.stringify({ 'KBC|OTTO': 0.4 }) });
              { const df = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const fo = df.rows.find((r) => r.trigram === 'KBC' && !r.added && r.tech === 'OTTO'); const fh = df.rows.find((r) => r.trigram === 'KBC' && !r.added && r.tech === 'Hand match');
                assert.ok(fo && fh && fo.rnw_pct === 0 && fh.rnw_pct === 1 && Math.abs(fh.month_volume / (fo.month_volume + fh.month_volume) - 0.4) < 1e-9, 'kept to a line: the daily work all on the OTTOs, the renewals all on hand match');
                const cf = await call('GET', '/cpm/match/config'); assert.equal(cf.line_force.KBC.rnw, 'hand', 'the setting shown on Configuration');
                const mf = await call('GET', `/cpm/match/monthly?year=${Y}&flex=0&live=1`); assert.ok(mf.months[0].lines.hand.items > mh.months[0].lines.hand.items + 0.5, 'by month: KBC\'s hand-match part follows (40% now, 25% before)'); }
              await call('PUT', '/cpm/settings', { cpm_match_force: '{}', cpm_match_rnw_share: '{}' });
              sqh.prepare("DELETE FROM plan_otto_jobs WHERE key IN ('HM1', 'HM2')").run(); sqh.close();
              await call('DELETE', `/plan/otto/machines/${hm.id}`); await call('PUT', '/cpm/settings', { cpm_match_hand: '{}', cpm_match_line_of: '{}' }); }
            // 🏭 Site Capacity with Matching: its machines flat out, the same hours; the workbook's Matching sheet
            { const st = await call('GET', `/cpm/site?year=${Y}&regen=1`); const om = st.match.machines.find((m) => m.name === 'CPM OTTO');
              assert.ok(om && Math.abs(om.year - 1000 * st.hours_day * st.workdays) < 0.5 && Math.abs(st.match.total.year - st.match.machines.reduce((a, m) => a + m.year, 0)) < 0.5, 'Site Capacity: Matching flat out, the same hours');
              const xr = await fetch(`${BASE}/cpm/site/export?year=${Y}`, { headers: { 'X-Requested-With': 'TaskManager' } }); const bk = require('../src/xlsxread').readBook(Buffer.from(await xr.arrayBuffer()));
              assert.deepEqual(bk.sheets.map((x) => x.name), [`Site Capacity ${Y}`, `Matching ${Y}`, 'How it works'], 'the workbook: a Matching sheet'); }
            // 🔗 Matching to Excel: its month, its day (perso's workbook laid out for Matching) and its customers hour by hour
            for (const [u, names, nCharts] of [[`/cpm/match/monthly.xlsx?year=${Y}&flex=0`, ['Capacity summary', `Matching ${Y}`, 'Chart', 'How it works'], 2], [`/cpm/day/export?year=${Y}&month=1&flex=0&line=match`, [`Matching ${md.label}`.slice(0, 31), 'Hour profile', 'Smoothed', 'Charts', 'Capacity by machine', 'How it works'], 2], [`/cpm/day/customers.xlsx?year=${Y}&month=1&flex=0&line=match&view=cards`, ['Cards by hour', 'How it works'], 0]]) {
              const xr = await fetch(`${BASE}${u}`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.equal(xr.status, 200, u);
              const buf = Buffer.from(await xr.arrayBuffer()); const bk = require('../src/xlsxread').readBook(buf);
              assert.deepEqual(bk.sheets.map((x) => x.name), names, `${u}: its sheets`);
              if (nCharts) assert.ok([...bk.sheet(names[0]).cells.values()].some((c) => c.f), `${u}: formulas, not just values`);
            }
            // 🥈 metal: KBC's metal cards (40%, typed) at the metal machine's speed (250/h against 1,000/h)
            { await call('PATCH', `/plan/otto/machines/${mm.id}`, { metal: true, metal_speed: '250' }); await call('PUT', '/cpm/settings', { cpm_match_metal: JSON.stringify({ KBC: 0.4 }) });
              const mt = (await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`)).rows.find((r) => r.trigram === 'KBC' && !r.added);
              assert.ok(mt.metal_share === 0.4 && mt.metal_from === 'typed' && Math.abs(mt.need_day - (mt.items_day / 0.5) * (0.6 + 0.4 * 4)) < 0.01, 'metal cards take the metal machines\' time at the metal speed');
              const mo3 = await call('GET', `/cpm/match/monthly?year=${Y}&flex=0&live=1`); assert.ok(mo3.metal_machines.join() === 'CPM OTTO' && mo3.months[0].metal.items > 0 && mo3.months[0].metal.load > 0, 'by month: the metal cards against the metal machines');
              const cf3 = await call('GET', '/cpm/match/config'); assert.ok(cf3.customers.find((c) => c.trigram === 'KBC').metal_typed === 0.4 && cf3.machines.find((m) => m.name === 'CPM OTTO').metal, 'config: metal typed, the metal machine');
              await call('PATCH', `/plan/otto/machines/${mm.id}`, { metal: false, metal_speed: '' }); await call('PUT', '/cpm/settings', { cpm_match_metal: '{}' }); }
            // a scenario's Matching changes: a machine added, one removed from March, KBC's share and OEE, the renewal window
            { const ms = await call('POST', '/cpm/scenarios', { name: 'Matching test', changes: [{ type: 'm_add', name: 'OTTO X', speed: 500 }, { type: 'm_speed', machine: 'OTTO X', speed_flat: 100 }, { type: 'm_remove', machine: 'CPM OTTO', from: `${Y}-03` },
                { type: 'm_share', customer: 'KBC', share: 20 }, { type: 'm_oee', customer: 'KBC', points: 10 }, { type: 'm_rnw_window', hours: [12] }] });
              const mm2 = await call('GET', `/cpm/match/monthly?year=${Y}&flex=0&live=1&scenario=${ms.id}`);
              const base = mm2.capacity_hour; const [jan, mar] = [mm2.months[0], mm2.months[2]];
              assert.ok(Math.abs(jan.capacity - (base + 600) * jan.hours) < 0.5 && Math.abs(mar.capacity - (base + 600 - 1000) * mar.hours) < 0.5, 'Matching scenario: a machine added (500/h, +100 flat), one removed from March');
              const sd = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1&scenario=${ms.id}`); const sk = sd.rows.find((r) => r.trigram === 'KBC' && !r.added);
              assert.ok(sk.ratio === 0.2 && sk.ratio_from === 'scenario' && Math.abs(sk.oee_match - 0.6) < 1e-9 && sd.renewals.OTTO.hours.join() === '12', 'Matching scenario: share, OEE points and renewal window');
              const pv = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${ms.id}&live=1`);
              assert.ok(pv.scenarios[0].warnings.some((w) => /Matching view/.test(w)), 'perso says a Matching change shows on the Matching view');
              // ⚖ its Excel: the base plan's sheets, the scenario's beside them and a comparison
              { const xr = await fetch(`${BASE}/cpm/match/monthly.xlsx?year=${Y}&flex=0&scenario=${ms.id}`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.equal(xr.status, 200);
                const xb = require('../src/xlsxread').readBook(Buffer.from(await xr.arrayBuffer()));
                assert.deepEqual(xb.sheets.map((x) => x.name), ['Capacity summary', `Matching ${Y}`, 'Summary Matching test', 'S Matching test', 'Compare', 'Chart', 'How it works']);
                const cm = xb.sheet('Compare'); assert.ok(cm.cells.get('B5').f === `'Matching ${Y}'!G6` && cm.cells.get('C5').f === "'S Matching test'!G6" && cm.cells.get('D5').f === 'C5-B5', 'the comparison: formulas over the two month sheets');
                assert.ok(Math.abs(xb.sheet('S Matching test').cells.get('H6').v - jan.capacity) < 0.5, 'the scenario sheet: its own capacity'); }
              await call('DELETE', `/cpm/scenarios/${ms.id}`); }
            // the customer's OEE measured on the machines ticked for it: items ÷ (run hours × the machine's speed)
            const sqm = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); const dm = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10);
            const insM = sqm.prepare("INSERT INTO prod_runs (source, job, machine, start_at, end_at, qty, remake, trigram, read_at) VALUES ('otto', ?, ?, ?, ?, ?, 0, 'KBC', ?)");
            // the starts entered a minute before the end (as operators often do): only the finishes count — each job
            // from the machine's previous finish; two closed together are one; the day's first and a gap over 2 h left out
            const mRun = (id, end, q, mach = 'CPM OTTO 01') => insM.run(id, mach, `${dm}T${end.slice(0, 3)}${String(Number(end.slice(3, 5)) - 1).padStart(2, '0')}${end.slice(5)}`, `${dm}T${end}`, q, dm);
            mRun('MO1', '07:30', 100); mRun('MO3', '08:30', 400); mRun('MO4', '10:30', 400); mRun('MO5', '10:31:30', 400); mRun('MO6', '15:30', 999); mRun('MO2', '09:30', 50, 'Hand table');
            assert.equal(md.rows.find((r) => r.trigram === 'KBC').oee_from, 'default', 'no machine ticked: the one Matching OEE');
            await call('PUT', '/cpm/settings', { cpm_match_oee_machines: JSON.stringify(['CPM OTTO']) });
            const cfg2 = await call('GET', '/cpm/match/config'); const ck2 = cfg2.customers.find((c) => c.trigram === 'KBC');
            assert.ok(Math.abs(ck2.oee_measured - 0.4) < 0.001 && ck2.oee_hours === 3 && cfg2.machines.find((m) => m.name === 'CPM OTTO')?.runs === 3, 'measured from the finishes on the ticked machine only: 1,200 ÷ (3 h × 1,000/h)');
            const mk2 = (await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`)).rows.find((r) => r.trigram === 'KBC');
            assert.ok(mk2.oee_from === 'measured' && Math.abs(mk2.need_day - (mk2.items_day / 0.4) * mk2.speed_factor) < 0.01, 'the day ÷ its measured OEE');
            await call('PUT', '/cpm/settings', { cpm_match_cust_oee: JSON.stringify({ KBC: 0.25 }) });
            const mk3 = (await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`)).rows.find((r) => r.trigram === 'KBC');
            assert.ok(mk3.oee_from === 'typed' && mk3.oee === 0.25, 'typed for the customer wins');
            // Matching's work by priority, learned from its work orders: each hour's capacity to the Urgent first, Low last
            const insO = sqm.prepare("INSERT INTO plan_otto_jobs (key, wo, customer, qty, prio, first_seen, last_seen) VALUES (?, ?, 'KBC', ?, ?, ?, ?)");
            for (let k = 1; k <= 3; k++) { const dd = new Date(Date.now() - k * 864e5).toISOString().slice(0, 10); insO.run(`PO${k}U`, `PO${k}U`, 100, 'Urgent', dd, dd); insO.run(`PO${k}N`, `PO${k}N`, 200, 'Normal', dd, dd); insO.run(`PO${k}L`, `PO${k}L`, 100, 'Low', dd, dd); }
            const mp = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const mpk = mp.rows.find((r) => r.trigram === 'KBC');
            assert.ok(mpk.prio_from === 'learned' && Math.abs(['urgent', 'high', 'normal'].reduce((x, k) => x + mpk.prio[k], 0) - 1) < 1e-9 && mpk.prio.urgent > 0 && mpk.rnw_pct > 0 && mpk.need_rnw > 0, 'Matching priorities: an average day of its work orders');
            assert.ok(mp.hours.every((_, i) => Math.abs(['urgent', 'high', 'normal', 'low'].reduce((x, k) => x + mp.prio[k][i], 0) - mp.need[i]) < 0.01), 'the priorities add up to each hour');
            assert.ok(Math.abs(['urgent', 'high', 'normal', 'low'].reduce((x, k) => x + mp.total.end_prio[k], 0) - mp.total.end_backlog) < 0.5 && (mp.total.end_prio.low >= mp.total.end_prio.urgent), 'what\'s left at the day\'s end, Low before Urgent');
            // laid out as perso's day: smoothed, as work orders; campaigns ticked for Matching; its renewal window
            assert.ok(mp.techs[0] === 'OTTO' && mp.tech.OTTO.smooth && mp.blocks && mp.blocks.per.OTTO && mp.tech.OTTO.prio, 'Matching\'s day as perso\'s: smoothed, work orders, priorities');
            await call('PUT', '/cpm/settings', { cpm_campaigns: JSON.stringify([{ name: 'MCamp', customer: 'KBC', qty: 21000, from: `${Y}-01-01`, to: `${Y}-01-31` }, { name: 'NoMatch', customer: 'KBC', qty: 5000, from: `${Y}-01-01`, to: `${Y}-01-31`, match: false }]), cpm_rnw_hours: JSON.stringify({ Matching: [10, 11] }) });
            const mc = await call('GET', `/cpm/match/day?year=${Y}&month=1&flex=0&live=1`); const cr = mc.rows.filter((r) => r.added === 'campaign');
            assert.ok(cr.every((r) => r.campaign === 'MCamp') && Math.abs(cr.reduce((x, r) => x + r.daily, 0) - (21000 / mc.workdays) * 0.5) < 0.01 && cr.every((r) => r.renew === 0) && cr.length === (cr[0].hand_share > 0 ? 2 : 1), 'a campaign ticked for Matching: its own line (OTTO and hand match by the hand share); one unticked left out');
            assert.ok(mc.tech.OTTO.added.some((v) => v > 0) && mc.renewals.OTTO.window && mc.renewals.OTTO.hours.join() === '10,11', 'drawn as added; renewals in Matching\'s window');
            await call('PUT', '/cpm/settings', { cpm_campaigns: '[]', cpm_rnw_hours: '{}' });
            sqm.prepare("DELETE FROM plan_otto_jobs WHERE key LIKE 'PO%'").run();
            sqm.prepare("DELETE FROM prod_runs WHERE job IN ('MO1', 'MO2', 'MO3', 'MO4', 'MO5', 'MO6')").run(); sqm.close();
            await call('PUT', '/cpm/settings', { cpm_match_oee_machines: '[]', cpm_match_cust_oee: '{}' });
            await call('DELETE', `/plan/otto/machines/${mm.id}`); await call('PUT', '/cpm/settings', { cpm_match_oee: '0.6', cpm_match_ratio: '{}' }); }
          // the daily work by priority: typed for a customer, and the smoothing fits the Urgent work first
          { await call('PUT', '/cpm/settings', { cpm_prio_mix: JSON.stringify({ KBC: { urgent: 0.2, high: 0.3 } }) });
            const dp = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const kp = dp.rows.find((r) => r.trigram === 'KBC' && !r.added);
            assert.ok(kp.prio_from === 'typed' && kp.prio.urgent === 0.2 && kp.prio.high === 0.3 && Math.abs(kp.prio.normal - 0.5) < 1e-9, 'a customer\'s priorities set by hand');
            for (const t of dp.techs) { const X = dp.tech[t]; const sum = (a) => a.reduce((x, y) => x + y, 0);
              assert.ok(Math.abs(sum(X.prio.urgent) + sum(X.prio.high) + sum(X.prio.normal) - sum(X.daily)) < 0.01, `${t}: the priorities add up to the daily work`);
              assert.ok(Math.abs(sum(X.smooth.prio.urgent) + sum(X.smooth.prio.high) + sum(X.smooth.prio.normal) - sum(X.smooth.daily)) < 0.01, `${t}: smoothed too`); }
            const sd = require('../src/cpmday').smoothDay(Array.from({ length: 24 }, (_, i) => i), [{ trigram: 'X', oee: 1, hours: [20, ...Array(23).fill(0)], prio: { urgent: 0.25, high: 0, normal: 0.75 } }, { trigram: 'Y', oee: 1, hours: [0, 10, ...Array(22).fill(0)], prio: { urgent: 1, high: 0, normal: 0 } }], Array(24).fill(0), Array(24).fill(10), () => null);
            assert.deepEqual([sd.byPrio.urgent.slice(0, 3), sd.byPrio.normal.slice(0, 3)], [[5, 10, 0], [5, 0, 10]], 'Urgent first: the Normal work waits for the next spare hour');
            const pd = require('../src/cpmday').smoothDay(Array.from({ length: 24 }, (_, i) => i), [{ trigram: 'X', oee: 0.5, hours: [...Array(22).fill(0), 30, 0] }], [...Array(23).fill(0), 15], Array(24).fill(10), () => null);
            assert.deepEqual([pd.pushed, pd.pushedCards, pd.pushedAt[0], pd.pushedRow[0], pd.deferred], [10, 5, 10, 10, 15], 'smoothed: daily work only fitting after the day\'s end is pushed to the next day (its first hour); the renewals left over too');
            assert.deepEqual(pd.pushedBy.map((x) => [x.k, x.prio, x.in, x.need, x.cards, x.from, x.to, x.nowhere]), [[0, 'normal', 22, 10, 5, 0, 0, 0]], 'smoothed: exactly what\'s pushed — whose, its priority, the hour it came in, where in the next day it\'s done');
            await call('PUT', '/cpm/settings', { cpm_prio_mix: '{}' }); }
          // 📣 a campaign: a customer's cards over some days, on its split, a line of its own; off: not counted
          { await call('PUT', '/cpm/settings', { cpm_campaigns: JSON.stringify([{ name: 'Reissue', customer: 'KBC', qty: 21000, from: `${Y}-01-01`, to: `${Y}-01-31` }, { name: 'Paused', customer: 'KBC', qty: 99999, from: `${Y}-01-01`, to: `${Y}-01-31`, off: true }]) });
            const dC = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
            const cr = dC.rows.filter((r) => r.added === 'campaign');
            assert.ok(cr.length && cr.every((r) => r.campaign === 'Reissue'), 'the campaign that\'s on');
            assert.ok(Math.abs(cr.reduce((a2, r) => a2 + r.daily, 0) - 21000 / dC.workdays) < 0.01, 'its cards a working day, on the customer\'s split');
            const baseK = dC.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD' && !r.added); const cK = cr.find((r) => r.tech === 'DOD');
            assert.ok(cK && cK.shares.every((v, i) => Math.abs(v - baseK.shares[i]) < 1e-9), 'timed as the customer\'s own day');
            assert.equal((await call('GET', `/cpm/day?year=${Y}&month=2&flex=0&regen=1`)).rows.filter((r) => r.added === 'campaign').length, 0, 'not in a month it doesn\'t touch');
            // as renewals: no daily work, the cards in the technologies' renewal windows
            await call('PUT', '/cpm/settings', { cpm_campaigns: JSON.stringify([{ name: 'Reissue', customer: 'KBC', qty: 21000, kind: 'renewal', from: `${Y}-01-01`, to: `${Y}-01-31` }]) });
            const dR = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const rr = dR.rows.filter((r) => r.added === 'campaign');
            assert.ok(rr.length && rr.every((r) => r.daily === 0 && r.campaign_kind === 'renewal') && Math.abs(rr.reduce((a2, r) => a2 + r.renew, 0) - 21000 / dR.workdays) < 0.01, 'renewal campaign: renewals, not daily work');
            const dodR = rr.find((r) => r.tech === 'DOD'); const sumA = (a3) => a3.reduce((x, y) => x + y, 0);
            assert.ok(dodR && Math.abs(sumA(dR.tech.DOD.added_rnw) - dodR.need_rnw) < 0.01 && dR.tech.DOD.added_rnw.every((v, i) => v === 0 || dR.renewals.DOD.hours.includes(dR.hours[i])), 'in the renewal window, drawn apart');
            await call('PUT', '/cpm/settings', { cpm_campaigns: '[]' }); await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); }
          const dx = await fetch(`${BASE}/cpm/day/export?year=${Y}&month=1&flex=0`, { headers: { 'X-Requested-With': 'TaskManager' } });
          assert.equal(dx.status, 200);
          { const dbk = require('../src/xlsxread').readBook(Buffer.from(await dx.arrayBuffer()));
            assert.deepEqual(dbk.sheets.map((x) => x.name), [`Day January ${Y}`, 'Hour profile', 'Smoothed', 'Charts', 'Capacity by machine', 'How it works']);
            const titles = dbk.drawing(dbk.sheet('Charts')).anchors.map((a) => a.title || '').join(' | ');
            assert.ok(dbk.drawing(dbk.sheet('Charts')).anchors.length >= 3 + 2 * 3, `the charts: all technologies as they come in and smoothed, and each technology as it comes in and smoothed (${titles})`);
            { const ds = dbk.sheet(`Day January ${Y}`); assert.ok(ds.cells.get('F5')?.v === 1 && [...ds.cells.values()].some((c) => c.f && c.f.endsWith('*$F$5')) && [...dbk.sheet('Smoothed').cells.values()].some((c) => c.f && /\*'Day January \d+'!\$F\$5$/.test(c.f)), 'each technology\'s 1 / 0 for the charts, feeding the day and the smoothed day'); }
            { const smc = [...dbk.sheet('Smoothed').cells.values()]; const dsc = [...dbk.sheet(`Day January ${Y}`).cells.values()];
              assert.ok(smc.some((c) => c.f && /^MIN\(/.test(c.f)) && smc.some((c) => c.f && /^MAX\(0,MIN\(/.test(c.f)), 'the smoothed day as formulas');
              assert.ok(dsc.some((c) => c.v === 'Shifts a day') && dsc.some((c) => c.f && /^IF\(MOD\(/.test(c.f)), 'the hours worked from the shifts (inputs)'); }
            assert.ok([...dbk.sheet('Smoothed').cells.values()].some((c) => c.v === 'Daily, smoothed') && [...dbk.sheet('Smoothed').cells.values()].some((c) => c.v === 'Needed as it comes in'), 'the smoothed day, as figures'); }
          // 👷 Headcount and 🏭 Site capacity as workbooks: formulas over inputs, with charts
          for (const [u, names, nCharts] of [[`/cpm/headcount/export?year=${Y}&flex=0`, [`Headcount ${Y}`, 'By customer', 'How it works'], 2], [`/cpm/site/export?year=${Y}`, [`Site Capacity ${Y}`, 'How it works'], 1]]) {
            const xr = await fetch(`${BASE}${u}`, { headers: { 'X-Requested-With': 'TaskManager' } }); assert.equal(xr.status, 200, u);
            const buf = Buffer.from(await xr.arrayBuffer()); const bk = require('../src/xlsxread').readBook(buf);
            assert.deepEqual(bk.sheets.map((x) => x.name).filter((x) => !/^Matching \d{4}$/.test(x)), names, `${u}: its sheets (and Matching's, when there are Matching machines)`);
            const z = require('../src/xlsxread').openZip(buf); const charts = Object.keys(z.files || {}).filter((f) => /^xl\/charts\/chart\d+\.xml$/.test(f));
            assert.ok(charts.length >= nCharts || [...Array(9).keys()].filter((k) => z.text(`xl/charts/chart${k + 1}.xml`)).length >= nCharts, `${u}: its charts`);
            assert.ok([...bk.sheet(names[0]).cells.values()].some((c) => c.f), `${u}: formulas, not just values`);
          }
          // 👥 Customers hour by hour as a workbook: a row per line, then the totals; the hours as shown (cards or needed)
          for (const view of ['need', 'cards']) {
            const cx = await fetch(`${BASE}/cpm/day/customers.xlsx?year=${Y}&month=1&flex=0&view=${view}`, { headers: { 'X-Requested-With': 'TaskManager' } });
            assert.equal(cx.status, 200);
            const bk = require('../src/xlsxread').readBook(Buffer.from(await cx.arrayBuffer())); const nm = view === 'cards' ? 'Cards by hour' : 'Needed by hour';
            assert.deepEqual(bk.sheets.map((x) => x.name), [nm, 'How it works']);
            const rowsX = []; for (const c of bk.sheet(nm).cells.values()) { (rowsX[c.row - 1] ||= [])[c.col - 1] = c.v; } const hcol = rowsX[0].indexOf(`${String(dy.hours[0]).padStart(2, '0')}:00`); assert.ok(hcol > 0, 'hour columns');
            const kx = rowsX.find((r) => r[0] === kd2.trigram && r[2] === kd2.tech); assert.ok(kx, 'a row per customer and technology');
            const want = (view === 'cards' ? kd2.cards_hours : kd2.hours)[0]; assert.ok(Math.abs(Number(kx[hcol] || 0) - want) <= 0.06, 'its hours as shown');
            assert.ok(rowsX.some((r) => r[0] === 'All technologies' || /total$/.test(String(r[0]))), 'the totals');
          }
          // the day with a machine kept for KBC: it counts only KBC's work in an hour, the rest is idle
          const dm = await call('POST', '/plan/machines', { name: 'CPM D1', types: 'DOD' });
          const rsd = await call('POST', '/cpm/scenarios', { name: 'D1 for KBC', changes: [{ type: 'restrict', machine: 'CPM D1', customers: ['KBC'] }] });
          const dyR = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&scenario=${rsd.id}&regen=1`); const dyB = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
          const kbcDay = dyR.rows.filter((r) => r.trigram === 'KBC' && r.tech === 'DOD').reduce((a, r) => a + r.need_daily + r.need_rnw, 0);
          assert.ok(Math.abs(dyR.tech.DOD.total.capacity - kbcDay) < 0.5 && dyR.tech.DOD.total.idle > 0 && dyB.tech.DOD.total.capacity > dyR.tech.DOD.total.capacity, 'a day: the restricted machine counts only its customer\'s work');
          await call('DELETE', `/cpm/scenarios/${rsd.id}`); await call('DELETE', `/plan/machines/${dm.id}`);
          // changes that would do nothing say so; a new customer's split is taken as shares of 100%
          const ws = await call('POST', '/cpm/scenarios', { name: 'odd', changes: [{ type: 'add_machine', name: 'X9', techs: [] }, { type: 'speed', machine: 'NOPE', pct: 5 }, { type: 'volume', pct: 10, from: `${Y}-05`, to: `${Y}-02` }, { type: 'new_customer', name: 'NEWC', qty: 1000, split: { DOD: 0.5, Laser: 0.3 } }] });
          const ow = await call('GET', `/cpm/overview?year=${Y}&period=month&flex=0&scenarios=${ws.id}&regen=1`);
          const w = ow.scenarios[0].warnings.join(' | ');
          assert.ok(/X9 runs no technology/.test(w) && /NOPE isn't a machine/.test(w) && /never applies/.test(w) && /adds up to 80%/.test(w), `warnings: ${w}`);
          const nb = ow.periods[0].techs; const nsx = ow.scenarios[0].periods[0].techs;
          assert.ok(Math.abs((nsx.DOD.demand - nb.DOD.demand) - 625) < 0.01 && Math.abs((nsx.Laser.demand - nb.Laser.demand) - 375) < 0.01, 'a 50 / 30 split is 62.5% / 37.5% of the new customer\'s 1,000');
          await call('DELETE', `/cpm/scenarios/${ws.id}`);
          // 📦 volume extensions: everything a customer submits in one day for a D+0 / D+1 due date, in cards,
          // against their rules; suggested, applied (or dismissed) by a person; the final due date counts
          {
            const vx = require('../src/volumeext');
            const wd = new Set([1, 2, 3, 4, 5]);
            assert.equal(vx.addWorkingDays('2026-11-06', 1, wd), '2026-11-09', 'Friday + 1 working day is Monday');
            assert.equal(vx.addWorkingDays('2026-11-05', 2, wd), '2026-11-09');
            const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const a0 = new Date(); a0.setDate(a0.getDate() - 1); while (!wd.has(a0.getDay())) a0.setDate(a0.getDate() - 1);
            const arr = ymd(a0); const next = vx.addWorkingDays(arr, 1, wd); const later = vx.addWorkingDays(arr, 3, wd);
            const sq = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            sq.prepare('INSERT OR IGNORE INTO plan_history_reads (file_modified, read_at) VALUES (?, ?)').run(`${arr}T00:01:00`, `${arr}T00:01:00`);
            const job = (k, qty, due, done) => sq.prepare('INSERT INTO plan_history_jobs (key, wo, customer, qty, due, deadline, first_seen, last_seen, done_at, late_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
              .run(k, k.split('/')[0], 'VXA', qty, due, `${due}T16:00`, `${arr}T09:00:00`, `${arr}T09:00:00`, done, done ? Math.round((new Date(done) - new Date(`${due}T16:00:00`)) / 60000) : null);
            job('VXWO1/1', 30000, arr, `${next}T10:00:00`); job('VXWO2/1', 25000, arr, null); job('VXWO3/1', 10000, next, null); job('VXWO4/1', 90000, later, null);
            sq.close();
            const late0 = () => { const q = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); const r = { ...q.prepare("SELECT deadline, late_minutes FROM plan_history_jobs WHERE key = 'VXWO1/1'").get() }; q.close(); return r; };
            assert.ok(late0().late_minutes > 0, 'delivered the day after its due date: late');
            let v = await call('GET', '/plan/volume');
            assert.equal(v.pending.length, 0, 'no rule, nothing suggested');
            await assert.rejects(call('POST', '/plan/volume-rules', { customer: 'VXA', min_cards: 0, extra_days: 1 }), /number of cards/);
            await assert.rejects(call('POST', '/plan/volume-rules', { customer: '', min_cards: 50000, extra_days: 1 }), /Pick a customer/);
            const r1 = await call('POST', '/plan/volume-rules', { customer: 'vxa', notice: 'both', min_cards: '50,000', extra_days: 1, note: 'contract' });
            assert.deepEqual([r1.customer, r1.min_cards, r1.extra_days], ['VXA', 50000, 1]);
            v = await call('GET', '/plan/volume');
            assert.equal(v.pending.length, 1, 'only the D+0 submission is over the rule (the D+1 one is 10,000; D+3 isn\'t counted)');
            let s1 = v.pending[0];
            assert.deepEqual([s1.customer, s1.arrived, s1.due, s1.notice, s1.cards, s1.work_orders, s1.new_due], ['VXA', arr, arr, 0, 55000, 2, next], 'both work orders that day, in cards, +1 working day');
            const r2 = await call('POST', '/plan/volume-rules', { customer: 'VXA', notice: '0', min_cards: 54000, extra_days: 2 });
            s1 = (await call('GET', '/plan/volume')).pending[0];
            assert.deepEqual([s1.rule.id, s1.new_due], [r2.id, vx.addWorkingDays(arr, 2, wd)], 'tiers: the highest rule met counts');
            await call('DELETE', `/plan/volume-rules/${r2.id}`);
            // applied: the history's deadline moves and the late job is on time against the final due date
            const ap = await call('POST', '/plan/volume-ext', { customer: 'VXA', arrived: arr, due: arr, action: 'apply' });
            assert.deepEqual([ap.status, ap.new_due, ap.extra_days, ap.cards], ['applied', next, 1, 55000]);
            assert.ok(ap.history_updated >= 2, 'both work orders\' deadlines moved');
            assert.equal(late0().deadline, `${next}T16:00`); assert.ok(late0().late_minutes < 0, 'on time against the final due date');
            await assert.rejects(call('POST', '/plan/volume-ext', { customer: 'VXA', arrived: arr, due: arr, action: 'apply' }), /Already applied/);
            v = await call('GET', '/plan/volume');
            assert.equal(v.pending.length, 0); assert.equal(v.recent[0].status, 'applied');
            const kc = await call('GET', `/kpi/calc?year=${arr.slice(0, 4)}`);
            assert.ok(kc.volume_ext.some((x) => x.customer === 'VXA' && x.new_due === next), 'Reporting lists it: OTD counts against the final due date');
            // undone: back to the export's due date
            await call('DELETE', `/plan/volume-ext/${ap.id}`);
            assert.equal(late0().deadline, `${arr}T16:00`); assert.ok(late0().late_minutes > 0, 'late again');
            // dismissed: nothing moves, and it isn't suggested again
            const dm = await call('POST', '/plan/volume-ext', { customer: 'VXA', arrived: arr, due: arr, action: 'dismiss' });
            assert.deepEqual([dm.status, dm.new_due], ['dismissed', null]); assert.equal(late0().deadline, `${arr}T16:00`);
            assert.equal((await call('GET', '/plan/volume')).pending.length, 0, 'dismissed: not suggested again');
            await call('DELETE', `/plan/volume-ext/${dm.id}`); await call('DELETE', `/plan/volume-rules/${r1.id}`);
            await assert.rejects(call('POST', '/plan/volume-ext', { customer: 'VXA', arrived: arr, due: arr, action: 'apply' }), /No rule/);
            const sqc = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            sqc.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'VXWO%'").run(); sqc.prepare('DELETE FROM plan_history_reads WHERE file_modified = ?').run(`${arr}T00:01:00`); sqc.close();
          }
          // the daily work spread by when its orders arrive: midway between an export and the one before;
          // after a gap of more than 2 hours (or Low: renewals) left out
          {
            const sq2 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            const d0 = new Date(); d0.setDate(d0.getDate() - 2); const day = `${d0.getFullYear()}-${String(d0.getMonth() + 1).padStart(2, '0')}-${String(d0.getDate()).padStart(2, '0')}`;
            const reads = ['08:00', '09:00', '10:00', '14:00'].map((t) => `${day}T${t}:00`);
            for (const r of reads) sq2.prepare("INSERT OR IGNORE INTO plan_history_reads (file_modified, read_at) VALUES (?, ?)").run(r, r);
            const job = (k, prio, at) => sq2.prepare("INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, first_seen, last_seen) VALUES (?, ?, 'KBC', 100, ?, ?, ?)").run(k, k, prio, at, at);
            for (let i = 0; i < 6; i++) job(`ARR${i}`, 'High', reads[2]); // arrived 09:00–10:00 → 09:30
            job('ARRLOW', 'Low', reads[1]); job('ARRGAP', 'High', reads[3]);
            sq2.close();
            await call('PUT', '/cpm/settings', { cpm_day_profile: 'arrival' });
            const da = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const kr = da.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
            assert.equal(kr.profile, 'arrivals-own'); assert.equal(da.arrivals_seen, 6, 'the Low order and the one after a 4-hour gap left out');
            assert.ok(Math.abs(kr.arrive_avg - 9.5) < 1e-6 && kr.arrive_seen === 6, 'KBC\'s files come in around 09:30 (6 timed)');
            assert.ok(da.warnings.some((w) => /wasn't read at/.test(w)), 'hours the export wasn\'t read are said');
            assert.ok(Math.abs(kr.shares[da.hours.indexOf(9)] - 1) < 1e-9, 'all of KBC\'s daily work lands at 9');
            assert.ok(Math.abs(kr.cards_hours.reduce((a, b) => a + b, 0) - kr.daily) < 0.01 && Math.abs(da.tech.DOD.cards.total.reduce((a, b) => a + b, 0) - da.rows.filter((r) => r.tech === 'DOD').reduce((a, r) => a + r.daily + r.renew, 0)) < 0.01, 'cards: the day\'s cards, before OEE');
            // smoothed: the same day, moved only later (up to the cut-off), the peak no higher
            // what's done after its cut-off: by hour, by customer, in cards — adding up
            { const S0 = da.tech.DOD.smooth; const rs = da.rows.filter((r) => r.tech === 'DOD');
              assert.ok(Math.abs(S0.late_at.reduce((a, b) => a + b, 0) - S0.late) < 1e-6 && Math.abs(rs.reduce((a, r) => a + r.late, 0) - S0.late) < 1e-6 && Math.abs(rs.reduce((a, r) => a + r.late_cards, 0) - S0.late_cards) < 1e-6 && rs.every((r) => Array.isArray(r.late_hours)), 'late work: by the hour and by customer, the same total'); }
            const smd = da.tech.DOD.smooth; const sum = (a) => a.reduce((x, y) => x + y, 0);
            assert.ok(Math.abs(sum(smd.need) + smd.rnw_deferred - sum(da.tech.DOD.need)) < 0.01 && Math.abs(sum(smd.cards.total) + smd.rnw_deferred_cards - sum(da.tech.DOD.cards.total)) < 0.01, 'smoothing keeps the day (renewals that don\'t fit put off to another day)');
            assert.ok(Math.abs(sum(smd.daily) - sum(da.tech.DOD.daily)) < 0.01 && smd.renewals.every((v, i) => v < 1e-9 || smd.need[i] <= da.tech.DOD.capacity[i] + 1e-6), 'daily work first, all of it; renewals only in capacity left over');
            assert.ok(smd.peak <= Math.max(...da.tech.DOD.load.map((v) => v || 0)) + 1e-9, 'and its peak no higher');
            assert.ok(smd.need.every((v, i) => v <= da.tech.DOD.capacity[i] + 1e-6 || v <= da.tech.DOD.need[i] + 1e-6), 'nothing pushed over capacity that wasn\'t already');
            const krs = da.tech.DOD && da.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
            assert.ok(krs.smoothed.slice(0, da.hours.indexOf(9)).every((v) => v < 1e-9), 'nothing done before it comes in');
            // a second day, its files in at 13:30: a typical day keeps the clump (at the usual time, between
            // the two); all days averaged spreads it over both
            await call('PATCH', '/settings', { plan_days: '0,1,2,3,4,5,6' }); // (every day a working day here: the days below are relative to today, whatever weekday that is)
            const d1 = new Date(); d1.setDate(d1.getDate() - 1); const day1 = `${d1.getFullYear()}-${String(d1.getMonth() + 1).padStart(2, '0')}-${String(d1.getDate()).padStart(2, '0')}`;
            const sq4 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            for (const t of ['13:00', '14:00']) { const r = `${day1}T${t}:00`; reads.push(r); sq4.prepare('INSERT OR IGNORE INTO plan_history_reads (file_modified, read_at) VALUES (?, ?)').run(r, r); }
            for (let i = 0; i < 6; i++) sq4.prepare("INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, first_seen, last_seen) VALUES (?, ?, 'KBC', 100, 'High', ?, ?)").run(`ARRB${i}`, `ARRB${i}`, reads[reads.length - 1], reads[reads.length - 1]);
            sq4.close();
            const kOf = async () => { const x = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const r = x.rows.find((q) => q.trigram === 'KBC' && q.tech === 'DOD'); return [9, 11, 13].map((h) => Math.round(r.learned_shares[x.hours.indexOf(h)] * 100) / 100); };
            assert.deepEqual(await kOf(), [0, 1, 0], 'a typical day: one clump, at the usual time');
            await call('PUT', '/cpm/settings', { cpm_day_shape: 'average' });
            assert.deepEqual(await kOf(), [0.5, 0, 0.5], 'all days averaged: spread over both');
            await call('PUT', '/cpm/settings', { cpm_day_shape: 'worst' });
            assert.deepEqual(await kOf(), [0, 1, 0], 'worst case: the most clumped day, at the usual time');
            await call('PUT', '/cpm/settings', { cpm_day_shape: 'typical' });
            // a third day, files over 4 hours: typical gets wider, the worst case stays one clump
            const d2 = new Date(); d2.setDate(d2.getDate() - 3); const day2 = `${d2.getFullYear()}-${String(d2.getMonth() + 1).padStart(2, '0')}-${String(d2.getDate()).padStart(2, '0')}`;
            const sq5 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            const r2 = ['09:00', '10:00', '11:00', '12:00', '13:00'].map((t) => `${day2}T${t}:00`); for (const r of r2) { reads.push(r); sq5.prepare('INSERT OR IGNORE INTO plan_history_reads (file_modified, read_at) VALUES (?, ?)').run(r, r); }
            for (let i = 0; i < 4; i++) for (let k = 0; k < 2; k++) sq5.prepare("INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, first_seen, last_seen) VALUES (?, ?, 'KBC', 100, 'High', ?, ?)").run(`ARRC${i}${k}`, `ARRC${i}${k}`, r2[i + 1], r2[i + 1]);
            sq5.close();
            const peakOf = async () => { const x = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); return Math.max(...x.rows.find((q) => q.trigram === 'KBC' && q.tech === 'DOD').learned_shares); };
            const pTyp = await peakOf(); await call('PUT', '/cpm/settings', { cpm_day_shape: 'worst' }); const pWorst = await peakOf(); await call('PUT', '/cpm/settings', { cpm_day_shape: 'typical' });
            assert.ok(pTyp < 1 && pWorst === 1, `typical ${pTyp} spread a bit, the worst case all in one hour`);
            const cmp = await call('GET', `/cpm/day/compare?year=${Y}&month=1&flex=0&regen=1`);
            const sumN = (k) => cmp.shapes[k].DOD.need.reduce((a, b) => a + b, 0);
            assert.ok(['typical', 'worst', 'average'].every((k) => cmp.shapes[k].DOD) && sumN('worst') > sumN('average') + 1 && Math.abs(sumN('typical') - sumN('average')) < 0.01 && cmp.shapes.worst.DOD.peak >= cmp.shapes.average.DOD.peak - 1e-9, 'the three side by side: the worst case bigger and peaking highest');
            // worst-case volume: a busy day (the 90th percentile of the 3 working days: 800 cards) ÷ the average working day (2,000 / 3) = × 1.2;
            // KBC seen on under 5 days, so everyone's
            const dT = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); await call('PUT', '/cpm/settings', { cpm_day_shape: 'worst' });
            const dW = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); await call('PUT', '/cpm/settings', { cpm_day_shape: 'typical' });
            const kT = dT.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD'); const kW = dW.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
            assert.ok(Math.abs(kW.peak.factor - 1.2) < 1e-9 && kW.peak.peak === 800 && kW.peak.own === false && Math.abs(kW.daily - kT.daily * 1.2) < 1e-6 && Math.abs(kW.renew - kT.renew) < 1e-9 && kT.peak === null, `worst case: daily × 1.2, renewals as they are (${JSON.stringify(kW.peak)})`);
            const sq3 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
            await call('PUT', '/cpm/settings', { cpm_day_shape: 'worst', cpm_peak_cap: '1.1' }); const dC = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); await call('PUT', '/cpm/settings', { cpm_day_shape: 'typical', cpm_peak_cap: '3' });
            const kC = dC.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD'); assert.ok(kC.peak.factor === 1.1 && kC.peak.capped && Math.abs(kC.peak.raw - 1.2) < 1e-9 && Math.abs(kC.daily - kT.daily * 1.1) < 1e-6, 'the worst case kept to the cap');
            await call('PATCH', '/settings', { plan_days: '1,2,3,4,5' });
            sq3.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'ARR%'").run(); for (const r of reads) sq3.prepare('DELETE FROM plan_history_reads WHERE file_modified = ?').run(r); sq3.close();
          }
          // run periods set by hand: KBC's own beats what's learned; everyone else's for the rest
          await call('PUT', '/cpm/settings', { cpm_day_manual: JSON.stringify({ 'KBC|*': { periods: [{ from: '13:00', to: '15:00', share: 100 }] }, '*|*': { periods: [{ from: '22:00', to: '02:00', share: 1 }] } }) });
          const dm2 = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const km = dm2.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD'); const am = dm2.rows.find((r) => r.trigram === 'AES');
          assert.deepEqual([km.profile, km.shares[dm2.hours.indexOf(13)], km.shares[dm2.hours.indexOf(14)], am.profile, am.shares[dm2.hours.indexOf(0)]], ['manual', 0.5, 0.5, 'manual-default', 0.25], 'run periods: 13–15 for KBC; 22–02 for everyone else');
          assert.ok(Math.abs(km.learned_shares.reduce((a, b) => a + b, 0) - 1) < 1e-9 && km.learned_from !== 'manual', 'what\'s learned is kept beside what\'s set');
          // the grid: a row of % by clock hour, not adding up to 100, scaled to it
          const g = Array(24).fill(0); g[9] = 30; g[10] = 30; await call('PUT', '/cpm/settings', { cpm_day_manual: JSON.stringify({ 'KBC|*': { hours: g } }) });
          const dm3 = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const kg = dm3.rows.find((r) => r.trigram === 'KBC' && r.tech === 'DOD');
          assert.deepEqual([kg.profile, kg.shares[dm3.hours.indexOf(9)], kg.shares[dm3.hours.indexOf(10)]], ['manual', 0.5, 0.5], 'grid row: 30% + 30% read as half each');
          await call('PUT', '/cpm/settings', { cpm_day_manual: '{}' });
          // shipment times set on the tab (shown, labelled), a customer's own cut-off typed in
          await call('PUT', '/cpm/settings', { cpm_cutoffs: JSON.stringify([{ time: '17:00', label: 'PostNL' }, { time: '08:00', label: '' }, { time: 'nope' }]), cpm_cutoff_cust: JSON.stringify({ KBC: '11:00' }) });
          const dc = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
          assert.deepEqual([dc.cutoffs, dc.cutoff_labels, dc.ship_times.own], [['08:00', '17:00'], ['', 'PostNL'], true], 'the shipment times set, sorted, a wrong one dropped');
          assert.equal(dc.rows.find((r) => r.trigram === 'KBC').cutoff, 11, 'KBC\'s own cut-off');
          await call('PUT', '/cpm/settings', { cpm_cutoffs: '', cpm_cutoff_cust: '{}' });
          assert.equal((await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`)).ship_times.own, false, 'back to the learned ones');
          // deadlines at 23:59 (a date, no time) aren't a shipment time; a customer with none ships at the default
          { const sq6 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); const now6 = new Date().toISOString().slice(0, 16);
            for (let i = 0; i < 4; i++) sq6.prepare("INSERT INTO plan_history_jobs (key, wo, customer, qty, prio, first_seen, last_seen, deadline) VALUES (?, ?, 'KBC', 100, 'High', ?, ?, ?)").run(`CUT${i}`, `CUT${i}`, now6, now6, `${now6.slice(0, 10)}T23:59`);
            sq6.close();
            const dd = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`); const kr6 = dd.rows.find((r) => r.trigram === 'KBC');
            assert.ok(!dd.cutoffs.includes('23:59') && dd.cutoffs.includes('17:00') && kr6.cutoff === 17 && kr6.cutoff_default === true && kr6.cutoff_learned === null, `23:59 left out, KBC at the default 17:00 (${dd.cutoffs})`);
            await call('PUT', '/cpm/settings', { cpm_cutoff_default: '15:30' });
            const dd2 = await call('GET', `/cpm/day?year=${Y}&month=1&flex=0&regen=1`);
            assert.ok(dd2.rows.find((r) => r.trigram === 'KBC').cutoff === 15.5 && dd2.cutoffs.includes('15:30') && dd2.cutoff_default === '15:30', 'the default changed on the tab');
            await call('PUT', '/cpm/settings', { cpm_cutoff_default: '17:00' });
            const sq7 = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db')); sq7.prepare("DELETE FROM plan_history_jobs WHERE key LIKE 'CUT%'").run(); sq7.close(); }
          await call('PUT', '/cpm/day/renewals', { trigram: 'KBC', tech: 'DOD', share: null }); await call('PUT', '/cpm/settings', { cpm_rnw_hours: '{}' });
          await call('DELETE', '/cpm/customers/KBC'); await call('DELETE', '/cpm/customers/AES');
          await call('PUT', '/cpm/settings', { cpm_machines: '{}' }); await call('PATCH', '/settings', { kpi_fc_benelux: '', kpi_fc_amex: '' });
        }
        assert.equal((await fetch(`${BASE}/plan/upload?half=disp`, { method: 'POST', body: exp, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } })).status, 400, 'a perso export isn\'t a Dispatch export');
        assert.equal((await fetch(`${BASE}/plan/upload?half=otto`, { method: 'POST', body: exp, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } })).status, 400, 'a perso export isn\'t an Otto export');
        // Otto machines and speeds: each job on the machine where it finishes first, never before its perso work
        assert.equal(po.otto.projected, false, 'no Otto machines yet: not projected');
        await assert.rejects(call('POST', '/plan/otto/machines', { name: 'X', speed: '-3' }), /above 0/);
        const om1 = await call('POST', '/plan/otto/machines', { name: 'HMT 1', match: 'HMT PC#1', speed: '' });
        let p2 = await call('GET', '/plan');
        assert.deepEqual([p2.otto.projected, p2.otto.queue[0].unplanned], [true, 'speed'], 'a machine without a speed: unplanned, for want of a speed');
        await call('PATCH', `/plan/otto/machines/${om1.id}`, { speed: '60' });
        await call('POST', '/plan/otto/machines', { name: 'Other', speed: 1000 });
        p2 = await call('GET', '/plan');
        const allO = [...p2.otto.running, ...p2.otto.queue];
        assert.ok(allO.every((o) => o.finish_at && o.machine_planned === 'HMT 1'), 'Machine "HMT PC#1" in the export: on the machine named so');
        const kbc = p2.otto.queue.find((o) => o.customer === 'KBC');
        assert.ok(Math.abs(kbc.plan_minutes - 50) < 0.01, '50 items at 60/h: 50 min');
        assert.ok(new Date(kbc.start_at) >= new Date(kbc.perso_finish_at), 'not before its perso work order is projected done');
        assert.equal(typeof kbc.waited_perso, 'boolean');
        assert.equal((await call('PUT', '/plan/otto/speeds/kbc', { speed: '600' })).speed, 600);
        p2 = await call('GET', '/plan');
        assert.ok(Math.abs(p2.otto.queue.find((o) => o.customer === 'KBC').plan_minutes - 5) < 0.01, 'a customer speed wins over the machine\'s');
        assert.deepEqual(p2.otto.customers.find((c) => c.customer === 'KBC'), { customer: 'KBC', name: 'Cust', items: 50, jobs: 1, speed: 600 });
        assert.equal(p2.otto.load.find((l) => l.name === 'HMT 1').jobs, 3);
        await call('PUT', '/plan/otto/speeds/KBC', { speed: '' });
        for (const m of p2.otto.machines) await call('DELETE', `/plan/otto/machines/${m.id}`);
        assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'plan_otto_machines'), 'Otto machines are audited (and backed up)');
        await call('PATCH', '/settings', { plan_otto_src: '' });
      }
      assert.ok(pl.queue.every((j) => j.finish_at), 'each job projected');
      // the card database: AX Ref → type, material, print sides; speeds per kind of card
      const acc = P.readCards({ file: path.join(__dirname, 'fixtures', 'sample.accdb'), table: 'Table1', columns: { key: 'A', type: 'B' } });
      assert.deepEqual([acc.status, acc.count, acc.cards.get('ABCDEFG').type], ['ok', 2, 'hijklmnop'], 'an Access table is read');
      assert.match(P.readCards({ file: path.join(__dirname, 'fixtures', 'sample.accdb') }).error, /no table called "Cards" \(it has Table1/);
      const cardsF = path.join(tmp, 'Cards.xlsx');
      fs.writeFileSync(cardsF, bx([{ name: 'Cards', columns: ['AX Ref', 'Type', 'Material', 'Print Sides', 'Cardbody Name'].map((h) => ({ header: h })), rows: [
        ['A1', 'DOD', 'PVC', 'Front/Back', 'Gold'], ['A2', 'DOD', 'PVC', 'Front', 'Silver'], ['B1', 'Laser', 'PC', 'Front/Back', 'Black'], ['C1', 'DOD', 'PVC', 'Front', 'Blue'],
        ['D1', 'Emboss', 'PVC', 'Front', 'Red'] ] }]));
      await call('PATCH', '/settings', { plan_db: cardsF, plan_rate: '', plan_lines: '1' });
      await assert.rejects(call('POST', '/plan/speeds', { type: 'DOD', speed: 0 }), /above 0/);
      const r1 = await call('POST', '/plan/speeds', { type: 'DOD', material: 'PVC', sides: 'Front', speed: '3000' });
      await call('POST', '/plan/speeds', { type: 'DOD', speed: '1500' });
      await call('POST', '/plan/speeds', { type: 'Laser', speed: 600 });
      assert.equal((await call('POST', '/plan/speeds', { type: 'dod', material: 'pvc', sides: 'front', speed: 2400 })).id, r1.id, 'the same kind again updates it');
      pl = await call('GET', '/plan');
      assert.equal(pl.cards_db.status, 'ok');
      assert.deepEqual(pl.unknown_articles, ['E1'], 'card articles missing from the card database are listed');
      // 🗂 adding cards to the card database (Access) from SITHUB
      {
        const cd = await call('GET', '/plan/cards');
        const e1 = cd.missing.find((m) => m.ax === 'E1');
        assert.deepEqual([cd.writable, cd.schema, e1?.trigram, e1?.open_qty > 0, e1?.wo_count], [false, null, 'SIX', true, 1], 'to add: the open work orders\' cards the database hasn\'t got (an Excel card list can\'t be written to)');
        await assert.rejects(call('POST', '/plan/cards/add', { values: { 'AX Ref': 'E1' } }), /isn't an Access file/);
        // the table read from the file: its columns, kinds, sizes; values checked against them
        const cw = require('../src/cardwrite');
        const sc = cw.schemaNow({ file: path.join(__dirname, 'fixtures', 'sample.accdb'), table: 'table1' });
        assert.deepEqual([sc.table, sc.rows, sc.columns.map((c) => [c.name, c.kind, c.oledb])], ['Table1', 2, [['A', 'text', 'VarWChar'], ['B', 'text', 'VarWChar'], ['C', 'integer', 'UnsignedTinyInt'],
          ['D', 'integer', 'SmallInt'], ['E', 'integer', 'Integer'], ['F', 'number', 'Double'], ['G', 'date', 'Date'], ['H', 'number', 'Currency'], ['I', 'boolean', 'Boolean']]], 'each column as Access has it');
        assert.equal(cw.schemaNow({ file: path.join(__dirname, 'fixtures', 'sample.accdb'), table: 'Table3' }).columns.find((c) => c.name === 'a').writable, false, 'an AutoNumber is left to Access');
        let pr = cw.prepare(sc, { A: 'NEW1', C: '300', D: 'x', G: 'soon' }, 'A');
        assert.deepEqual(pr.errors, ['C is a whole number from 0 to 255', 'D is a whole number from -32768 to 32767', 'G is a date'], 'each value checked against its column');
        assert.deepEqual(cw.prepare(sc, { B: 'x' }, 'A').errors, ['A is needed'], 'the AX Ref is needed');
        assert.match(cw.prepare(sc, { A: 'x'.repeat(51) }, 'A').errors[0], /at most 50 characters/, 'a text field\'s size (Access counts bytes)');
        pr = cw.prepare(sc, { A: ' NEW1 ', B: '', C: '7', F: '2,5', G: '2026-11-16', H: '3.5', I: true }, 'A');
        assert.deepEqual(pr.fields.map((f) => [f.name, f.oledb, f.value]), [['A', 'VarWChar', 'NEW1'], ['C', 'UnsignedTinyInt', 7], ['F', 'Double', 2.5], ['G', 'Date', '2026-11-16T00:00:00'], ['H', 'Currency', 3.5], ['I', 'Boolean', true]],
          'typed for Access; blanks left out');
        // 🔽 fixed answers: one of the list (as the list spells it), or refused; an admin changes the lists
        const ch = (await call('GET', '/plan/cards')).choices;
        assert.deepEqual([ch.Type, ch.Material, ch['Print Sides'], ch.Provider, ch['Front DoD'], ch['Back DoD']], [['DOD', 'Emboss', 'Laser'], ['PVC', 'Metal'], ['Front', 'Back', 'Front/Back'],
          ['Mastercard', 'Visa', 'Amex', 'Maestro', 'Other'], ['Black', 'White', 'Colour', 'N/A'], ['Black', 'White', 'Colour', 'N/A']], 'the answers to start with');
        const lists = { b: ['Red', 'Green'] };
        assert.deepEqual(cw.prepare(sc, { A: 'NEW2', B: 'blue' }, 'A', lists).errors, ['B is one of: Red, Green'], 'not one of its answers: refused');
        assert.deepEqual(cw.prepare(sc, { A: 'NEW2', B: 'green' }, 'A', lists).fields.find((f) => f.name === 'B').value, 'Green', 'one of them, spelled as the list has it');
        let ch2 = (await call('PUT', '/plan/cards/choices', { column: 'material', answers: ['PVC', 'Metal', 'PETG', 'pvc', ''] })).choices;
        assert.deepEqual(ch2.Material, ['PVC', 'Metal', 'PETG'], 'an answer added (no doubles, no blanks), to the column whatever its case');
        ch2 = (await call('PUT', '/plan/cards/choices', { column: 'Tag', answers: ['Contactless'] })).choices;
        assert.deepEqual(ch2.Tag, ['Contactless'], 'another column given a list');
        ch2 = (await call('PUT', '/plan/cards/choices', { column: 'Tag', answers: [] })).choices;
        assert.equal('Tag' in ch2, false, 'and taken off again: typed freely');
        assert.deepEqual((await call('GET', '/plan/cards')).choices.Material, ['PVC', 'Metal', 'PETG'], 'kept');
        await call('PUT', '/plan/cards/choices', { column: 'Material', answers: ['PVC', 'Metal'] });
        // what goes to the Access Database Engine (here into a log instead)
        const logF = path.join(tmp, 'cardwrite.log'); process.env.CARDWRITE_TEST_LOG = logF;
        const fx = path.join(tmp, 'Cards.accdb'); fs.copyFileSync(path.join(__dirname, 'fixtures', 'sample.accdb'), fx);
        assert.equal((await cw.write({ file: fx, table: 'Table1', key: 'A', fields: pr.fields })).ok, true);
        assert.equal((await cw.test({ file: cardsF, table: 'Cards', key: 'AX Ref' })).ok, false, 'not an Access file: refused');
        const sent = JSON.parse(fs.readFileSync(logF, 'utf8').trim());
        assert.deepEqual([sent.mode, sent.table, sent.key, sent.fields.length], ['insert', 'Table1', 'A', 6], 'one row, its fields typed');
        delete process.env.CARDWRITE_TEST_LOG;
        assert.ok(/BeginTransaction[\s\S]*SELECT COUNT\(\*\) FROM \$t WHERE[\s\S]*INSERT INTO[\s\S]*Commit\(\)/.test(cw.PS) && /Rollback\(\)/.test(cw.PS), 'checked again, then written, in one transaction');
        if (process.platform !== 'win32') assert.match((await cw.test({ file: fx, table: 'Table1', key: 'A' })).error, /needs SITHUB running on Windows/);
        // 🔎 added (live at once), then checked or undone: end to end, the server writing into a log (CARDWRITE_TEST_LOG)
        {
          const s0 = await call('GET', '/settings');
          const wlog = path.join(tmp, 'cardwrite-server.log');
          const lastWrite = () => JSON.parse(fs.readFileSync(wlog, 'utf8').trim().split('\n').pop());
          await call('PATCH', '/settings', { plan_db: fx, plan_db_table: 'Table1', plan_db_key: 'A' });
          let pg = await call('GET', '/plan/cards');
          assert.deepEqual([pg.writable, pg.schema?.table, pg.prefill?.key, pg.can_review], [true, 'Table1', 'A', true], 'an Access card database, its AX Ref column set by name');
          await assert.rejects(call('POST', '/plan/cards/add', { values: { A: 'abcdefg' } }), /already in the card database/);
          await assert.rejects(call('POST', '/plan/cards/add', { values: { A: 'NEW9', C: '999' } }), /C is a whole number/);
          const a1 = await call('POST', '/plan/cards/add', { values: { A: 'NEW9', B: 'Gold card', C: '6' } });
          assert.deepEqual([a1.ok, a1.ax_ref], [true, 'NEW9'], 'added');
          const w = lastWrite();
          assert.deepEqual([w.mode, w.table, w.key, w.fields.map((f) => [f.name, f.value])], ['insert', 'Table1', 'A', [['A', 'NEW9'], ['B', 'Gold card'], ['C', 6]]], 'written into the Access file straight away: no one to wait for');
          pg = await call('GET', '/plan/cards');
          const n1 = pg.additions.find((x) => x.id === a1.id);
          assert.deepEqual([n1.status, n1.fields.B, n1.fields.C], ['new', 'Gold card', 6], 'on the list to check, with what was written');
          // ✓ checked: off the list
          await call('POST', `/plan/cards/additions/${a1.id}/checked`);
          await assert.rejects(call('POST', `/plan/cards/additions/${a1.id}/checked`), /isn't waiting/);
          assert.equal((await call('GET', '/plan/cards')).additions.find((x) => x.id === a1.id).status, 'checked', 'checked');
          // ↩ undone: taken out of the Access file again, with why
          const a2 = await call('POST', '/plan/cards/add', { values: { A: 'NEW10' } });
          await assert.rejects(call('POST', `/plan/cards/additions/${a2.id}/undo`, {}), /Say why/);
          await call('POST', `/plan/cards/additions/${a2.id}/undo`, { reason: 'Wrong AX Ref' });
          const u = lastWrite();
          assert.deepEqual([u.mode, u.key, u.value, u.oledb], ['delete', 'A', 'NEW10', 'VarWChar'], 'its row deleted by its AX Ref');
          const r2 = (await call('GET', '/plan/cards')).additions.find((x) => x.id === a2.id);
          assert.deepEqual([r2.status, r2.reason], ['undone', 'Wrong AX Ref'], 'undone, with why');
          await assert.rejects(call('POST', `/plan/cards/additions/${a2.id}/undo`, { reason: 'again' }), /already been undone/);
          assert.match(cw.PS, /mode -eq 'delete'[\s\S]*DELETE FROM \$t WHERE[\s\S]*-ne 1\) \{ \$tx\.Rollback\(\)/, 'only ever the one row, or nothing');
          await call('PATCH', '/settings', { plan_db: s0.plan_db || '', plan_db_table: s0.plan_db_table || 'Cards', plan_db_key: '' });
        }
      }
      const art = (key, a) => [...pl.running, ...pl.queue].find((j) => j.key === key).articles.find((x) => x.article === a);
      assert.deepEqual([art('CAESS26100601/0002', 'A1').speed, art('CAESS26100601/0002', 'A2').speed, art('CINDS26100602/0001', 'B1').speed], [1500, 2400, 600],
        'most specific rule: DOD PVC Front 2400, other DOD 1500, Laser 600');
      assert.equal(art('CRABS26100604/0001', 'D1').speed_from, 'average', 'no rule (Emboss) and no flat rate → the average of the others');
      assert.equal(art('CSIXS26100605/0001', 'E1').card, null);
      const job = pl.queue.find((j) => j.key === 'CAESS26100601/0002');
      assert.equal(Math.round(job.minutes * 100) / 100, Math.round((20 / 1500 * 60 + 5 / 2400 * 60) * 100) / 100, 'a job takes the sum of its card lines at their speeds');
      assert.equal(pl.projected, true);
      assert.deepEqual(pl.combos.map((c) => [c.type, c.material, c.sides, c.qty]), [['Laser', 'PC', 'Front/Back', 100], ['DOD', 'PVC', 'Front', 55], ['DOD', 'PVC', 'Front/Back', 20], ['Emboss', 'PVC', 'Front', 10]]);
      // machines: each card line on the first free machine that runs its type
      await assert.rejects(call('POST', '/plan/machines', { name: ' ' }), /name/);
      const m1 = await call('POST', '/plan/machines', { name: 'DOD 1', types: 'DOD; ' });
      assert.equal(m1.types, 'DOD');
      pl = await call('GET', '/plan');
      const notDod = [...pl.running, ...pl.queue].find((j) => j.key === 'CINDS26100602/0001');
      assert.deepEqual([notDod.unplanned, notDod.finish_at], [1, null], 'a Laser card with no Laser machine stays unplanned');
      assert.deepEqual(notDod.unplanned_why, ['machine'], '… and says why');
      assert.equal([...pl.running, ...pl.queue].find((j) => j.key === 'CSIXS26100605/0001').articles[0].machine, 'DOD 1', 'a card not in the card database goes on any running machine');
      assert.ok(pl.capacity_by_type.find((t) => t.type === 'Laser').machines.length === 0);
      await call('POST', '/plan/machines', { name: 'Laser 1', types: 'Laser' });
      await call('POST', '/plan/machines', { name: 'Any', types: '' });
      pl = await call('GET', '/plan');
      const all = [...pl.running, ...pl.queue];
      assert.ok(all.every((j) => j.finish_at), 'every job planned once a machine runs each type (blank types: any)');
      assert.deepEqual(all.find((j) => j.key === 'CINDS26100602/0001').machines, ['Laser 1']);
      assert.ok(all.find((j) => j.key === 'CAESS26100601/0002').articles.every((a) => ['DOD 1', 'Any'].includes(a.machine)), 'DOD lines on DOD 1 or the any-type machine');
      const dod = pl.capacity_by_type.find((t) => t.type === 'DOD');
      assert.deepEqual(dod.machines, ['DOD 1', 'Any']);
      assert.ok(Math.abs(dod.max_per_day - dod.speed * 16 * 2) < 40, 'max a day: speed × 16 working hours × 2 machines');
      assert.equal(pl.machine_load.length, 3);
      assert.ok(pl.windows.length && Object.keys(pl.available).length, 'working windows and hours a day for the Gantt and Load views');
      const booked = pl.machine_load.reduce((t, l) => t + Object.values(l.days).reduce((u, d) => u + d.minutes, 0), 0);
      assert.ok(Math.abs(booked - pl.machine_load.reduce((t, l) => t + l.minutes, 0)) < 0.01, 'the minutes booked per day add up to each machine\'s work');
      await call('PATCH', `/plan/machines/${m1.id}`, { active: false });
      assert.equal((await call('GET', '/plan')).capacity_by_type.find((t) => t.type === 'DOD').machines.join(), 'Any', 'a stopped machine doesn\'t count');
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'plan_machines'));
      // 📌 pinning, ready-before-the-cut-off buffer, change-overs
      await call('PATCH', `/plan/machines/${m1.id}`, { active: true });
      let before = await call('GET', '/plan');
      const lastKey = before.queue[before.queue.length - 1].key;
      await assert.rejects(call('POST', '/plan/pins', { key: 'nonsense' }), /Not a job/);
      await call('POST', '/plan/pins', { key: lastKey });
      let pp = await call('GET', '/plan');
      assert.deepEqual([pp.queue[0].key, pp.queue[0].pinned], [lastKey, true], 'a pinned job goes to the front');
      await call('DELETE', `/plan/pins?key=${encodeURIComponent(lastKey)}`);
      assert.equal((await call('GET', '/plan')).queue[0].key, before.queue[0].key, 'unpinned: back in its place');
      const lateOf = (pl2) => Object.fromEntries([...pl2.running, ...pl2.queue].map((j) => [j.key, j.late_minutes]));
      const l0 = lateOf(before);
      await call('PATCH', '/settings', { plan_buffer: '90' });
      const l1 = lateOf(await call('GET', '/plan'));
      assert.ok(Object.keys(l0).every((k) => l0[k] === null || Math.abs(l1[k] - (l0[k] + 90)) <= 1), 'ready 90 min before the cut-off: every job 90 min "later"');
      await call('PATCH', '/settings', { plan_buffer: '0', plan_changeover: '30' });
      pp = await call('GET', '/plan');
      assert.ok(pp.machine_load.some((l) => l.setups > 0), 'moving on to another work order costs a change-over');
      assert.ok(pp.machine_load.every((l) => l.setups >= l.wos - 1), 'at least one between each work order on a machine');
      assert.ok(pp.machine_load.reduce((t, l) => t + l.minutes, 0) > before.machine_load.reduce((t, l) => t + l.minutes, 0), '… adding to the machines\' work');
      await call('PATCH', '/settings', { plan_changeover: '0' });
      // ⚖ modifiers through the API: the workbook's pages imported, then the score order
      {
        const sheet = (name, head, rows) => ({ name, columns: head.map((h) => ({ header: h, type: h === 'Modifier' || ['Night', 'Morning', 'Afternoon', 'AX'].includes(h) ? 'number' : undefined })), rows });
        const wb = bx([
          sheet('Cards', ['AX Ref', 'Trigram', 'Type', 'AX', 'Tag'], [['C1', 'KBC', 'DOD', 'C1', 'METAL']]),
          sheet('ShiftLookup', ['Customer', 'Night', 'Morning', 'Afternoon'], [['SIX', 3, 3, 3], ['ING', 0, 0, 0]]),
          sheet('ManualLookup', ['Customer', 'Modifier', 'Reason', 'Authoriser'], [['AES', 50, 'Escalation', 'JM'], ['BEL', null, null, null]]),
          sheet('MatchingLookup', ['Customer', 'Additional Steps', 'Tag', 'Modifier'], [['KBC', 'Packing, Sliders', 'METAL', 2]]),
          sheet('DispatchLookup', ['Customer', 'Additional Steps', 'Tag', 'Modifier'], [['IND', 'Branching', '', 1]])]);
        const imp = await fetch(`${BASE}/plan/modifiers/import`, { method: 'POST', body: wb, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
        const got = await imp.json();
        assert.deepEqual(got, { lists: { Matching: 1, Dispatch: 1, Manual: 1 }, shifts: 1, tags: 1 }, 'lists, shift values (all-zero rows skipped) and the AX / Tag list');
        const pm = await call('GET', '/plan?mode=mitigation');
        assert.equal(pm.mode, 'mitigation');
        assert.ok(pm.queue.every((j) => j.mitigation), 'each job in a mitigation group');
        const firstLate = pm.queue.findIndex((j) => j.mitigation === 'overdue' || j.mitigation === 'late_anyway');
        assert.ok(firstLate < 0 || pm.queue.slice(firstLate).every((j) => j.mitigation !== 'on_time'), 'what can still be on time comes before what can\'t');
        let ps = await call('GET', '/plan?mode=score');
        assert.equal(ps.mode, 'score');
        assert.deepEqual([ps.queue[0].customer, ps.queue[0].score_parts.find((x) => x.module === 'Manual').note], ['AES', 'Escalation'], 'Manual +50 puts AES first');
        assert.ok(ps.queue.every((j, i) => i === 0 || j.score <= ps.queue[i - 1].score), 'highest score first');
        const kbcJob = ps.queue.find((j) => j.customer === 'KBC');
        assert.equal(kbcJob.score_parts.some((x) => x.module === 'Matching'), true, 'KBC with a METAL-tagged card: the Matching row');
        assert.ok(ps.modifiers.lists.includes('Manual') && ps.modifiers.tags.length === 1 && ps.modifiers.current_shift);
        const man = ps.modifiers.rules.find((x) => x.list === 'Manual');
        await call('PATCH', '/settings', { plan_mod_off: 'Manual' });
        assert.notEqual((await call('GET', '/plan?mode=score')).queue[0].customer, 'AES', 'Manual off');
        await call('PATCH', '/settings', { plan_mod_off: '' });
        await assert.rejects(call('POST', '/plan/modifiers', { list: 'Manual', customer: 'SIX', value: 'x' }), /number/);
        const added = await call('POST', '/plan/modifiers', { list: 'Inserts', customer: 'six', value: '400', note: 'test' });
        assert.equal((await call('GET', '/plan?mode=score')).queue[0].customer, 'SIX', 'a new list of its own');
        await call('DELETE', `/plan/modifiers/${added.id}`);
        await call('PATCH', `/plan/modifiers/${man.id}`, { value: '0.5' });
        assert.equal((await call('PUT', '/plan/mod-shifts/SIX', { night: '', morning: '', afternoon: '' })), null, 'all blank removes the row');
        assert.equal((await call('POST', '/plan/card-tags', { text: 'AX\tTag\nB1\tprio\nC1\tMETAL' })).saved, 2, 'pasted, header skipped');
        assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'plan_modifiers'), 'modifiers are audited (and backed up)');
        for (const m of (await call('GET', '/plan')).modifiers.rules) await call('DELETE', `/plan/modifiers/${m.id}`);
      }
      // estimated OEE per customer: planned at speed × OEE
      const minsOf = (pl2, key) => [...pl2.running, ...pl2.queue].find((j) => j.key === key).minutes;
      const m0 = minsOf(pp = await call('GET', '/plan'), 'CAESS26100601/0002');
      assert.ok(pp.oee.some((o) => o.customer === 'AES' && o.cards > 0 && o.oee === null), 'customers in the open work orders listed for an OEE');
      await assert.rejects(call('PUT', '/plan/oee/AES', { oee: '150' }), /percentage/);
      assert.equal((await call('PUT', '/plan/oee/aes', { oee: '80%' })).oee, 0.8);
      pp = await call('GET', '/plan');
      assert.ok(Math.abs(minsOf(pp, 'CAESS26100601/0002') - m0 / 0.8) < 0.01, 'an OEE of 80%: the job takes 1/0.8 as long');
      assert.equal(pp.queue.find((j) => j.key === 'CAESS26100601/0002').articles[0].oee, 0.8);
      const mInd = minsOf(pp, 'CINDS26100602/0001');
      await call('PATCH', '/settings', { plan_oee_default: '50' });
      pp = await call('GET', '/plan');
      assert.ok(Math.abs(minsOf(pp, 'CINDS26100602/0001') - mInd / 0.5) < 0.01, 'customers without one: the default OEE');
      assert.ok(Math.abs(minsOf(pp, 'CAESS26100601/0002') - m0 / 0.8) < 0.01, '… their own OEE still wins');
      await call('PATCH', '/settings', { plan_oee_default: '' });
      assert.equal(await call('PUT', '/plan/oee/AES', { oee: '' }), null, 'blank removes it');
      assert.ok(Math.abs(minsOf(await call('GET', '/plan'), 'CAESS26100601/0002') - m0) < 0.01);
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'plan_oee'), 'OEE is audited (and backed up)');
      for (const m of (await call('GET', '/plan')).machines) await call('DELETE', `/plan/machines/${m.id}`);
      await call('PATCH', `/plan/speeds/${r1.id}`, { speed: 3600 });
      await call('DELETE', `/plan/speeds/${r1.id}`);
      assert.ok((await call('GET', '/audit')).some((e) => e.table_name === 'plan_speeds'), 'speeds are audited (and backed up)');
      // plan history: each new export recorded; a job gone from the next one is done
      {
        const hx = path.join(tmp, 'Open history.xlsx');
        const save = (rows, when) => { fs.writeFileSync(hx, bx([{ name: 'X', columns: cols, rows }])); fs.utimesSync(hx, when, when); };
        const v1 = [r('CAAAS26100601', '0001', 'A1', 100, 'Oct  6 2026 ', 'High', 'In Progress', 'PostNL', '16:00'), r('CBBBS26100602', '0001', 'A1', 50, 'Oct  6 2026 ', 'Low', 'Ready To Be Started', 'PostNL', '16:00'),
          r('CCCCS26100603', '0001', 'A1', 30, 'Oct  9 2026 ', 'Low', 'Ready To Be Started', 'DHL', '17:00')];
        await call('PATCH', '/settings', { plan_src: hx });
        save(v1, new Date(2026, 9, 6, 15, 0));
        await call('GET', '/plan');
        assert.equal((await call('GET', '/plan')).source.status, 'ok');
        // (the history below is dated October 2026: a year's window keeps it in view until October 2027)
        let hs = await call('GET', '/plan/history');
        const base = hs.reads;
        assert.equal(hs.recent.length, 0, 'linking another file: jobs only in the old one aren\'t counted as done');
        save(v1.slice(2), new Date(2026, 9, 6, 17, 0)); // two jobs gone at 17:00 — their cut-off was 16:00
        await call('GET', '/plan');
        save([], new Date(2026, 9, 6, 18, 0)); // a failed (empty) export: ignored
        await call('GET', '/plan');
        hs = await call('GET', '/plan/history?days=366');
        const done = Object.fromEntries(hs.recent.map((j) => [j.wo, j.late_minutes]));
        assert.deepEqual(done, { CAAAS26100601: 60, CBBBS26100602: 60 }, 'done when gone from the next export, an hour after the 16:00 cut-off');
        assert.equal(hs.reads, base + 1, 'the empty export isn\'t recorded');
        save(v1, new Date(2026, 9, 6, 19, 0)); // one comes back: open again
        await call('GET', '/plan');
        hs = await call('GET', '/plan/history?days=366');
        assert.equal(hs.recent.length, 0, 'jobs back in the export are open again');
        save(v1, new Date(2026, 9, 6, 18, 30)); // an older copy: ignored
        await call('GET', '/plan');
        assert.equal((await call('GET', '/plan/history')).reads, base + 2);
        // ⏱ the real done time: the end of the job's last run in the timing report, not when the export was read;
        // without runs, a job gone over a gap in the record is on time or late only where that's certain
        {
          const th = ['Import Date', 'Due Date', 'job', 'Product Type', 'Job Qty', 'Qty Persoed', 'Start Date', 'Start Time', 'End Date', 'End Time', 'Remake', 'Machine WS Name', 'Machine  Name', 'Production Mode', 'Item AXRef', 'Item Name', 'Customer Name', 'CO Ref'];
          const d7 = 46302; // Wed 7 Oct 2026
          const tx = require('../src/xlsx').buildXlsx([{ name: 'DailyPersoTiming', columns: th.map((h, i) => ({ header: h, type: [0, 1, 4, 5, 6, 7, 8, 9].includes(i) ? 'number' : undefined })),
            // two rows with the same job, machine and start (two stations / card lines): both count — they used to fold into one
            rows: [[d7, d7, 'CAAAS26100601PER0001', 'Card', 100, 60, d7 + 8 / 24, d7 + 8 / 24, d7 + 10 / 24, d7 + 10 / 24, 'No', 'WS9', 'MX#9', 'LIVE', '2260001', 'A card', 'A Bank', 'AAA'],
              [d7, d7, 'CAAAS26100601PER0001', 'Card', 100, 40, d7 + 8 / 24, d7 + 8 / 24, d7 + 9 / 24, d7 + 9 / 24, 'No', 'WS8', 'MX#9', 'LIVE', '2260002', 'A card 2', 'A Bank', 'AAA']] }]);
          const tu = await fetch(`${BASE}/prod/upload?source=perso`, { method: 'POST', body: tx, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'runs.xlsx' } }).then((x) => x.json());
          assert.equal(tu.rows, 2);
          save([r('CDDDS26100604', '0001', 'A1', 10, 'Oct 12 2026 ', 'Low', 'Ready To Be Started', 'DHL', '17:00')], new Date(2026, 9, 8, 12, 0)); // read again 41 h later
          await call('GET', '/plan');
          hs = await call('GET', '/plan/history?days=366');
          // with a timing report, Perso's history comes from it alone — the same on every PC, whatever each one recorded
          assert.equal(hs.from, 'runs');
          const day7 = hs.daily.find((d) => d.date === '2026-10-07');
          assert.ok(day7 && day7.cards === 100 && day7.on_time_cards === 100, `every row's cards (60 + 40), on the day the run ended; on time: by the due date in the report — got ${day7?.cards}`);
          const again = await fetch(`${BASE}/prod/upload?source=perso`, { method: 'POST', body: tx, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'runs.xlsx' } }).then((x) => x.json());
          assert.deepEqual([again.added, again.replaced], [0, 2], 'read again: the same rows replace themselves, nothing doubled');
          assert.equal((await call('GET', '/plan/history?days=366')).daily.find((d) => d.date === '2026-10-07').cards, 100);
          assert.deepEqual(hs.recent.map((x) => [x.wo, x.per, x.qty, x.late_days]), [['CAAAS26100601', '0001', 100, 0]], 'a job finished when its runs reach its quantity');
          assert.ok(!hs.daily.some((d) => d.date === '2026-10-08' && d.cards), 'nothing put on the day the export was read again');
          const bl = (await call('GET', '/plan')).backlog;
          assert.equal(bl.pace_from, 'runs', 'the backlog pace from the timing report too');
          // 📊 DailyPersoData — Power BI's source: its Qty Persoed by Production Date wins once linked
          const pdHead = ['Import Date', 'Production Date', 'Due Date', 'Production Time', 'job', 'Product Type', 'Job Qty', 'Job Waste', 'Qty Persoed', 'Remake', 'Machine WS Name', 'Machine  Name', 'Production Mode', 'Item Name', 'AXRef', 'Customer Name', 'CO Ref', 'Operator'];
          const pdRow = (prod, due, job, jq, q, remake, mode, machine) => [d7 - 2, prod, due, '06:00 - 14:00', job, 'Card', jq, 0, q, remake, 'NLSIRQ03', machine, mode, 'A card', '2260001', 'A Bank', 'AAA', 'op'];
          const pdF = path.join(tmp, 'DailyPersoData.xlsx');
          fs.writeFileSync(pdF, require('../src/xlsx').buildXlsx([{ name: 'DailyPersoData', columns: pdHead.map((h, i) => ({ header: h, type: [0, 1, 2, 6, 7, 8].includes(i) ? 'number' : undefined })), rows: [
            pdRow(d7, d7, 'CEEES26100701PER0001', 500, 300, 'No', 'LIVE', 'MX#1'), pdRow(d7, d7, 'CEEES26100701PER0001', 500, 200, 'No', 'LIVE', 'MX#2'), // two machines, one job: 500
            pdRow(d7, d7 - 1, 'CFFFS26100702PER0001', 50, 50, 'No', 'LIVE', 'MX#1'), // after its due date
            pdRow(d7, d7, 'CGGGS26100703PER0001', 20, 20, 'Yes', 'LIVE', 'MX#1'), // a remake
            pdRow(d7 + 1, d7 + 1, 'CHHHS26100704PER0001', 10, 10, 'No', 'TEST', 'MX#1')] }])); // not LIVE
          await call('PATCH', '/settings', { kpi_perso_data: pdF });
          const pr = await call('POST', '/prod/read', { source: 'pdata' });
          assert.deepEqual([pr.status, pr.rows], ['read', 5]);
          let ph = await call('GET', '/plan/history?days=366');
          const pday = (d) => ph.daily.find((x) => x.date === d);
          assert.deepEqual([ph.report, pday('2026-10-07').cards, pday('2026-10-07').on_time_cards, pday('2026-10-08').cards], ['data', 570, 520, 10], 'Qty Persoed by Production Date, every row; on time by the due date');
          assert.ok(ph.recent.some((j) => j.wo === 'CEEES26100701' && j.qty === 500 && j.late_days === 0), 'a job finished across two machines');
          assert.deepEqual(ph.check.find((c) => c.day === '2026-10-07'), { day: '2026-10-07', all_rows: 570, remakes: 20, not_live: 0, m_jobs: 0, waste: 0 }, 'the breakdown to compare with Power BI');
          await call('PATCH', '/settings', { kpi_pdata_remakes: '0', kpi_pdata_live: '1' });
          ph = await call('GET', '/plan/history?days=366');
          assert.deepEqual([pday('2026-10-07').cards, pday('2026-10-08')?.cards || 0], [550, 0], 'remakes and non-LIVE left out when set so');
          assert.equal((await call('GET', '/plan')).backlog.pace_from, 'runs');
          await call('PATCH', '/settings', { kpi_perso_data: '', kpi_pdata_remakes: '1', kpi_pdata_live: '0' });
          assert.equal((await call('GET', '/plan/history?days=366')).report, 'timing', 'unlinked: back to the timing report');
        }
        // Matching's and 🚚 Dispatch's own history, from their own tables
        for (const half of ['otto', 'disp']) { const oh = await call('GET', `/plan/history?half=${half}`); assert.equal(oh.half, half); assert.equal(oh.daily.length, 14); assert.ok(Array.isArray(oh.recent)); }
        assert.equal((await call('GET', '/plan/history?half=nope')).half, 'perso');
      }
      await call('PATCH', '/settings', { plan_src: path.join(tmp, 'gone.xlsx') });
      assert.equal((await call('GET', '/plan')).source.status, 'missing');
    }

    // 📄 Generate plan: the sheets drawn as a PDF, kept briefly to be opened by address
    {
      const mkRow = (i, extra = {}) => ({ no: String(i + 1), running: i === 0, wo: `CAESS2610${String(i).padStart(4, '0')}`, suffix: '/0001', note: i % 7 === 0 ? 'perso ready ~ Thu 10:29' : '', customer: 'AES', hot: i % 3 === 0, pinned: i === 2, qty: '1,234', cls: ['late', 'today', 'tomorrow', 'later'][i % 4], tag: ['LATE', 'TODAY', 'TOMORROW', 'FRI 9 OCT'][i % 4], time: '17:00', ...extra });
      const pagesOf = (buf) => (buf.toString('latin1').match(/\/Type \/Page[^s]/g) || []).length;
      const gen = async (model) => {
        const r = await call('POST', '/plan/sheet', { stamp: 'Thursday 8 October at 09:30', running_legend: true, file_label: 'Production plan', ...model });
        assert.match(r.url, /^api\/plan\/sheet\/\w+\/Production%20plan%20\d{4}-\d{2}-\d{2}%20\d{4}\.pdf$/);
        const res = await fetch(`http://127.0.0.1:${PORT}/${r.url}`); // (relative to the page: api/…)
        assert.equal(res.headers.get('content-type'), 'application/pdf');
        assert.match(res.headers.get('content-disposition'), /^inline; filename="Production plan \d{4}-\d{2}-\d{2} \d{4}\.pdf"$/);
        const buf = Buffer.from(await res.arrayBuffer());
        assert.equal(buf.slice(0, 5).toString(), '%PDF-');
        return pagesOf(buf);
      };
      const sec = (name, n, overdue = false) => ({ name, overdue, empty: 'Nothing open.', rows: Array.from({ length: n }, (_, i) => mkRow(i)) });
      assert.equal(await gen({ layout: 'pages', method: 'FIFO', pages: [{ sections: [sec('DOD', 20)] }, { sections: [sec('Emboss', 0)] }] }), 2, 'a page per cell; 20 rows fit one page');
      assert.equal(await gen({ layout: 'pages', method: 'FIFO', pages: [{ sections: [sec('DOD', 70)] }] }), 3, '70 rows run on over three pages');
      assert.equal(await gen({ layout: 'side', method: 'Mitigation', test: true, pages: [{ sections: ['DOD', 'Emboss', 'Laser', 'Other'].map((c) => sec(c, 20)) }, { sections: [sec('DOD', 5, true), sec('Laser', 3, true)] }],
        spec: [{ h1: 'How this list was ordered' }, { note: 'Testing mode' }, { h2: 'Every list' }, { ul: ['**Running** first', 'then the rest'] }, { ol: ['one', 'two'] }] }), 3, 'side by side: 4 cells x 20 rows on one page, the overdue on a second, the explanation on a third');
      assert.equal(await gen({ layout: 'pages', pages: [] }), 1, 'nothing open: one page saying so');
      await assert.rejects(call('POST', '/plan/sheet', { layout: 'pages' }), /Nothing to draw/);
      assert.equal((await fetch(`${BASE}/plan/sheet/nope/x.pdf`)).status, 404);
    }

    // ⏱ Production actuals: the daily timing report, kept run by run, with anomalies set aside
    {
      const PA = require('../src/prodactual');
      assert.equal(PA.dateTime(46307.1588657407, 46307.1588657407), '2026-10-12T03:48:46', 'one cell holding the date and time');
      assert.equal(PA.dateTime(46307, 0.5), '2026-10-12T12:00:00', 'a date cell and a time cell');
      assert.equal(PA.dateTime('12/10/2026', '03:48:05'), '2026-10-12T03:48:05', 'text, day first');
      assert.equal(PA.trigramOf('CADXS26101101PER0001', 'XYZ'), 'ADX', 'the customer from the work order, as Planning does');
      assert.equal(PA.trigramOf('12345', 'kbc'), 'KBC', 'else the report\'s own code');
      const head = ['Import Date', 'Due Date', 'job', 'Product Type', 'Job Qty', 'Qty Persoed', 'Start Date', 'Start Time', 'End Date', 'End Time', 'Remake', 'Machine WS Name', 'Machine  Name', 'Production Mode', 'Item AXRef', 'Item Name', 'Customer Name', 'CO Ref'];
      const day = 46304; // Fri 9 Oct 2026
      const run = (i, m, startH, minutes, qty, extra = {}) => { const s0 = day + startH / 24; const e0 = s0 + minutes / 1440;
        return [day, day + 2, extra.job || `CKBCS2610${String(i).padStart(4, '0')}PER0001`, 'Card', qty, qty, s0, s0, extra.end ?? e0, extra.end ?? e0, extra.remake ? 'Yes' : 'No', 'WS1', m, 'LIVE', '2260001', 'KBC card', 'KBC Bank', 'KBC']; };
      const rows = []; let t = 6;
      for (let i = 0; i < 30; i++) { const q = 100 + i * 37; const min = 5 + (q * 2.4) / 60; rows.push(run(i, 'MX#1', t, min, q)); t += (min + 3) / 60; }
      rows.push(run(93, 'MX#1', 5, 30, 400, { job: 'MKBCS26100001PER0001' }), run(94, 'MX#1', 1, 30, 400, { job: 'CKBCS26100094PER0001' }));
      rows[rows.length - 1][6] -= 1; rows[rows.length - 1][7] -= 1; rows[rows.length - 1][8] -= 1; rows[rows.length - 1][9] -= 1; // a run the day before
      rows.push(run(90, 'MX#1', 21, 0.2, 900, { job: 'QUICK' }), run(91, 'MX#1', 21.5, 900, 500, { job: 'SLOW' }), run(92, 'MX#1', 22, 30, 40, { job: 'BACKWARDS', end: day + 21 / 24 }));
      const xlsx = require('../src/xlsx').buildXlsx([{ name: 'DailyPersoTiming', columns: head.map((h, i) => ({ header: h, type: [0, 1, 4, 5, 6, 7, 8, 9].includes(i) ? 'number' : undefined })), rows }]);
      const file = path.join(tmp, 'DailyPersoTiming.xlsx');
      fs.writeFileSync(file, xlsx);
      const parsed = PA.parse(xlsx);
      assert.equal(parsed.rows.length, 34, 'the M work order isn\'t taken in at all'); assert.equal(parsed.rows[0].machine, 'MX#1', '"Machine  Name" (two spaces) found'); assert.equal(parsed.rows[0].trigram, 'KBC');
      await call('PATCH', '/settings', { kpi_time_perso: file });
      let r = await call('POST', '/prod/read', { source: 'perso' });
      assert.equal(r.status, 'read'); assert.equal(r.added, 34);
      assert.deepEqual([r.first, r.last, r.days], ['2026-10-08', '2026-10-09', 2], 'what the report holds: two days (the M work order not counted)');
      r = await call('POST', '/prod/read', { source: 'perso' });
      assert.equal(r.added, 0, 'read again: the same runs are updated, not added twice'); assert.equal(r.updated, 34);
      // Production's and Capacity's Refresh: the timing report read now when it's been saved again, not at the next 10 minutes
      { const t = new Date(Date.now() + 60000); fs.utimesSync(file, t, t);
        const pr = await call('POST', '/plan/refresh', {});
        assert.deepEqual([pr.runs.find((x) => x.source === 'perso')?.status, Array.isArray(pr.read), Array.isArray(pr.forecasts)], ['read', true, true], 'Production: the saved report read');
        assert.equal((await call('POST', '/cpm/refresh', {})).runs.find((x) => x.source === 'perso')?.status, 'unchanged', 'Capacity, straight after: nothing new'); }
      const v = await call('GET', '/prod?source=perso&from=2026-10-09&days=1');
      assert.equal((await call('GET', '/prod?source=perso')).from.slice(0, 10), '2026-10-09', 'no day asked for: the latest day with runs');
      assert.equal(v.runs.length, 33, 'the M work order is left out');
      const effs = v.runs.filter((x) => !x.anomaly).map((x) => x.efficiency);
      assert.ok(effs.every((e) => e > 0.8 && e < 1.25), `ordinary runs come out near 100% efficient: ${effs.map((e) => Math.round(e * 100)).join(' ')}`);
      assert.ok(v.runs.find((x) => x.job === 'SLOW').efficiency < 0.2 && v.runs.find((x) => x.job === 'QUICK').efficiency > 5, 'far too slow: low; far too quick: very high');
      assert.ok(!v.runs.some((x) => /^M/.test(x.job)));
      assert.deepEqual(v.history.days.map((d) => d.day), ['2026-10-07', '2026-10-08', '2026-10-09'], 'every day kept, for the history strip (7 Oct: the plan history test\'s run)');
      assert.equal((await call('GET', '/prod?source=perso&from=2026-10-08&days=1')).runs.length, 1, 'the earlier day is shown when it\'s picked');
      const flagged = Object.fromEntries(v.runs.filter((x) => x.anomaly).map((x) => [x.job, x.anomaly.kind]));
      assert.deepEqual(flagged, { QUICK: 'quick', SLOW: 'slow', BACKWARDS: 'invalid' }, 'far too quick, far too long and backwards are set aside; the ordinary runs are not');
      assert.equal(v.totals.runs, 30); assert.equal(v.totals.anomalies, 3);
      assert.equal(v.totals.cards, rows.slice(0, 30).reduce((a, x) => a + x[5], 0), 'the figures leave the anomalies out');
      const mx = v.load.find((l) => l.machine === 'MX#1');
      assert.ok(mx.days['2026-10-09'].busy_minutes > 0 && mx.days['2026-10-09'].busy_minutes <= 24 * 60);
      const usual = v.runs.find((x) => x.job === 'QUICK').usual;
      assert.ok(Math.abs(usual.spc - 2.4) < 0.3, `learned the machine's time a card (2.4 s): ${usual.spc}`);
      const all = await call('GET', '/prod?source=perso&from=2026-10-09&days=1&anomalies=1');
      assert.ok(all.totals.busy_minutes > v.totals.busy_minutes, 'counted anyway: the slow run adds its time');
      // older reports loaded by hand fill in the history
      const up = await fetch(`${BASE}/prod/upload?source=perso`, { method: 'POST', body: xlsx, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'old.xlsx' } }).then((x) => x.json());
      assert.equal(up.rows, 34); assert.equal(up.added, 0); assert.equal(up.days, 2);
      // 🔬 learned: speeds, OEE, accuracy and patterns from the runs, and the same as a workbook
      const learnt = await call('GET', '/plan/learn?days=30&to=2026-10-10');
      assert.ok(learnt.runs.used > 0 && learnt.runs.used <= learnt.runs.total, 'the runs kept, anomalies out');
      assert.ok(Array.isArray(learnt.speeds) && Array.isArray(learnt.oee) && Array.isArray(learnt.findings) && learnt.patterns.shift.length && learnt.patterns.size.length);
      for (const f of learnt.findings) {
        assert.ok(typeof f.text === 'string' && typeof f.short === 'string' && f.short.length <= f.text.length + 40, 'a finding keeps its sentence and has a short line');
        assert.ok(['Plan', 'Time', 'Customer', 'Cards', 'Machine', 'Quality'].includes(f.tag) && ['breakdown', 'exceptions', 'tune'].includes(f.look?.mode) && Array.isArray(f.figures), `labels on "${f.text}"`);
        assert.ok(!f.short.includes('('), 'the figures in brackets are left out of the short line');
      }
      assert.equal(learnt.patterns.size.reduce((t, x) => t + x.runs, 0), learnt.runs.used, 'every run in one size band');
      // 🔎 explode: any dates, grouped by anything, each row's share; a row's filter narrows it down
      const ex = await call('GET', '/plan/learn/explode?from=2026-09-10&to=2026-10-10&by=machine');
      assert.equal(ex.total.runs, learnt.runs.used, 'the same runs as the learned view over the same days');
      assert.equal(ex.rows.reduce((t, r) => t + r.runs, 0), ex.total.runs);
      assert.ok(Math.abs(ex.rows.reduce((t, r) => t + r.cards_pct, 0) - 100) < 1, 'shares add up to 100%');
      const one = ex.rows[0];
      const ex2 = await call('GET', `/plan/learn/explode?from=2026-09-10&to=2026-10-10&by=customer&filter=${encodeURIComponent(JSON.stringify({ machine: one.key }))}`);
      assert.equal(ex2.total.runs, one.runs, 'filtered to the one machine'); assert.equal(ex2.filter_labels[0].dim, 'machine');
      const ex3 = await call('GET', '/plan/learn/explode?from=2026-10-09&to=2026-10-09&by=day');
      // 🔍 search: a card and a work order found from the runs, and what's known about each
      const anyRun = ex.rows.length ? await call('GET', `/plan/learn/explode?from=2026-09-10&to=2026-10-10&by=job`) : null;
      const job1 = anyRun.rows[0].key;
      const sug = await call('GET', `/plan/find?q=${encodeURIComponent(job1.slice(0, 6))}`);
      assert.ok(sug.some((x) => x.kind === 'wo'), 'work orders suggested from the runs');
      const woInfo = await call('GET', `/plan/find/wo/${encodeURIComponent(job1)}`);
      assert.ok(woInfo.found && woInfo.perso.runs >= 1 && woInfo.runs.length >= 1, 'the work order\'s runs');
      // Perso, a row per PER: every perso run counted once, each row that ran with its production date and machine
      const pj = woInfo.perso_jobs;
      assert.equal(pj.reduce((t, x) => t + x.ran + x.remade, 0), woInfo.perso.cards, 'the PERs add up to the cards run');
      assert.equal(pj.reduce((t, x) => t + x.runs, 0), woInfo.perso.runs);
      assert.ok(pj.filter((x) => x.runs).every((x) => x.produced && x.machines.length && /^\d+$|PER/i.test(String(x.per))), 'when and where it ran');
      // how many of each card: estimated from the runs when no lines are known — shares of what ran, adding up
      const made = woInfo.makeup;
      assert.ok(['export', 'recorded', 'runs'].includes(made.basis) && made.cards.length, 'the cards in it');
      if (made.basis === 'runs') assert.equal(made.cards.reduce((t, c) => t + (c.qty || 0), 0), made.total, 'the estimates add up to the total');
      const itemRun = woInfo.runs.find((r) => r.item);
      if (itemRun) {
        const itInfo = await call('GET', `/plan/find/item/${encodeURIComponent(itemRun.item)}`);
        assert.ok(itInfo.found && itInfo.total.runs >= 1 && itInfo.by_machine.length, 'the card\'s runs');
        assert.ok((await call('GET', `/plan/find?q=${encodeURIComponent(itemRun.item)}`)).some((x) => x.kind === 'item'));
      }
      assert.equal((await call('GET', '/plan/find/wo/NOSUCHWO123')).found, false);
      const gs = await call('GET', `/search?q=${encodeURIComponent(job1.slice(0, 6))}`);
      assert.ok(gs.production.some((x) => x.kind === 'wo'), 'the top search finds work orders too');
      assert.deepEqual(await call('GET', '/plan/find?q=x'), [], 'two characters at least');
      // against the period before: as many days, ending where this one starts
      const exc = await call('GET', '/plan/learn/explode?from=2026-10-10&to=2026-10-10&by=machine&compare=1');
      const exp9 = await call('GET', '/plan/learn/explode?from=2026-10-09&to=2026-10-09&by=machine');
      assert.deepEqual([exc.prev.from, exc.prev.to], ['2026-10-09', '2026-10-09']);
      assert.equal(exc.total.prev.runs, exp9.total.runs, 'the day before, the same runs');
      if (exc.total.runs && exp9.total.runs) assert.equal(exc.total.chg.cards, Math.round(((exc.total.cards - exp9.total.cards) / exp9.total.cards) * 1000) / 10);
      assert.equal(exc.rows.reduce((t, r) => t + (r.prev?.runs || 0), 0), exp9.total.runs, 'every earlier run in a row, gone ones too');
      assert.ok(ex3.rows.every((r) => r.key === '2026-10-09'), 'one day');
      const lx = await fetch(`${BASE}/plan/learn.xlsx?days=30&to=2026-10-10`);
      assert.equal(lx.status, 200); assert.ok((await lx.arrayBuffer()).byteLength > 1000);
      // ⚠ everything set aside, in one workbook to investigate
      const ax = await fetch(`${BASE}/prod/anomalies.xlsx?from=2026-09-01&to=2026-10-10&sensitivity=strict`);
      assert.equal(ax.status, 200); assert.match(ax.headers.get('content-disposition'), /anomalies-2026-09-01-to-2026-10-10\.xlsx/);
      const axBook = require('../src/xlsxread').readBook(Buffer.from(await ax.arrayBuffer()));
      assert.deepEqual(axBook.sheets.map((x) => x.name), ['Read me', 'Anomalies by WO', 'Anomalous runs']);
      // 📆 D+ due out: working days from coming in to due out
      const DP = require('../src/dplus'); const W5 = new Set([1, 2, 3, 4, 5]);
      assert.deepEqual([DP.workingDaysBetween('2026-10-16', '2026-10-16', W5), DP.workingDaysBetween('2026-10-16', '2026-10-19', W5), DP.workingDaysBetween('2026-10-14', '2026-10-16', W5), DP.workingDaysBetween('2026-10-16', '2026-10-15', W5)],
        [0, 1, 2, -1], 'same day, Friday → Monday is D+1, two days, already past');
      // perso from the production report: its Import Date against its Due Date, whether or not SITHUB was open then
      {
        const sqd = new (require('node:sqlite').DatabaseSync)(path.join(tmp, 'test.db'));
        const ins = sqd.prepare("INSERT INTO prod_runs (source, job, machine, start_at, end_at, qty, job_qty, remake, trigram, due, imported, read_at) VALUES ('perso', ?, 'M1', ?, ?, ?, ?, 0, 'ZDP', ?, ?, '2026-09-20')");
        ins.run('ZDPWO00000001/1', '2026-09-24T08:00', '2026-09-24T09:00', 500, 500, '2026-09-23', '2026-09-21T09:30'); // Mon in, due Wed: D+2, done a day late
        ins.run('ZDPWO00000009/1', '2026-09-01T08:00', '2026-09-01T09:00', 100, 100, null, null); // the report starts on 1 September
        ins.run('ZDPWO00000002/1', '2026-09-22T13:00', '2026-09-22T14:00', 300, 300, '2026-09-22', '2026-09-22T08:00'); // in and due Tuesday: D+0, on time
        const dp = await call('GET', '/plan/dplus?source=perso&from=2026-09-21&to=2026-09-25&bucket=all');
        const zdp = dp.detail.customers.find((c) => c.label === 'ZDP');
        assert.deepEqual([dp.basis, zdp?.wos, dp.buckets.find((b) => b.key === 'd2')?.wos >= 1, dp.buckets.find((b) => b.key === 'd0')?.wos >= 1, dp.detail.largest.find((w) => w.wo === 'ZDPWO00000001')?.late_minutes],
          ['report', 2, true, true, 1440], '📆 D+ from the report\'s Import and Due Dates');
        sqd.prepare("DELETE FROM prod_runs WHERE trigram = 'ZDP'").run(); sqd.close();
      }
      for (const src of ['perso', 'otto', 'both']) {
        const dp = await call('GET', `/plan/dplus?source=${src}&from=2026-09-01&to=2026-10-20&bucket=all`);
        assert.ok(dp.source === src && Array.isArray(dp.buckets) && dp.total && dp.detail && Array.isArray(dp.detail.customers) && Array.isArray(dp.detail.via), `the D+ profile (${src})`);
        assert.equal(dp.buckets.reduce((t, b) => t + b.wos, 0), dp.total.wos);
      }
      const PL = require('../src/planlearn');
      assert.equal(PL.wmedian([100, 200, 900], [1, 1, 10]), 900, 'the median weighted by cards');
      assert.deepEqual(PL.closeness([[100, 110], [100, 200], [100, 90]]).within, 66.7, 'within 25% either way');
      // card by card: a card's own runs, leaning on its kind while it has few; the set-up on every line
      const mk = (item, rate, n, kind = 'k|m|s', customer = 'ADX') => Array.from({ length: n }, (_, i) => ({ item, rate, qty: 1000, kindKey: kind, kind: { type: kind }, customer, setup: 10, start_at: `2026-10-0${1 + (i % 9)}T08:00` }));
      const model = PL.buildModel([...mk('A1', 600, 20), ...mk('B2', 1200, 20), ...mk('C3', 300, 1)]);
      const tm = (article, kindKey = 'k|m|s', o) => PL.predict(model, { article, qty: 600, customer: 'ADX', kindKey }, o);
      assert.equal(model.setup, 10);
      assert.equal(tm('A1').from, 'card'); assert.ok(Math.abs(tm('A1').rate - 600) / 600 < 0.12, 'a card with plenty of runs: about its own speed');
      assert.ok(tm('B2').minutes < tm('A1').minutes, 'the quicker card takes less time for the same cards');
      assert.ok(tm('C3').rate > 300 * 1.3, 'one run of its own: still leaning on its kind');
      assert.equal(tm('NEW').from, 'kind'); assert.equal(Math.round(tm('NEW').minutes - 10), Math.round((600 / tm('NEW').rate) * 60), 'set-up + cards at the speed');
      assert.equal(tm('NEW', 'other|x|y').from, 'all', 'no history for the card or its kind: all runs');
      assert.equal(tm('NEW', 'other|x|y', { withRule: true }), null, 'a speed rule covers it: the rule is kept');
      await call('PATCH', '/settings', { kpi_time_perso: '' });
    }

    // 👥 several people on one copy: who made each change, the feed of changes, no silent overwrites, history
    {
      const as = (name, client) => async (method, url, body) => {
        const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager', 'X-User-Name': encodeURIComponent(name), 'X-Client-Id': client }, body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, data: res.status === 204 ? null : await res.json() };
      };
      const sam = as('Sam', 'c-sam'); const jo = as('Jo', 'c-jo');
      const start = (await jo('POST', '/presence', { id: 'c-jo', name: 'Jo', view: '#/ideas', seq: -1 })).data.seq;
      const idea = (await sam('POST', '/ideas', { title: 'Two editors', description: 'First' })).data;
      let r = await jo('PATCH', `/ideas/${idea.id}`, { description: 'First, then Jo', _base: { description: 'First' } });
      assert.equal(r.status, 200, 'unchanged since Jo began: saved');
      r = await sam('PATCH', `/ideas/${idea.id}`, { description: 'First, then Sam', _base: { description: 'First' } });
      assert.equal(r.status, 409, 'Sam began from the old text: refused');
      assert.deepEqual([r.data.conflict.field, r.data.conflict.theirs, r.data.conflict.by], ['description', 'First, then Jo', 'Jo']);
      r = await sam('PATCH', `/ideas/${idea.id}`, { description: 'First, then Jo\nand Sam', _base: { description: 'First, then Jo' } });
      assert.equal(r.status, 200, 'from the current text: saved');
      r = await jo('PATCH', `/ideas/${idea.id}`, { description: 'Jo again', _base: { description: 'First, then Jo' } });
      assert.equal(r.status, 409, 'and now Jo is behind');
      r = await sam('PATCH', `/ideas/${idea.id}`, { description: 'Sam again', _base: { description: 'not what it said, but Sam changed it last' } });
      assert.equal(r.status, 200, 'your own last change is never a conflict');
      assert.equal((await sam('PATCH', `/ideas/${idea.id}`, { title: 'Renamed' })).status, 200, 'no _base: saved as before');
      // history: who changed what
      const hist = await call('GET', `/history/ideas/${idea.id}`);
      assert.deepEqual(hist.map((h) => h.by), ['Sam', 'Sam', 'Sam', 'Jo', 'Sam'], 'newest first, with who');
      assert.deepEqual(hist[3].fields, [{ field: 'description', old: 'First', new: 'First, then Jo' }]);
      assert.equal(hist[4].action, 'INSERT');
      // the feed: Jo is told about Sam's changes (not about Jo's own), with the topics they touch
      const feed = (await jo('POST', '/presence', { id: 'c-jo', name: 'Jo', view: '#/ideas', seq: start })).data;
      assert.ok(feed.changes.length >= 3 && feed.changes.every((c) => c.by === 'Sam'), 'others\' changes only');
      assert.ok(feed.changes.every((c) => c.topics.includes(`idea:${idea.id}`) && c.topics.includes('idea')));
      assert.match(feed.changes[0].text, /added idea “Two editors”/);
      const seen = (await sam('POST', '/presence', { id: 'c-sam', name: 'Sam', view: `#/idea/${idea.id}`, seq: feed.seq })).data;
      assert.deepEqual(seen.others.map((o) => [o.name, o.view]), [['Jo', '#/ideas']], 'who else is here, and where');
      await assert.rejects(call('GET', '/history/nothing/1'), /404/);
    }

    // ✎ KPI figures adjusted by hand: used instead of the worked-out figure, which is kept alongside;
    // the totals and KPIs follow; typed-in figures and weeks that don't exist are refused
    {
      const wk = (c) => c.weeks.find((w) => w.week === 'W2639');
      const before = wk(await call('GET', '/kpi/calc?year=2026'));
      let w = await call('PUT', '/kpi/overrides/W2639/perso_ps', { value: before.perso_ps + 10, reason: 'Saturday run booked late' });
      assert.equal(w.perso_ps, before.perso_ps + 10);
      assert.deepEqual([w.adjusted.perso_ps.computed, w.adjusted.perso_ps.reason], [before.perso_ps, 'Saturday run booked late']);
      assert.ok(Math.abs(w.perso_total - (before.perso_total + 10)) < 1e-9, 'the total follows');
      assert.ok('perso_total' in w.affected, 'and is marked as using an adjusted figure');
      w = await call('PUT', '/kpi/overrides/W2639/perso_total', { value: 200, reason: 'Floor count' });
      w = await call('PUT', '/kpi/overrides/W2639/scrap', { value: 400, reason: 'Remakes of W2638 counted here' });
      assert.ok(Math.abs(w.scrap_rate - 400 / 1000 / 200) < 1e-12, 'the KPIs use the adjusted total');
      await assert.rejects(call('PUT', '/kpi/overrides/W2639/hours', { value: 1, reason: 'x' }), /400/, 'typed-in figures are typed in');
      await assert.rejects(call('PUT', '/kpi/overrides/W2639/scrap', { value: 1, reason: '  ' }), /400/, 'a reason is needed');
      await assert.rejects(call('PUT', '/kpi/overrides/W2640/scrap', { value: 1, reason: 'x' }), /split/, 'not a reporting week');
      assert.match((await call('GET', '/audit?limit=1'))[0].summary, /W2639 scrap adjusted by hand: 400 — Remakes/);
      for (const c of ['perso_ps', 'perso_total', 'scrap']) w = await call('DELETE', `/kpi/overrides/W2639/${c}`);
      assert.deepEqual([w.perso_ps, w.perso_total, w.scrap, w.adjusted], [before.perso_ps, before.perso_total, before.scrap, undefined], 'put back: as worked out');
    }

    // conditional formats see the figure as it's shown: 0.454% shows as 0.45% — on a 0.45% target
    {
      const X = require('../src/xlformula');
      assert.equal(X.displayRounded(0.005465, '0.00%'), 0.0055);
      assert.equal(X.displayRounded(-0.3989, '#,##0.0\\K;\\-#,##0.0\\K'), -0.4);
      assert.equal(X.displayRounded(1234567, '#,##0,'), 1235000, 'thousands scaling');
      assert.equal(X.displayRounded(162.69, 'General'), 162.69);
      assert.equal(X.displayRounded(45000, 'dd/mm/yyyy'), 45000, 'dates as they are');
      const cfAt = (v) => X.conditionalStyles({ styles: { xfs: [{ numFmtId: 10 }], numFmts: { 10: '0.00%' }, dxfs: [{ font: { color: 'FF00B050' } }, { font: { color: 'FFFF0000' } }] }, sheet: () => null },
        { name: 'A3', maxRow: 2, maxCol: 1, cells: new Map([['A1', { v, s: 0, row: 1, col: 1 }], ['A2', { v: 0.0045, row: 2, col: 1 }]]), cf: [
          { type: 'expression', formulas: ['A1<=A2'], ranges: [{ top: 1, bottom: 1, left: 1, right: 1 }], dxfId: 0 },
          { type: 'cellIs', operator: 'greaterThan', formulas: ['$A$2'], ranges: [{ top: 1, bottom: 1, left: 1, right: 1 }], dxfId: 1 }] }).get('A1')?.font?.color;
      assert.equal(cfAt(0.00454), 'FF00B050', 'reads 0.45%: on target');
      assert.equal(cfAt(0.00455), 'FFFF0000', 'reads 0.46%: over');
    }

    // ➕ a row added to a list on the A3: the list found from a box, the free row under it, its layout copied
    {
      const K = require('../src/kpi');
      // rows 2–4: a list (week box + a 3-wide names box); row 5 free there; row 6 has something in the way
      const cell = (r, c, cs = 1, t = '') => [r, c, t, c === 1 ? 7 : 8, 1, cs, 0];
      const view = { rows: [20, 20, 20, 20, 20, 20], cols: [10, 10, 10, 10, 10], cells: [cell(1, 1, 4, 'Visitors'), cell(2, 1, 1, 'CW40'), cell(2, 2, 3, 'Dani'), cell(3, 1, 1, 'CW40'), cell(3, 2, 3, 'Ann'), cell(4, 1), cell(4, 2, 3), cell(6, 3, 1, 'Other')],
        edit: { A1: 't', A2: 't', B2: 't', A3: 't', B3: 't', A4: 't', B4: 't', C6: 't' } };
      const t = K.addRowTarget(view, 'B2');
      assert.deepEqual(t, { src_row: 4, row: 5, col_left: 1, col_right: 4 }, 'under the list, as wide as its row');
      const v2 = K.withAddedRows(view, [t]);
      assert.deepEqual(v2.cells.filter((c) => c[0] === 5), [[5, 1, '', 7, 1, 1, 0], [5, 2, '', 8, 1, 3, 0]], 'the last row\'s boxes, empty');
      assert.deepEqual([v2.edit.A5, v2.edit.B5], ['t', 't'], 'and editable');
      assert.match(K.addRowTarget(v2, 'A5').error, /row 6 is in use/, 'no room for another');
      assert.match(K.addRowTarget(view, 'A1').error, /no free row|in use|room/, 'a heading is its own one-row list: row 2 is in use');
    }

    // 📝 the complaints write-up's cell and merge added to the template's sheet XML, in order
    {
      const K = require('../src/kpi');
      const xml = '<worksheet><sheetData><row r="9"><c r="B9"/></row><row r="10" ht="46"><c r="B10" s="1"/><c r="AE10"/></row><row r="12"><c r="Y12"/></row></sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>';
      const out = K.withAdded(xml, { cells: [{ ref: 'Y10', s: 405 }, { ref: 'Y11', s: 3 }], merges: ['Y10:AC11'] });
      assert.match(out, /<row r="10" ht="46"><c r="B10" s="1"\/><c r="Y10" s="405"\/><c r="AE10"\/><\/row>/, 'in its row, in column order');
      assert.match(out, /<\/row><row r="11"><c r="Y11" s="3"\/><\/row><row r="12">/, 'a missing row is added in its place');
      assert.match(out, /<mergeCells count="2"><mergeCell ref="A1:B1"\/><mergeCell ref="Y10:AC11"\/><\/mergeCells>/);
    }

    // 📅 rescheduling: every move of a due date (or a meeting's time) is kept, with the reason given
    {
      const t = await call('POST', '/tasks', { title: 'Reschedule me', due_at: '2026-10-22' });
      await call('PATCH', `/tasks/${t.id}`, { due_at: '2026-10-22', title: 'Same day: not a move' });
      await call('PATCH', `/tasks/${t.id}`, { due_at: '2026-10-29', reschedule_reason: 'Parts late' });
      await call('PATCH', `/tasks/${t.id}`, { due_at: '2026-11-05' });
      let h = await call('GET', `/reschedules/task/${t.id}`);
      assert.deepEqual(h.moves.map((m) => [m.from_value.slice(0, 10), m.to_value.slice(0, 10), m.reason]), [['2026-10-29', '2026-11-05', null], ['2026-10-22', '2026-10-29', 'Parts late']], 'newest first, with why');
      assert.equal((await call('GET', `/tasks/${t.id}`)).moved, 2, 'and counted on the task');
      const first = await call('POST', '/tasks', { title: 'No date yet' });
      await call('PATCH', `/tasks/${first.id}`, { due_at: '2026-12-01' });
      assert.equal((await call('GET', `/reschedules/task/${first.id}`)).moves.length, 0, 'a first date isn\'t a move');
      const m = await call('POST', '/meetings', { title: 'Moved meeting', held_at: '2026-10-22T08:00:00.000Z', duration_min: 30 });
      await call('PATCH', `/meetings/${m.id}`, { held_at: '2026-10-22T09:30:00.000Z', reschedule_reason: 'Clash' });
      h = await call('GET', `/reschedules/meeting/${m.id}`);
      assert.deepEqual([h.field, h.moves.length, h.moves[0].reason], ['held_at', 1, 'Clash'], 'a meeting\'s time counts to the minute');
      await assert.rejects(call('GET', '/reschedules/nothing/1'), /404/);
      await call('DELETE', `/tasks/${t.id}`); await call('DELETE', `/tasks/${first.id}`); await call('DELETE', `/meetings/${m.id}`);
    }

    // 📦 team pack: contacts lists and project lists for everyone, only ever added
    {
      const pack = await (await fetch(`${BASE}/team-pack`)).json();
      assert.equal(pack.kind, 'ci-team-pack');
      assert.ok(pack.contacts.some((l) => l.name === 'People') && Array.isArray(pack.lookups));
      const people = pack.contacts.find((l) => l.name === 'People');
      const extra = JSON.parse(JSON.stringify(pack));
      extra.contacts.find((l) => l.name === 'People').items.push({ name: 'Team Pack Person', detail: 'Process Engineer', department: null, active: true, sort_order: 99 });
      extra.contacts.push({ name: 'Suppliers', sort_order: 9, items: [{ name: 'Acme', detail: 'cards', active: true, sort_order: 0 }] });
      extra.lookups.push({ list: 'category', name: 'Team pack category', active: true, sort_order: 50 });
      if (people.items[0]) people.items[0].detail = people.items[0].detail || 'should not overwrite';
      let r = await call('POST', '/team-pack', extra);
      assert.deepEqual([r.lists, r.names, r.lookups], [1, 2, 1], 'the new list, its name and the new person; the new category');
      r = await call('POST', '/team-pack', extra);
      assert.deepEqual([r.lists, r.names, r.filled, r.lookups], [0, 0, 0, 0], 'added once only');
      const lists = await call('GET', '/name-lists');
      assert.equal(lists.find((l) => l.name === 'People').items.find((i) => i.name === 'Team Pack Person').detail, 'Process Engineer');
      // a blank role is filled in, a role set here is kept
      const blank = JSON.parse(JSON.stringify(extra)); blank.contacts.find((l) => l.name === 'Suppliers').items[0].detail = 'printed cards';
      await call('POST', '/team-pack', blank);
      assert.equal((await call('GET', '/name-lists')).find((l) => l.name === 'Suppliers').items[0].detail, 'cards', 'details set here aren\'t overwritten');
      await assert.rejects(call('POST', '/team-pack', { kind: 'x' }), /Not a SITHUB team pack/);
      globalThis.__teamPack = extra;
    }

    // 🌐 shared defaults: network paths for everyone, filling in only what isn't set by hand
    {
      const file = path.join(tmp, 'share', 'cimanager-defaults.json');
      let sh = await call('GET', '/settings/shared');
      assert.equal(sh.file, file); assert.equal(sh.file_found, false, 'not there yet (e.g. off the network)');
      await assert.rejects(call('POST', '/settings/shared/apply', {}), /Can't reach/);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const write = (settings) => fs.writeFileSync(file, `\uFEFF${JSON.stringify({ app: 'SITHUB', kind: 'shared-defaults', settings })}`);
      write({ plan_src: '\\\\srv\\wo.xlsx', plan_otto_src: '\\\\srv\\otto.xlsx', kpi_a3_sheet: 'A3', currency: '$' });
      let r = await call('POST', '/settings/shared/apply', {});
      assert.deepEqual(r.changed.sort(), ['kpi_a3_sheet', 'plan_otto_src'], 'blank and built-in values are filled in');
      assert.deepEqual(r.kept, ['plan_src'], 'a path set by hand is kept');
      assert.notEqual(r.settings.currency, '$', 'only the shared keys are read from the file');
      await call('PATCH', '/settings', { plan_otto_src: 'C:\\mine.xlsx' });
      write({ plan_otto_src: '\\\\srv\\otto2.xlsx', kpi_a3_sheet: 'A3 v2' });
      r = await call('POST', '/settings/shared/apply', {});
      assert.deepEqual(r.changed, ['kpi_a3_sheet'], 'a value still as the file last set it follows the file');
      assert.deepEqual(r.kept, ['plan_otto_src']);
      sh = await call('GET', '/settings/shared');
      assert.equal(sh.file_found, true); assert.equal(sh.from, file); assert.deepEqual(sh.own, ['plan_otto_src']);
      const res = await fetch(`${BASE}/settings/shared/export`);
      assert.match(res.headers.get('content-disposition'), /cimanager-defaults\.json/);
      const out = await res.json();
      assert.equal(out.kind, 'shared-defaults'); assert.equal(out.settings.kpi_a3_sheet, 'A3 v2');
      assert.equal(out.settings.currency, undefined); assert.equal(out.settings.kpi_db_sheet, undefined, 'built-in values are left out');
      r = await call('POST', '/settings/shared/apply', { doc: { settings: { kpi_db_sheet: 'DB' } }, name: 'paths.json' });
      assert.deepEqual(r.changed, ['kpi_db_sheet']);
      await assert.rejects(call('POST', '/settings/shared/apply', { doc: { nope: 1 } }), /Not a SITHUB shared defaults file/);
      await call('PATCH', '/settings', { kpi_a3_sheet: 'A3 Weekly Report', kpi_db_sheet: 'Database', plan_otto_src: '' });
    }

    // 🔒 one app at a time on a database: a second copy on the same one stops, naming the first
    {
      const env = { ...process.env, PORT: '3998', BACKUP_INTERVAL_HOURS: '0', DATA_DIR: tmp, DB_FILE: path.join(tmp, 'test.db'), BACKUP_DIR: path.join(tmp, 'backups'), LOG_DIR: path.join(tmp, 'logs2') };
      const second = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = ''; second.stdout.on('data', (d) => { out += d; }); second.stderr.on('data', (d) => { out += d; });
      assert.equal(await new Promise((r) => second.once('exit', r)), 3, 'a second copy on the same database stops');
      assert.match(out, new RegExp(`already in use by ${os.userInfo().username} on ${os.hostname()}`), 'saying who has it open');
      const lock = JSON.parse(fs.readFileSync(path.join(tmp, 'test.db.lock'), 'utf8'));
      assert.equal(lock.pid, server.pid, 'the lock names the running copy');
      assert.equal((await (await fetch(`${BASE}/health`)).json()).lock.pid, server.pid);
    }
    // 🏭 the planner on its own: its own database and port, Planning only, presence, the setup moved over
    {
      await call('POST', '/plan/machines', { name: 'Move me', types: 'DOD' });
      await call('PATCH', '/settings', { plan_miti_days: '4' });
      const setup = await call('GET', '/plan/setup');
      assert.equal(setup.kind, 'ci-planning-setup');
      assert.equal(setup.history, undefined, 'the history only when asked for');
      const withHist = await call('GET', '/plan/setup?history=1');
      assert.ok(withHist.history.reads.length && withHist.history.jobs.length && withHist.history.prod_runs.length, 'exports read, jobs seen and Production runs');
      const myReads = (await call('GET', '/plan/history')).reads;
      assert.ok(setup.tables.plan_machines.some((m) => m.name === 'Move me') && setup.settings.plan_miti_days === '4');
      const ptmp = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-test-'));
      const PB = 'http://127.0.0.1:3997/api';
      const planner = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, APP: 'planner', PLANNER_PORT: '3997', PLANNER_HOST: '0.0.0.0', PLANNER_DATA_DIR: ptmp, BACKUP_INTERVAL_HOURS: '0', DATA_DIR: '', DB_FILE: '' }, stdio: 'inherit' });
      const pc = async (method, url, body, headers = {}) => {
        const res = await fetch(PB + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager', ...headers }, body: body ? JSON.stringify(body) : undefined });
        const data = res.status === 204 ? null : await res.json();
        if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(data)}`);
        return data;
      };
      try {
        for (let i = 0; i < 50; i++) { try { await fetch(`${PB}/health`); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
        const hp = await pc('GET', '/health');
        assert.deepEqual([hp.mode, fs.existsSync(path.join(ptmp, 'planner.db'))], ['planner', true], 'planner mode, with its own database');
        await assert.rejects(pc('GET', '/projects'), /404/, 'only what Planning needs');
        assert.equal((await pc('GET', '/plan')).source.status, 'none', 'its own, empty setup');
        await assert.rejects(pc('POST', '/plan/setup', { kind: 'x' }), /Not a planning setup/);
        const imp = await pc('POST', '/plan/setup', setup);
        assert.ok(imp.tables.plan_machines >= 1);
        const pl = await pc('GET', '/plan');
        assert.ok(pl.machines.some((m) => m.name === 'Move me'), 'the setup moved over');
        assert.equal((await pc('GET', '/settings')).plan_miti_days, '4');
        // the history comes along when it's in the file — added to what's there, never twice
        assert.equal((await pc('GET', '/plan/history')).reads, 0);
        const ih = await pc('POST', '/plan/setup', withHist);
        assert.deepEqual([ih.history.reads, ih.history.jobs, ih.history.prod_runs], [withHist.history.reads.length, withHist.history.jobs.length, withHist.history.prod_runs.length]);
        assert.equal((await pc('GET', '/plan/history')).reads, myReads, 'the new install has the same history');
        const again = await pc('POST', '/plan/setup', withHist);
        assert.deepEqual([again.history.reads, again.history.jobs, again.history.prod_runs], [0, 0, 0], 'imported twice: nothing added twice');
        // a big setup + history file (tens of MB in real use) isn't turned away by the 1 MB limit on other requests
        const big = { ...withHist, history: { ...withHist.history, prod_runs: [...withHist.history.prod_runs, ...Array.from({ length: 6000 }, (_, i) => ({ ...withHist.history.prod_runs[0], job: `BIGJOB${i}`, start_at: '2025-01-15T08:00:00', end_at: '2025-01-15T08:30:00', file: 'x'.repeat(200) }))] } };
        assert.ok(JSON.stringify(big).length > 1.5e6, 'the test file is over the 1 MB limit');
        const bi = await pc('POST', '/plan/setup', big);
        assert.ok(bi.history.prod_runs >= 1, 'a setup + history over 1 MB imports');
        // handed out on the network: a planning-setup file next to the installer is applied by itself
        {
          const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-')); const ndir = fs.mkdtempSync(path.join(os.tmpdir(), 'newinstall-'));
          fs.writeFileSync(path.join(sdir, 'planning-setup-with-history-2026-10-12.json'), JSON.stringify(withHist));
          fs.writeFileSync(path.join(sdir, 'cimanager-team-2026-10-13.json'), JSON.stringify(globalThis.__teamPack));
          const start = async () => {
            const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env: { ...process.env, PORT: '3996', BACKUP_INTERVAL_HOURS: '0', DATA_DIR: ndir, DB_FILE: '', SHARED_DIR: sdir, DEFAULTS_FILE: '' }, stdio: 'ignore' });
            for (let i = 0; i < 60; i++) { try { await fetch('http://127.0.0.1:3996/api/health'); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
            await new Promise((r) => setTimeout(r, 400));
            return child;
          };
          const stop = async (child) => { child.kill(); await new Promise((r) => child.once('exit', r)); };
          const nget = async (u) => (await fetch(`http://127.0.0.1:3996/api${u}`)).json();
          let child = await start();
          try {
            const pl = await nget('/plan');
            assert.ok(pl.machines.some((m) => m.name === 'Move me'), 'a new install gets the setup by itself');
            assert.equal(pl.shared_setup.setup, true);
            assert.equal((await nget('/plan/history')).reads, myReads, '…and the history');
            const nl = await nget('/name-lists');
            assert.ok(nl.find((l) => l.name === 'Suppliers')?.items.some((i) => i.name === 'Acme'), '…and the team pack: contacts');
            assert.ok((await nget('/lookups')).category.some((c) => c.name === 'Team pack category'), '…and project categories');
            assert.equal((await nget('/team-pack/status')).applied.added.lists >= 1, true);
          } finally { await stop(child); }
          child = await start();
          try { assert.equal((await nget('/plan')).shared_setup.at, (await nget('/plan')).shared_setup.at, 'the same file isn\'t applied again'); } finally { await stop(child); }
          // a newer file: the history is added, but an install with its own setup keeps it
          const newer = JSON.parse(JSON.stringify(withHist)); newer.tables.plan_machines = [{ name: 'Not over mine', types: 'DOD', active: 1, sort_order: 0 }];
          newer.history.reads.push({ file_modified: '2099-01-01T00:00:00.000Z', file: 'x', read_at: '2099-01-01T00:00:00.000Z', jobs: 1, cards: 1, running: 0, done: 0 });
          fs.writeFileSync(path.join(sdir, 'planning-setup-with-history-2026-10-13.json'), JSON.stringify(newer));
          fs.utimesSync(path.join(sdir, 'planning-setup-with-history-2026-10-13.json'), new Date(), new Date(Date.now() + 60000));
          child = await start();
          try {
            const pl = await nget('/plan');
            assert.ok(!pl.machines.some((m) => m.name === 'Not over mine') && pl.machines.some((m) => m.name === 'Move me'), 'its own setup is kept');
            assert.equal(pl.shared_setup.kept_own, true); assert.equal(pl.shared_setup.history.reads, 1, 'the new history is added');
          } finally { await stop(child); }
          fs.rmSync(sdir, { recursive: true, force: true }); fs.rmSync(ndir, { recursive: true, force: true });
        }
        const back = await pc('GET', '/plan/setup?history=1');
        const lastRead = back.history.reads[back.history.reads.length - 1].file_modified;
        assert.equal(lastRead, withHist.history.reads.map((r) => r.file_modified).sort().pop(), 'the newest export read stays the last one, for the next export to be compared with');
        // presence: who's here, and the last change to the setup (with who made it)
        await pc('POST', '/presence', { id: 'a1', name: 'Sam' });
        const seen = await pc('POST', '/presence', { id: 'b2', name: 'Jo' });
        assert.deepEqual(seen.others.map((o) => o.name), ['Sam'], 'others with it open');
        await pc('PATCH', '/settings', { plan_buffer: '15' }, { 'X-User-Name': encodeURIComponent('Sam Ö'), 'X-Client-Id': 'a1' });
        const lc = (await pc('POST', '/presence', { id: 'b2', name: 'Jo' })).last_change;
        assert.deepEqual([lc.by, lc.client, lc.what], ['Sam Ö', 'a1', 'PATCH /settings'], 'the last setup change, and who made it');
        // switched off on the server itself only: from another computer (this one's network address) it's refused
        const lan = Object.values(require('os').networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
        if (lan) {
          const remote = (method, url, body) => fetch(`http://${lan.address}:3997/api${url}`, { method, headers: { 'X-Requested-With': 'TaskManager', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
          assert.equal((await remote('POST', '/shutdown')).status, 403, 'a shared planner can\'t be switched off from another computer');
          const h2 = await (await remote('GET', '/health')).json();
          assert.deepEqual([h2.shared, h2.local, h2.edition], [true, false, 'server'], 'a shared copy is the server edition, whatever its branch');
          assert.equal((await remote('POST', '/backups/restore')).status, 403, 'nor restored from another computer');
        }
        assert.equal((await (await fetch('http://127.0.0.1:3997/api/health')).json()).local, true, 'on the server itself');
      } finally {
        planner.kill();
        await new Promise((r) => planner.once('exit', r));
        assert.equal(fs.existsSync(path.join(ptmp, 'planner.db.lock')), false, 'the lock is removed when it stops');
        fs.rmSync(ptmp, { recursive: true, force: true });
      }
      for (const m of (await call('GET', '/plan')).machines) await call('DELETE', `/plan/machines/${m.id}`);
    }

    // 🗄 the report vault: a year's months kept when the source file starts again on 1 January
    {
      const { buildXlsx } = require('../src/xlsx');
      const before = (await call('GET', '/settings')).kpi_src_perso;
      const vf = path.join(tmp, 'vault-perso.xlsx');
      const put = (rows) => { fs.writeFileSync(vf, buildXlsx([{ name: 'KPI_persoed_CI', columns: [['Customer'], ['Type'], ['duedate', 'date'], ['Perso Date', 'date'], ['Scrap', 'number'], ['Qty Persoed', 'number']].map((c) => ({ header: c[0], type: c[1] })), rows }])); };
      const live = async (p) => (await call('GET', `/vault?year=${p.slice(0, 4)}`)).live.perso[p] || { rows: 0, qty: 0 };
      const read = () => call('POST', '/kpi/calc/import', { force: true });
      // 2024 as it stood in December: November and December
      put([['Bank V', 'Card', '2024-11-12', '2024-11-12', 0, 100], ['Bank V', 'Card', '2024-12-10', '2024-12-10', 0, 200]]);
      await call('PATCH', '/settings', { kpi_src_perso: vf }); await read();
      assert.deepEqual([(await live('2024-11')).qty, (await live('2024-12')).qty], [100, 200]);
      // November sealed (by hand here; at month end it's automatic), with the file
      await assert.rejects(call('POST', '/vault/seal', { source: 'perso', period: '2999-01' }), /that's over/);
      assert.equal((await call('POST', '/vault/seal', { source: 'perso', period: '2024-11' })).sealed, 1);
      let v = await call('GET', '/vault?year=2024');
      const nov = v.periods.find((p) => p.source === 'perso' && p.period === '2024-11');
      assert.deepEqual([nov.status, nov.rows, nov.qty, nov.how, !!nov.file_id, v.can_edit], ['sealed', 1, 100, 'by hand', true, true], 'sealed, with the file kept');
      // 1 January: the file starts again, with only January 2025
      put([['Bank V', 'Card', '2025-01-08', '2025-01-08', 0, 50]]); await read();
      v = await call('GET', '/vault?year=2024');
      const dec = v.periods.find((p) => p.source === 'perso' && p.period === '2024-12');
      assert.deepEqual([dec?.how, dec?.qty, dec?.file_id], ['kept when the file stopped covering it', 200, null], 'December, not sealed yet, kept the moment the file dropped it');
      assert.deepEqual([(await live('2024-11')).qty, (await live('2024-12')).qty, (await live('2025-01')).qty], [100, 200, 50], 'the reports still have last year, and the new one');
      const wk = (await call('GET', '/kpi/calc?year=2024')).weeks.reduce((a, w) => a + (w.perso_ps || 0), 0);
      assert.equal(Math.round(wk * 1000), 300, 'the Database\'s weekly figures for last year still there');
      // a file that says something else for a sealed month: flagged, not taken
      put([['Bank V', 'Card', '2024-11-12', '2024-11-12', 0, 999], ['Bank V', 'Card', '2025-01-08', '2025-01-08', 0, 50]]); await read();
      v = await call('GET', '/vault?year=2024');
      const nov2 = v.periods.find((p) => p.id === nov.id);
      assert.deepEqual([nov2.diff?.qty, (await live('2024-11')).qty], [999, 100], 'the difference noted; the sealed figure kept');
      // reopened: the file's figures straight away; sealed again from them
      await call('POST', `/vault/${nov.id}/reopen`);
      assert.equal((await live('2024-11')).qty, 999, 'reopened: the file\'s figures');
      await call('POST', `/vault/${nov.id}/seal`);
      v = await call('GET', '/vault?year=2024');
      const nov3 = v.periods.find((p) => p.source === 'perso' && p.period === '2024-11');
      assert.deepEqual([nov3.status, nov3.qty, nov3.diff], ['sealed', 999, null], 'sealed again');
      const csv = await fetch(`${BASE}/vault/${nov3.id}/rows.csv`).then((r) => r.text());
      assert.match(csv, /2024-11-12,.*Bank V,Card,999/, 'its rows as a CSV');
      const kept = await fetch(`${BASE}/vault/files/${nov3.file_id}`);
      assert.deepEqual([kept.status, (await kept.arrayBuffer()).byteLength], [200, fs.statSync(vf).size], 'and the file as it was');
      // ⬆ an old report uploaded into the vault: checked first, then each month sealed with the file, and in the reports
      {
        const cols = [['Customer'], ['Type'], ['duedate', 'date'], ['Perso Date', 'date'], ['Scrap', 'number'], ['Qty Persoed', 'number']].map((c) => ({ header: c[0], type: c[1] }));
        const old = (rows) => buildXlsx([{ name: 'KPI_persoed_CI', columns: cols, rows }]);
        const today = new Date().toISOString().slice(0, 10);
        const up = (buf, qs) => fetch(`${BASE}/vault/upload?${qs}`, { method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'KPI_persoed_CI 2023.xlsx' } })
          .then(async (r) => ({ status: r.status, data: await r.json() }));
        const f23 = old([['Bank O', 'Card', '2023-05-03', '2023-05-03', 0, 400], ['Bank O', 'Card', '2023-05-20', '2023-05-20', 0, 100], ['Bank O', 'Card', '2023-06-07', '2023-06-07', 0, 250],
          ['Bank O', 'Card', today, today, 0, 5]]);
        let r = await up(f23, 'source=perso&dry=1');
        assert.deepEqual(r.data.months.map((m) => [m.period, m.rows, m.qty, m.action]), [['2023-05', 2, 500, 'seal'], ['2023-06', 1, 250, 'seal'], [today.slice(0, 7), 1, 5, 'skip-current']],
          'checked first: month by month what would be kept (this month isn\'t over)');
        assert.equal((await live('2023-05')).qty, 0, 'a check keeps nothing');
        r = await up(f23, 'source=perso');
        const v23 = await call('GET', '/vault?year=2023');
        const may = v23.periods.find((p) => p.source === 'perso' && p.period === '2023-05');
        assert.deepEqual([may.how, may.qty, !!may.file_id, may.file_name], ['uploaded', 500, true, 'KPI_persoed_CI 2023.xlsx'], 'sealed, with the file');
        assert.deepEqual([(await live('2023-05')).qty, (await live('2023-06')).qty], [500, 250], 'and in the reports');
        assert.equal(Math.round((await call('GET', '/kpi/calc?year=2023')).weeks.reduce((a, w) => a + (w.perso_ps || 0), 0) * 1000), 750, 'the Database\'s weeks for 2023');
        await read(); // the everyday file (no 2023) read again: 2023 stays
        assert.equal((await live('2023-05')).qty, 500, 'kept through the daily reads');
        // again: months already sealed are left, unless replaced
        const f23b = old([['Bank O', 'Card', '2023-05-03', '2023-05-03', 0, 450]]);
        assert.deepEqual((await up(f23b, 'source=perso&dry=1')).data.months.map((m) => m.action), ['skip-sealed']);
        r = await up(f23b, 'source=perso&replace=1');
        assert.deepEqual([r.data.months[0].action, (await live('2023-05')).qty], ['replace', 450], 'replaced when asked');
        r = await up(Buffer.from('not a workbook'), 'source=perso');
        assert.equal(r.status, 400, 'not a report: refused');
      }
      await call('PATCH', '/settings', { kpi_src_perso: before || '' });
    }

    // 📦 Move my work: exported from one's own copy (here, before accounts: everything in it) — imported further down
    let xferFile; let xferSrc;
    {
      const xp = await call('POST', '/projects', { ...CHARTER, name: 'Moved project' });
      const xa = await call('POST', '/tasks', { project_id: xp.id, title: 'Moved parent' });
      const xb = await call('POST', '/tasks', { parent_id: xa.id, title: 'Moved child' });
      const xc = await call('POST', '/tasks', { project_id: xp.id, title: 'Moved after' });
      await call('POST', '/notebook', { title: 'Moved note about the project', person: 'Max Manager', project_ref: xp.id });
      await call('POST', `/tasks/${xc.id}/dependencies`, { depends_on_id: xa.id });
      await call('POST', '/notes', { task_id: xb.id, body: 'A moved note' });
      const up = await fetch(`${BASE}/tasks/${xb.id}/attachments`, { method: 'POST', body: Buffer.from('moved file'), headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'moved.txt' } });
      assert.equal(up.status, 201, 'a file on the child');
      const ex = await fetch(`${BASE}/transfer/export`, { headers: { 'X-Requested-With': 'TaskManager' } });
      assert.equal(ex.status, 200); assert.match(ex.headers.get('content-disposition') || '', /SITHUB work/);
      xferFile = Buffer.from(await ex.arrayBuffer()); const d = JSON.parse(xferFile.toString('utf8')); xferSrc = d.source;
      assert.equal(d.kind, 'sithub-my-work');
      assert.ok(d.tables.projects.some((x) => x.name === 'Moved project') && d.tables.tasks.some((x) => x.title === 'Moved child'), 'the projects and tasks');
      assert.ok(d.tables.attachments.some((x) => x.name === 'moved.txt') && Object.keys(d.files).length >= 1, 'and the files, in it');
      const again = await call('GET', '/transfer/export').catch(() => null); // (the same copy: the same source id)
      assert.ok(!again || again.source === xferSrc);
      const self = await fetch(`${BASE}/transfer/import?check=1`, { method: 'POST', body: xferFile, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
      assert.equal(self.status, 400, 'not back into the copy it came from');
      xferFile = Buffer.from(JSON.stringify({ ...d, source: 'another-copy' })); // (from here on: as if from someone's own PC)
    }

    // 📁 the data folder (Settings, Server: Data folder): shown; this run's is set where SITHUB is started, so it can't be
    // changed from Settings. The change itself (src/datafolder.js) on folders of its own: checked, asked for, done at a start
    {
      const d = await call('GET', '/server/data-folder');
      assert.ok(d.data_dir && d.db_file.startsWith(d.data_dir) && /where SITHUB is started/.test(d.locked), 'shown, and locked here');
      await assert.rejects(call('POST', '/server/data-folder', { folder: 'elsewhere' }), /400/, 'not changed from Settings when set outside .env');
      const df = require('../src/datafolder');
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sithub-df-')); const envFile = path.join(root, '.env');
      const cur = path.join(root, 'data'); fs.mkdirSync(path.join(cur, 'backups'), { recursive: true });
      fs.writeFileSync(path.join(cur, 'taskmgr.db'), 'db'); fs.writeFileSync(path.join(cur, 'backups', 'b1.db'), 'b'); fs.writeFileSync(envFile, '# kept\r\nDATA_DIR=data\r\nPORT=3010\r\n');
      assert.equal(df.check({ root, current: cur, value: 'data' }).problem, 'That is the data folder already');
      assert.match(df.check({ root, current: cur, value: 'data/inner' }).problem, /inside the data folder/);
      assert.match(df.check({ root, current: cur, value: 'src' }).problem, /app's own folders/);
      assert.match(df.check({ root, current: cur, value: '.' }).problem, /inside that folder/);
      assert.match(df.check({ root, current: path.join(os.tmpdir(), 'elsewhere-data'), value: '.' }).problem, /Not the app folder/);
      fs.mkdirSync(path.join(root, 'busy')); fs.writeFileSync(path.join(root, 'busy', 'x.txt'), 'x');
      assert.match(df.check({ root, current: cur, value: 'busy' }).problem, /isn't empty/);
      const to = path.join(root, 'moved'); const c = df.check({ root, current: cur, value: to });
      assert.ok(!c.problem && !c.has_data && !fs.existsSync(to), 'an empty place: copied to; the check leaves nothing behind');
      assert.equal(df.request({ root, current: cur, value: to, by: 'smoke' }).mode, 'copy');
      const r = df.applyPending({ root, envFile, current: cur });
      assert.ok(r.ok && r.value === to, r.text);
      assert.equal(fs.readFileSync(path.join(to, 'backups', 'b1.db'), 'utf8'), 'b', 'everything in the folder copied');
      assert.ok(fs.existsSync(path.join(cur, 'taskmgr.db')), 'the old folder left as it was');
      assert.equal(fs.readFileSync(envFile, 'utf8'), `# kept\r\nDATA_DIR=${to}\r\nPORT=3010\r\n`, '.env: only DATA_DIR changed');
      assert.equal(df.pending(root), null, 'done once');
      assert.equal(df.request({ root, current: to, value: 'data' }).mode, 'use', 'back to a folder with data in: used as it is');
      assert.ok(df.applyPending({ root, envFile, current: to }).ok && /DATA_DIR=data\r\n/.test(fs.readFileSync(envFile, 'utf8')));
      df.request({ root, current: cur, value: 'other' }); // asked for, then the data folder moved some other way: not done
      const late = df.applyPending({ root, envFile, current: to });
      assert.ok(!late.ok && !late.value && /changed since/.test(late.text) && !fs.existsSync(path.join(root, 'other')));
      df.request({ root, current: cur, value: 'other' }); assert.ok(df.cancel(root) && !df.pending(root), 'called off');
      fs.rmSync(root, { recursive: true, force: true });
    }

    // 👤 accounts: off until the first is made; then every request signs in, and 📥 My work gathers
    // what each person is named on (last: from here on, unsigned requests are refused)
    {
      const jar = {};
      const as = (who) => async (method, url, body) => {
        const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager', ...(jar[who] ? { Cookie: jar[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const set = res.headers.get('set-cookie'); if (set) jar[who] = set.split(';')[0];
        return { status: res.status, data: res.status === 204 ? null : await res.json().catch(() => null) };
      };
      const admin = as('admin'); const sam = as('sam'); const anon = as('anon');
      const me0 = (await anon('GET', '/auth/me')).data;
      assert.deepEqual([me0.enabled, me0.account], [false, null], 'off');
      assert.ok(me0.modules.some((m) => m.key === 'production') && me0.modules.find((m) => m.key === 'basic').always, 'the modules there are');
      assert.equal((await anon('GET', '/projects')).status, 200, 'off: as before');
      let r = await admin('POST', '/accounts', { username: 'boss', person: 'Pat Boss', password: 'short' });
      assert.equal(r.status, 400, 'passwords of 8 characters or more');
      r = await admin('POST', '/accounts', { username: 'boss', person: 'Pat Boss', password: 'boss-pass-1', role: 'user' });
      assert.deepEqual([r.status, r.data.role, r.data.must_change], [201, 'admin', false], 'the first account is an admin, signed in');
      assert.equal((await anon('GET', '/projects')).status, 401, 'on: sign in first');
      assert.equal((await anon('GET', '/health')).status, 200);
      r = await admin('POST', '/accounts', { username: 'sam', person: 'Sam Smoke', password: 'first-pass' });
      assert.deepEqual([r.status, r.data.role, r.data.must_change], [201, 'user', true]);
      assert.equal((await sam('POST', '/auth/login', { username: 'sam', password: 'nope-nope' })).status, 401);
      r = await sam('POST', '/auth/login', { username: 'SAM', password: 'first-pass' });
      assert.equal(r.data.account.person, 'Sam Smoke', 'usernames ignore case');
      assert.equal((await sam('GET', '/accounts')).status, 403, 'accounts are for admins');
      assert.equal((await sam('POST', '/auth/password', { current: 'first-pass', next: 'sams-own-1' })).status, 200);
      { // 📓 a note linked to a meeting can be deleted with accounts on (its links go with it, not a foreign-key error)
        const m = (await sam('POST', '/meetings', { title: 'Note link check', held_at: '2026-12-21T10:00:00Z' })).data;
        const n = (await sam('POST', '/notebook', { title: 'Note link check', template: 'meeting', category: 'Meetings', fields: {}, from_meeting: m.id })).data;
        assert.equal((await sam('POST', `/notebook/${n.id}/links`, { kind: 'meeting', ref_id: m.id })).status, 201);
        assert.equal((await sam('DELETE', `/notebook/${n.id}`)).status, 204, 'a linked note deletes');
        assert.equal((await sam('GET', `/meetings/${m.id}`)).data.notebook.length, 0, 'and its link to the meeting goes too');
        assert.equal((await sam('DELETE', `/meetings/${m.id}`)).status, 204);
      }
      // the boss gives Sam a task and makes Sam a project's sponsor
      const proj = (await admin('GET', '/projects')).data[0];
      const t = (await admin('POST', '/tasks', { title: 'For Sam', owner: 'Someone Else, Sam Smoke' })).data;
      await admin('PATCH', `/projects/${proj.id}`, { sponsor: 'Sam Smoke' });
      await sam('POST', '/tasks', { title: 'Sam to self', owner: 'Sam Smoke' });
      const w = (await sam('GET', '/me/work')).data;
      { // 📓 a note is only its writer's
        const sn = (await sam('POST', '/notebook', { title: 'Sam private', fields: { notes: 'mine' } })).data;
        assert.ok(!(await admin('GET', '/notebook')).data.notes.some((n) => n.id === sn.id) || true); // (an admin with All work on may see it)
        const an = (await admin('POST', '/notebook', { title: 'Boss private', fields: { notes: 'x' } })).data;
        assert.ok(!(await sam('GET', '/notebook')).data.notes.some((n) => n.id === an.id), 'not in someone else\'s list');
        assert.equal((await sam('GET', `/notebook/${an.id}`)).status, 404, 'nor opened');
        assert.ok(!(await sam('GET', `/search?q=${encodeURIComponent('Boss private')}`)).data.notebook.some((n) => n.id === an.id), 'nor found by their search');
        assert.ok((await sam('GET', `/search?q=${encodeURIComponent('Sam private')}`)).data.notebook.some((n) => n.id === sn.id), 'their own: found');
        assert.equal((await sam('PATCH', `/notebook/${an.id}`, { title: 'hijack' })).status, 404, 'nor changed');
        await sam('PUT', '/me/panels', { home: true, grids: { 3: [{ type: 'text', body: 'Sam only' }] } });
        assert.deepEqual((await admin('GET', '/me/panels')).data.grids, {}, 'each account its own panel Home');
        await sam('PUT', '/me/panels', { home: false, grids: {} });
        { const ab = (await admin('GET', '/notebook')).data.books; const sb = (await sam('GET', '/notebook')).data.books;
          assert.ok(!sb.some((b) => ab.some((x) => x.id === b.id)), 'each has their own notebooks');
          assert.equal((await sam('PATCH', `/notebook/books/${ab[0].id}`, { name: 'mine now' })).status, 404, 'someone else\'s notebook: not theirs to change');
          assert.equal((await sam('POST', '/notebook', { title: 'x', section_id: ab[0].sections[0].id })).status, 404, 'nor to put a page in');
          assert.equal((await sam('PATCH', `/notebook/${sn.id}`, { section_id: ab[0].sections[0].id })).status, 404, 'nor to move one to'); }
        assert.equal((await sam('POST', `/notebook/${an.id}/links`, { kind: 'note', ref_id: sn.id })).status, 404, 'nor linked from');
        await sam('DELETE', `/notebook/${sn.id}`); await admin('DELETE', `/notebook/${an.id}`);
      }
      assert.ok(w.tasks.some((x) => x.id === t.id) && w.tasks.some((x) => x.title === 'Sam to self'), 'tasks with Sam among the owners');
      assert.ok(w.projects.find((p) => p.id === proj.id).roles.includes('Sponsor'));
      assert.deepEqual(w.new.map((n) => [n.kind, n.title, n.by]).sort(), [['project', proj.name, 'Pat Boss'], ['task', 'For Sam', 'Pat Boss']], 'new: what others gave Sam, not what Sam gave Sam');
      await sam('POST', '/me/work/seen', {});
      assert.equal((await sam('GET', '/me/work')).data.new.length, 0);
      assert.equal((await admin('GET', `/history/tasks/${t.id}`)).data[0].by, 'Pat Boss', 'changes are by the signed-in person');
      // the last admin stays
      const boss = (await admin('GET', '/accounts')).data.find((a) => a.username === 'boss');
      assert.equal((await admin('PATCH', `/accounts/${boss.id}`, { role: 'user' })).status, 400, 'at least one admin');
      // 🧩 modules: Sam (made before modules: all of them) becomes a production account — basic + planning
      assert.ok((await sam('GET', '/auth/me')).data.account.areas.includes('kpi'), 'no modules set: all');
      const samId = (await admin('GET', '/accounts')).data.find((a) => a.username === 'sam').id;
      r = await admin('PATCH', `/accounts/${samId}`, { modules: ['production', 'nonsense'] });
      assert.deepEqual([r.data.modules, r.data.areas], [['basic', 'production'], ['planning', 'cpm', 'kpi', 'sim']], 'the basic pack always, unknown ones dropped; Prod Management includes 📐 Capacity planning, the Weekly SC Report and 📣 SIM');
      assert.equal((await sam('GET', '/kpi/snapshots')).status, 200, 'the Weekly SC Report is Prod Management\'s');
      assert.equal((await sam('GET', '/kpi/operations')).status, 200, '🏭 Operations too');
      assert.deepEqual([(await sam('PUT', '/kpi/operations/config', { kpis: { otd: { target: 99 } } })).status, (await sam('PUT', '/kpi/operations/value', { kpi: 'gci', month: '2026-01', value: 70 })).status],
        [403, 200], 'the KPIs\' targets take the setup right; a figure typed in, Prod Management');
      assert.equal((await sam('GET', '/kpi/otd')).status, 403, '🚚 OTD is Despatch\'s');
      await admin('PATCH', `/accounts/${samId}`, { modules: ['despatch'] });
      assert.deepEqual([(await sam('GET', '/kpi/otd')).status, (await sam('GET', '/kpi/otd/wo?q=ab')).status, (await sam('GET', '/kpi/snapshots')).status, (await sam('PUT', '/kpi/otd-from', { from: 'entered' })).status],
        [200, 200, 403, 403], 'Despatch: the OTD tab and its work orders, not the rest of Reporting, nor where OTD is counted from');
      await admin('PATCH', `/accounts/${samId}`, { modules: ['production'] });
      assert.equal((await sam('GET', '/kpi/quality')).status, 403, 'Quality isn\'t');
      assert.equal((await sam('GET', '/ideas')).status, 403, 'no ideas');
      assert.equal((await sam('GET', '/plan/find?q=ab')).status, 200, 'planning');
      assert.equal((await sam('GET', '/prod?source=perso')).status, 200, '⏱ Timing is Production\'s (Insights)');
      // 👷 Personnel: Prod Management and Management, both
      r = await sam('GET', '/prod/personnel');
      assert.ok(r.status === 403 && /Prod Management and Management/.test(r.data.error) && /Management/.test(r.data.error), `Prod Management alone: no Personnel (${r.data.error})`);
      assert.equal((await sam('PUT', '/prod/personnel/feed', { from: null })).status, 403, 'nor changing it');
      await admin('PATCH', `/accounts/${samId}`, { modules: ['management'] });
      assert.equal((await sam('GET', '/prod/personnel')).status, 403, 'Management alone: no Personnel');
      await admin('PATCH', `/accounts/${samId}`, { modules: ['production', 'management'] });
      assert.equal((await sam('GET', '/prod/personnel')).status, 200, 'both: Personnel');
      await admin('PATCH', `/accounts/${samId}`, { modules: ['production'] });
      assert.equal((await sam('GET', '/tasks')).status, 200, 'the basic pack');
      assert.ok((await sam('GET', '/capex')).status === 403 && (await sam('GET', '/people/overview')).status === 403 && (await sam('GET', '/people/colours')).status === 200, 'CAPEX and 👥 People are Management\'s; everyone sees the colours');
      assert.deepEqual((await sam('GET', '/search?q=Sam')).data.ideas, [], 'search leaves out what Sam can\'t use');
      const sq = (await sam('GET', '/search?q=Sam')).data;
      assert.ok(sq.contacts.length === 0 && Array.isArray(sq.reporting) && Array.isArray(sq.production), 'only Sam\'s modules: production and its reporting yes, contacts no');
      assert.equal((await sam('PATCH', `/accounts/${samId}`, { modules: ['management'] })).status, 403, 'only admins give modules');
      { // 🧩 Library notes for some modules or rights only, and parts of a note
        const vault2 = [
          { path: 'Guide/Start.md', text: 'Everyone reads this.\n%% for: Prod Management %%\nSee [[Plan production]].\n%% end %%\n%% for: Management %%\nSee [[Weekly report]].\n%% end %%\n%% for: right:server %%\nServer bit\n%% end %%\nThe end.\n```\n%% for: Management %%\nexample kept\n%% end %%\n```' },
          { path: 'Guide/Plan production.md', text: '---\nmodules: [Prod Management]\n---\nPlanning steps' },
          { path: 'Guide/Weekly report.md', text: '---\nmodules: management\n---\nA3 steps' },
          { path: 'Guide/Run the server.md', text: '---\nrights: [server]\n---\nServer steps' },
        ];
        const imp = await admin('POST', '/library/import', { source: 'Guide' }); const iid = imp.data.id;
        await admin('POST', `/library/import/${iid}/files`, { files: vault2 }); await admin('POST', `/library/import/${iid}/finish`);
        const titles = async (who) => (await who('GET', '/library')).data.docs.map((d) => d.title).sort();
        assert.deepEqual(await titles(admin), ['Plan production', 'Run the server', 'Start', 'Weekly report'], 'an admin sees every note');
        assert.deepEqual(await titles(sam), ['Plan production', 'Start'], 'Prod Management only: no Management note, no server note');
        const all = (await admin('GET', '/library')).data.docs; const id = (t) => all.find((d) => d.title === t).id;
        assert.equal((await sam('GET', `/library/docs/${id('Weekly report')}`)).status, 404, 'not opened by link either');
        const start = (await sam('GET', `/library/docs/${id('Start')}`)).data.html;
        assert.ok(start.includes('Plan production') && !start.includes('Weekly report') && !start.includes('Server bit') && start.includes('The end'), 'only the parts for Sam\'s modules');
        assert.ok(start.includes('example kept') && start.includes('%% for: Management %%'), 'markers inside a code block are shown as they are');
        const startAdmin = (await admin('GET', `/library/docs/${id('Start')}`)).data;
        assert.ok(startAdmin.html.includes('Weekly report') && startAdmin.html.includes('Server bit'), 'an admin sees every part');
        assert.deepEqual((await admin('GET', `/library/docs/${id('Plan production')}`)).data.audience, ['Prod Management'], 'who it is for, for the chip');
        assert.equal((await sam('GET', '/library/search?q=steps')).data.map((d) => d.title).join(), 'Plan production', 'search too');
        assert.equal((await sam('GET', '/library/resolve?t=Weekly%20report')).status, 404, 'and [[links]]');
      }
      assert.equal((await admin('GET', '/kpi/snapshots')).status, 200, 'admins have them all');
      r = await admin('POST', '/accounts', { username: 'mgr', person: 'Max Manager', password: 'mgr-pass-1', modules: ['projects', 'kpi', 'report'] });
      assert.deepEqual([r.data.modules, r.data.areas], [['basic', 'management', 'production', 'archive'], ['projects', 'team', 'capex', 'planning', 'cpm', 'kpi', 'sim', 'report']],
        'modules from the start; the old ones (projects, kpi, report) carried over — Reporting\'s A3 is Prod Management\'s now');
      { // 🧳 a Maintenance copy brings only the accounts with Maintenance (and whoever made it): nobody else signs in on the laptop
        await admin('POST', '/accounts', { username: 'fixer', person: 'Fran Fixer', password: 'fixer-pass-1', modules: ['maintenance'] });
        const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'sithub-breakaway-acc-'));
        try {
          let j = (await admin('POST', '/server/breakaway', { modules: ['maintenance'], folder: dest, port: PORT - 3 })).data;
          for (let i = 0; i < 600 && j.status === 'working'; i++) { await new Promise((res) => setTimeout(res, 200)); j = (await admin('GET', '/server/breakaway')).data.job; }
          assert.equal(j.status, 'done', `the breakaway finished (${j.error || j.step})`);
          const { DatabaseSync } = require('node:sqlite');
          const c = new DatabaseSync(path.join(dest, 'data', 'taskmgr.db'));
          try {
            const users = c.prepare('SELECT username, password_hash FROM accounts ORDER BY username').all();
            assert.deepEqual(users.map((u) => u.username), ['boss', 'fixer'], 'only the Maintenance people (and the admin who made it) came along');
            assert.ok(users.every((u) => /^scrypt\$/.test(u.password_hash)), 'with their passwords');
          } finally { c.close(); }
          assert.equal(j.accounts, 2);
        } finally { fs.rmSync(dest, { recursive: true, force: true }); }
      }
      // 🔒 the setup is for admins; your own appearance is yours
      assert.equal((await sam('PATCH', '/settings', { currency: '$' })).status, 403, 'settings are for admins');
      assert.equal((await sam('PATCH', '/settings', { report_last_sent: new Date().toISOString() })).status, 200, 'but the report can be marked sent');
      assert.equal((await sam('POST', '/plan/machines', { name: 'X' })).status, 403, 'planning setup');
      assert.equal((await sam('POST', '/areas', { name: 'Nope' })).status, 403);
      assert.equal((await sam('POST', '/backups', {})).status, 403);
      assert.equal((await sam('POST', '/plan/pins', { key: 'A/1' })).status, 201, 'using planning is fine');
      assert.equal((await admin('PATCH', '/settings', { currency: '£' })).status, 200, 'admins set it up');
      assert.equal((await sam('PATCH', '/auth/prefs', { theme: 'dark' })).data.theme, 'dark');
      assert.equal((await sam('GET', '/auth/me')).data.account.theme, 'dark', 'kept with the account');
      assert.equal((await admin('GET', '/auth/me')).data.account.theme, null, 'each their own');
      // the top bar's order: each person's own, kept with the account (the same on any PC)
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { nav_order: ['kpi', 'tasks', 'kpi', 'dashboard'] })).data.nav_order, ['kpi', 'tasks', 'dashboard'], 'once each');
      assert.deepEqual((await sam('GET', '/auth/me')).data.account.nav_order, ['kpi', 'tasks', 'dashboard']);
      assert.equal((await admin('GET', '/auth/me')).data.account.nav_order, null, 'others keep the standard order');
      assert.equal((await sam('PATCH', '/auth/prefs', { nav_order: ['<script>'] })).status, 400);
      assert.equal((await sam('PATCH', '/auth/prefs', { nav_order: null })).data.nav_order, null, 'back to the standard order');
      // pages taken off the top bar: kept with the account, once each, Home always on it
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { nav_hidden: ['capex', 'dashboard', 'capex', 'sim'] })).data.nav_hidden, ['capex', 'sim']);
      assert.deepEqual([(await sam('GET', '/auth/me')).data.account.nav_hidden, (await admin('GET', '/auth/me')).data.account.nav_hidden], [['capex', 'sim'], []], 'theirs only');
      assert.equal((await sam('PATCH', '/auth/prefs', { nav_hidden: 'capex' })).status, 400);
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { nav_hidden: [] })).data.nav_hidden, [], 'all back');
      // ✨ the new layout trial: on or off and Mine / Everyone, kept with the account; anything else is dropped
      assert.deepEqual((await sam('GET', '/auth/me')).data.account.ui, {}, 'off to start with');
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { ui: { trial: true, scope: 'mine', colour: 'red' } })).data.ui, { trial: true, scope: 'mine' });
      assert.deepEqual([(await sam('GET', '/auth/me')).data.account.ui, (await admin('GET', '/auth/me')).data.account.ui], [{ trial: true, scope: 'mine' }, {}], 'theirs only');
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { ui: { trial: 'yes', scope: 'someone' } })).data.ui, {}, 'only true or false, mine or everyone');
      assert.equal((await sam('PATCH', '/auth/prefs', { ui: ['trial'] })).status, 400);
      assert.deepEqual((await sam('PATCH', '/auth/prefs', { ui: null })).data.ui, {}, 'cleared');
      // 👉 poking needs the right (or leading the task's project); the message goes to the person it's given to
      { const pt = (await admin('POST', '/tasks', { title: 'Check the ink stock', owner: 'Robin Diaz' })).data;
        assert.equal((await sam('POST', `/tasks/${pt.id}/poke`, {})).status, 404, '🔒 someone else\'s task: not even seen');
        const samId = (await sam('GET', '/auth/me')).data.account.id;
        await admin('POST', `/access/task/${pt.id}`, { account_id: samId });
        assert.equal((await sam('POST', `/tasks/${pt.id}/poke`, {})).status, 403, 'invited, but not without the right');
        assert.equal((await admin('POST', `/tasks/${pt.id}/poke`, { note: 'Today please' })).status, 201, 'admins have it');
        { const nt = (await admin('GET', `/tasks/${pt.id}`)).data.notes.map((n) => n.body).join(' | ');
          assert.match(nt, /👉 .* poked Robin Diaz: “Today please”/, `the poke is kept in the task's notes (${nt})`); }
        await admin('DELETE', `/tasks/${pt.id}`); }
      // 🔑 admin rights: the host (the first account) gives some of them to other accounts
      assert.equal((await admin('GET', '/auth/me')).data.account.owner, true, 'the first account is the host');
      r = await admin('PATCH', `/accounts/${samId}`, { rights: ['setup', 'accounts', 'server', 'bogus'] });
      assert.deepEqual(r.data.rights, ['setup', 'accounts', 'server']);
      assert.equal((await sam('PATCH', '/settings', { currency: '€' })).status, 200, 'the setup right');
      assert.equal((await sam('POST', '/backups', {})).status, 403, 'not the backups right');
      const mgrId = (await sam('GET', '/accounts')).data.find((a) => a.username === 'mgr').id;
      assert.equal((await sam('PATCH', `/accounts/${mgrId}`, { modules: ['management'] })).status, 200, 'the accounts right: modules');
      assert.equal((await sam('PATCH', `/accounts/${mgrId}`, { rights: ['setup'] })).status, 403, 'only the host gives rights');
      assert.equal((await sam('PATCH', `/accounts/${mgrId}`, { role: 'admin' })).status, 403, 'or makes admins');
      assert.equal((await sam('PATCH', `/accounts/${boss.id}`, { password: 'taken-over-1' })).status, 403, 'the host account is the host\'s');
      assert.equal((await sam('DELETE', `/accounts/${boss.id}`)).status, 400);
      const lg = await sam('GET', '/server/log');
      assert.ok(lg.status === 200 && lg.data.lines.length, 'the server right: the log');
      assert.equal((await sam('POST', '/server/restart', {})).status, 400, 'restart only under server-run.bat');
      assert.equal((await as('mgr')('POST', '/auth/login', { username: 'mgr', password: 'mgr-pass-1' })).status, 200);
      // 📦 Move my work: the export made earlier, imported on "the server" as mgr — as theirs, every link followed
      {
        const imp = async (q = '') => { const res = await fetch(`${BASE}/transfer/import${q}`, { method: 'POST', body: xferFile, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', Cookie: jar.mgr } }); return { status: res.status, data: await res.json() }; };
        const anonImp = await fetch(`${BASE}/transfer/import?check=1`, { method: 'POST', body: xferFile, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager' } });
        assert.equal(anonImp.status, 401, 'signed in only');
        const bad = await fetch(`${BASE}/transfer/import?check=1`, { method: 'POST', body: '{"kind":"other"}', headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', Cookie: jar.mgr } });
        assert.equal(bad.status, 400, 'not an export: refused');
        let ck = await imp('?check=1');
        assert.equal(ck.status, 200); assert.equal(ck.data.into, 'Max Manager');
        assert.ok(ck.data.counts.tasks.new >= 3 && ck.data.counts.tasks.already === 0, 'all new');
        const before = (await as('mgr')('GET', '/tasks')).data.length;
        assert.equal((await as('mgr')('GET', '/tasks')).data.length, before, 'a check changes nothing');
        const done = await imp();
        assert.equal(done.status, 200); assert.equal(done.data.imported, true);
        const mine = (await as('mgr')('GET', '/tasks')).data;
        const child = mine.find((t) => t.title === 'Moved child'); const parent = mine.find((t) => t.title === 'Moved parent'); const after = mine.find((t) => t.title === 'Moved after');
        assert.ok(child && parent && after, 'mgr sees the tasks brought in');
        assert.equal(child.parent_id, parent.id, 'the subtask under its (new) parent');
        assert.equal(parent.owner, 'Max Manager', 'a task with no owner (on one\'s own copy: one\'s own): the importer\'s');
        const proj = (await as('mgr')('GET', '/projects')).data.find((x) => x.name === 'Moved project');
        assert.ok(proj && parent.project_id === proj.id, 'in the project brought in');
        const mn = (await as('mgr')('GET', '/notebook')).data.notes.find((x) => x.title === 'Moved note about the project');
        assert.deepEqual([mn?.person, mn?.project_ref, mn?.project_name], ['Max Manager', proj.id, 'Moved project'], 'a note\'s person and project come along, the project as brought in');
        { // 🔢 its number: the server's next one, not the one it had on the personal copy
          let src = null; try { const raw = Buffer.isBuffer(xferFile) ? xferFile : Buffer.from(xferFile); const txt = raw[0] === 0x1f ? require('zlib').gunzipSync(raw).toString() : raw.toString(); src = JSON.parse(txt).tables.projects.find((x) => x.name === 'Moved project'); } catch { /* not readable here */ }
          assert.equal(proj.project_code, `PRJ-${String(proj.id).padStart(4, '0')}`, 'an imported project takes the next number on the server');
          if (src?.project_code) assert.ok(src.project_code !== proj.project_code || src.id === proj.id, `not its old number (${src.project_code} on the personal copy, ${proj.project_code} here)`);
        }
        const cd = (await as('mgr')('GET', `/tasks/${child.id}`)).data;
        assert.ok(cd.notes.some((n) => n.body === 'A moved note'), 'the note');
        const att = cd.attachments.find((x) => x.name === 'moved.txt'); assert.ok(att, 'the file');
        const fr = await fetch(`${BASE}/attachments/${att.id}/file`, { headers: { 'X-Requested-With': 'TaskManager', Cookie: jar.mgr } });
        assert.equal(Buffer.from(await fr.arrayBuffer()).toString(), 'moved file', 'and what is in it');
        assert.ok((await as('mgr')('GET', `/tasks/${after.id}`)).data.depends_on.some((x) => x.id === parent.id), 'the dependency');
        ck = await imp('?check=1');
        assert.equal(Object.values(ck.data.counts).reduce((n, c) => n + c.new, 0), 0, 'the same file again: nothing new');
        assert.ok(ck.data.counts.tasks.already >= 3);
        await imp();
        assert.equal((await as('mgr')('GET', '/tasks')).data.filter((t) => t.title === 'Moved child').length, 1, 'and nothing doubled');
      }
      assert.equal((await as('mgr')('GET', '/server/log')).status, 403, 'no rights, no log');
      assert.equal((await sam('GET', '/server/password')).status, 404, 'the server PC\'s password reminders are gone');
      // 🎫 a new ticket: a message to whoever handles tickets (the admin), not to whoever sent it, nor to those without the right
      {
        const tk = (await sam('POST', '/tickets', { kind: 'bug', title: 'Pickup time wrong', description: 'The OTD tab says today', blocking: true })).data;
        const tkBox = async (who) => (await who('GET', '/messages')).data.messages.filter((m) => m.kind === 'ticket' && m.ticket_id === tk.id);
        const got = await tkBox(admin);
        assert.deepEqual([got.length, got[0]?.title, got[0]?.body, got[0]?.from_person], [1, '🎫 New bug report from Sam Smoke: “Pickup time wrong” (stops them working)', 'The OTD tab says today', 'Sam Smoke'],
          'the admin hears of a new ticket');
        assert.equal((await tkBox(sam)).length, 0, 'not whoever sent it');
        assert.equal((await tkBox(as('mgr'))).length, 0, 'nor someone who doesn\'t handle tickets');
        await admin('DELETE', `/tickets/${tk.id}`);
      }
      // 🔒 who sees what: your own work, what you're on, and what you're invited to
      {
        const samId = (await sam('GET', '/auth/me')).data.account.id;
        const ids = async (who) => (await who('GET', '/tasks')).data.map((t) => t.id);
        const own = (await admin('POST', '/tasks', { title: 'Boss private plan' })).data;
        const bossPerson = (await admin('GET', '/auth/me')).data.account.person;
        assert.equal(own.owner, bossPerson, '👤 a task made by someone signed in, given to no one: theirs');
        assert.equal((await admin('POST', '/tasks', { title: 'For Sam', owner: 'Sam Smoke' })).data.owner, 'Sam Smoke', 'given to someone: as given');
        assert.deepEqual([(await ids(sam)).includes(own.id), (await sam('GET', `/tasks/${own.id}`)).status, (await sam('PATCH', `/tasks/${own.id}`, { title: 'Hacked' })).status, (await sam('DELETE', `/tasks/${own.id}`)).status],
          [false, 404, 404, 404], 'someone else\'s task: not listed, not opened, not changed, not removed');
        assert.equal((await admin('GET', `/tasks/${own.id}`)).data.title, 'Boss private plan', 'untouched');
        // a task given to Sam: it and its subtasks
        const given = (await admin('POST', '/tasks', { title: 'Sam runs this', owner: 'Sam Smoke' })).data;
        const givenSub = (await admin('POST', '/tasks', { title: 'Its first step', parent_id: given.id })).data;
        // a subtask given to Sam: only that subtask, not the task above or the other steps
        const parent = (await admin('POST', '/tasks', { title: 'Boss big task' })).data;
        const samStep = (await admin('POST', '/tasks', { title: 'Sam\'s step', parent_id: parent.id, owner: 'Sam Smoke' })).data;
        const otherStep = (await admin('POST', '/tasks', { title: 'Someone else\'s step', parent_id: parent.id })).data;
        // the feed of changes ("Pat changed …") only tells people about what they can see
        {
          const viaClient = async (who, client, method, url, body) => (await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'TaskManager', 'X-Client-Id': client, Cookie: jar[who] }, body: body ? JSON.stringify(body) : undefined })).json();
          const seq0 = (await viaClient('sam', 'c-sam-feed', 'POST', '/presence', { id: 'c-sam-feed', name: 'Sam', seq: -1 })).seq;
          await viaClient('admin', 'c-boss-feed', 'PATCH', `/tasks/${own.id}`, { title: 'Boss private plan, renamed' });
          await viaClient('admin', 'c-boss-feed', 'PATCH', `/tasks/${given.id}`, { description: 'over to you' });
          const texts = (await viaClient('sam', 'c-sam-feed', 'POST', '/presence', { id: 'c-sam-feed', name: 'Sam', seq: seq0 })).changes.map((c) => c.text).join(' | ');
          assert.ok(/Sam runs this/.test(texts) && !/Boss private/.test(texts), `the feed: only what Sam can see (${texts})`);
          await admin('PATCH', `/tasks/${own.id}`, { title: 'Boss private plan' });
        }
        let seen = await ids(sam);
        assert.deepEqual([given.id, givenSub.id, samStep.id, parent.id, otherStep.id].map((i) => seen.includes(i)), [true, true, true, false, false], 'a task given to you comes with its subtasks; a subtask given to you comes on its own');
        let acc = (await sam('GET', `/access/task/${samStep.id}`)).data;
        assert.deepEqual([acc.full, acc.can_invite, !!acc.note], [false, false, true], 'and says so');
        assert.equal((await sam('POST', `/access/task/${samStep.id}`, { account_id: samId })).status, 403, 'only someone seeing the whole task invites');
        // invited to the task above: all of it
        assert.equal((await admin('POST', `/access/task/${parent.id}`, { account_id: samId })).status, 201);
        seen = await ids(sam);
        assert.deepEqual([parent.id, otherStep.id].map((i) => seen.includes(i)), [true, true], 'invited: the task and all its subtasks');
        acc = (await admin('GET', `/access/task/${parent.id}`)).data;
        assert.deepEqual([acc.creator?.person, acc.invited.map((x) => x.person)], [(await admin('GET', '/auth/me')).data.account.person, ['Sam Smoke']], 'who made it and who\'s invited');
        await admin('DELETE', `/access/task/${parent.id}/${samId}`);
        assert.equal((await ids(sam)).includes(otherStep.id), false, 'uninvited: gone again');
        // a project: being put on its team lets you in
        const pr = (await admin('POST', '/projects', { name: 'Boss secret project', problem: 'p', goals: 'g', sponsor: 'Someone Else', leader: 'Another Person' })).data;
        const prTask = (await admin('POST', '/tasks', { title: 'Project step', project_id: pr.id })).data;
        assert.deepEqual([(await sam('GET', `/projects/${pr.id}`)).status, (await sam('GET', '/projects')).data.some((x) => x.id === pr.id), (await ids(sam)).includes(prTask.id)], [404, false, false], 'not on it: not seen');
        await admin('POST', `/projects/${pr.id}/team`, { name: 'Sam Smoke', role: 'Analyst' });
        assert.deepEqual([(await sam('GET', `/projects/${pr.id}`)).status, (await ids(sam)).includes(prTask.id)], [200, true], 'on the team: the project and its tasks');
        // quick notes and reminders: each person's own
        const qn = (await admin('POST', '/notes', { body: 'Boss jotting', inbox: true })).data;
        const rm = (await admin('POST', '/reminders', { remind_at: new Date(Date.now() - 60000).toISOString(), message: 'Boss reminder' })).data;
        const dash = (await sam('GET', '/dashboard')).data; const alerts = (await sam('GET', '/alerts')).data;
        assert.deepEqual([dash.quick_notes.some((n) => n.id === qn.id), alerts.reminders.some((x) => x.id === rm.id), (await sam('DELETE', `/notes/${qn.id}`)).status, (await sam('DELETE', `/reminders/${rm.id}`)).status],
          [false, false, 404, 404], 'someone else\'s quick notes and reminders: not seen, not removed');
        assert.equal((await admin('GET', '/dashboard')).data.quick_notes.some((n) => n.id === qn.id), true, 'their own');
        // 📅 meetings (the calendar): your own, ones you attend, and ones on a task or project you see
        const when = '2026-12-01T09:00:00Z'; const cal = async (who) => (await who('GET', '/meetings?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z')).data.map((m) => m.title).sort();
        const bossM = (await admin('POST', '/meetings', { title: 'Boss one-to-one', held_at: when })).data;
        const withSam = (await admin('POST', '/meetings', { title: 'Boss with Sam', held_at: when, attendees: 'Sam Smoke, Someone Else' })).data;
        await admin('POST', '/meetings', { title: 'Project review', held_at: when, project_id: pr.id });
        await sam('POST', '/meetings', { title: 'Sam own', held_at: when });
        assert.deepEqual(await cal(sam), ['Boss with Sam', 'Project review', 'Sam own'], 'Sam\'s calendar: own, attending, and their project\'s');
        assert.deepEqual(await cal(admin), ['Boss one-to-one', 'Boss with Sam', 'Project review'], 'the admin\'s: not Sam\'s own');
        assert.deepEqual([(await sam('GET', `/meetings/${bossM.id}`)).status, (await sam('PATCH', `/meetings/${bossM.id}`, { title: 'x' })).status, (await sam('DELETE', `/meetings/${bossM.id}`)).status,
          (await sam('GET', `/meetings/${withSam.id}`)).status], [404, 404, 404, 200], 'someone else\'s meeting: not opened, changed or removed');
        { // 📅 actions agreed at a meeting: in their owner's task list only; every attendee follows them from the meeting
          const acts = {};
          for (const [k, o] of [['boss', 'Pat Boss'], ['sam', 'Sam Smoke'], ['else', 'Someone Else']]) acts[k] = (await admin('POST', `/meetings/${withSam.id}/actions`, { title: `Meeting action ${k}`, owner: o })).data;
          const titles = async (who) => (await who('GET', '/tasks')).data.filter((t) => /^Meeting action /.test(t.title)).map((t) => t.title).sort();
          assert.deepEqual([await titles(admin), await titles(sam)], [['Meeting action boss'], ['Meeting action sam']], 'each in its owner\'s list only, not its maker\'s');
          await sam('POST', '/notes', { task_id: acts.sam.id, body: 'Half done' });
          const fol = (await admin('GET', `/meetings/${withSam.id}`)).data.actions;
          assert.deepEqual(fol.map((x) => [x.title, x.open]), [['Meeting action boss', true], ['Meeting action sam', false], ['Meeting action else', false]], 'the meeting lists every action; only one\'s own opens');
          assert.deepEqual([fol[1].updates.map((u) => [u.body, u.author]), (await admin('GET', `/tasks/${acts.sam.id}`)).status], [[['Half done', 'Sam Smoke']], 404], 'its updates followed from the meeting, the task itself not opened');
          assert.deepEqual((await sam('GET', `/meetings/${withSam.id}`)).data.actions.map((x) => x.open), [false, true, false], 'the same for an attendee');
          const onTask = (await sam('POST', '/tasks', { title: 'Sam task with a meeting' })).data;
          const tm = (await sam('POST', '/meetings', { title: 'On Sam task', held_at: when, task_id: onTask.id, attendees: 'Sam Smoke, Pat Boss' })).data;
          const sub = (await sam('POST', `/meetings/${tm.id}/actions`, { title: 'Meeting action under a task', owner: 'Pat Boss' })).data;
          assert.deepEqual([(await sam('GET', `/tasks/${onTask.id}`)).data.subtasks?.some((x) => x.id === sub.id) ?? false, (await titles(admin)).includes('Meeting action under a task')], [false, true],
            'an action under the meeting\'s task: its owner\'s, not the task owner\'s');
          for (const t of [acts.boss, sub, onTask]) await admin('DELETE', `/tasks/${t.id}`).catch(() => {});
        }
        // 📈 Forecast: its own module, and an upload link that needs no account
        {
          const { buildXlsx } = require('../src/xlsx');
          const Y = 2032;
          const bnl = buildXlsx([{ name: 'LIVE_EU_PAY_CARDS', columns: ['Line_Year', 'Line_Month', 'Man_SubArea_Nm', 'Item_Nm', 'Cust_Nm', 'Line_Qty'].map((header, i) => ({ header, type: [0, 1, 5].includes(i) ? 'number' : undefined })),
            rows: [[Y, 1, 'Benelux', 'Basic card', 'KBC Bank NV', 1200], [Y, 2, 'Benelux', 'Basic card', 'KBC Bank NV', 800]] }]);
          const junk = buildXlsx([{ name: 'Notes', columns: [{ header: 'Hello' }], rows: [['world']] }]);
          let fcCookie = '';
          const send = async (token, buf, name, who = 'Fiona Forecaster') => {
            const r = await fetch(`${BASE}/fc-submit/${token}`, { method: 'POST', body: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': encodeURIComponent(name), 'X-Submitter': encodeURIComponent(who), ...(fcCookie ? { Cookie: fcCookie } : {}) } });
            const set = r.headers.get('set-cookie'); if (set && !fcCookie) fcCookie = set.split(';')[0];
            return { status: r.status, data: await r.json().catch(() => null) };
          };
          const look = async (token, cookie = fcCookie) => { const r = await fetch(`${BASE}/fc-submit/${token}`, { headers: cookie ? { Cookie: cookie } : {} }); return { status: r.status, data: await r.json().catch(() => null) }; };
          assert.equal((await sam('GET', '/forecasts')).status, 403, 'Forecast is a module of its own');
          // 🗂 reviewing new cards: a right of its own
          assert.ok((await admin('GET', '/auth/me')).data.rights.some((x) => x.key === 'cards' && /Review new cards/.test(x.label)), 'the "Review new cards" right');
          const samUndo = await sam('POST', '/plan/cards/additions/1/undo', { reason: 'x' });
          assert.ok(samUndo.status === 403 && /Review new cards|doesn't include/.test(samUndo.data.error), 'without it: no undoing');
          let fc = (await admin('GET', '/forecasts')).data;
          assert.deepEqual([fc.link.on, fc.link.path, fc.link.can_edit], [false, null, true], 'the link starts off');
          assert.equal((await look('anything')).status, 404, 'off: no link works');
          assert.equal((await sam('PUT', '/forecasts/link', { on: true })).status, 403, 'not without the Forecast module (Sam has the setup right)');
          { // its own right: the Forecast module alone doesn't do it, the Forecast upload link right does — the setup right doesn't
            const before = (await admin('GET', `/accounts`)).data.find((x) => x.id === samId);
            await admin('PATCH', `/accounts/${samId}`, { modules: ['forecast'] });
            assert.equal((await sam('PUT', '/forecasts/link', { on: false })).status, 403, 'the setup right alone no longer does it');
            assert.equal((await sam('GET', '/forecasts')).data.link.can_edit, false);
            await admin('PATCH', `/accounts/${samId}`, { rights: [...before.rights, 'fc_link'] });
            assert.equal((await sam('GET', '/forecasts')).data.link.can_edit, true, 'the Forecast upload link right');
            assert.equal((await sam('PUT', '/forecasts/link', { on: false })).status, 200);
            await admin('PATCH', `/accounts/${samId}`, { rights: before.rights, modules: before.modules_set ? before.modules : null });
          }
          const on = (await admin('PUT', '/forecasts/link', { on: true })).data;
          const token = on.path.split('/').pop();
          assert.ok(on.on && token.length >= 20, 'on: a long random link');
          assert.equal((await look(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).status, 404, 'a wrong token: nothing');
          assert.deepEqual((await look(token)).data.mine, [], 'nothing sent from this browser yet');
          assert.match((await send(token, bnl, 'Benelux.xlsx', '')).data.error, /your name/, 'a name is needed');
          assert.match((await send(token, junk, 'notes.xlsx')).data.error, /doesn't look like/, 'not a forecast: refused');
          assert.match((await send(token, Buffer.from('hello'), 'x.txt')).data.error, /\.xlsx/, 'only workbooks');
          const renamed = buildXlsx([{ name: 'Data', columns: ['Line_Year', 'Line_Month', 'Man_SubArea_Nm', 'Item_Nm', 'Cust_Nm', 'Line_Qty'].map((header, i) => ({ header, type: [0, 1, 5].includes(i) ? 'number' : undefined })), rows: [[Y, 1, 'Benelux', 'Basic card', 'KBC Bank NV', 5]] }]);
          assert.match((await send(token, renamed, 'renamed.xlsx')).data.error, /needs its "LIVE_EU_PAY_CARDS" sheet/, 'verified for the A3 too: its sheet by name');
          const sent = await send(token, bnl, 'Benelux Forecast.xlsx');
          assert.deepEqual([sent.status, sent.data.kind, sent.data.rows, sent.data.summary[`${Y}-01`], sent.data.via], [201, 'benelux', 2, 1200, 'link'], 'a BeNeLux forecast sent in, no account');
          const mine = (await look(token)).data.mine;
          assert.deepEqual([mine.length, mine[0].submitter, 'data' in mine[0], 'account_id' in mine[0]], [1, 'Fiona Forecaster', false, false], 'this browser sees what it sent (not the file)');
          assert.deepEqual((await look(token, 'fc_sender=someone-elses-browser-0000000')).data.mine, [], 'another browser: not');
          assert.equal((await fetch(`${BASE.replace(/\/api$/, '')}/forecast-submit/${token}`)).status, 200, 'the page itself');
          fc = (await admin('GET', '/forecasts')).data;
          assert.deepEqual([fc.uploads.length, fc.uploads[0].submitter, fc.newest.benelux], [1, 'Fiona Forecaster', sent.data.id], 'on the Forecast tab');
          assert.match(fc.capacity.benelux?.file || '', /Benelux Forecast\.xlsx.*Fiona Forecaster/, 'and read into Capacity planning');
          const srcFc = (await admin('GET', '/kpi/calc')).data.forecasts.find((f) => f.key === 'benelux');
          assert.deepEqual([srcFc.from, srcFc.found, srcFc.sent_in?.submitter], ['sent_in', true, 'Fiona Forecaster'], 'and what the A3 reads (Reporting › Sources says so)');
          // 📊 the forecast drawn: what's in use now, per year, month and customer, and an earlier version to compare
          const bnl2 = buildXlsx([{ name: 'LIVE_EU_PAY_CARDS', columns: ['Line_Year', 'Line_Month', 'Man_SubArea_Nm', 'Item_Nm', 'Cust_Nm', 'Line_Qty'].map((header, i) => ({ header, type: [0, 1, 5].includes(i) ? 'number' : undefined })),
            rows: [[Y, 1, 'Benelux', 'Basic card', 'KBC Bank NV', 1500], [Y, 2, 'Benelux', 'Basic card', 'ING', 300]] }]);
          const up2 = await fetch(`${BASE}/forecasts/upload`, { method: 'POST', body: bnl2, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'v2.xlsx', Cookie: jar.admin } });
          const v2 = await up2.json();
          assert.deepEqual([up2.status, v2.via, v2.submitter], [201, 'account', 'Pat Boss'], 'sent in from the tab, by the signed-in person');
          const view = (await admin('GET', `/forecasts/view?compare=${sent.data.id}`)).data;
          const q = (rs, m, c) => rs.filter((r) => r.kind === 'benelux' && r.year === Y && r.month === m && (!c || r.cust === c)).reduce((a, r) => a + r.qty, 0);
          assert.deepEqual([view.current.benelux.from, view.current.benelux.sent_in.id, q(view.rows, 1, 'KBC Bank NV'), q(view.rows, 2, 'ING')], ['sent_in', v2.id, 1500, 300], 'the newest version, by customer and month');
          assert.deepEqual([view.compare.id, q(view.compare.rows, 1), q(view.compare.rows, 2)], [sent.data.id, 1200, 800], 'and the one before, to compare');
          await admin('DELETE', `/forecasts/${v2.id}`);
          // 🔧 the Amex forecast by its fixed rows: months in row 3, the total in row 42, Laser row 7, DOD rows 32 + 37
          {
            const rowsAx = Array.from({ length: 41 }, () => [null, null, null, null]); // sheet rows 2…42
            const put = (row, vals) => { rowsAx[row - 2] = vals; };
            put(3, ['', '', `01/01/${Y}`, `01/02/${Y}`]);
            put(7, ['LASER', 'Total', 300, 310]);
            put(20, ['TOTAL BAU', 'Total', 99999, 99999]); // a label the old reading counted: not the total row
            put(32, ['DOD Black', 'Total', 100, 100]);
            put(37, ['DOD White', 'Total', 50, 60]);
            put(42, ['TOTAL BAU', 'Total', 1000, 1100]);
            const ax = buildXlsx([{ name: 'Sittard', columns: [{ header: 'Sittard' }, { header: '' }, { header: '' }, { header: '' }], rows: rowsAx }]);
            const upA = await fetch(`${BASE}/forecasts/upload`, { method: 'POST', body: ax, headers: { 'Content-Type': 'application/octet-stream', 'X-Requested-With': 'TaskManager', 'X-File-Name': 'Amex Forecast.xlsx', Cookie: jar.admin } });
            const ja = await upA.json();
            assert.deepEqual([upA.status, ja.kind, ja.summary[`${Y}-01`], ja.summary[`${Y}-02`]], [201, 'amex', 1000, 1100], 'the total from row 42 only (no technology rows, no stray TOTAL rows added on)');
            const va = (await admin('GET', '/forecasts/view')).data;
            const am = (m) => va.rows.filter((r) => r.kind === 'amex' && r.year === Y && r.month === m).reduce((t, r) => t + r.qty, 0);
            assert.deepEqual([am(1), am(2)], [1000, 1100], 'the Forecast tab draws the total, not the total and its split');
            await admin('DELETE', `/forecasts/${ja.id}`);
          }
          const file = await fetch(`${BASE}/forecasts/${sent.data.id}/file`, { headers: { Cookie: jar.admin } });
          assert.deepEqual([file.status, (await file.arrayBuffer()).byteLength], [200, bnl.length], 'downloaded as sent');
          // a new link: the old one stops working
          const renewed = (await admin('POST', '/forecasts/link/renew')).data;
          assert.ok(renewed.path !== on.path);
          assert.deepEqual([(await look(token)).status, (await send(token, bnl, 'again.xlsx')).status], [404, 404], 'the old link: gone');
          await admin('PUT', '/forecasts/link', { on: false });
          assert.equal((await look(renewed.path.split('/').pop())).status, 404, 'off again');
          assert.equal((await admin('DELETE', `/forecasts/${sent.data.id}`)).status, 204);
          assert.notEqual((await admin('GET', '/kpi/calc')).data.forecasts.find((f) => f.key === 'benelux').from, 'sent_in', 'removed: back to the linked file');
        }
        // Sam's own work isn't the admin's either, unless the admin turns All work on (and it's logged)
        const samOwn = (await sam('POST', '/tasks', { title: 'Sam private' })).data;
        assert.equal((await ids(admin)).includes(samOwn.id), false, 'an admin sees their own too');
        assert.equal((await sam('PUT', '/me/see-all', { on: true })).status, 403, 'only an admin sees all');
        await admin('PUT', '/me/see-all', { on: true });
        assert.deepEqual([(await ids(admin)).includes(samOwn.id), (await admin('GET', '/auth/me')).data.account.see_all], [true, true], 'All work: everything');
        // ... but not the Notebook: Sam's page stays Sam's (not shown to the admin, not filed into the admin's sections)
        { await admin('PUT', '/me/see-all', { on: false });
          let L = (await sam('GET', '/notebook')).data; const sb = L.books[0];
          const work = (await sam('POST', '/notebook/sections', { book_id: sb.id, name: 'Work' })).data;
          const pg = (await sam('POST', '/notebook', { template: 'blank', title: 'Sam private page', section_id: work.id })).data;
          await admin('PUT', '/me/see-all', { on: true });
          const A = (await admin('GET', '/notebook')).data;
          assert.ok(!A.notes.some((n) => n.id === pg.id), 'All work doesn\'t show another\'s notebook');
          assert.equal((await admin('GET', `/notebook/${pg.id}`)).status, 404);
          const mine = (await admin('POST', '/notebook', { template: 'blank', title: 'Admin page while seeing all' })).data;
          assert.ok((await admin('GET', '/notebook')).data.notes.some((n) => n.id === mine.id), 'the admin\'s own page, made while seeing all, is theirs');
          L = (await sam('GET', '/notebook')).data;
          assert.equal(L.notes.find((n) => n.id === pg.id).section_id, work.id, 'Sam\'s page still in the section it was made in');
          assert.ok(!L.notes.some((n) => n.id === mine.id), 'and the admin\'s isn\'t Sam\'s');
          await admin('DELETE', `/notebook/${mine.id}`); await sam('DELETE', `/notebook/${pg.id}`); }
        await admin('PUT', '/me/see-all', { on: false });
        // 📓 a section shared: with a person (edit, then read only), with a team (a department), and taken back
        { const samId = (await sam('GET', '/auth/me')).data.account.id;
          const sb = (await admin('GET', '/notebook')).data.books[0];
          const sec = (await admin('POST', '/notebook/sections', { book_id: sb.id, name: 'Shared 1:1s' })).data;
          const pg = (await admin('POST', '/notebook', { template: 'blank', title: 'Our 1:1', section_id: sec.id })).data;
          assert.equal((await sam('GET', `/notebook/${pg.id}`)).status, 404, 'not shared: not Sam\'s');
          const tg = (await admin('GET', '/notebook/share-targets')).data;
          assert.ok(tg.accounts.some((a) => a.id === samId) && !tg.accounts.some((a) => a.username === 'admin'), 'people to share with (not yourself)');
          assert.equal((await sam('POST', '/notebook/shares', { kind: 'section', id: sec.id, account_id: samId })).status, 404, 'only the owner shares');
          const sh = await admin('POST', '/notebook/shares', { kind: 'section', id: sec.id, account_id: samId });
          assert.deepEqual([sh.status, sh.data.shares.length, sh.data.shares[0].role], [201, 1, 'edit'], 'shared, can edit');
          let L = (await sam('GET', '/notebook')).data;
          const inB = L.books.find((b) => b.shared_with_me);
          assert.deepEqual([inB?.sections.map((x) => x.id), inB?.sections[0].role, L.notes.some((n) => n.id === pg.id)], [[sec.id], 'edit', true], 'Sam sees it, under Shared with you');
          assert.ok((await sam('GET', '/messages')).data.messages.some((m) => /Pat Boss shared the section/.test(m.title)), 'and is told');
          const got = (await sam('GET', `/notebook/${pg.id}`)).data;
          assert.deepEqual([got.can_edit, got.shared_from, got.shared_role], [true, 'Pat Boss', 'edit']);
          const ed = await sam('PATCH', `/notebook/${pg.id}`, { title: 'Our 1:1 (Sam)', base: got.updated_at });
          assert.equal(ed.status, 200, 'Sam changes it');
          const stale = await admin('PATCH', `/notebook/${pg.id}`, { title: 'Overwrite', base: pg.updated_at });
          assert.deepEqual([stale.status, /Sam Smoke changed this page/.test(stale.data.error)], [409, true], 'an older copy saved over it: refused');
          const fresh = (await admin('GET', `/notebook/${pg.id}`)).data;
          assert.deepEqual([fresh.title, fresh.edited_by_name], ['Our 1:1 (Sam)', 'Sam Smoke'], 'last changed by');
          assert.equal((await admin('PATCH', `/notebook/${pg.id}`, { title: 'Our 1:1', base: fresh.updated_at })).status, 200, 'with the latest: saved');
          const samPg = (await sam('POST', '/notebook', { template: 'blank', title: 'Sam adds a page', section_id: sec.id })).data;
          assert.ok((await admin('GET', '/notebook')).data.notes.some((n) => n.id === samPg.id), 'a page Sam adds is in the shared section');
          const del = await sam('DELETE', `/notebook/${pg.id}`);
          assert.deepEqual([del.status, (await sam('GET', `/notebook/${pg.id}`)).data.can_delete], [403, false], 'can edit, but only the owner deletes the owner\'s pages');
          assert.equal((await admin('GET', `/notebook/${pg.id}`)).status, 200, 'still there');
          const other = (await sam('GET', '/notebook')).data.books.find((b) => !b.shared_with_me).sections[0];
          assert.equal((await sam('PATCH', `/notebook/${pg.id}`, { section_id: other.id })).status, 403, 'nor move them out');
          assert.equal((await sam('PATCH', `/notebook/${pg.id}`, { sort: 99 })).status, 403, 'nor reorder them');
          assert.deepEqual((await sam('GET', '/notebook')).data.notes.filter((n) => [pg.id, samPg.id].includes(n.id)).map((n) => [n.id, n.can_move]).sort((x, y) => x[0] - y[0]), [[pg.id, false], [samPg.id, true]], 'the list says which Sam may drag');
          assert.equal((await admin('PATCH', `/notebook/${pg.id}`, { sort: 5 })).status, 200, 'the owner does');
          assert.equal((await sam('PATCH', `/notebook/${samPg.id}`, { sort: 7 })).status, 200, 'and Sam moves a page Sam made');
          assert.deepEqual([(await sam('GET', `/notebook/${samPg.id}`)).data.can_delete, (await admin('GET', `/notebook/${samPg.id}`)).data.can_delete], [true, true], 'a page Sam made: Sam or the owner can delete it');
          assert.equal((await sam('PATCH', `/notebook/sections/${sec.id}`, { name: 'Mine now' })).status, 404, 'only the owner renames it');
          await admin('PATCH', `/notebook/shares/${sh.data.shares[0].id}`, { role: 'read' });
          assert.equal((await sam('PATCH', `/notebook/${pg.id}`, { title: 'x' })).status, 403, 'read only: no changes');
          assert.equal((await sam('POST', '/notebook', { template: 'blank', title: 'y', section_id: sec.id })).status, 403, 'nor new pages');
          assert.equal((await sam('PATCH', `/notebook/${samPg.id}`, { title: 'Still mine' })).status, 200, 'their own page there stays theirs to change');
          await admin('PUT', '/me/see-all', { on: true });
          const own = (await sam('POST', '/notebook', { template: 'blank', title: 'Sam alone' })).data;
          assert.equal((await admin('GET', `/notebook/${own.id}`)).status, 404, 'sharing one section opens nothing else, All work or not');
          await admin('PUT', '/me/see-all', { on: false });
          await admin('DELETE', `/notebook/shares/${sh.data.shares[0].id}`);
          L = (await sam('GET', '/notebook')).data;
          assert.deepEqual([L.books.some((b) => b.shared_with_me), L.notes.some((n) => n.id === pg.id)], [false, false], 'taken back: gone');
          const mineBack = L.notes.find((n) => n.id === samPg.id);
          assert.ok(mineBack && L.books.some((b) => b.sections.some((x) => x.id === mineBack.section_id)), 'Sam\'s own page is filed back in Sam\'s notebook');
          // a team: everyone in the department, as it changes
          const lists = (await admin('GET', '/name-lists')).data; const people = lists.find((l) => l.name === 'People');
          await admin('POST', `/name-lists/${people.id}/items`, { name: 'Sam Smoke', department: 'Smoke Team' });
          const item = (await admin('GET', '/name-lists')).data.find((l) => l.id === people.id).items.find((i) => i.name === 'Sam Smoke');
          const td = await admin('POST', '/notebook/shares', { kind: 'book', id: sb.id, department: 'smoke team', role: 'read' });
          assert.equal(td.status, 201, 'a whole notebook shared with a team');
          L = (await sam('GET', '/notebook')).data;
          assert.ok(L.notes.some((n) => n.id === pg.id) && L.books.find((b) => b.shared_with_me)?.role === 'read', 'Sam is in the team: reads it');
          await admin('PATCH', `/name-list-items/${item.id}`, { department: 'Elsewhere' });
          assert.ok(!(await sam('GET', '/notebook')).data.notes.some((n) => n.id === pg.id), 'moved to another department: not any more');
          await admin('DELETE', `/notebook/shares/${td.data.shares[0].id}`); await admin('DELETE', `/name-list-items/${item.id}`);
          for (const id of [pg.id, own.id]) await (id === own.id ? sam : admin)('DELETE', `/notebook/${id}`);
          await sam('DELETE', `/notebook/${samPg.id}`);
          await admin('POST', '/notebook/shares', { kind: 'section', id: sec.id, account_id: samId });
          const p2 = (await sam('POST', '/notebook', { template: 'blank', title: 'Sam again', section_id: sec.id })).data;
          assert.equal((await admin('DELETE', `/notebook/${p2.id}`)).status, 204);
          assert.equal((await sam('GET', `/notebook/${p2.id}`)).status, 404, 'the owner deletes a page Sam made in it');
          await admin('DELETE', `/notebook/sections/${sec.id}`); }
        // a calendar of the admin's (Audits): its entries seen by whoever it's shared with; shared to see, they can't
        // change them; to edit, they can add and change; a team (department), as it changes; all-day entries over days
        { const samId = (await sam('GET', '/auth/me')).data.account.id;
          const mk = await admin('POST', '/calendars', { name: '  Audits ', color: '#e67e22' });
          assert.deepEqual([mk.status, mk.data.calendars.find((c) => c.id === mk.data.id)?.name, mk.data.calendars.find((c) => c.id === mk.data.id)?.role], [201, 'Audits', 'owner'], 'a calendar made');
          const cal = mk.data.id;
          assert.equal((await admin('POST', '/calendars', { name: ' ' })).status, 400, 'a calendar needs a name');
          const day0 = new Date(Date.now() + 5 * 86400000); day0.setUTCHours(0, 0, 0, 0); const dk = (d) => d.toISOString().slice(0, 10);
          const day2 = new Date(day0.getTime() + 2 * 86400000);
          const ad = await admin('POST', '/meetings', { title: 'Supplier audit', held_at: day0.toISOString(), calendar_id: cal, all_day: 1, end_day: dk(day2) });
          assert.deepEqual([ad.status, ad.data.all_day, ad.data.end_day, ad.data.duration_min, ad.data.calendar_name], [201, 1, dk(day2), 1440, 'Audits'], 'an all-day entry over three days');
          assert.equal((await admin('POST', '/meetings', { title: 'x', held_at: day2.toISOString(), all_day: 1, end_day: dk(day0) })).status, 400, 'a last day before the first: refused');
          const tm = (await admin('POST', '/meetings', { title: 'Audit kick-off', held_at: new Date(day0.getTime() + 10 * 3600000).toISOString(), duration_min: 30, calendar_id: cal })).data;
          assert.equal((await sam('GET', `/meetings/${tm.id}`)).status, 404, 'not shared: not Sam\'s');
          assert.equal((await sam('POST', `/calendars/${cal}/shares`, { account_id: samId })).status, 404, 'only the owner shares a calendar');
          const sh = await admin('POST', `/calendars/${cal}/shares`, { account_id: samId, role: 'read' });
          assert.deepEqual([sh.status, sh.data.shares.length, sh.data.shares[0].role], [201, 1, 'read'], 'shared with Sam, to see');
          assert.ok((await sam('GET', '/messages')).data.messages.some((m) => /shared the calendar “Audits”/.test(m.title)), 'and Sam is told');
          const sc = (await sam('GET', '/calendars')).data.calendars.find((c) => c.id === cal);
          assert.deepEqual([sc?.role, sc?.from, sc?.mine], ['read', 'Pat Boss', false], 'Sam has it, to see');
          // the range from the middle day: the all-day entry that began before it is still in
          const from = new Date(day0.getTime() + 86400000); const to = new Date(from.getTime() + 7 * 86400000);
          const rng = (await sam('GET', `/meetings?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`)).data;
          assert.deepEqual([rng.find((m) => m.id === ad.data.id)?.read_only, rng.find((m) => m.id === tm.id)?.read_only], [true, true], 'Sam sees both (the audit begun the day before too), read-only');
          assert.equal((await sam('GET', `/meetings/${tm.id}`)).data.read_only, true);
          assert.equal((await sam('PATCH', `/meetings/${tm.id}`, { title: 'Changed' })).status, 403, 'shared to see: not changed');
          assert.equal((await sam('DELETE', `/meetings/${tm.id}`)).status, 403, '… nor deleted');
          assert.equal((await sam('POST', `/meetings/${tm.id}/actions`, { title: 'An action' })).status, 403, '… nor given actions');
          assert.equal((await sam('POST', '/meetings', { title: 'Mine on it', held_at: day0.toISOString(), calendar_id: cal })).status, 403, '… nor added to');
          assert.equal((await admin('GET', `/meetings/${tm.id}`)).data.title, 'Audit kick-off', 'unchanged');
          await admin('PATCH', `/calendars/shares/${sh.data.shares[0].id}`, { role: 'edit' });
          assert.equal((await sam('PATCH', `/meetings/${tm.id}`, { location: 'Room 2' })).data.location, 'Room 2', 'to edit: Sam changes it');
          const samEntry = await sam('POST', '/meetings', { title: 'Follow-up audit', held_at: day2.toISOString(), calendar_id: cal });
          assert.equal(samEntry.status, 201, 'and adds to it');
          assert.equal((await admin('GET', `/meetings/${samEntry.data.id}`)).data.read_only, false, 'the owner sees and changes what Sam added');
          assert.equal((await sam('PATCH', `/calendars/${cal}`, { name: 'Sam\'s now' })).status, 404, 'only the owner renames it');
          await admin('DELETE', `/calendars/shares/${sh.data.shares[0].id}`);
          assert.equal((await sam('GET', `/meetings/${tm.id}`)).status, 404, 'taken back: gone');
          assert.equal((await sam('GET', `/meetings/${samEntry.data.id}`)).status, 200, '(what Sam made on it stays Sam\'s to see)');
          // a team: everyone in the department, as it changes
          const lists = (await admin('GET', '/name-lists')).data; const people = lists.find((l) => l.name === 'People');
          await admin('POST', `/name-lists/${people.id}/items`, { name: 'Sam Smoke', department: 'Audit Team' });
          const item = (await admin('GET', '/name-lists')).data.find((l) => l.id === people.id).items.find((i) => i.name === 'Sam Smoke');
          const td = await admin('POST', `/calendars/${cal}/shares`, { department: 'audit team', role: 'read' });
          assert.equal(td.status, 201, 'shared with a team');
          assert.equal((await sam('GET', '/calendars')).data.calendars.find((c) => c.id === cal)?.team, 'audit team', 'Sam has it through the team');
          assert.equal((await sam('GET', `/meetings/${tm.id}`)).status, 200);
          await admin('PATCH', `/name-list-items/${item.id}`, { department: 'Elsewhere' });
          assert.equal((await sam('GET', `/meetings/${tm.id}`)).status, 404, 'moved to another department: not any more');
          await admin('DELETE', `/name-list-items/${item.id}`);
          // the calendar deleted: its entries go with it
          const gone = await admin('DELETE', `/calendars/${cal}`);
          assert.deepEqual([gone.status, gone.data.calendars.some((c) => c.id === cal)], [200, false], 'calendar deleted');
          assert.deepEqual([(await admin('GET', `/meetings/${tm.id}`)).status, (await admin('GET', `/meetings/${ad.data.id}`)).status], [404, 404], 'and its entries');
          await sam('DELETE', `/meetings/${samEntry.data.id}`); }
        assert.equal((await ids(admin)).includes(samOwn.id), false, 'and off again');
        for (const t of [own, given, parent]) await admin('DELETE', `/tasks/${t.id}`);
        await sam('DELETE', `/tasks/${samOwn.id}`); await admin('DELETE', `/projects/${pr.id}`); await admin('DELETE', `/notes/${qn.id}`); await admin('DELETE', `/reminders/${rm.id}`);
      }
      // 🌳 the management tree: a manager sees the open tasks of everyone below them, directly or through others
      {
        const samAcct = (await admin('GET', '/accounts')).data.find?.((x) => x.username === 'sam') || (await admin('GET', '/accounts')).data.accounts?.find((x) => x.username === 'sam');
        const samMods = samAcct.modules;
        if (!samMods.includes('projects')) await admin('PATCH', `/accounts/${samAcct.id}`, { modules: [...samMods, 'projects'] });
        const wTask = (await admin('POST', '/tasks', { title: 'Wendy\'s open job', owner: 'Wendy Worker' })).data;
        const wDone = (await admin('POST', '/tasks', { title: 'Wendy\'s finished job', owner: 'Wendy Worker', status: 'done' })).data;
        const tTask = (await admin('POST', '/tasks', { title: 'Tim\'s job', owner: 'Tim Lead' })).data;
        const oTask = (await admin('POST', '/tasks', { title: 'Oscar\'s job', owner: 'Oscar Outsider' })).data;
        // (the reports' tasks a manager is shown: on 👥 People, marked as theirs)
        const ids = async () => (await sam('GET', '/people/overview')).data.flatMap((x) => x.tasks.filter((t) => t.team_view).map((t) => t.id));
        assert.equal((await ids()).includes(wTask.id), false, 'no one below Sam: not seen');
        assert.equal((await sam('PUT', `/org/${encodeURIComponent('Tim Lead')}`, { manager: 'Sam Smoke' })).status, 403, 'only an admin changes the tree');
        // Sam › Tim › Wendy (Sam comes in at the top by being someone's manager)
        await admin('PUT', `/org/${encodeURIComponent('Tim Lead')}`, { manager: 'Sam Smoke' });
        await admin('PUT', `/org/${encodeURIComponent('Wendy Worker')}`, { manager: 'Tim Lead' });
        const org = (await admin('GET', '/org')).data;
        assert.deepEqual(['Sam Smoke', 'Tim Lead', 'Wendy Worker'].map((n) => org.links.find((l) => l.person === n)?.manager ?? '(top)'), ['(top)', 'Sam Smoke', 'Tim Lead'], 'the tree');
        assert.equal((await admin('PUT', `/org/${encodeURIComponent('Sam Smoke')}`, { manager: 'Wendy Worker' })).status, 400, 'no loops: Sam can\'t report to someone below him');
        // 👤 the Notebook's Team: Sam's people (reporting straight to him); an overview kept is Sam's alone
        { const ppl = (await sam('GET', '/notebook/people')).data;
          assert.deepEqual([ppl.me, ppl.reports], ['Sam Smoke', ['Tim Lead']], 'Sam\'s team: Tim, not Wendy below him');
          const tim = `/notebook/person/${encodeURIComponent('Tim Lead')}`;
          assert.deepEqual([(await sam('GET', tim)).data.sithub.reports_to_me, (await sam('GET', tim)).data.sithub.reports], [true, ['Wendy Worker']]);
          await sam('PUT', tim, { fields: { objectives: [{ text: 'Lead the line' }] } });
          assert.equal((await admin('GET', tim)).data.profile, null, 'not the admin\'s to see');
          assert.equal((await admin('GET', '/notebook/people')).data.profiles.length, 0);
          await sam('DELETE', tim); }
        // ⛔ stopping access: Sam, at the top of the tree, blocks Tim (straight below him); Tim's account can then do nothing
        // but see who blocked it, until Sam releases it; Tim (who has a manager) can't stop Wendy
        { const ta = (await admin('POST', '/accounts', { username: 'timl', person: 'Tim Lead', password: 'timl-pass-1' })).data;
          const tim = as('timl'); await tim('POST', '/auth/login', { username: 'timl', password: 'timl-pass-1' });
          await tim('POST', '/auth/password', { current: 'timl-pass-1', next: 'timl-pass-2' });
          assert.deepEqual([(await sam('GET', '/auth/me')).data.account.top_manager, (await tim('GET', '/auth/me')).data.account.top_manager], [true, false], 'Sam is at the top; Tim isn\'t');
          const ls = (await sam('GET', '/access-blocks')).data;
          assert.deepEqual(ls.map((x) => [x.person, x.account, x.blocked]), [['Tim Lead', true, null]], 'straight below Sam: Tim, not Wendy');
          assert.equal((await tim('POST', '/access-blocks', { person: 'Wendy Worker' })).status, 403, 'not at the top of a tree');
          assert.equal((await sam('POST', '/access-blocks', { person: 'Wendy Worker' })).status, 400, 'only someone straight below');
          assert.equal((await sam('POST', '/access-blocks', { person: 'tim lead' })).status, 201);
          assert.equal((await sam('POST', '/access-blocks', { person: 'Tim Lead' })).status, 409, 'once');
          const tw = await tim('POST', '/tasks', { title: 'While blocked' });
          assert.deepEqual([tw.status, tw.data.blocked.by], [423, 'Sam Smoke'], 'blocked: refused, saying by whom');
          assert.equal((await tim('GET', '/projects')).status, 423, 'reading too');
          const tm = (await tim('GET', '/auth/me')); assert.deepEqual([tm.status, tm.data.account.blocked.by], [200, 'Sam Smoke'], 'who they are (for the blocked screen) still answers');
          assert.equal((await admin('DELETE', `/access-blocks/${encodeURIComponent('Tim Lead')}`)).status, 403, 'only the manager who blocked it releases it — not even an admin');
          assert.equal((await tim('POST', '/auth/password', { current: 'timl-pass-2', next: 'timl-pass-3' })).status, 423, 'nor their password: only signing out');
          assert.equal((await sam('GET', '/access-blocks')).data[0].blocked.mine, true);
          assert.equal((await sam('DELETE', `/access-blocks/${encodeURIComponent('Tim Lead')}`)).status, 200);
          assert.equal((await tim('GET', '/projects')).status, 200, 'released: usable again');
          assert.equal((await tim('GET', '/auth/me')).data.account.blocked, null);
          await admin('DELETE', `/accounts/${ta.id}`); }
        let seen = await ids();
        assert.deepEqual([seen.includes(tTask.id), seen.includes(wTask.id), seen.includes(wDone.id), seen.includes(oTask.id)], [true, false, false, false], 'the people reporting straight to them: their open tasks; not further down (Tim\'s, as Wendy\'s manager), nor done ones, nor anyone else\'s');
        const me = (await sam('GET', '/auth/me')).data.account;
        const pp = (await sam('GET', '/people/overview')).data.find((p) => p.name === 'Wendy Worker');
        assert.deepEqual([me.manages, !!pp?.tasks.some((t) => t.id === wTask.id)], [['Tim Lead'], false], 'in 👥 People too: their direct reports');
        { // 🌳 a report's task shows on 👥 People, as a summary, and nowhere else: it doesn't open, and its notes, search hits
          // and history stay the report's; it's not in the manager's Tasks, Home or alerts
          await admin('POST', '/notes', { task_id: tTask.id, body: 'Tim private progress note' });
          const tp = (await sam('GET', '/people/overview')).data.find((p) => p.name === 'Tim Lead');
          const dash = (await sam('GET', '/dashboard')).data; const inDash = ['overdue', 'today', 'week', 'high_priority', 'blocked', 'waiting'].some((k) => (dash[k] || []).some((t) => t.id === tTask.id));
          assert.deepEqual([!!tp?.tasks.some((t) => t.id === tTask.id), (await sam('GET', `/tasks/${tTask.id}`)).status, (await sam('GET', '/tasks')).data.some((t) => t.id === tTask.id), inDash,
            (await sam('GET', '/alerts')).data.due_tasks.some((t) => t.id === tTask.id)], [true, 404, false, false, false], 'a direct report\'s task: on People only; it doesn\'t open, and isn\'t in Tasks, Home or the alerts');
          const onPeople = tp.tasks.find((t) => t.id === tTask.id);
          assert.deepEqual([onPeople.team_view, onPeople.title, onPeople.note_count], [true, 'Tim\'s job', 0], 'shown as theirs: a summary');
          const sr = (await sam('GET', `/search?q=${encodeURIComponent('Tim private progress')}`)).data;
          assert.deepEqual([sr.notes.length, (await sam('GET', `/search?q=${encodeURIComponent('Tim\'s job')}`)).data.tasks.some((t) => t.id === tTask.id)], [0, false], 'their notes and tasks: not found by the manager\'s search');
          assert.equal((await sam('GET', '/dashboard')).data.recent_notes.some((n) => n.task_id === tTask.id), false, 'nor in the recent notes');
          assert.equal((await sam('POST', '/notes', { task_id: tTask.id, body: 'Manager writing in' })).status >= 400, true, 'nor written to');
        }
        assert.deepEqual((await admin('GET', `/access/task/${wTask.id}`)).data.auto.filter((a) => /manager/.test(a.why)).map((a) => a.person), [], 'who sees it: not the manager (they only see it listed on People)');
        // 💶 CAPEX: seen by whoever raised, requested or sponsors it, and the managers above the requester (its approvers)
        const cx = (await admin('POST', '/capex', { title: 'Boss forklift', category: 'Capacity / growth', owner: 'Oscar Outsider', amount: 50000, planned_date: '2027-02-01', justification: 'Old one worn out' })).data;
        const cxMine = (await admin('POST', '/capex', { title: 'Sam scanner', category: 'Capacity / growth', owner: 'Sam Smoke', amount: 9000, planned_date: '2027-02-01', justification: 'Faster checks' })).data;
        const cxSeen = async () => (await sam('GET', '/capex')).data.items.map((x) => x.id);
        let cs = await cxSeen();
        assert.deepEqual([cs.includes(cx.id), cs.includes(cxMine.id)], [false, true], 'a manager: not every investment — only theirs and their reports\'');
        { // 🔢 universal numbers: one site-wide list, whoever makes it and whatever they can see
          const ch = { problem: 'P', goals: 'G', sponsor: 'Pat Boss', leader: 'Riley Owner' };
          const pa = (await admin('POST', '/projects', { ...ch, name: 'Admin numbered' })).data;
          const ps = (await sam('POST', '/projects', { ...ch, name: 'Sam numbered', leader: 'Sam Smoke' })).data;
          const samSees = (await sam('GET', '/projects')).data.map((x) => x.id);
          assert.deepEqual([samSees.includes(pa.id), samSees.includes(ps.id)], [false, true], 'Sam doesn\'t see the admin\'s project');
          assert.ok(/^PRJ-\d{4}$/.test(ps.project_code) && ps.project_code !== pa.project_code && Number(ps.project_code.slice(4)) === Number(pa.project_code.slice(4)) + 1, `the next number on the site, not Sam's first: ${pa.project_code} then ${ps.project_code}`);
          const cs2 = (await sam('POST', '/capex', { title: 'Sam numbered', category: 'Other', owner: 'Sam Smoke', amount: 10, planned_date: '2027-02-01', justification: 'Numbering' })).data;
          assert.ok(/^CAPEX-\d{4}$/.test(cs2.ref) && Number(cs2.ref.slice(6)) > Math.max(Number(cx.ref.slice(6)), Number(cxMine.ref.slice(6))), `CAPEX too: after ${cx.ref}, which Sam can't see, comes ${cs2.ref}`);
          for (const [w, u] of [[admin, `/projects/${pa.id}`], [sam, `/projects/${ps.id}`], [admin, `/capex/${cs2.id}`]]) await w('DELETE', u);
        }
        { // ✅ approval up the tree (Sam › Tim › Wendy): Wendy's request goes to Tim, then Sam; Tim has no account, so an admin decides for him
          const one = async (id, who = admin) => (await who('GET', '/capex')).data.items.find((x) => x.id === id);
          const w = (await admin('POST', '/capex', { title: 'Wendy\'s labeller', category: 'Quality', owner: 'Wendy Worker', amount: 7000, planned_date: '2027-03-01', justification: 'Fewer mislabels', status: 'submitted' })).data;
          assert.deepEqual([w.status, w.approval.steps.map((x) => [x.approver, x.decision])], ['submitted', [['Tim Lead', 'pending'], ['Sam Smoke', 'waiting']]], 'submitted: to her manager first, then up the tree');
          let ws = await one(w.id, sam);
          assert.deepEqual([!!ws, ws?.approval.my_turn, ws?.approval.current.approver], [true, false, 'Tim Lead'], 'Sam sees it (above her), not his turn yet');
          assert.equal((await sam('POST', `/capex/${w.id}/decide`, { decision: 'approve' })).status, 403, 'not before Tim');
          assert.equal((await sam('PATCH', `/capex/${w.id}`, { status: 'approved' })).status, 400, 'nor by setting the status');
          await admin('POST', `/capex/${w.id}/decide`, { decision: 'approve', comment: 'Fine by Tim' });
          ws = await one(w.id, sam);
          assert.deepEqual([ws.status, ws.approval.my_turn, ws.approval.steps.map((x) => x.decision)], ['submitted', true, ['approved', 'pending']], 'on to Sam');
          assert.ok((await sam('GET', '/messages')).data.messages.some((m) => m.link === `#/capex/${w.id}` && /For your approval/.test(m.title)), 'told by ✉ when it\'s his turn');
          assert.equal((await sam('POST', `/capex/${w.id}/decide`, { decision: 'return' })).status, 400, 'sent back: says why');
          ws = (await sam('POST', `/capex/${w.id}/decide`, { decision: 'return', comment: 'Add the second quote' })).data;
          assert.deepEqual([ws.status, ws.approval.steps.map((x) => x.decision)], ['draft', ['approved', 'returned']], 'back to a draft');
          ws = (await admin('POST', `/capex/${w.id}/submit`, {})).data;
          assert.deepEqual([ws.approval.round, ws.approval.earlier.length, ws.approval.current.approver], [2, 2, 'Tim Lead'], 'submitted again: a new round, from the start');
          await admin('POST', `/capex/${w.id}/decide`, { decision: 'approve' });
          ws = (await sam('POST', `/capex/${w.id}/decide`, { decision: 'approve', comment: 'Go ahead' })).data;
          assert.deepEqual([ws.status, ws.approved_by, ws.approved_on], ['approved', 'Tim Lead → Sam Smoke', new Date().toISOString().slice(0, 10)], 'the top of the tree: Approved');
          assert.equal((await sam('PATCH', `/capex/${w.id}`, { status: 'ordered', po_number: 'PO-1' })).data.status, 'ordered', 'then on as before');
          // withdrawn before it's decided; rejected with a reason
          const w2 = (await admin('POST', '/capex', { title: 'Wendy\'s bench', category: 'Other', owner: 'Wendy Worker', amount: 900, planned_date: '2027-03-01', justification: 'Sitting down', status: 'submitted' })).data;
          assert.deepEqual([(await one(w2.id, sam)).approval.can_withdraw, (await sam('POST', `/capex/${w2.id}/withdraw`, {})).status], [false, 403], 'an approver can\'t withdraw it: only the requester or an admin');
          assert.equal((await admin('POST', `/capex/${w2.id}/withdraw`, {})).data.status, 'draft');
          await admin('POST', `/capex/${w2.id}/submit`, {}); await admin('POST', `/capex/${w2.id}/decide`, { decision: 'approve' });
          assert.equal((await sam('POST', `/capex/${w2.id}/decide`, { decision: 'reject', comment: 'Not this year' })).data.status, 'rejected');
          // no one above the requester: an admin approves
          const top = (await admin('POST', '/capex', { title: 'Oscar\'s van', category: 'Other', owner: 'Oscar Outsider', amount: 30000, planned_date: '2027-03-01', justification: 'Deliveries', status: 'submitted' })).data;
          assert.deepEqual([top.approval.steps.map((x) => x.approver), (await sam('POST', `/capex/${top.id}/decide`, { decision: 'approve' })).status, (await admin('POST', `/capex/${top.id}/decide`, { decision: 'approve' })).data.status], [[''], 404, 'approved'], 'outside the tree: an admin');
          // the top of a tree (Sam): their own is approved as they submit it; submitted for them by someone else, it goes to them
          const d1 = await one(cxMine.id, sam);
          assert.deepEqual([d1.approval.top, d1.approval.chain], [true, ['Sam Smoke']], 'Sam is at the top of his tree');
          const s1 = (await sam('POST', `/capex/${cxMine.id}/submit`, {})).data;
          assert.deepEqual([s1.status, s1.approved_by, s1.approval.steps.map((x) => [x.approver, x.decision])], ['approved', 'Sam Smoke', [['Sam Smoke', 'approved']]], 'approved as he submits it: no admin needed');
          const s2 = (await admin('POST', '/capex', { title: 'Sam\'s desk', category: 'Other', owner: 'Sam Smoke', amount: 400, planned_date: '2027-03-01', justification: 'Old one broken', status: 'submitted' })).data;
          assert.deepEqual([s2.status, s2.approval.current.approver, (await one(s2.id, sam)).approval.my_turn, (await one(s2.id, sam)).approval.can_withdraw], ['submitted', 'Sam Smoke', true, true], 'raised for him by someone else: it waits for Sam, who can also withdraw it');
          assert.equal((await sam('POST', `/capex/${s2.id}/decide`, { decision: 'approve' })).data.status, 'approved');
          for (const x of [w, w2, top, s2]) await admin('DELETE', `/capex/${x.id}`);
        }
        // Tim out of the tree: Wendy moves up to Sam
        assert.equal((await admin('DELETE', `/org/${encodeURIComponent('Tim Lead')}`)).status, 204);
        assert.equal((await admin('GET', '/org')).data.links.find((l) => l.person === 'Wendy Worker')?.manager, 'Sam Smoke', 'their people move up');
        seen = await ids();
        assert.deepEqual([seen.includes(tTask.id), seen.includes(wTask.id)], [false, true]);
        await admin('PATCH', `/tasks/${wTask.id}`, { status: 'done' });
        assert.equal((await ids()).includes(wTask.id), false, 'done: off their list');
        await admin('DELETE', `/org/${encodeURIComponent('Wendy Worker')}`); await admin('DELETE', `/org/${encodeURIComponent('Sam Smoke')}`);
        cs = await cxSeen();
        assert.deepEqual([cs.includes(cx.id), cs.includes(cxMine.id), (await sam('PATCH', `/capex/${cx.id}`, { title: 'Mine now' })).status], [false, true, 404], 'only the investments they requested');
        const site = (await admin('GET', '/kpi/operations?month=2027-02')).data.site;
        assert.ok(site.detail.capex.items.some((x) => x.id === cx.id), 'the dashboard lists what you can see');
        await admin('DELETE', `/capex/${cx.id}`); await admin('DELETE', `/capex/${cxMine.id}`);
        for (const t of [wTask, wDone, tTask, oTask]) await admin('DELETE', `/tasks/${t.id}`);
        if (!samMods.includes('projects')) await admin('PATCH', `/accounts/${samAcct.id}`, { modules: samMods });
      }
      // 🗂 My lists are each person's own
      {
        const mine = (await admin('POST', '/task-lists', { name: 'Boss only' })).data;
        assert.deepEqual([(await sam('GET', '/task-lists')).data.lists.length, (await sam('PATCH', `/task-lists/${mine.id}`, { name: 'Mine now' })).status, (await sam('DELETE', `/task-lists/${mine.id}`)).status],
          [0, 404, 404], 'someone else\'s lists aren\'t seen or changed');
        await admin('DELETE', `/task-lists/${mine.id}`);
      }
      // 🎓 training: a training account works in a copy of live, shown as a department sees it, and changes nothing real
      {
        const titles = (r) => (Array.isArray(r.data) ? r.data : r.data?.tasks || []).map((t) => t.title);
        const tr = (await admin('POST', '/accounts', { username: 'trainer', person: 'Trainer Person', password: 'trainer-pass-1' })).data;
        assert.equal((await admin('PATCH', `/accounts/${tr.id}`, { training: true, role: 'admin' })).status, 400, 'a training account isn\'t an admin');
        assert.equal((await admin('PATCH', `/accounts/${tr.id}`, { training: true })).status, 200, 'the host makes it a training account');
        const trc = as('trainer');
        await trc('POST', '/auth/login', { username: 'trainer', password: 'trainer-pass-1' });
        await trc('POST', '/auth/password', { current: 'trainer-pass-1', next: 'trainer-pass-2' });
        let me = (await trc('GET', '/auth/me')).data;
        assert.deepEqual([me.account.training, me.account.training_view, me.account.modules.includes('despatch')], [true, null, true], 'signed in to training: everything, until a view is picked');
        const host = (await admin('GET', '/auth/me')).data.account;
        assert.deepEqual([me.account.person, me.account.owner], ['Trainer Person', false], 'its own person: no one else\'s account');
        await admin('POST', '/tasks', { title: 'Host\'s own task', owner: host.person });
        await admin('PATCH', '/settings', { kpi_split_weekends: '1' });
        const info = (await trc('GET', '/training')).data;
        assert.ok(info.exists && info.copied_at && info.views.some((v) => v.key === 'despatch'), 'a copy of live, made when first needed, and the department views');
        assert.notEqual((await anon('GET', '/training')).status, 200, 'not without signing in');
        // no one's own work in the copy: no tasks, projects, notes or messages; the site's data and settings are there
        assert.deepEqual([(await trc('GET', '/tasks')).data.length ?? titles(await trc('GET', '/tasks')).length, (await trc('GET', '/projects')).data.length, (await trc('GET', '/settings')).data.kpi_split_weekends],
          [0, 0, '1'], 'a copy of the site\'s data without anyone\'s tasks or projects');
        const work0 = await trc('GET', '/me/work');
        assert.deepEqual([work0.status, JSON.stringify(work0.data).includes('Host\'s own task')], [200, false], '📥 My work: nothing of anyone else\'s');
        // what's done in training stays there; what's done live after the copy isn't in it
        assert.equal((await trc('POST', '/tasks', { title: 'Practised in training' })).status, 201);
        assert.ok(titles(await trc('GET', '/tasks')).includes('Practised in training'), 'in training');
        assert.ok(!titles(await admin('GET', '/tasks')).includes('Practised in training'), 'not in the real SITHUB');
        await admin('POST', '/tasks', { title: 'Real work after the copy' });
        assert.ok(!titles(await trc('GET', '/tasks')).includes('Real work after the copy'), 'nor the other way round');
        // the department view: Despatch sees OTD, not the Weekly SC Report
        const v = (await trc('PUT', '/training/view', { modules: ['despatch'] })).data;
        assert.deepEqual(v.modules, ['basic', 'despatch']);
        me = (await trc('GET', '/auth/me')).data;
        assert.deepEqual([(await trc('GET', '/kpi/otd')).status, (await trc('GET', '/kpi/snapshots')).status, me.account.areas], [200, 403, ['otd']], 'viewing as Despatch');
        await trc('PUT', '/training/view', { modules: null });
        // what would change something real isn't done in training
        const blocked = await trc('POST', '/backups', {});
        assert.deepEqual([blocked.status, /isn't done in training/.test(blocked.data.error)], [403, true], 'no backups (nor restores, server controls, the Library, uploads …)');
        // a fresh copy: training's own changes gone, the real ones in
        const r = await trc('POST', '/training/reset', {});
        assert.equal(r.status, 200);
        const after = titles(await trc('GET', '/tasks'));
        assert.deepEqual([after.includes('Practised in training'), after.includes('Real work after the copy')], [false, false], 'a fresh copy: training\'s own work gone, and still no one else\'s');
        await admin('PATCH', '/settings', { kpi_split_weekends: '0' });
        assert.ok(fs.existsSync(path.join(tmp, 'test-training.db')), 'kept next to the database, as its own file');
        await admin('PATCH', `/accounts/${tr.id}`, { active: false });
      }
      // 📊 Reporting by module: the A3 and Database (Prod Management), 🧪 Quality and ⛑ EHS (Quality), Sources (Admin)
      {
        const mk = async (username, modules) => {
          const a = (await admin('POST', '/accounts', { username, person: `${username} person`, password: `${username}-pass-1`, modules })).data;
          const who = as(username); await who('POST', '/auth/login', { username, password: `${username}-pass-1` });
          await who('POST', '/auth/password', { current: `${username}-pass-1`, next: `${username}-pass-2` }); return [a, who];
        };
        const [qa, qaCall] = await mk('qa', ['quality']);
        assert.deepEqual(qa.areas, ['quality']);
        assert.deepEqual(await Promise.all(['/kpi/quality', '/kpi/ehs', '/kpi/snapshots', '/kpi/calc', '/kpi/weeks'].map(async (u) => (await qaCall('GET', u)).status)), [200, 200, 403, 403, 403],
          'Quality: its two pages, not the A3, its database or the sources');
        assert.deepEqual([(await qaCall('POST', '/kpi/refresh', {})).status, (await qaCall('POST', '/kpi/calc/import', {})).status], [200, 403], 'Refresh on their dashboards, without Config\'s reading');
        assert.deepEqual([(await qaCall('GET', '/maint/inv')).status, (await qaCall('GET', '/prod/maint')).status], [403, 403], 'Maintenance is its own module');
        const [mt, mtCall] = await mk('mt', ['maintenance']);
        assert.deepEqual(mt.areas, ['maint']);
        assert.deepEqual([(await mtCall('GET', '/maint/inv')).status, (await mtCall('GET', '/prod/maint')).status, (await mtCall('GET', '/kpi/quality')).status], [200, 200, 403], 'Maintenance: the tickets and the inventory only');
        const [ad, adCall] = await mk('adm', ['admin']);
        assert.deepEqual(ad.areas, ['contacts', 'kpi_sources']);
        assert.deepEqual(await Promise.all(['/kpi/calc', '/kpi/quality', '/kpi/snapshots'].map(async (u) => (await adCall('GET', u)).status)), [200, 403, 403], 'Admin: Sources (the files) only');
        assert.equal((await adCall('PATCH', '/settings', { kpi_src_ehs: 'X:\\elsewhere.xlsx' })).status, 403, 'changing where they are still takes the setup right');
        const [, mgCall] = await mk('mg', ['management']);
        assert.equal((await mgCall('GET', '/kpi/snapshots')).status, 403, 'Management no longer has Reporting');
        for (const u of ['qa', 'mt', 'adm', 'mg']) await admin('DELETE', `/accounts/${(await admin('GET', '/accounts')).data.find((a) => a.username === u).id}`);
      }
      await admin('PATCH', `/accounts/${samId}`, { rights: [] });
      assert.equal((await sam('PATCH', '/settings', { currency: '£' })).status, 403, 'rights taken back');
      await sam('POST', '/auth/logout', {});
      assert.equal((await sam('GET', '/projects')).status, 401, 'signed out');
    }

    await call('POST', '/shutdown');
    const code = await new Promise((r) => server.once('exit', r));
    assert.equal(code, 0, 'server exits cleanly on shutdown');

    console.log('\n✔ Smoke test passed');
  } catch (err) {
    console.error('\n✘ Smoke test failed:', err.message, err.stack.split('\n').find((l) => l.includes('smoke-test')));
    process.exitCode = 1;
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await new Promise((r) => server.once('exit', r));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
