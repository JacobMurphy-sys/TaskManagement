// SQLite schema. Applied on every start-up (idempotent).
//
// Timestamps are stored as UTC ISO-8601 text, e.g. 2026-09-29T07:34:01.123Z,
// so they sort and compare correctly as plain strings. Triggers keep
// updated_at / completed_at current and write every change to audit_log,
// including edits made directly in DBeaver or any other SQLite tool.

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
// Columns added after the first release must be single-line definitions without
// UNIQUE/PRIMARY KEY, so existing databases can gain them with ALTER TABLE ADD COLUMN.

// Accepts only canonical UTC timestamps, so hand edits can't break date comparisons.
// (`IS`, not `=`: an unparseable value makes strftime() NULL, which `=` would let through.)
const isoCheck = (c) => `CHECK (${c} IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', ${c}) IS ${c})`;
const dateCheck = (c) => `CHECK (${c} IS NULL OR date(${c}) IS ${c})`;
const moneyCheck = (c) => `CHECK (${c} IS NULL OR (typeof(${c}) IN ('integer', 'real') AND ${c} >= 0))`;
const RECURRENCES = ['daily', 'weekdays', 'weekly', 'fortnightly', 'monthly', 'quarterly', 'yearly'];

const TABLES = {
  // 👤 Accounts (off until the first is made): each linked to a person — the name used as task owner,
  // project leader, sponsor or team member. Not audited (the activity log would hold the password
  // hashes); changes are written to the app's log instead.
  accounts: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    person        TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user',
    password_hash TEXT    NOT NULL,
    must_change   INTEGER NOT NULL DEFAULT 1,
    active        INTEGER NOT NULL DEFAULT 1,
    inbox_seen_at TEXT,
    modules       TEXT,
    theme         TEXT,
    nav_order     TEXT,
    nav_hidden    TEXT,  -- pages taken off the top bar (JSON list; they're in the ⋯ menu)
    ui            TEXT,  -- the new layout trial: { trial: true|false, scope: 'mine'|'everyone' } (JSON)
    rights        TEXT,
    owner         INTEGER NOT NULL DEFAULT 0,
    training      INTEGER NOT NULL DEFAULT 0, -- 🎓 works in the training copy only (db.asTraining)
    training_view TEXT,                       -- the department view it's showing: modules (null: all)
    see_all       INTEGER NOT NULL DEFAULT 0, -- 🔒 an admin's "All work" switch: every task and project, not just their own and invited
    last_login    TEXT,
    created_at    TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at    TEXT    NOT NULL DEFAULT (${NOW})`,

  // Signed-in browsers: a random token in a cookie, kept here only as its SHA-256.
  sessions: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash  TEXT    NOT NULL UNIQUE,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    last_seen   TEXT    NOT NULL DEFAULT (${NOW}),
    expires_at  TEXT    NOT NULL`,

  // Access stopped: a person whose SITHUB is blocked by the manager at the top of their management tree (👥 People ›
  // Stop access), until that manager releases it. Their account can't do anything meanwhile; their SITHUB shows who
  // blocked it. by_account: the manager's account (only they release it); by_person: their name, as shown.
  acct_blocks: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    person      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    by_account  INTEGER NOT NULL,
    by_person   TEXT    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  projects: `
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT    NOT NULL,
    description       TEXT,
    status            TEXT    NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'on_hold', 'completed', 'archived')),
    priority          INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    start_date        TEXT    CHECK (start_date IS NULL OR date(start_date) IS start_date),
    due_at            TEXT    ${isoCheck('due_at')},
    baseline_set_at   TEXT,
    baseline_due_at   TEXT,
    baseline_snapshot TEXT,   -- JSON: the plan as it was when the baseline was set
    created_at        TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at        TEXT    NOT NULL DEFAULT (${NOW}),
    completed_at      TEXT,
    budget            REAL    ${moneyCheck('budget')},
    currency          TEXT,   -- its budget and costs' currency symbol; none: the app's
    next_action       TEXT,   -- one line: the talking point for its next review
    project_code      TEXT,
    sponsor           TEXT,
    leader            TEXT,
    policy_deployment TEXT,
    category          TEXT,
    gm_effect         TEXT,
    problem           TEXT,
    goals             TEXT,
    in_scope          TEXT,
    out_scope         TEXT,
    benefits_quantified TEXT,
    benefits_other    TEXT,
    created_by        INTEGER  -- 🔒 the account that made it`,

  // Project charter: team members (with capacity) and improvement KPIs.
  project_team: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    role        TEXT,
    capacity    TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    contact     TEXT`,

  project_kpis: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    unit        TEXT,
    baseline    TEXT,
    target      TEXT,
    current     TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // Pick-lists for charter fields (managed on the Settings page).
  lookups: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list        TEXT    NOT NULL CHECK (list IN ('category', 'policy_deployment')),
    name        TEXT    NOT NULL COLLATE NOCASE,
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (list, name)`,

  // project_id is empty for standalone tasks (the "Tasks" area).
  // A project's internal split into phases / milestones (e.g. "Phase 1: pilot line").
  // Top-level tasks belong to at most one phase; subtasks follow their parent.
  project_phases: `
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name            TEXT    NOT NULL,
    description     TEXT,
    status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    start_date      TEXT    ${dateCheck('start_date')},
    due_at          TEXT    ${isoCheck('due_at')},
    baseline_due_at TEXT    ${isoCheck('baseline_due_at')},
    sort_order      INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at      TEXT    NOT NULL DEFAULT (${NOW}),
    completed_at    TEXT`,

  tasks: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    parent_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title        TEXT    NOT NULL,
    description  TEXT,
    status       TEXT    NOT NULL DEFAULT 'todo'
                 CHECK (status IN ('todo', 'in_progress', 'blocked', 'on_hold', 'done')),
    priority     INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    due_at       TEXT    ${isoCheck('due_at')},
    is_baseline  INTEGER NOT NULL DEFAULT 0,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at   TEXT    NOT NULL DEFAULT (${NOW}),
    completed_at TEXT,
    start_date   TEXT    ${dateCheck('start_date')},
    waiting_on   TEXT,
    waiting_since TEXT,
    recurrence   TEXT    CHECK (recurrence IS NULL OR recurrence IN (${RECURRENCES.map((r) => `'${r}'`).join(', ')})),
    next_task_id INTEGER,
    owner        TEXT,
    phase_id     INTEGER REFERENCES project_phases(id) ON DELETE SET NULL,
    meeting_id   INTEGER REFERENCES meetings(id) ON DELETE SET NULL,
    created_by   INTEGER,  -- 🔒 the account that made it (who sees it: visibility.js); none: from before accounts
    notebook_id  INTEGER REFERENCES notebook(id) ON DELETE SET NULL,  -- 📓 made from this Notebook note
    progress     INTEGER CHECK (progress IS NULL OR progress BETWEEN 0 AND 100)  -- % done, set by hand; none: no bar`,

  // Gantt dependencies: task_id can't start until depends_on_id is finished.
  task_links: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    depends_on_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at    TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at    TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (task_id, depends_on_id),
    CHECK (task_id <> depends_on_id)`,

  // 🔒 Invitations: an account let into a task (it and its subtasks) or a project (all of it), beyond what it made
  // itself or is on (visibility.js)
  shares: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT    NOT NULL CHECK (kind IN ('task', 'project')),
    record_id   INTEGER NOT NULL,
    account_id  INTEGER NOT NULL,
    by_account  INTEGER,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (kind, record_id, account_id)`,

  // 🌳 The management tree (📇 Contacts › Management tree): who each person reports to. A manager sees the open tasks
  // of everyone below them, directly or through others (visibility.js). person: a contact's name; manager: null at the top.
  org_links: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    person      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    manager     TEXT    COLLATE NOCASE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🗂 Personal task lists (the Tasks page's "My lists"): each person's own kanban columns, e.g. "This week" or
  // "Waiting on suppliers", that any task can be filed in, apart from its status. owner: the account (or 'local'
  // with accounts off). A task is in at most one of a person's lists.
  task_lists: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       TEXT    NOT NULL,
    name        TEXT    NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  task_list_items: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id     INTEGER NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (list_id, task_id)`,

  // 📐 Capacity planning's views as last generated (as the weekly report keeps its snapshots): key = the view and what
  // it was asked for (year, period, flex, scenario…); kept until ⟳ Regenerate. stale: something it's worked out from
  // has changed since (a setting, a customer, a scenario, a forecast sent in…)
  cpm_cache: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    key          TEXT    NOT NULL UNIQUE,
    data         TEXT    NOT NULL,
    stale        INTEGER NOT NULL DEFAULT 0,
    generated_at TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🎯 Home's focus: what someone sets out to do today or this week, typed in (or a suggestion picked). person: whose
  // focus it is (their name; '' with accounts off); scope 'day' (period: the date) or 'week' (period: its Monday).
  // One not done carries on into the next day or week until it's ticked or removed.
  focus_items: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    person      TEXT    NOT NULL DEFAULT '',
    scope       TEXT    NOT NULL CHECK (scope IN ('day', 'week')),
    period      TEXT    NOT NULL CHECK (period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    text        TEXT    NOT NULL,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    project_id  INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    done_at     TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // Actual spend against a project's budget.
  project_costs: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    description TEXT    NOT NULL,
    amount      REAL    NOT NULL ${moneyCheck('amount')},
    currency    TEXT,   -- the cost's own currency; none: the project's
    amount_project REAL,  -- in another currency: what it is in the project's (counted against its budget); none: not converted
    spent_on    TEXT    ${dateCheck('spent_on')},
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🎫 Bug reports, feature requests and questions sent from the app (💬 in the top bar), with where
  // they were sent from; a screenshot is kept as a file in DATA_DIR/tickets.
  tickets: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT    NOT NULL DEFAULT 'bug' CHECK (kind IN ('bug', 'feature', 'question')),
    title       TEXT    NOT NULL,
    description TEXT,
    status      TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'triaged', 'in_progress', 'done', 'wont_do')),
    priority    INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    reporter    TEXT,
    page        TEXT,
    context     TEXT,
    screenshot  TEXT,
    reply       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // ✉ Messages to a person (by name, as on tasks), shown under ✉ in the top bar: 👉 a poke about a
  // task given to them, 🎫 news on a ticket they sent (its status, an answer), ✉ one from SITHUB itself
  // (topic: what it's about, e.g. 'server-password'; link: where clicking it leads, e.g. '#/settings').
  messages: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    to_person   TEXT    NOT NULL,
    kind        TEXT    NOT NULL DEFAULT 'message' CHECK (kind IN ('poke', 'ticket', 'message')),
    title       TEXT    NOT NULL,
    body        TEXT,
    from_person TEXT,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    ticket_id   INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
    topic       TEXT,
    link        TEXT,
    read_at     TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // The additive "log as I go" notes on a project (optionally tied to a task).
  // 📓 Notebook (the basic pack): a person's own notes — a template's form filled in (meeting notes, a day planner, a
  // to-do list… or Blank: one box) — with a priority, a category and a pin; only its writer sees it. Not audited: it's
  // saved as it's typed (updated_at is set by the API).
  notebook: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT    NOT NULL,
    body        TEXT    NOT NULL DEFAULT '',
    template    TEXT,
    fields      TEXT,  -- the template's answers (JSON: nbtemplates.js); body is their plain text
    category    TEXT,
    priority    INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    pinned      INTEGER NOT NULL DEFAULT 0,
    person      TEXT,     -- who it's about (a contact), to file it by person; optional
    project_ref INTEGER REFERENCES projects(id) ON DELETE SET NULL, -- the project it's about, optional (not project_id:
                          -- that would put the note in the project's history, which the project's team sees)
    section_id  INTEGER REFERENCES nb_sections(id) ON DELETE SET NULL, -- the section (of one of their books) it's a page of
    parent_id   INTEGER REFERENCES notebook(id) ON DELETE SET NULL,    -- a subpage: the page it's under (same section)
    sort        REAL,     -- its place in the section (pinned pages first)
    created_by  INTEGER,  -- 🔒 the account that wrote it: theirs, and its section's owner's and whoever that's shared with
    edited_by   INTEGER,  -- the account that last changed it (a shared page: who, and whether a save would overwrite them)
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 📓 a Notebook note's links: to another note, a task or a meeting (tasks made from it carry notebook_id instead)
  notebook_links: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id     INTEGER NOT NULL REFERENCES notebook(id) ON DELETE CASCADE,
    kind        TEXT    NOT NULL CHECK (kind IN ('note', 'task', 'meeting')),
    ref_id      INTEGER NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (note_id, kind, ref_id)`,

  notes: `
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    task_id    INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    title      TEXT,  -- quick notes: 'Quick Note dd/mm/yy hh:mm' (or their own); neither project nor task = still to sort, on Home
    body       TEXT    NOT NULL,
    created_by INTEGER,  -- 🔒 the account that wrote it: a quick note is only theirs
    created_at TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at TEXT    NOT NULL DEFAULT (${NOW})`,

  // Meetings on a project or on a task (task meetings also carry the task's project).
  // notes is a small, sanitised HTML subset (see richtext.js); agreed actions are
  // tasks with meeting_id set.
  meetings: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
    title       TEXT    NOT NULL,
    held_at     TEXT    NOT NULL ${isoCheck('held_at')},
    location    TEXT,
    attendees   TEXT,
    notes       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    duration_min INTEGER NOT NULL DEFAULT 60 CHECK (duration_min BETWEEN 5 AND 1440),
    created_by  INTEGER, -- 🔒 the account that made it: seen by it, its attendees and whoever sees its task or project
    calendar_id INTEGER REFERENCES calendars(id) ON DELETE SET NULL, -- on a calendar of someone's (an audit calendar…): seen by whoever it's shared with
    all_day     INTEGER NOT NULL DEFAULT 0, -- 1: a whole day or days (held_at: the first day's start, local), to end_day
    end_day     TEXT,    -- an all-day entry's last day (YYYY-MM-DD, local, included)
    outlook_uid   TEXT,  -- made from an Outlook event (Make it a SITHUB meeting): its UID and the start it had, so that
    outlook_start TEXT,  -- event isn't shown beside it any more, whatever the meeting's title or time becomes
    outlook_end   TEXT   -- (and its end: a busy-only calendar's events have no lasting UID, so its start and end name it)`,

  // a calendar of someone's own making (Audits, Training…): its entries are meetings with calendar_id. Its owner shares
  // it (cal_shares) with an account or a department (everyone in it, as it changes), to read or to add and change entries.
  // owner: the account (0 with accounts off).
  calendars: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0,
    name        TEXT    NOT NULL,
    color       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  cal_shares: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL,
    calendar_id INTEGER NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    account_id  INTEGER,
    department  TEXT    COLLATE NOCASE,
    role        TEXT    NOT NULL DEFAULT 'edit' CHECK (role IN ('read', 'edit')),
    created_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // Files attached to a task or a meeting. The file itself is DATA_DIR/attachments/<stored>
  // (mirrored into the backups folder); project_id follows the task or meeting.
  attachments: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id     INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    meeting_id  INTEGER REFERENCES meetings(id) ON DELETE CASCADE,
    project_id  INTEGER,
    name        TEXT    NOT NULL,
    stored      TEXT    NOT NULL,
    mime        TEXT,
    size        INTEGER,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  reminders: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id   INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    task_id      INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    remind_at    TEXT    NOT NULL ${isoCheck('remind_at')},
    message      TEXT,
    status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed')),
    snooze_count INTEGER NOT NULL DEFAULT 0,
    created_by   INTEGER,  -- 🔒 the account that set it: a reminder pops up for them only
    created_at   TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at   TEXT    NOT NULL DEFAULT (${NOW}),
    dismissed_at TEXT`,

  // Ideation: a lightweight ticket list. `ref` (IDEA-0001…) is assigned by trigger.
  areas: `
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    active     INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at TEXT    NOT NULL DEFAULT (${NOW})`,

  ideas: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ref          TEXT    UNIQUE,
    title        TEXT    NOT NULL,
    description  TEXT,
    submitted_by TEXT,
    area_id      INTEGER REFERENCES areas(id),
    priority     INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    due_at       TEXT    ${isoCheck('due_at')},
    cost         REAL    CHECK (cost IS NULL OR (typeof(cost) IN ('integer', 'real') AND cost >= 0)),
    status       TEXT    NOT NULL DEFAULT 'new'
                 CHECK (status IN ('new', 'reviewing', 'approved', 'rejected', 'implemented', 'escalated')),
    project_id   INTEGER REFERENCES projects(id) ON DELETE SET NULL,  -- set when escalated
    created_at   TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at   TEXT    NOT NULL DEFAULT (${NOW}),
    impact       INTEGER CHECK (impact IS NULL OR impact BETWEEN 1 AND 5),
    effort       INTEGER CHECK (effort IS NULL OR effort BETWEEN 1 AND 5),
    proposed_solution TEXT,
    resolution   TEXT,
    benefit      TEXT`,

  idea_notes: `
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    idea_id    INTEGER NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at TEXT    NOT NULL DEFAULT (${NOW})`,

  // Settings → People & departments: named lists (e.g. "People", "Departments",
  // "Maintenance crew") offered when picking task owners and meeting attendees.
  name_lists: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  name_list_items: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id     INTEGER NOT NULL REFERENCES name_lists(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL COLLATE NOCASE,
    detail      TEXT,
    department  TEXT    COLLATE NOCASE,
    manager     INTEGER NOT NULL DEFAULT 0,  -- 👔 a manager of their department: sees its people's open tasks (visibility.js)
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (list_id, name)`,

  // Library: notes imported from an Obsidian vault (read-only in the app). Their
  // attachments are files in DATA_DIR/library. Not audited: an import replaces many
  // notes at once, and the vault is the record of their history.
  // Weekly KPI snapshots from the CI workbook: what the A3 and Database sheets showed
  // (view model, gzipped JSON in base64) and the disconnected A3 (zip in base64).
  // Not audited: a load replaces a whole week.
  // Weekly figures typed in for the KPIs (HR from Protime, complaints until the
  // Salesforce export is ready). protime: the Sun–Fri "present" counts hours came from.
  // ✎ A figure of the KPIs' Database worked out from the sources, adjusted by hand for a week:
  // the value used instead, why, and who (the computed value is still worked out alongside).
  kpi_overrides: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    col         TEXT    NOT NULL,
    value       REAL    NOT NULL,
    reason      TEXT    NOT NULL,
    by_name     TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week, col)`,

  kpi_manual: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    hours       REAL,
    protime     TEXT,
    contract    REAL,
    temps       REAL,
    cc_critical INTEGER,
    cc_major    INTEGER,
    cc_minor    INTEGER,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week)`,

  // Changes made by hand on a week's A3: a typed text box (text) or a KPI's colour (color,
  // a hex RGB) in place of what its conditional format gives.
  // ➕ Rows added to a list on a week's A3 (e.g. a 4th visitor): the free row under the list
  // gets the layout of the list's last row (src_row), in its columns (col_left–col_right).
  kpi_rows_added: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    src_row     INTEGER NOT NULL,
    row         INTEGER NOT NULL,
    col_left    INTEGER NOT NULL,
    col_right   INTEGER NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week, row, col_left)`,

  // 📅 Every move of a due date (or a meeting's time): from, to, why, who. Written whenever one
  // changes, from any screen; kept with the task, project, phase, idea or meeting.
  reschedules: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT    NOT NULL,
    record_id   INTEGER NOT NULL,
    from_value  TEXT,
    to_value    TEXT,
    reason      TEXT,
    by_name     TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  kpi_edits: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    ref         TEXT    NOT NULL COLLATE NOCASE,
    text        TEXT,
    color       TEXT,
    size        REAL,                  -- font size (pt) the typed text is shrunk to, to fit its box
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week, ref)`,

  // Notes kept with a reporting week (shown under its A3; not in the saved file).
  // 📰 A week's A3 commentary as sections and topics (src/a3layout.js's doc, JSON), once written in the commentary
  // editor: the A3's Compliance and Executive Summary columns are laid out from it. version counts the saves (two
  // editors don't overwrite each other unseen). Not in the audit log: it's saved as it's typed.
  kpi_commentary: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    doc         TEXT    NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    updated_by  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week)`,

  // 📓 A person's overview in someone's Notebook (Team): what a manager keeps about one of their people — the department
  // and role when SITHUB's don't fit, and fields (JSON: objectives, to-dos with them, start date, next review, notes).
  // owner: the account that keeps it (0 with accounts off); only theirs, like their notes. Not in the audit log.
// 📓 Notebook books and their sections (OneNote-style: books › sections › pages), each person's own (owner = the
  // account, 0 with accounts off, as nb_people). A note's section_id puts it in one; a note with none, or one not theirs,
  // is filed in their first section when they open the Notebook.
  nb_books: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0,
    name        TEXT    NOT NULL,
    color       TEXT,
    sort        REAL    NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  // 📓 a notebook or a section shared by its owner: with an account, or a department (everyone in it, as it changes);
  // to read, or to edit its pages too. Only the owner changes the notebook or section itself, and who it's shared with
  nb_shares: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL,
    kind        TEXT    NOT NULL CHECK (kind IN ('book', 'section')),
    ref_id      INTEGER NOT NULL,
    account_id  INTEGER,
    department  TEXT    COLLATE NOCASE,
    role        TEXT    NOT NULL DEFAULT 'edit' CHECK (role IN ('read', 'edit')),
    created_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  nb_sections: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0,
    book_id     INTEGER NOT NULL REFERENCES nb_books(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    color       TEXT,
    sort        REAL    NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

// 🏠 A person's panel home (being tried out): which panels sit in which boxes, kept per number of columns (a wide
  // screen has more), and whether it's their Home. Each account's own (owner = the account, 0 with accounts off).
  home_panels: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0 UNIQUE,
    layout      TEXT    NOT NULL DEFAULT '{}',
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

// 📅 Outlook, one way: each account's published calendar link (an ICS address; private, like a password: never sent back
  // whole), when it was last read and how that went
  outlook_links: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0 UNIQUE,
    url         TEXT    NOT NULL,
    last_sync   TEXT,
    last_ok     TEXT,
    last_error  TEXT,
    events      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // its events as last read (each repeat worked out), from a month back to six months ahead; replaced at each read.
  // Timed: starts_at / ends_at are UTC times; all day: dates (YYYY-MM-DD, the end not included)
  outlook_events: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0,
    uid         TEXT,
    starts_at   TEXT    NOT NULL,
    ends_at     TEXT    NOT NULL,
    all_day     INTEGER NOT NULL DEFAULT 0,
    title       TEXT    NOT NULL DEFAULT '',
    location    TEXT,
    private     INTEGER NOT NULL DEFAULT 0`,

  nb_people: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       INTEGER NOT NULL DEFAULT 0,
    person      TEXT    NOT NULL COLLATE NOCASE,
    department  TEXT,
    role        TEXT,
    fields      TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (owner, person)`,

  // 🧪 A complaint's 8D summary (Quality › a case › 8D), for the monthly report: what the Salesforce export doesn't hold
  // (D3 containment actions, D5&6 permanent corrective actions, more on the problem) and any wording changed from it.
  // fields (JSON): { d1, d1_more, d3, occurrence, non_detection, d56 }; a field left out: the export's. By complaint ref.
  q_8d: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ref         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    fields      TEXT    NOT NULL DEFAULT '{}',
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_by  TEXT`,

  kpi_notes: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    week        TEXT    NOT NULL COLLATE NOCASE,
    text        TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week)`,

  // 🏭 Planning: production speed (cards per hour) for a kind of card — its type, material and
  // print sides from the card database; a blank field matches any.
  // 🏭 Planning history: each version of the open work orders export read, and each job seen in
  // them — done when it's gone from the next export (not audited: written by the reader itself).
  plan_history_reads: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    file_modified TEXT    NOT NULL UNIQUE,
    file          TEXT,
    read_at       TEXT    NOT NULL,
    jobs          INTEGER NOT NULL DEFAULT 0,
    cards         INTEGER NOT NULL DEFAULT 0,
    running       INTEGER NOT NULL DEFAULT 0,
    done          INTEGER NOT NULL DEFAULT 0`,

  plan_history_jobs: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    key          TEXT    NOT NULL UNIQUE,
    wo           TEXT    NOT NULL,
    per          TEXT,
    customer     TEXT,
    qty          INTEGER NOT NULL DEFAULT 0,
    due          TEXT,
    deadline     TEXT,
    prio         TEXT,
    shipper      TEXT,
    first_seen   TEXT    NOT NULL,
    last_seen    TEXT    NOT NULL,
    started_at   TEXT,
    done_at      TEXT,
    late_minutes INTEGER`,

  // 🏭 Planning history: the cards (Card AX) in each job and how many, as last seen in the export — so a
  // work order's make-up is known after it has left the export (🔍 search).
  plan_history_lines: `
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    key      TEXT    NOT NULL,
    wo       TEXT    NOT NULL,
    article  TEXT    NOT NULL,
    qty      INTEGER NOT NULL DEFAULT 0,
    UNIQUE (key, article)`,

  // 🏭 Matching's history, as the perso one: each new version of the Matching export read once, and each
  // job's first and last time in it — when it came in (📆 D+ due out) and when it was done.
  plan_otto_reads: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    file_modified TEXT    NOT NULL UNIQUE,
    file          TEXT,
    read_at       TEXT    NOT NULL,
    jobs          INTEGER NOT NULL DEFAULT 0`,

  plan_otto_jobs: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    key          TEXT    NOT NULL UNIQUE,
    wo           TEXT,
    customer     TEXT,
    qty          INTEGER NOT NULL DEFAULT 0,
    due          TEXT,
    deadline     TEXT,
    prio         TEXT,
    machine      TEXT,
    first_seen   TEXT    NOT NULL,
    last_seen    TEXT    NOT NULL,
    done_at      TEXT,
    late_minutes INTEGER`,

  // 🚚 Dispatch's history, as Matching's: each new version of the Dispatch export read once, and each
  // job's first and last time in it (📆 D+ due out; when it was dispatched). via = its GROUP.
  plan_disp_reads: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    file_modified TEXT    NOT NULL UNIQUE,
    file          TEXT,
    read_at       TEXT    NOT NULL,
    jobs          INTEGER NOT NULL DEFAULT 0`,

  plan_disp_jobs: `
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    key          TEXT    NOT NULL UNIQUE,
    wo           TEXT,
    customer     TEXT,
    qty          INTEGER NOT NULL DEFAULT 0,
    due          TEXT,
    deadline     TEXT,
    prio         TEXT,
    machine      TEXT,
    first_seen   TEXT    NOT NULL,
    last_seen    TEXT    NOT NULL,
    done_at      TEXT,
    late_minutes INTEGER`,

  // ⏱ Production actuals: each run in the daily timing reports (perso, Matching) — a job on a
  // machine from start to end — kept as the reports roll over (not audited: written by the reader).
  prod_runs: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT    NOT NULL,
    job         TEXT    NOT NULL,
    machine     TEXT    NOT NULL DEFAULT '',
    station     TEXT,
    start_at    TEXT    NOT NULL,
    end_at      TEXT,
    qty         INTEGER,
    job_qty     INTEGER,
    remake      INTEGER NOT NULL DEFAULT 0,
    mode        TEXT,
    product     TEXT,
    item        TEXT,
    item_name   TEXT,
    customer    TEXT,
    trigram     TEXT,
    due         TEXT,
    imported    TEXT,
    file        TEXT,
    read_at     TEXT    NOT NULL`, // every row of the report, as it is (a report replaces the days it covers)

  // 📐 CPM (capacity planning, Prod Management): a customer's technology split and OEE, and the names its
  // lines carry in the forecast exports (Cust_Nm, | between several). Blank split / OEE: worked out.
  cpm_customers: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    trigram     TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    name        TEXT,
    fc_names    TEXT,
    split       TEXT,
    oee         TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  // The forecast as it stood each month (as_of YYYY-MM), from the linked forecast files: what flex is
  // measured against later. tech: only when the forecast gives it (Amex).
  cpm_forecast: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    as_of       TEXT    NOT NULL,
    source      TEXT    NOT NULL,
    year        INTEGER NOT NULL,
    month       INTEGER NOT NULL,
    trigram     TEXT,
    name        TEXT,
    tech        TEXT,
    qty         REAL    NOT NULL DEFAULT 0,
    read_at     TEXT    NOT NULL`,
  // 🗂 Cards added to the card database (Access) from SITHUB: what was written, by whom (cardwrite.js); live at once,
  // then checked or undone (taken out of the file again) by someone with the "Review new cards" right
  card_additions: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ax_ref      TEXT    NOT NULL,
    item_name   TEXT,
    fields      TEXT    NOT NULL,
    by_name     TEXT,
    account_id  INTEGER,
    provider    TEXT,
    created_at  TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'new',  -- new (live, not checked yet) · checked · undone (taken out again)
    checked_by  TEXT,
    checked_at  TEXT,
    undone_by   TEXT,
    undone_at   TEXT,
    reason      TEXT`,
  // 📈 Forecasts sent in (the Forecast tab, or its upload link with no sign-in): the workbook itself, who sent it and
  // what it held. The newest of a kind (benelux / amex) newer than the linked file is what 📐 Capacity reads.
  // 📣 SIM: the internal (quality) reports typed in at the daily briefing, by the day they're about
  sim_reports: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    day         TEXT    NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    text        TEXT    NOT NULL,
    area        TEXT,
    created_by  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 📑 a file kept with an investment for its IR pack (the chosen supplier's quote, as a picture). Not audited: a picture.
  // 💶 CAPEX approval: the requester's manager first, then theirs, up to the top of the 🌳 management tree — one row a
  // step, per round (sent back and submitted again: a new round). approver '' = an admin (no one above the requester)
  capex_steps: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    capex_id    INTEGER NOT NULL REFERENCES capex(id) ON DELETE CASCADE,
    round       INTEGER NOT NULL DEFAULT 1,
    step        INTEGER NOT NULL,
    approver    TEXT    NOT NULL,
    decision    TEXT    NOT NULL DEFAULT 'waiting' CHECK (decision IN ('waiting', 'pending', 'approved', 'rejected', 'returned', 'withdrawn')),
    decided_by  TEXT,
    decided_at  TEXT,
    comment     TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (capex_id, round, step)`,

  // 📦 work brought across from someone's own copy (transfer.js): each record by the copy it came from and its number
  // there, so importing that copy's export again adds only what's new
  transfer_map: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT    NOT NULL,
    tbl         TEXT    NOT NULL,
    orig_id     INTEGER NOT NULL,
    new_id      INTEGER NOT NULL,
    created_at  TEXT    NOT NULL,
    UNIQUE (source, tbl, orig_id)`,

  capex_files: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    capex_id    INTEGER NOT NULL REFERENCES capex(id) ON DELETE CASCADE,
    kind        TEXT    NOT NULL DEFAULT 'quote',
    file_name   TEXT    NOT NULL,
    mime        TEXT    NOT NULL,
    size        INTEGER NOT NULL,
    data        BLOB    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (capex_id, kind)`,

  forecast_uploads: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT    NOT NULL,
    file_name   TEXT    NOT NULL,
    size        INTEGER NOT NULL,
    data        BLOB    NOT NULL,
    submitter   TEXT    NOT NULL,
    note        TEXT,
    via         TEXT    NOT NULL DEFAULT 'link',
    sender      TEXT,
    account_id  INTEGER,
    rows        INTEGER,
    summary     TEXT,
    created_at  TEXT    NOT NULL`,
  // Previous years, uploaded: forecast and actual per customer and month (tech when the file has it).
  cpm_history: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    year        INTEGER NOT NULL,
    month       INTEGER NOT NULL,
    trigram     TEXT,
    name        TEXT,
    tech        TEXT,
    kind        TEXT    NOT NULL,
    qty         REAL    NOT NULL DEFAULT 0,
    file        TEXT,
    uploaded_at TEXT    NOT NULL`,
  // Scenarios: changes laid over the base (machines, speeds, shifts, OEE, volumes), each person's own
  // (owner = account id), optionally shown to the rest of Prod Management.
  cpm_scenarios: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner       TEXT    NOT NULL,
    owner_name  TEXT,
    name        TEXT    NOT NULL,
    notes       TEXT,
    changes     TEXT    NOT NULL DEFAULT '[]',
    shared      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 📊 DailyPersoData (the Power BI source): one row per job, machine and shift, by Production Date.
  // A read replaces the rows for the days the report covers.
  perso_output: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    day         TEXT    NOT NULL,
    shift       TEXT,
    job         TEXT    NOT NULL,
    product     TEXT,
    job_qty     INTEGER,
    waste       INTEGER,
    qty         INTEGER NOT NULL DEFAULT 0,
    remake      INTEGER NOT NULL DEFAULT 0,
    station     TEXT,
    machine     TEXT,
    mode        TEXT,
    item        TEXT,
    item_name   TEXT,
    customer    TEXT,
    trigram     TEXT,
    due         TEXT,
    imported    TEXT,
    operator    TEXT,
    file        TEXT,
    read_at     TEXT    NOT NULL`,

  // 🏭 Planning: jobs pinned to the front of the queue (work order / job key), in pin order.
  plan_pins: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key         TEXT    NOT NULL UNIQUE,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🏭 Planning, Matching: its machines (items per hour; match = how the export's Machine column names it)
  plan_otto_machines: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    match       TEXT,
    speed       REAL,
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    metal       INTEGER NOT NULL DEFAULT 0,
    metal_speed REAL,
    hand        INTEGER NOT NULL DEFAULT 0`,

  // 🏭 Planning, Matching: items per hour for a customer (trigram) — wins over the machine's speed.
  plan_otto_speeds: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    speed       REAL    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🏭 Planning ⚖ modifiers: rows of named lists (Matching, Dispatch, Manual, …). A row matches a
  // job on customer (trigram), card tag and card type — blank = any — and adds its value to the score.
  plan_modifiers: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list        TEXT    NOT NULL,
    customer    TEXT,
    tag         TEXT,
    type        TEXT,
    value       REAL    NOT NULL DEFAULT 0,
    note        TEXT,
    authoriser  TEXT,
    until       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🏭 Planning ⚖ shift modifier: per customer, a value for each shift.
  plan_mod_shifts: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    night       REAL,
    morning     REAL,
    afternoon   REAL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 📦 Planning: volume extensions. A rule: when a customer submits more than min_cards in one day for
  // a due date that day's notice is D+0 / D+1 (notice: '0', '1' or 'both'), the due date may move on by
  // extra_days working days. Several rules for a customer are tiers: the highest one met counts.
  plan_volume_rules: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL COLLATE NOCASE,
    notice      TEXT    NOT NULL DEFAULT 'both' CHECK (notice IN ('0', '1', 'both')),
    min_cards   INTEGER NOT NULL CHECK (min_cards > 0),
    extra_days  INTEGER NOT NULL DEFAULT 1 CHECK (extra_days BETWEEN 1 AND 5),
    note        TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  // …and what was decided for one customer's submissions on one day for one due date: applied (the
  // work orders' due date is new_due) or dismissed, with who and when.
  plan_volume_ext: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL COLLATE NOCASE,
    arrived     TEXT    NOT NULL,
    due         TEXT    NOT NULL,
    cards       INTEGER NOT NULL DEFAULT 0,
    extra_days  INTEGER NOT NULL DEFAULT 0,
    new_due     TEXT,
    status      TEXT    NOT NULL CHECK (status IN ('applied', 'dismissed')),
    rule_id     INTEGER,
    decided_by  TEXT,
    note        TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (customer, arrived, due)`,

  // 🏭 Planning: tags for card articles (e.g. PRIO, METAL) when the card database has none.
  plan_card_tags: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ax          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    tag         TEXT    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🚚 Dispatch delays: the new expected dispatch date for late work orders, set for a customer and
  // original due date together (plan_disp_delays) or for one dispatch job (plan_disp_delay_jobs, wins).
  plan_disp_delays: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL COLLATE NOCASE,
    due         TEXT    NOT NULL,
    new_date    TEXT,
    reason      TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (customer, due)`,
  plan_disp_delay_jobs: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    key         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    customer    TEXT,
    due         TEXT,
    new_date    TEXT,
    reason      TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🏭 Planning: estimated OEE per customer (the work order's trigram), as a fraction (0.85).
  plan_oee: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    customer    TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    oee         REAL    NOT NULL,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  plan_speeds: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    type        TEXT    COLLATE NOCASE,
    material    TEXT    COLLATE NOCASE,
    sides       TEXT    COLLATE NOCASE,
    speed       REAL    NOT NULL,
    machine     TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🏭 Planning: the machines and the product types (card Type) each can run (none = any).
  plan_machines: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    types       TEXT,
    active      INTEGER NOT NULL DEFAULT 1,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  kpi_snapshots: `
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    week            TEXT    NOT NULL COLLATE NOCASE,
    year            INTEGER,
    month           TEXT,
    source_name     TEXT,
    source_modified TEXT,
    model           TEXT    NOT NULL,
    pkg             TEXT    NOT NULL,
    exported_at     TEXT,
    exported_to     TEXT,
    origin          TEXT,
    created_at      TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at      TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (week)`,

  // 👥 per person (by name, as used for owners): the talking point for their next review, and a colour
  // of their own (none: one picked from the name)
  people_focus: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL COLLATE NOCASE,
    next_action TEXT,
    colour      TEXT    CHECK (colour IS NULL OR colour GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (name)`,

  // 🚚 OTD (Despatch): late deliveries logged against the planner's work orders (src/otdentry.js)
  otd_entries: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    wo          TEXT,     -- the planner's work order (a row from the OTD report has none)
    customer    TEXT,
    qty         INTEGER NOT NULL,
    wo_qty      INTEGER,
    due         TEXT,
    week        TEXT    NOT NULL,
    type        TEXT,
    reason      TEXT,
    note        TEXT,
    origin      TEXT    NOT NULL DEFAULT 'entered', -- 'entered' on the OTD tab, or 'report': read from the OTD report
    report_key  TEXT,     -- a 'report' row: what it says (to see what changed when the report is read again)
    extra       TEXT,     -- a 'report' row: the report's own week and month as typed (JSON)
    created_by  TEXT,
    created_at  TEXT    NOT NULL,
    updated_by  TEXT,
    updated_at  TEXT`,

  // 👷 Production › Personnel: the shifts' teams (a name, e.g. "A team", its shift, e.g. "Early 06:00–14:00", and
  // counted: its people in the headcount and the figures fed from it, or not),
  // and what the production manager keeps about each person: their team, speciality, permanent or agency, when they
  // joined and left, long-term sick (from when) and notes; role: the team's shift leader (otl: the OTL, aop: the
  // A-Operator, one of each a team). person: the name as in the contacts (Production and
  // Maintenance departments), or someone added here only (an agency temp not in the contacts).
  personnel_teams: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    shift       TEXT,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    counted     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  personnel: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    person      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    team_id     INTEGER REFERENCES personnel_teams(id) ON DELETE SET NULL,
    speciality  TEXT,
    employment  TEXT    CHECK (employment IS NULL OR employment IN ('perm', 'agency')),
    joined_on   TEXT    ${dateCheck('joined_on')},
    left_on     TEXT    ${dateCheck('left_on')},
    sick        INTEGER NOT NULL DEFAULT 0,
    sick_from   TEXT    ${dateCheck('sick_from')},
    notes       TEXT,
    added_here  INTEGER NOT NULL DEFAULT 0,
    role        TEXT    CHECK (role IS NULL OR role IN ('otl', 'aop')),
    sort_order  INTEGER NOT NULL DEFAULT 0,
    dept_code   TEXT,     -- their department's code, for reporting outside SITHUB (payroll, HR)
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 👷 Personnel › Recruitment: the positions open (a role, its team, how many, why), the candidates for them, each moved
  // through the stages (applied, screening, interview, offer, hired; or rejected, withdrawn), and their interviews.
  // Hired: they're added to the team as a person (personnel_candidates.person). Only for Personnel's accounts.
  personnel_vacancies: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT    NOT NULL,        -- the role: Operator, OTL, Technician…
    team_id     INTEGER REFERENCES personnel_teams(id) ON DELETE SET NULL,
    openings    INTEGER NOT NULL DEFAULT 1 CHECK (openings BETWEEN 1 AND 99),
    employment  TEXT    CHECK (employment IS NULL OR employment IN ('perm', 'agency')),
    reason      TEXT    CHECK (reason IS NULL OR reason IN ('replace', 'new', 'cover')),
    replacing   TEXT,                    -- who they replace (a name), for a replacement
    dept_code   TEXT,
    speciality  TEXT,
    wanted_by   TEXT    ${dateCheck('wanted_by')},
    status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'on_hold', 'filled', 'cancelled')),
    closed_on   TEXT    ${dateCheck('closed_on')},
    notes       TEXT,
    created_by  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  personnel_candidates: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    vacancy_id  INTEGER REFERENCES personnel_vacancies(id) ON DELETE SET NULL,
    name        TEXT    NOT NULL,
    contact     TEXT,                    -- phone or e-mail, as given
    source      TEXT,                    -- agency, referral, advert, internal, walk-in…
    stage       TEXT    NOT NULL DEFAULT 'applied' CHECK (stage IN ('applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn')),
    available_from TEXT ${dateCheck('available_from')},
    rating      INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
    notes       TEXT,
    closed_reason TEXT,                  -- why rejected or withdrawn
    person      TEXT,                    -- hired: their name on the board
    stage_at    TEXT    NOT NULL DEFAULT (${NOW}), -- when it reached its stage
    created_by  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  personnel_interviews: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL REFERENCES personnel_candidates(id) ON DELETE CASCADE,
    held_at     TEXT,                    -- YYYY-MM-DDTHH:MM, as typed (local time)
    kind        TEXT,                    -- phone, first, second, trial shift…
    interviewers TEXT,
    outcome     TEXT    CHECK (outcome IS NULL OR outcome IN ('pass', 'maybe', 'fail')),
    notes       TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🔧 Maintenance › Machine tickets: each printed sheet of the paper ticket form has its own number and QR code
  // (PT-00001…, given in turn as it's printed, never twice), so a sheet is brought in once and found again; and the
  // photos of a sheet kept with its ticket (the file: DATA_DIR/maintenance/photos/<stored>). (src/maintpaper.js)
  maint_sheets: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    printed_at  TEXT    NOT NULL,
    printed_by  TEXT,
    entered_at  TEXT,
    entered_by  TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,
  maint_photos: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    issue_id    INTEGER NOT NULL REFERENCES maint_issues(id) ON DELETE CASCADE,
    stored      TEXT    NOT NULL,
    name        TEXT,
    mime        TEXT,
    size        INTEGER,
    added_by    TEXT,
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW})`,

  // 🔧 Maintenance › Inventory: the spare parts kept for the machines. urn: its permanent number (INV-0001, from its id,
  // never typed or reused), printed on its label as a barcode; quantity: how many are on the shelf now (changed only
  // through maint_stock, so every change is kept); min_qty: reorder when it gets this low (optional).
  maint_parts: `
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    urn           TEXT UNIQUE,
    name          TEXT    NOT NULL,
    category      TEXT,
    machine_group TEXT,     -- MX, Otto…
    source        TEXT,     -- the company it comes from: Entrust, Otto Künnecke…
    supplier_ref  TEXT,     -- their part number, optional
    quantity      INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    min_qty       INTEGER CHECK (min_qty IS NULL OR min_qty >= 0),
    location      TEXT,     -- where it's kept: shelf, bin…
    notes         TEXT,
    label_printed_at TEXT,  -- when its label was last printed: changed after (updated_at), it wants a new one
    unit_cost     REAL CHECK (unit_cost IS NULL OR unit_cost >= 0), -- one unit's price (ABC analysis: src/invabc.js); not on the label
    criticality   TEXT CHECK (criticality IS NULL OR criticality IN ('V', 'E', 'D')), -- V vital (a machine stops without it), E essential, D desirable
    price_at      TEXT,     -- when its price was last set (by hand or from the price sheet)
    part_code     TEXT,     -- the stores system's own number for it (the stock list's Part code): how an import finds it again
    condition     TEXT,     -- as the stock list has it (new, repaired…)
    currency      TEXT,     -- unit_cost's currency (€, $, £…) as it was given; empty: SITHUB's. The ABC and reports convert it (Settings › exchange rates)
    print_verified INTEGER NOT NULL DEFAULT 0, -- 1: it can be 3D printed, a print checked and found good
    print_material TEXT,    -- what it's printed in (PETG, ABS, nylon…)
    print_file     TEXT,    -- its print code (3DP-MXG001: group MX, category G, number), given by SITHUB when first ticked; kept (never reused) if unticked
    print_verified_at TEXT, -- when it was marked verified, and by whom
    print_verified_by TEXT,
    created_by    INTEGER,
    created_at    TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at    TEXT    NOT NULL DEFAULT (${NOW}),
    uid           TEXT    -- the same in every copy (given when it's made): how a breakaway copy's changes find it again`,

  // 🔧 Inventory: every stock change of a part — how many in (+) or out (−), how many after, why (added, used, received,
  // count), on which machine it went, and who.
  maint_stock: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    part_id     INTEGER NOT NULL REFERENCES maint_parts(id) ON DELETE CASCADE,
    change      INTEGER NOT NULL,
    qty_after   INTEGER NOT NULL,
    reason      TEXT    NOT NULL DEFAULT 'used' CHECK (reason IN ('added', 'used', 'received', 'count', 'other')),
    machine     TEXT,
    note        TEXT,
    by_person   TEXT,
    used_on     TEXT,     -- the day it was used, from a shelf card's week (YYYY-MM-DD); entered later, in the office
    week_of     TEXT,     -- that card's week (its Monday), so the same card isn't entered twice
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    uid         TEXT      -- the same in every copy: a breakaway copy's stock change is added once`,

  // 🔧 Production › Maintenance: machine issues — restore production, find the root cause, correct and prevent, verify
  maint_issues: `
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    ref              TEXT,     -- MNT-0001: permanent, written on the paper form
    description      TEXT    NOT NULL,
    machine          TEXT,
    area             TEXT,     -- the area or module of the machine
    fault_type       TEXT,     -- what kind of fault: Mechanical, Electrical… (Ticket reports' Pareto; picked from a list or typed)
    reported_date    TEXT    NOT NULL ${dateCheck('reported_date')},
    reported_by      TEXT,
    priority         INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    owner            TEXT,
    target_date      TEXT    ${dateCheck('target_date')},
    status           TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'on_hold', 'closed')),
    stage_override   TEXT    CHECK (stage_override IS NULL OR stage_override IN ('restore', 'root_cause', 'correct', 'verify', 'done')),
    progress         INTEGER CHECK (progress IS NULL OR progress BETWEEN 0 AND 100),
    downtime         TEXT,
    impact           TEXT,     -- production / quality / customer impact
    immediate_action TEXT,
    restored_date    TEXT    ${dateCheck('restored_date')},
    root_cause       TEXT,
    corrective       TEXT,     -- corrective measures / permanent solution
    prevention       TEXT,     -- prevention of recurrence
    verification     TEXT,     -- effectiveness verification / evidence
    next_action      TEXT,
    next_action_date TEXT    ${dateCheck('next_action_date')},
    completion_date  TEXT    ${dateCheck('completion_date')},
    project_id       INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    progress_notes   TEXT,
    paper_no         TEXT,     -- the paper sheet it was written on (PT-00042: maint_sheets), when it came in from paper
    created_by       INTEGER,
    created_at       TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at       TEXT    NOT NULL DEFAULT (${NOW}),
    uid              TEXT      -- the same in every copy (given when it's made): how a breakaway copy's changes find it again`,

  // 🧳 Breakaway (src/breakaway.js, src/wayback.js). On a copy: what was deleted there (so the server deletes it too), and
  // each ticket and part as it was when the copy was made (what the copy changed is told from it).
  breakaway_gone: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tbl         TEXT    NOT NULL,
    uid         TEXT    NOT NULL,
    gone_at     TEXT    NOT NULL DEFAULT (${NOW})`,
  breakaway_base: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tbl         TEXT    NOT NULL,
    uid         TEXT    NOT NULL,
    data        TEXT    NOT NULL,
    UNIQUE (tbl, uid)`,
  // On the server: the copies made (a Maintenance copy's block of numbers, its imports), and each record as a copy's
  // last import brought it (what the copy changed since is told from it).
  breakaway_copies: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id     TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    modules     TEXT    NOT NULL,
    folder      TEXT,
    made_by     TEXT,
    made_at     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'making',
    mnt_from    INTEGER,
    mnt_to      INTEGER,
    inv_from    INTEGER,
    inv_to      INTEGER,
    imports     INTEGER NOT NULL DEFAULT 0,
    last_import_at TEXT,
    last_import_by TEXT,
    last_file_at   TEXT`,
  breakaway_seen: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    copy_id     TEXT    NOT NULL,
    tbl         TEXT    NOT NULL,
    uid         TEXT    NOT NULL,
    data        TEXT    NOT NULL,
    UNIQUE (copy_id, tbl, uid)`,

  // 💶 CAPEX planner: pending investments and larger projects
  capex: `
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    ref            TEXT,
    title          TEXT    NOT NULL,
    category       TEXT,
    owner          TEXT,
    amount         REAL    ${moneyCheck('amount')},
    currency       TEXT,
    planned_date   TEXT    ${dateCheck('planned_date')},
    justification  TEXT,
    status         TEXT    NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'submitted', 'approved', 'ordered', 'installed', 'closed', 'rejected', 'on_hold')),
    priority       INTEGER NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 4),
    description    TEXT,
    sponsor        TEXT,
    department     TEXT,
    supplier       TEXT,
    quote_ref      TEXT,
    annual_saving  REAL,
    payback_months REAL,
    risk_if_not    TEXT,
    approved_on    TEXT    ${dateCheck('approved_on')},
    approved_by    TEXT,
    po_number      TEXT,
    actual_cost    REAL,
    project_id     INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    next_action    TEXT,
    notes          TEXT,
    ir             TEXT,     -- 📑 its IR pack: items, quotes, cash-out, milestones, business case, checklist (capexir.js, JSON)
    created_by     INTEGER,  -- 🔒 the account that made it: seen by it, the requester, the sponsor and every manager
    created_at     TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at     TEXT    NOT NULL DEFAULT (${NOW})`,

  library_docs: `
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    path        TEXT    NOT NULL,
    title       TEXT    NOT NULL,
    folder      TEXT    NOT NULL DEFAULT '',
    body        TEXT    NOT NULL,
    tags        TEXT,
    aliases     TEXT,
    imported_at TEXT    NOT NULL DEFAULT (${NOW}),
    created_at  TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at  TEXT    NOT NULL DEFAULT (${NOW}),
    UNIQUE (path)`,

  settings: `
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    key        TEXT    NOT NULL UNIQUE,
    value      TEXT,
    created_at TEXT    NOT NULL DEFAULT (${NOW}),
    updated_at TEXT    NOT NULL DEFAULT (${NOW})`,

  audit_log: `
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    record_id  INTEGER,
    project_id INTEGER,
    action     TEXT NOT NULL,          -- INSERT / UPDATE / DELETE
    old_data   TEXT,                   -- JSON
    new_data   TEXT,                   -- JSON
    changed_at TEXT NOT NULL DEFAULT (${NOW}),
    changed_by TEXT,                   -- the name the browser gave (shared server), when known
    client_id  TEXT                    -- the browser that made the change`,
};

const INDEXES = `
  CREATE INDEX IF NOT EXISTS tasks_project_idx ON tasks(project_id);
  CREATE INDEX IF NOT EXISTS nb_shares_idx ON nb_shares(kind, ref_id);
  CREATE INDEX IF NOT EXISTS cal_shares_idx ON cal_shares(calendar_id);
  CREATE INDEX IF NOT EXISTS meetings_cal_idx ON meetings(calendar_id);
  CREATE INDEX IF NOT EXISTS maint_parts_code_idx ON maint_parts(part_code);
  CREATE INDEX IF NOT EXISTS outlook_events_idx ON outlook_events(owner, starts_at);
  CREATE INDEX IF NOT EXISTS tasks_parent_idx  ON tasks(parent_id);
  CREATE INDEX IF NOT EXISTS tasks_due_idx     ON tasks(due_at);
  CREATE INDEX IF NOT EXISTS reschedules_idx ON reschedules(kind, record_id);
  CREATE INDEX IF NOT EXISTS notes_project_idx ON notes(project_id, created_at);
  CREATE INDEX IF NOT EXISTS messages_to_idx ON messages(to_person COLLATE NOCASE, created_at);
  CREATE INDEX IF NOT EXISTS notes_task_idx    ON notes(task_id);
  CREATE INDEX IF NOT EXISTS tasks_notebook_idx ON tasks(notebook_id);
  CREATE INDEX IF NOT EXISTS notebook_owner_idx ON notebook(created_by, updated_at);
  CREATE INDEX IF NOT EXISTS notebook_links_ref_idx ON notebook_links(kind, ref_id);
  CREATE INDEX IF NOT EXISTS reminders_due_idx ON reminders(status, remind_at);
  CREATE INDEX IF NOT EXISTS reminders_task_idx ON reminders(task_id);
  CREATE INDEX IF NOT EXISTS audit_project_idx ON audit_log(project_id, changed_at);
  CREATE INDEX IF NOT EXISTS audit_record_idx  ON audit_log(table_name, record_id);
  CREATE INDEX IF NOT EXISTS audit_changed_idx ON audit_log(changed_at);
  CREATE INDEX IF NOT EXISTS ideas_status_idx  ON ideas(status);
  CREATE INDEX IF NOT EXISTS ideas_area_idx    ON ideas(area_id);
  CREATE INDEX IF NOT EXISTS idea_notes_idx    ON idea_notes(idea_id, created_at);
  CREATE INDEX IF NOT EXISTS tasks_waiting_idx ON tasks(waiting_on) WHERE waiting_on IS NOT NULL;
  CREATE INDEX IF NOT EXISTS task_links_task_idx ON task_links(task_id);
  CREATE INDEX IF NOT EXISTS task_links_dep_idx  ON task_links(depends_on_id);
  CREATE INDEX IF NOT EXISTS project_costs_idx ON project_costs(project_id, spent_on);

  CREATE INDEX IF NOT EXISTS project_team_idx  ON project_team(project_id, sort_order);
  CREATE INDEX IF NOT EXISTS project_kpis_idx  ON project_kpis(project_id, sort_order);
  CREATE INDEX IF NOT EXISTS project_phases_idx ON project_phases(project_id, sort_order);
  CREATE INDEX IF NOT EXISTS tasks_phase_idx   ON tasks(phase_id);
  CREATE INDEX IF NOT EXISTS tasks_meeting_idx ON tasks(meeting_id);
  CREATE INDEX IF NOT EXISTS attachments_task_idx ON attachments(task_id);
  CREATE INDEX IF NOT EXISTS attachments_meeting_idx ON attachments(meeting_id);
  CREATE INDEX IF NOT EXISTS meetings_project_idx ON meetings(project_id, held_at);
  CREATE INDEX IF NOT EXISTS meetings_task_idx ON meetings(task_id);
  CREATE INDEX IF NOT EXISTS meetings_held_idx ON meetings(held_at);
  CREATE INDEX IF NOT EXISTS prod_runs_time_idx ON prod_runs(source, start_at);
  CREATE INDEX IF NOT EXISTS prod_runs_job_idx ON prod_runs(source, job);
  CREATE INDEX IF NOT EXISTS perso_output_day_idx ON perso_output(day);
  CREATE INDEX IF NOT EXISTS cpm_forecast_idx ON cpm_forecast(as_of, year, month);
  CREATE INDEX IF NOT EXISTS forecast_uploads_idx ON forecast_uploads(kind, created_at);
  CREATE INDEX IF NOT EXISTS forecast_uploads_sender_idx ON forecast_uploads(sender);
  CREATE INDEX IF NOT EXISTS cpm_history_idx ON cpm_history(year, month);
  CREATE INDEX IF NOT EXISTS perso_output_job_idx ON perso_output(job);

  -- 🔢 Universal numbers: a project's ID (PRJ-0001), an investment's (CAPEX-0001) and a maintenance issue's (MNT-0001)
  -- come from the site-wide id, whoever made it and whoever can see it, so no two are ever the same; they can't be
  -- typed or changed (put back if they are), however the record arrives (a form, an import, moving work in).
  DROP TRIGGER IF EXISTS projects_code;
  CREATE TRIGGER projects_code AFTER INSERT ON projects WHEN NEW.project_code IS NOT 'PRJ-' || printf('%04d', NEW.id)
  BEGIN UPDATE projects SET project_code = 'PRJ-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS projects_code_fixed;
  CREATE TRIGGER projects_code_fixed AFTER UPDATE OF project_code ON projects WHEN NEW.project_code IS NOT 'PRJ-' || printf('%04d', NEW.id)
  BEGIN UPDATE projects SET project_code = 'PRJ-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS capex_ref;
  CREATE TRIGGER capex_ref AFTER INSERT ON capex WHEN NEW.ref IS NOT 'CAPEX-' || printf('%04d', NEW.id)
  BEGIN UPDATE capex SET ref = 'CAPEX-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS capex_ref_fixed;
  CREATE TRIGGER capex_ref_fixed AFTER UPDATE OF ref ON capex WHEN NEW.ref IS NOT 'CAPEX-' || printf('%04d', NEW.id)
  BEGIN UPDATE capex SET ref = 'CAPEX-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS maint_issues_ref;
  CREATE TRIGGER maint_issues_ref AFTER INSERT ON maint_issues WHEN NEW.ref IS NOT 'MNT-' || printf('%04d', NEW.id)
  BEGIN UPDATE maint_issues SET ref = 'MNT-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS maint_issues_ref_fixed;
  CREATE TRIGGER maint_issues_ref_fixed AFTER UPDATE OF ref ON maint_issues WHEN NEW.ref IS NOT 'MNT-' || printf('%04d', NEW.id)
  BEGIN UPDATE maint_issues SET ref = 'MNT-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;

  -- Gives every idea a permanent, human-friendly reference, even if added in DBeaver.
  DROP TRIGGER IF EXISTS ideas_ref;
  CREATE TRIGGER ideas_ref AFTER INSERT ON ideas WHEN NEW.ref IS NULL
  BEGIN UPDATE ideas SET ref = 'IDEA-' || printf('%04d', NEW.id) WHERE id = NEW.id; END;

  -- A starting area on a brand-new database (only ever once).
  INSERT INTO areas (name) SELECT 'General'
    WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'areas_seeded') AND NOT EXISTS (SELECT 1 FROM areas);
  INSERT OR IGNORE INTO settings (key, value) VALUES ('areas_seeded', '1');

  -- Two starting name lists (only ever once; they can be renamed or deleted).
  INSERT INTO name_lists (name, sort_order) SELECT 'People', 0
    WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'name_lists_seeded') AND NOT EXISTS (SELECT 1 FROM name_lists);
  INSERT INTO name_lists (name, sort_order) SELECT 'Departments', 1
    WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'name_lists_seeded') AND (SELECT count(*) FROM name_lists) = 1;
  INSERT OR IGNORE INTO settings (key, value) VALUES ('name_lists_seeded', '1');
  CREATE INDEX IF NOT EXISTS library_title_idx ON library_docs(title COLLATE NOCASE);
  CREATE INDEX IF NOT EXISTS name_list_items_idx ON name_list_items(list_id, sort_order);`;

// Status value that means "finished", and the column stamped when it is reached.
const DONE = {
  projects: ['completed', 'completed_at'],
  tasks: ['done', 'completed_at'],
  project_phases: ['done', 'completed_at'],
  reminders: ['dismissed', 'dismissed_at'],
};
const AUTO_COLUMNS = ['id', 'uid', 'ref', 'created_at', 'updated_at', 'completed_at', 'dismissed_at', 'waiting_since', 'next_task_id'];
const JSON_COLUMNS = ['baseline_snapshot'];

// Column definitions of a table: [{ name, sql }] (sql is the single-line definition).
const columnDefs = (table) => TABLES[table].split('\n')
  .map((l) => l.trim().replace(/\s*--.*$/, '').replace(/,$/, ''))
  .filter((l) => /^[a-z_]+\s+[A-Z]/.test(l))
  .map((l) => ({ name: l.split(/\s+/)[0], sql: l }));
const columnsOf = (table) => columnDefs(table).map((c) => c.name);

function triggerSql(table) {
  const cols = columnsOf(table);
  const tracked = cols.filter((c) => !AUTO_COLUMNS.includes(c));
  const obj = (rec) => `json_object(${cols.map((c) => `'${c}', ${JSON_COLUMNS.includes(c) ? `json(${rec}.${c})` : `${rec}.${c}`}`).join(', ')})`;
  const projectId = (rec) => {
    if (table === 'projects') return `${rec}.id`;
    return cols.includes('project_id') ? `${rec}.project_id` : 'NULL';
  };
  const audit = (action, oldRec, newRec, rec) => `INSERT INTO audit_log (table_name, record_id, project_id, action, old_data, new_data)
      VALUES ('${table}', ${rec}.id, ${projectId(rec)}, '${action}', ${oldRec ? obj(oldRec) : 'NULL'}, ${newRec ? obj(newRec) : 'NULL'});`;
  const [doneStatus, doneCol] = DONE[table] || [];
  const doneSet = doneCol
    ? `, ${doneCol} = CASE WHEN NEW.status = '${doneStatus}' THEN coalesce(NEW.${doneCol}, ${NOW}) ELSE NULL END`
    : '';

  return `
    DROP TRIGGER IF EXISTS ${table}_audit_insert;
    CREATE TRIGGER ${table}_audit_insert AFTER INSERT ON ${table}
    BEGIN ${audit('INSERT', null, 'NEW', 'NEW')} END;

    DROP TRIGGER IF EXISTS ${table}_audit_update;
    CREATE TRIGGER ${table}_audit_update AFTER UPDATE ON ${table}
    WHEN ${tracked.map((c) => `NEW.${c} IS NOT OLD.${c}`).join(' OR ')}
    BEGIN ${audit('UPDATE', 'OLD', 'NEW', 'NEW')} END;

    DROP TRIGGER IF EXISTS ${table}_audit_delete;
    CREATE TRIGGER ${table}_audit_delete AFTER DELETE ON ${table}
    BEGIN ${audit('DELETE', 'OLD', null, 'OLD')} END;

    -- Keeps updated_at (and completed_at / dismissed_at) current on every edit.
    DROP TRIGGER IF EXISTS ${table}_stamp;
    CREATE TRIGGER ${table}_stamp AFTER UPDATE ON ${table}
    WHEN NEW.updated_at IS OLD.updated_at
    BEGIN UPDATE ${table} SET updated_at = ${NOW}${doneSet} WHERE id = NEW.id; END;
    ${doneCol ? `
    DROP TRIGGER IF EXISTS ${table}_stamp_insert;
    CREATE TRIGGER ${table}_stamp_insert AFTER INSERT ON ${table}
    WHEN NEW.status = '${doneStatus}' AND NEW.${doneCol} IS NULL
    BEGIN UPDATE ${table} SET ${doneCol} = ${NOW} WHERE id = NEW.id; END;` : ''}`;
}

const DATA_TABLES = ['projects', 'tasks', 'notes', 'reminders', 'areas', 'ideas', 'idea_notes', 'settings',
  'task_links', 'project_costs', 'project_team', 'project_kpis', 'lookups', 'project_phases', 'meetings', 'name_lists', 'name_list_items', 'attachments', 'kpi_manual', 'kpi_overrides', 'kpi_rows_added', 'kpi_edits', 'kpi_notes', 'plan_speeds', 'plan_machines', 'plan_pins', 'plan_oee', 'plan_otto_machines', 'plan_otto_speeds', 'plan_modifiers', 'plan_mod_shifts', 'plan_card_tags', 'plan_disp_delays', 'plan_disp_delay_jobs', 'plan_volume_rules', 'plan_volume_ext', 'cpm_customers', 'cpm_scenarios', 'people_focus', 'capex', 'maint_issues', 'tickets', 'otd_entries', 'sim_reports', 'personnel_teams', 'personnel', 'personnel_vacancies', 'personnel_candidates', 'personnel_interviews', 'maint_sheets', 'maint_photos'];

// 🧳 Breakaway: every ticket, part and stock change has a uid, the same in every copy (given when it's made; older ones
// get one here, without counting as a change), and a deletion is noted (a breakaway copy sends it to the server).
const UID_TABLES = ['maint_issues', 'maint_parts', 'maint_stock'];
const UID_FILL = `DROP TRIGGER IF EXISTS maint_issues_stamp;
  ${UID_TABLES.map((t) => `UPDATE ${t} SET uid = lower(hex(randomblob(16))) WHERE uid IS NULL;`).join('\n  ')}`;
const UID_SQL = UID_TABLES.map((t) => `
  CREATE UNIQUE INDEX IF NOT EXISTS ${t}_uid_idx ON ${t}(uid);
  DROP TRIGGER IF EXISTS ${t}_uid;
  CREATE TRIGGER ${t}_uid AFTER INSERT ON ${t} WHEN NEW.uid IS NULL
  BEGIN UPDATE ${t} SET uid = lower(hex(randomblob(16))) WHERE id = NEW.id; END;
  DROP TRIGGER IF EXISTS ${t}_gone;
  CREATE TRIGGER ${t}_gone AFTER DELETE ON ${t} WHEN OLD.uid IS NOT NULL
  BEGIN INSERT INTO breakaway_gone (tbl, uid) VALUES ('${t}', OLD.uid); END;`).join('\n');

const tablesSql = () => Object.entries(TABLES).map(([t, body]) => `CREATE TABLE IF NOT EXISTS ${t} (${body}\n);`).join('\n');
const triggersSql = () => [UID_FILL, ...DATA_TABLES.map(triggerSql), INDEXES, UID_SQL].join('\n');

// Tables whose existing NOT NULL constraints differ from the definition (SQLite can
// only change those by rebuilding the table).
// …and tables where a column's list of allowed values (CHECK (x IN (…))) has gained a value the stored table
// doesn't allow yet (e.g. a task's status 'on_hold'): SQLite can't change a CHECK in place either.
const allowedLists = (sql) => Object.fromEntries([...String(sql || '').matchAll(/CHECK\s*\(\s*(\w+)\s+IN\s*\(([^)]*)\)/gi)]
  .map((m) => [m[1].toLowerCase(), new Set([...m[2].matchAll(/'([^']*)'/g)].map((v) => v[1]))]));
function tablesToRebuild(existingInfo, existingSql = {}) {
  return Object.keys(TABLES).filter((t) => existingInfo[t]?.length && (columnDefs(t).some((c) => {
    const ex = existingInfo[t].find((i) => i.name === c.name);
    return ex && !!ex.notnull !== /\bNOT NULL\b/i.test(c.sql);
  }) || (existingSql[t] && (() => {
    const want = allowedLists(TABLES[t]); const have = allowedLists(existingSql[t]);
    return Object.entries(want).some(([col, vals]) => have[col] && [...vals].some((v) => !have[col].has(v)));
  })())));
}
const createTableSql = (t, name = t) => `CREATE TABLE ${name} (${TABLES[t]}\n);`;

// ALTER TABLE statements for columns an older database doesn't have yet.
function addColumnsSql(existing) {
  return Object.keys(TABLES).flatMap((t) => columnDefs(t)
    .filter((c) => existing[t] && !existing[t].includes(c.name))
    .map((c) => `ALTER TABLE ${t} ADD COLUMN ${c.sql};`));
}

function dropTriggersSql() {
  return DATA_TABLES.flatMap((t) => ['audit_insert', 'audit_update', 'audit_delete', 'stamp', 'stamp_insert']
    .map((s) => `DROP TRIGGER IF EXISTS ${t}_${s};`)).concat('DROP TRIGGER IF EXISTS ideas_ref;', 'DROP TRIGGER IF EXISTS projects_code;', 'DROP TRIGGER IF EXISTS projects_code_fixed;',
    'DROP TRIGGER IF EXISTS capex_ref;', 'DROP TRIGGER IF EXISTS capex_ref_fixed;', 'DROP TRIGGER IF EXISTS maint_issues_ref;', 'DROP TRIGGER IF EXISTS maint_issues_ref_fixed;',
    ...UID_TABLES.flatMap((t) => [`DROP TRIGGER IF EXISTS ${t}_uid;`, `DROP TRIGGER IF EXISTS ${t}_gone;`])).join('\n');
}

module.exports = {
  tablesSql, triggersSql, addColumnsSql, dropTriggersSql, tablesToRebuild, createTableSql, columnsOf,
  TABLE_NAMES: Object.keys(TABLES), JSON_COLUMNS, RECURRENCES,
};
