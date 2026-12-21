# SITHUB redesign trial: phase 0 survey and plan

Branch: `redesign` (made from `dev`). Brief and mockups: `plans/redesign/brief.md`, `mockups/`, `reference-html/`.
Status: survey done, **no app code changed**. Waiting for approval before phase 1.

---

## 1. What is there today

### 1.1 Front end

- Plain JS, no framework. There are 47 files in `public/`, loaded as `<script>` tags by `index.html` and sharing globals (`main()`, `api`, `store`, `esc`, `modOk`, `toast`, …).
- One router: `route()` in `app.js`, near line 436. It switches on `location.hash`.
- `styles.css` is a single file of about 3,800 lines.
- The page always draws into `#main`.

### 1.2 Routes (26)

| Route | Renderer | Notes |
|---|---|---|
| `#/` (dashboard) | `renderDashboard` (app.js) | Panel Home (`#/panels`, panels.js) instead if the person switched it on |
| `#/tasks` | charter.js | Scopes: Standalone / All open / My lists (`tasksScope`) |
| `#/calendar` | calendar | |
| `#/notebook` | notebook.js | Tree, sheet editor, ribbon, sharing |
| `#/kanban`, `#/project/:id` | app.js | Projects board and project page; the left `#sidebar` is the projects list |
| `#/team` | People | |
| `#/ideas`, `#/idea/:id` | ideas | |
| `#/library` | library.js | Obsidian vault import, which holds the guide |
| `#/capex` | capex.js | Request opens in a **modal** (`modal-head`) |
| `#/kpi/...` | kpi.js | Reporting tabs (below) |
| `#/planning`, `#/planning/wo/:wo` | planning.js, dplus.js, production.js, planlearn.js, optimise.js | Production |
| `#/maintenance` | maintenance and inventory.js | |
| `#/sim` | SIM (dev only) | |
| `#/cpm` | cpm.js | Capacity |
| `#/forecast` | forecast | |
| `#/search/:q` | full search page | |
| `#/cards`, `#/tickets`, `#/contacts`, `#/report`, `#/log`, `#/backups`, `#/settings`, `#/mine` | ⋯ menu pages | |

### 1.3 Top bar today (`#topnav`)

- **Pages:** Home, Tasks, Calendar, Notebook, Projects, People, Ideas, Library, CAPEX, Reporting, Production, Maintenance, SIM, Capacity, Forecast.
- **Then:**
  - the search box;
  - quick note;
  - mail;
  - ticket chat;
  - notices;
  - the bell;
  - the **⋯ menu**, which holds: Contacts, Status report, Card database, Tickets, What's new, Activity log, Backups, Settings, dark mode, desktop alerts, Stop server.
- **Each person can reorder and hide pages:** `nav_order` and `nav_hidden` on the account, with a browser fallback when accounts are off. Module rights (`modOk`) also hide pages.

### 1.4 Tabs inside the modules

- **Production:** Perso / Matching / Dispatch / Insights / Config (⚙, admin) as main tabs (`planHalf`).
  - Each stream has views: Dashboard, Jobs, Gantt (not Dispatch), Load, History, Delays (Dispatch only).
  - Insights: Learned / D+ due out / Timing / Optimisation, with a Perso / Matching / Dispatch / All toggle on D+ and Timing.
- **Capacity:** CPM Monthly, CPM Daily, Site Capacity, Headcount, Flex, Config (Config has its own sub tabs).
- **Reporting:** Weekly SC Report, Database, Operations, OTD, Quality, EHS, Legacy Data, Config. Each tab is gated by its own module right.
- **Tasks:** Standalone / All open / My lists as a segmented control, with status tiles.

### 1.5 Theme

Tokens on `:root` in `styles.css`:
- `--brand`, `--bg`, `--panel`, `--panel-2`, `--text`, `--muted`, `--border`;
- `--accent`, `--accent-soft`, `--danger`, `--warn`, `--ok`;
- `--btn`, `--btn-hover`, `--radius`.

Variants:
- light and dark (follows the system, or `data-theme`);
- **edition colours** (`data-edition`): dev is magenta (the brief's plum and magenta), server is purple, the offline install is blue.

Font: 14px Segoe UI / system-ui.

### 1.6 Search

- `GET /api/search` covers:
  - projects, tasks and notes;
  - notebook pages, ideas, meetings and Library;
  - Production work orders and cards;
  - contacts and Reporting.
- **Not covered: CAPEX requests, tickets, inventory parts.**
- `public/places.js` already names places such as "Settings › Server", which can feed the palette's "Go to" group.
- `#/search/<q>` is the full results page.

### 1.7 Shortcuts and scanner

- **Today's shortcuts:**
  - `N` quick note;
  - `T` add task;
  - `/` search;
  - `[` toggle the projects sidebar;
  - `F` focuses the floating "Find a work order or card" box on Production (`#pf-bar`, planfind.js).
- **Ctrl K** is free.
- **Scanner:** one **global listener** in `inventory.js` (around lines 444–492) watches for fast keystrokes ending in Enter, anywhere in the app.
  - `INV-…` codes open the part.
  - Other codes of 6 or more characters go to the work order or card lookup and open the job.
  - It skips `#pf-bar` and the week card scan box, so typing there isn't caught twice.
  - So "catch a scan anywhere on Production" **already exists**.

### 1.8 Person filters

| Page | Control | Choices |
|---|---|---|
| Home | `home-person` | Everyone / me / any person |
| Projects board | person select | Everyone / any person |
| Tasks | `tasks-person` | Everyone / any person |
| CAPEX | `cx-who` | Everyone / any person |

All four default to Everyone. "Me" only exists when accounts are on (`ACCT.account.person`).

### 1.9 Data facts the brief asked to check

- **Quick notes and notebook pages live in different tables**, so they can't share a section.
  - Quick notes are rows in `notes` with no project or task.
  - Notebook pages are in `notebook`.
  - → Unsorted will show quick notes as a **virtual list** on top, as the brief allows. No data is moved.
- **The guide is not stored in the code.** It is Library content imported from the Obsidian vault ("Update from vault…").
  - Each install has its own copy and may hold other vault pages too.
  - → The route-to-guide mapping matches pages by their **number prefix** ("11 …") at run time, so renamed titles still resolve.
- **"Edit layout" exists only on Panel Home** (panels.js). Classic Home has no editing.

---

## 2. Where the trial toggle sits

- **Switch:** "New layout (trial)" in the ⋯ menu, next to Dark mode, which is where per-person display choices already live. In the new layout the same switch sits in the sidebar's bottom menu, so you can always switch back.
- **Stored per person, the same way as `theme`:**
  - one new account column `ui` (small JSON: `{ trial: true, scope: 'mine' | 'everyone' }`), set through the existing `PATCH /auth/prefs`;
  - when accounts are off, it is stored in the browser, as `nav_hidden` is.
  - This is the only data change in the whole trial, and it is a preference, not business data. Mine / Everyone goes into the same field, so there is only one change.
- **How it works:**
  - When the switch is on, `<body>` gets the class `nl`.
  - All new styles are scoped under `body.nl`.
  - New code lives in new files (`public/nl-*.js`, `public/nl.css`).
  - Existing renderers get a single early line `if (nlOn()) return nlRenderX();` only on the pages being redesigned.
- **With the switch off,** none of that runs, so the site is the current site.
- **Check at every phase:**
  - the smoke test, plus a test that the new code stays inert with the switch off;
  - a screenshot comparison of the main pages between `dev` and `redesign` with the switch off.

---

## 3. Conflicts and gaps, with recommendations

| # | Brief | Code today | Recommendation |
|---|---|---|---|
| 1 | Sidebar lists 12 items | **Calendar** and **People** aren't in it; Library is dropped on purpose | Add Calendar and People to MY WORK, so nothing is lost |
| 2 | Old top bar icons go to the bottom group or the palette | The ⋯ menu has 11 items | Bottom group gets Notifications, Quick note, Mail, Tickets chat and the user row. Clicking the user row opens the old ⋯ menu unchanged. Every item is also in the palette under "Go to" |
| 3 | Sidebar order | People can reorder and hide pages | Groups have a fixed order. Hidden pages and module rights are still respected |
| 4 | Sidebar colour plum | The server edition is purple and the offline install is blue | Sidebar colour comes from the edition token, so the plum appears only on dev, and each install keeps its own colour |
| 5 | Mockup hex values | Tokens exist, and so does light mode | Use the site tokens. Add only the missing ones (sidebar, warning row, timeline states) per edition and for light and dark. Mockups are dark only, so light mode will be a reasonable match, not a pixel match |
| 6 | Mine / Everyone | "Me" needs accounts on; dropdowns also allow any single person | With accounts off the switch is hidden, and pages show Everyone as today. Picking another person stays in each page's filter row |
| 7 | Palette replaces per-page search boxes | Global search doesn't cover **CAPEX, tickets or inventory parts** | Palette leaves them out, as the brief says. **Keep CAPEX's own list filter box**, or CAPEX loses its search. Notebook, Ideas and Library boxes can go |
| 8 | Library leaves the navigation | The vault can hold more than the guide | `#/library` stays reachable from the palette ("Go to › Library"). The guide notebook is a read-only view of the same Library pages, with no copy |
| 9 | Quick note shortcut "Alt N" | `N` already opens a quick note | Keep `N` and show it in the sidebar. Ctrl K opens the palette; `/` also opens it when the trial is on |
| 10 | Scan field on Production | The global listener already catches scans anywhere | The scan field reuses the floating finder's input code and is exempted like it. The global listener is **not touched** |
| 11 | Now = Dashboard + Jobs | Jobs is the full job table with its actions | Now shows the mockup layout. The full Jobs table sits below the fold as a "Jobs" card, so no actions are lost |
| 12 | Schedule = Gantt + Load | Dispatch has no Gantt (removed in 1.3.1). Dispatch also has a Delays view | Dispatch's Schedule shows Load only. Delays becomes a Dispatch-only tab |
| 13 | Timing removed from Insights | Same data and same drawing code | Insights' Timing views move into History ("Runs, planned vs actual") and Schedule ("Actual"). No calculation changes |
| 14 | Insights "All" | Only D+ offers it | "All" only on Notice given |
| 15 | One Home | Panel Home is a dev-only trial and isn't on main | The new Home replaces Classic and Panels inside the trial. Keep "Edit layout" off for the trial: Classic has none, and Panel Home's layout doesn't map onto the new cards. Say if you want it |
| 16 | Settings gear | Capacity Config has its own sub tabs; Reporting Config has its own right | The gear opens the existing config screens unchanged, and only shows for people who see Config today |
| 17 | CAPEX full page | The request is a modal | New route `#/capex/<id>` draws the same form as a page. Permissions and actions unchanged. Step count and Required / Important labels checked in phase 7 |
| 18 | Reporting: commentary always beside the preview | The editor already sits beside the live A3 behind an edit mode | Show the editor permanently when the trial is on. The step strip states come only from what the page already knows (sources read, rows to check, saved) |
| 19 | Guide button: 22 pages | Guide is per-install Library content | Mapping by page number in a small config. If the Library has no guide yet, the card says so and points to "Update from vault…" |
| 20 | No emoji in the shell | The top bar uses emoji icons | The new shell uses small inline SVG line icons |
| 21 | Panel Home, SIM and held work | `redesign` comes from `dev` | When the trial goes to main later, it carries only what main already has. I'll keep merging `dev` into `redesign` so it doesn't drift |

**Proposed guide mapping** (number → routes). To be confirmed against your Library titles in phase 1.

| Guide page | Routes |
|---|---|
| 03 Work with tasks | Tasks |
| 09 CAPEX | CAPEX |
| 10 Weekly SC Report | Reporting |
| 11 Production planning | Production (all views) |
| 12 Capacity planning | Capacity |
| The others | by title in phase 1 |

**Routes likely to have no obvious guide page:** SIM, Forecast, Maintenance, Cards, Tickets, Backups. These will be listed after phase 1.

---

## 4. Phases

Each phase stops for review, with screenshots at 1440px and about 800px wide and a check that the site is unchanged with the switch off.

1. **Shell:**
   - the switch and its preference;
   - sidebar (groups, counts that exist already: Tasks overdue, Production projected late);
   - Mine / Everyone;
   - Ctrl K palette over `/api/search`, `places.js` and the actions;
   - guide button, card and mapping;
   - quick note capture.

   Existing pages render unchanged inside the shell.
2. **Shared pieces:**
   - header row;
   - stream switch;
   - view tabs;
   - toolbar;
   - period control (one component that drives each page's existing period settings);
   - KPI strip;
   - card;
   - table;
   - detail panel;
   - ⋯ menu (exports call the same endpoints, so the files are the same).
3. **Production:** Now, Schedule, History, Insights, the scan field and the gear.
4. **Tasks:** saved view chips, filter buttons, grouped list, detail panel, board.
5. **Home:** the three columns described in the brief.
6. **Notebook:** Unsorted with quick notes (virtual list), the three filing actions, the read-only guide notebook, "Update from vault…" in ⋯.
7. **Capacity, Reporting and CAPEX.**
8. **Remaining modules:** shell and page pattern only.

---

## 5. Questions before phase 1

1. Calendar and People: add them to MY WORK (recommended)?
2. Keep `N` for quick note instead of Alt N (recommended)?
3. Keep CAPEX's own search box until global search covers CAPEX (recommended)?
4. Leave "Edit layout" out of the new Home for the trial (recommended)?
5. The one data change, a per-person `ui` preference column: OK?

---

## Decisions after phase 0 (15 Dec)

- Calendar keeps its own place in the sidebar.
- People is renamed Team and reached from Tasks, so managers can see what their direct reports still have open. For now it's in the palette as "Tasks › Team"; it becomes a Tasks view in phase 4.
- All other recommendations accepted.

## Phase 1: shell (done)

- **Switch:** "New layout (trial)" in the ⋯ menu, kept per person (account column `ui`, or the browser without accounts).
- **New code:** `public/nl.js` and `public/nl.css`. The only lines added to existing code:
  - start-up reads the switch;
  - in planner mode the trial stays off;
  - the bell's pop-up opens beside the sidebar.
- **Sidebar:**
  - pages from the top bar's own links, so rights, hidden pages, My work and the planner link carry over;
  - Tasks shows the overdue count the bell already has;
  - the bell, messages, notices and ⋯ are the same controls, moved into the sidebar and moved back when switched off.
- **Palette** (Ctrl K and /): Go to (pages, views, ⋯ pages, places), records from `/api/search`, actions, guides (Library), and work orders and cards (a number goes straight to it).
- **Guide button:** matches the guide page by title words (most specific first), then by number. With the current guide every page maps except SIM.
- **Mine / Everyone:** sets the existing person filters on Home, Projects, Tasks and CAPEX. The page drop-downs stay until each page's phase.
- **Checked with the switch off:** 16 pages at 1440 and 800 compared pixel by pixel with `dev`. The only differences are times (clock, generated at, finishes at) and the new ⋯ item.

### Not done yet / no home

- No Production "projected late" count in the sidebar: the client doesn't have it without a new query (the brief says no new queries).
- The projects list sidebar ([) is hidden in the new layout. Projects are reached from the Projects board and the palette.
- The floating work order finder stays (moved clear of the "?") until phase 3 puts the scan field in the tabs row.
- "Open the whole guide" goes to the Library until phase 6 adds the guide notebook.
- Not in the palette, because global search doesn't cover them: CAPEX requests, tickets, inventory parts.

### Added after phase 1 (requested)

- The sidebar collapses to an icon strip (64px) with the button at its top or **[**. It's remembered in this browser.
- Hovering over it, or tabbing into it, opens it over the page for a moment without moving the page.
- Collapsed, the sidebar is its own layer over the page (the page keeps a 64px margin), so opening it slides over the page and nothing underneath moves or redraws.
- Every icon stays in exactly the same place in both modes: rows keep their height, labels are only hidden, group headings become a line of the same height, and Mine / Everyone shows the current choice as an icon. The collapse button is a round handle on the sidebar's edge, taking no row. "Report a bug or ask" moved into the ⋯ menu (as on a phone), so the whole list fits a 900px-high window without scrolling.
- The brief had the icon strip out of scope; it was added on request.

## Phase 2: page pieces (done)

`public/nl-kit.js` holds the pieces every page in the new layout is built from, previewed with made-up figures at `#/nl-kit` (in the palette: "New layout › Page pieces (preview)"; only with the trial on).

- **Header row:** title, stream switch, one context control; freshness (amber with a mark when out of date, the file name as its tooltip), Refresh, at most one primary button, the gear, ⋯.
- **Stream switch / segmented control:** a radio group; ←/→ move.
- **View tabs:** underlined, one row, with a slot on the right (the scan field in phase 3).
- **Toolbar:** a mode switch on the left, the period on the right.
- **Period control:** ‹ range › with presets (today, this/last week, last 4 weeks, this/last month) and a custom From/To. A whole month steps by months, anything else by its own length. A page can pass its own presets and step, so the four pickers used today can all map onto it.
- **KPI strip:** one row, tiles keep their place; one that needs attention gets an amber border, an amber figure and a mark.
- **Card, table:** text left, numbers right, muted header; a row needing attention is amber and says why under its first cell; selectable rows open details (Enter or click; ↑/↓ move).
- **Detail panel:** beside the list (below it under 900px), not in a pop-up.
- **⋯ menu:** the page's own export and secondary actions first, then "Copy link to this view" and "Print" on every page.
- **States:** always a word and a mark (✓ on time, ▲ near or late), never colour alone.
- New tokens only where the site has none: amber (text, background, line), good, bad, and the radii. Light and dark both set.

Nothing on the existing pages changes yet. Phase 3 is the first to use these pieces, on Production.

## Phase 3: Production (first pass: the page pattern around Production's own content)

Production's own code still draws every figure, table and chart. The new layout reorganises how you get around it, with a head above the scrolling page (header, tabs, toolbar):

- **Header:** Production · Perso | Matching | Dispatch · the order (FIFO, BAU, Score, Mitigation; Perso only) · "Data saved …" (the file name as its tooltip) · Refresh · Generate plan · gear (Config, for those who have it today) · ⋯.
- **⋯** holds every secondary action: Load a file…, Priority modifiers, Volume extensions, and on Runs / Actual: Read now, Anomalies to Excel, Load reports…, plus Copy link and Print.
- **Tabs:**
  - Now (Overview = today's Dashboard | Jobs);
  - Schedule (Plan | Actual × Timeline | Load);
  - History (Finished jobs | Runs, planned vs actual);
  - Insights (What stands out | Notice given | Merge suggestions);
  - Delays (Dispatch only).
- **Scan field:** in the tabs row is the floating work order finder itself, moved there. F, suggestions, Enter and the global scanner all work as before.
- **Stream switch:** one switch that drives each view.
  - Timing (Actual and Runs) offers Perso and Matching, as the timing reports do.
  - Notice given also offers All.
  - What stands out and Merge suggestions have no stream.
- **Period control:**
  - Actual and Runs: a day plus a span (1, 3, 7, 14 or 31 days).
  - Notice given: From / To with its quick picks.
  - What stands out: the last 30 days to 1 year (presets only).
  - Merge suggestions keeps its own controls (what must match, open or history).
- The old controls are still on the page, hidden; the new ones press them, so behaviour is unchanged. With the trial off, Production is exactly as before.
- Below 900px, the head and page scroll together, and the header's buttons wrap onto their own line.

### Phase 3b: Production › Now laid out as the brief

The trial draws Now as the mockup, from the same figures (proddash.js works them out as before; only the layout differs, and the old layout is untouched with the trial off):

- **Six tiles:** In progress, Due today (amber with "N projected late"), Due tomorrow, Overdue (amber when there is any), Done today, Scrap (opens the scrap as before). Queued moved to the Running now heading.
- **Cut-offs still open:**
  - today's and tomorrow's cut-offs in one table: open (with jobs), done, progress, shippers, projected (✓ on time, ▲ N late, ▲ passed);
  - a row needing attention is amber;
  - completed cut-offs fold behind "Show N completed cut-offs".
- **Capacity by product type:** under the cut-offs (the same figures as on Jobs and Load).
- **Right column:**
  - Running now: job, customer, machines, cards, finish (amber when late) and due; click opens the work order.
  - Machine load today: a bar per machine with %, room / tight / full at 70% and 95%, and booked until. "Open schedule" goes to Schedule › Load.
  - Pace, last N working days: done a day, due a day, ahead or behind.
- **Below:** Pending by customer (with All / Daily / Renewal) and Coming up, with "All jobs" to the Jobs view.

### Phase 3c: Production › Schedule

- **Plan:** the timeline by machine with the load under it, on one page (Production's own drawing, and its own load table).
- **Toolbar:** Plan | Actual, the range 1 day | 3 days | 4 days | 1 week (4 days is new), and the key.
- **Bars:** solid colours with white labels and a mark: ✓ on time, ◆ within 2 h of the cut-off, ▲ late. High priority is a white line along the top. Rows alternate in shade.
- **Picking a bar:** opens the job's details beside the timeline, which is drawn again to fit; ✕ closes it.
- **Load:** a solid bar per day, room / tight / full (70%, 95%), with the %.
- **No schedule:** a line with no machines (Matching in the demo) says so: "Matching has no schedule yet: add Matching machines with a speed in Config to plan them". Dispatch shows its load only.
- **Actual** (what ran) keeps Timeline | Load from the timing report.
- With the trial off, Production's Gantt is unchanged: no load under it, and its own 1 day / 3 days / 1 week.

### Not yet done in phase 3 (next pass, if wanted)

- These need new drawing code over the same data; I'd do them as phase 3b.
- Inline explainer lines and "more…" links in the reports are still shown (the brief moves them to the guide).
- The timing report's file path card ("Link the daily perso timing report") still shows on Actual / Runs when no file is linked. The brief puts paths in settings.

- The guide card is wider than the brief's 380px (600px, up to 78% of the window's height), as asked.

- Pages in the new layout use the full width of the window (the brief's width cap left an empty band on wide screens), as asked.

- **Plan order** (requested): out of the header and into Production's ⋯ menu as "Plan order: BAU / Recovery" (Recovery is the Mitigation order). FIFO or Score only appear, ticked as "in use now", while one of them is set; the choice sets Production's own order as before.

- **Jobs moved into Schedule** (requested, trial only): Now is the dashboard only (no Overview / Jobs switch). Schedule › Plan has Timeline | Queue (Dispatch: Load | Queue).
  - The Queue is the old Jobs view: the plan order numbered, filters, pinning, each job's details, the backlog and the cut-offs ahead, without the figure tiles and capacity table Now already shows. Its heading says Recovery for Mitigation.
  - A line with no machines (Matching in the demo) opens Schedule on its Queue.
  - Now's "Open the queue" goes there.

- **History removed from the trial's tabs** (requested). Production is Now · Schedule (· Delays for Dispatch).
  - Now's Pace card ("Done per day ›") opens **Done and on time**, History's own pages in a pop-up: the 7-day figures, done per day, latest finished (work orders open as before), and Compare with Power BI with its counting settings and Setup link.
  - "Runs, planned vs actual" is under Schedule › Actual (Timeline | Load | Runs), with the period control.
  - A link or search place that opens the old History view lands on Now with the pop-up open.
  - With the trial off, History is as before.

- The scan field shows a barcode mark (as in the mockups) instead of the magnifier, in the new layout only.

## Phase 4: Tasks (done)

`public/nl-tasks.js` draws Tasks when the trial is on. It uses the same API and helpers as today's page (status changes, quick entry, the task window), and the page is unchanged with the trial off.

- **Head:**
  - the views as chips: My tasks (accounts on), All open, Standalone, one per personal list, saved views (× removes one), + Save view, and Team;
  - Board | List and + New task.
- **Filter row:** Overdue (amber with ▲ when there are any), Blocked, On hold and High priority as toggles with counts (any of them), Project, Group (status, project, owner), and the totals ("completed hidden").
- **List:**
  - one card per status: Blocked, In progress, To do, On hold (folded until opened);
  - columns: task (subtask progress, a High / Critical label), project or list, waiting on (who and for how long), due (▲ "Nd late" in amber), owner;
  - an overdue row is amber; five rows, then "Show N more";
  - the tick marks a task done (asking about open subtasks, as today);
  - Add a task at the top keeps the quick entry (!high, @fri, *weekly…).
- **Details beside the list** (below it on a narrow screen):
  - the status, priority and project as chips; waiting on, due, owner and subtasks; notes (the latest shown);
  - actions: Unblock / Start / Mark done / Resume as fits, Add note, Add to today (Home's focus for today), Open full page (today's task window).
- **Board:** today's board (drag to change the status, subtasks, lanes, the filters as its focus), without the status tiles, as the brief asks.
- **Team** (requested): reached from Tasks by its chip. It's People as today, under the Tasks head; the sidebar shows Tasks.
- **Saved views** are kept in this browser (a view, its filters, project and grouping).
- The page head is now shared: each page (Production, Tasks) says it's theirs, and it's cleared on any other page.

- **Insights apart from the line's tabs** (requested, "separate within Production"). It covers the whole floor, not one
  line, so it is no longer a tab: an **Insights** button at the right of Production's header opens it (pressed while
  there; pressing it again goes back to Now). On What stands out and Merge suggestions the Perso / Matching / Dispatch
  switch stays with none picked, as the way straight back to a line's Now (requested); on Notice given it picks the
  line shown, with All. The tabs Now and Schedule stay clickable as the way back too.
- **Now in fixed panels** (requested). Six tiles, then the same panels at the same size and place on Perso, Matching
  and Dispatch: Cut-offs still open (left, two rows tall), Running now / Where the work is and Pace (right), then
  Pending by customer and Coming up, then Capacity by product type and Machine load today (moved below, requested). What doesn't fit scrolls inside its
  panel; a panel with nothing for that line says so instead of disappearing (Dispatch's scrap tile, machine load
  outside Perso). Nothing resizes when the page is drawn again.

## Phase 5: Home (done)

- One view, as today's Home: the three columns fit the window and each panel scrolls on its own (Operations takes
  what it needs, up to about half its column). Below 1200px wide or 680px tall the page scrolls as usual.
- `public/nl-home.js` draws Home while the trial is on, in place of Classic and Panel Home. Same `/dashboard` call,
  same focus-item, quick-note, task and meeting actions.
- Head: Home, the date and week number, ⋯ (Status report, Excel workbook). No "Edit layout" (decision 15). A chip
  "Showing <name>" with ✕ when Home shows someone other than you (Team's "their Home" link still sets it).
- Status chips: overdue (amber with ▲), blocked, waiting and due in 7 days narrow Needs attention (press again for
  all); active projects · on hold opens the Board, ideas open Ideas.
- Left: Today (focus items, + to add, ‹ › to another day, suggestions behind a link, meetings, reminders) and This
  week (focus items, suggestions, the week's meetings, Open calendar).
- Middle: Needs attention (overdue, blocked and waiting, the reason in words; 8, then "N more in Tasks") and
  Projects (name, short status, progress bar with health in words in its label, done of total).
- Right: Operations, filled after the page is drawn by asking each module the account has what its own page asks:
  Production (cards due today, projected late, overdue, next cut-off), Capacity (only when out of date),
  Maintenance (open tickets, past target) and spare parts (low or out of stock). Then Notes: unsorted quick notes
  with File (today's Assign), change and delete; the latest notes.
- No home / changed: the "High priority" and "at risk" counters aren't chips (High priority is a filter on Tasks;
  at-risk projects carry ▲ in Projects); the person drop-down is the Mine / Everyone switch (any one person through
  Team); Reporting, SIM and Forecast have no Operations line yet (no cheap "something to report" without drawing
  their pages).

- **Tasks is standalone only** (requested). The trial's Tasks page holds the tasks outside projects: the chips are
  My tasks, All, your lists, saved views and Team (the "All open" / "Standalone" split is gone; an old saved
  "Standalone" view reads as All). Project tasks are reached from their project, from Home's Needs attention (which
  now lists all of them, scrolling in its panel) and from Team. A list still shows whatever was put on it, so the
  project filter and "Group: project" show only on a list. The sidebar's overdue count counts standalone tasks.
  No home: the cross-project list of every open task (today's Tasks › All tasks) isn't in the trial.

- **The task kanban back in full** (requested). Board draws the standalone tasks' kanban itself with today's board
  code: To do, In progress, Blocked, On hold and Done columns, drag between columns, "+ Add a task" in To do (yours
  on My tasks), Open all / Fold all, subtasks as cards, + subtask, and swimlanes per person; the filter chips still
  narrow it. A new chip **My lists** shows today's lists board as it is (a column per list and Not in a list, drag a
  card between lists to file it, + per list, a new list, rename, move, remove); Board on a single list opens it too.

## Phase 6: Notebook, quick notes and the guide (done)

- `public/nl-notebook.js` wraps today's `renderNotebook`: it draws exactly as before, then the trial adds its parts.
- Head: Notebook, Mine | Team | Projects (today's Notebooks / Team / Projects switch), + New page (in the section
  you're in), ⋯ (Export pages, Update from vault… when on the guide, Open the Library, Copy link, Print). Today's own
  heading, Export button and switch are hidden; the search box too (Ctrl K finds pages, decision 7). The priority
  filter and Hide stay.
- **Unsorted** sits at the top of your first notebook, "quick notes land here", with the count. It is a list of the
  quick notes, not a section: quick notes and pages are kept in different tables (checked in phase 0), so nothing is
  moved. Its page: a quick note box (Enter saves), then each quick note with **Make a task** and **Attach to a
  project** (today's Assign, opened on that choice), **Move to a section** (the note becomes a Blank page in the
  section you pick, and the quick note is removed), change and delete.
- **SITHUB guide · read only** comes after your notebooks: the Library's numbered pages, in number order (three,
  then "N more guide pages"). A guide page opens in the page's place, read only, with previous / next; links to
  other guide pages stay in Notebook. The "?" card's link is now "Open the whole guide in Notebook".
- Home's Notes "Open Notebook" opens Unsorted.
- Not done / no home: "Pages in Unsorted" (the mockup) has nothing to show, as Unsorted isn't a section; the
  Library page itself stays (palette and ⋯), as the vault can hold more than the guide.
- One line in notebook.js: a page is only asked for when the address has a page number (so Unsorted and the guide
  don't ask for a page that isn't there). Same result for every real address.

## Phase 7: Capacity, Reporting and CAPEX (done)

Each page's own code still draws it; `nl-cpm.js`, `nl-kpi.js` and `nl-capex.js` wrap the page's draw function and
move its own controls into the head afterwards, so every control does exactly what it did.

- **Capacity:** head with Perso | Matching, the scenario, Apply flex, "Generated …" (with ⚠ Out of date, and
  Refresh outlined in amber, when stale), Refresh, ⚙ (Config) and ⋯ (Excel, fold or open every section). Tabs CPM
  Monthly, CPM Daily, Site Capacity, Headcount, Flex (Capacity's own names, kept: requested). The tab's own switches in the toolbar; CPM Daily has ‹ month ›, Cards (Items) |
  Capacity needed, Split by priority, View. CPM Daily's "Everything is done before its cut-off" is a banner beside the
  tiles (green with ✓; amber with ▲ "Work is pushed past its cut-off" when it isn't, the details below the chart).
  Site, Headcount and Flex keep their own controls inside their cards, as the brief says.
- **Reporting:** head with ‹ week ›, built or loaded when, Rebuild (or "Build from sources instead" for a week loaded
  from Excel), Prepare this week, ⚙ (Config), ⋯ (today's menu, with Refresh first). Tabs Weekly report, Data,
  Operations, OTD, Quality, EHS; Data has Database | Legacy data. The weekly report shows four steps, each worked out
  from what Reporting knows: read (built/loaded when), check (the page's own notices, or cells with errors), write
  (commentary stored for the week), save (saved when). The commentary and the A3 are side by side as soon as the
  week opens (today's ✎ Edit A3 switched on): no separate edit mode; clicking a figure or arrow on the A3 still
  sets it by hand.
- **CAPEX:** the list under the standard head (which investments, + New investment, ⋯); the person drop-down is the
  sidebar's Mine / Everyone (the search box stays, decision 7). An investment opens as a page at #/capex/<id>
  (#/capex/new): breadcrumb, title and status (with whose approval it is), One-pager and Download IR pack, a strip
  of cost, payback, NPV, ROI (the model's, when it has worked them out) and who asked, then today's form: approval,
  the 12 steps with each one's state in a word, the step's questions with "Required" and "Important" (optional ones
  unmarked), Back and Next naming the steps. Save, a decision or Cancel goes back to the list.
- Not done / no home: Reporting's suggested lines aren't cut to "a few, then a link" (they're as today); CAPEX's
  approval actions stay in the approval panel (with its comment box) rather than beside the title; the Step by step
  | Details switch stays above the steps (moving it into the steps' panel would lose it on Details).

## Phase 8: the remaining modules (done)

- `public/nl-pages.js`, called at the end of every route (one guarded line in app.js), gives every other page the
  standard head: its name as in the sidebar, its main action (the primary button, moved), its tabs (Maintenance's
  Machine tickets | Inventory), ⚙ when it has a Config tab, and ⋯ (its own menu, with its Excel or download links
  first; the shared Copy link and Print otherwise). The rest of its row of controls stays, as its toolbar, and the
  content is untouched: Projects, Ideas, Forecast, Maintenance, SIM, Calendar, My work, Library, Contacts, the
  report, the card database, Settings, the log and backups.
- Projects' person drop-down is hidden: the sidebar's Mine / Everyone sets it (as since phase 1).
- A page that draws itself again (a filter, a tab) is picked up again as its row reappears.
- Not done: a project's own page keeps its own head (it already has title, status and actions); controls inside a
  page's cards (Maintenance's Excel, PDF and + New issue on its register) stay where they are.

## Accessibility pass (brief §7) (done)

Checked on 13 pages (Home, Tasks, Production, Notebook, Capacity, Reporting, CAPEX list and request, Projects,
Ideas, Calendar, SIM, Maintenance), dark and light, with axe (contrast, names, labels, ARIA) and a measure of every
control's height in the sidebar, the head and the trial's own parts.

- Before: 105 contrast or naming findings, 361 controls under the minimum, 8 emoji in the head.
- After: none, apart from links inside sentences and table rows (Coming up's dates, a note's project or task),
  which the target-size rule leaves out.
- Contrast: labels on the dashboard's bars, CAPEX's status pills, the sidebar counts (light), the calendar's today,
  Capacity's heat cells (dark), priority and status words (light), SIM's green result, CAPEX's "Next" approver.
- Names: a page's own drop-downs and boxes with no label are named from their question, title, placeholder or a
  known name (Month, Reporting week, Category, Year, Status, Area, Day, Machine, Project).
- Targets: 36px in the sidebar (Mine / Everyone, the edge handle), the head (switches, menus, breadcrumb), the
  trial's buttons and links, each page's own toolbar row; 44px for a page's primary action. Home's File is a filled
  button of 36px rather than a primary one.
- Emoji: none in what the head moved in from a page (its ⋯ menu, buttons); the words say it.
- Focus: a visible outline on every control was already there (2px, accent; white in the sidebar).
- Not changed: the old pages' own content (as 6.11 says): its small icon buttons in tables and its emoji.

## Settings in the new layout (done, to the reference screens)

- `public/nl-settings.js` runs after Settings (and the personal Settings) draw: what they drew is kept out of sight
  and its controls are **moved** into the new cards, so every box saves as before; the accounts panel calls the same
  account endpoints with the same bodies as `acctSettingsWire`. Head: Settings, tabs **Preferences / Accounts /
  Server** (Accounts and Server only with those rights), **+ Add account** on Accounts, the team pack in ⋯.
- **Preferences**, three columns: Appearance (Follow Windows / Light / Dark), Money (currency; **Edit rates** opens the
  exchange rates), Project charter template (what's uploaded, Upload or Replace; **Cell mapping** opens the mapping
  across the page below), My work (export, import), Shortcuts | **Lists**: Idea areas, Project categories and Policy
  deployment as chips with their counts, one table at a time, "Used by" in words | **Sidebar pages**: grouped as the
  sidebar, tick in or out, ↑ ↓ or drag within a group.
- The sidebar now follows the saved page order within each group (none saved: its own order, as before). A move
  saves the order with the sidebar's pages in the places they already had, so the old top bar keeps the others where
  they were.
- **Accounts**: a table (person, username, role, can use, last signed in, status); the account picked opens beside it
  (role User / Admin and Training for the host; person; modules with Basic only / Production / Quality / Manager
  presets; extra rights; Set a new password, Deactivate, Remove). Below 1,240px the panel goes under the table.
- **Server**: Shared SITHUB server (log, restart and update) and Server PC password (checked, next reminder, every n
  weeks, I have checked it); the longer explanations behind ⓘ.
- Differences from the reference: the shortcuts listed are the real ones (Quick note is **N**, not Alt N; T, [ and F
  added); the sidebar pages carry My work, which the sidebar has; no line icons on the pages (as the reference).
- The account menu, slimmed (trial only, nl.css): dark mode, desktop alerts, change password, activity log, backups
  and Stop server are hidden there and live in Settings: Appearance (with the trial's switch, which stays in the
  menu too), Your account (change password, sign out), Desktop alerts (what the browser allows, Turn on), and the
  **System** tab (was Server; shown to everyone for the activity log): server, password reminder, Backups (last
  one, Back up now on the same endpoint without leaving the page, all backups), Activity log, Stop server (only
  where the menu had it). Ctrl K still finds the log and backups.
- Checks: an interaction test (move, untick, Standard order, add a list item, rates, theme, modules, presets,
  rights, deactivate, add and remove an account, reminder weeks, reload keeps the tab), axe 0 on the three tabs in
  dark and light, and the page with the trial off as before.

## Mine / Everyone taken out (requested)

- The sidebar's Mine / Everyone switch is gone: it only set the person filters of Home, Projects and CAPEX (Tasks has
  its own My tasks / All chips and the Team view), and a switch in the sidebar quietly narrowing other pages was
  easy to forget.
- Projects and CAPEX show their own person drop-down again, as in the usual layout; Tasks opens on All until a chip
  is picked. Someone who had Mine on has the four person filters cleared once, and the saved choice removed.

## The sidebar ready for more modules (requested)

- The page list already scrolled on its own between the top (brand, search) and the bottom (notifications, messages,
  quick note, the account), which stay put. Added: the page you're on is scrolled into view on every page change; a
  fade at the top or bottom edge shows there are more pages that way; the list keeps its scroll when the sidebar is
  drawn again (a page ticked in Settings).
- Below 900px, where the sidebar stacks above the page, the pages stop at three rows and scroll, instead of growing
  a row for every few modules.
- Tried with twelve extra modules at 1440x760 (open and collapsed) and 800px; at 1280x720 today's pages already
  scroll, with Reporting kept in view. A window where everything fits shows no fade.

## Small rows up into the head (requested)

- `nlPageRowUp` (nl-pages.js): after the head is built, what's left of a page's row goes up into the head, left of
  the main action, when it is at most three controls and about 560px together; the row then goes. Words left in the
  row: a line up to 90 characters beside the title (shortened with … to keep the head on one row, whole on hover),
  a longer one behind an ⓘ. Wider rows stay as the page's toolbar.
- Up now: Ideas, Projects (board and timeline), Contacts, Library, My work, Activity log, Tickets, Status report,
  Forecast, Card database, Backups, the inventory. Staying: SIM (day navigator), Calendar.
- A page that draws itself again looks its controls up by id straight after replacing #main's content, so the moved
  ones leave the head at that moment (an innerHTML setter on #main); otherwise the log's search found the old box and
  lost the cursor. A box being typed in keeps its cursor when it moves up.
- The row is moved up in the observer's own turn (no 30 ms wait), so it is never painted in its old place: before,
  filtering Ideas or searching the log showed it for two frames, a visible flicker.
- Checked: each moved control used (views, person, order, search while typing, filters, period), axe on ten pages:
  nothing from the head; the inventory's empty categories and one avatar colour on Contacts are below contrast in
  their own content (left for later).

## The guide stays open around its images (requested)

- The guide card closed on any click outside it and on any Esc, and the image viewer (an image made bigger) is a
  window of its own over the page: opening, zooming, next, its ✕ and its Esc all closed the guide too. Now a click
  inside an open window (`dialog`) and Esc while one is open leave the guide alone; with no window open, Esc and a
  click on the page close it as before.

## Search finds Maintenance (requested; the search itself on dev)

- /api/search returns `maint_tickets` and `maint_parts` (dev, for accounts with the Maintenance module); the usual
  search page has a Maintenance card. Ctrl K lists them under **Maintenance**: tickets (reference, description,
  machine, status) and parts (INV number, name, where kept, how many on the shelf), each opening at the ticket or part.

## Insights: its reports as the tabs (requested)

- With Insights open, the tabs row showed Now and Schedule (a line's views) with nothing picked. Now it shows Insights'
  own reports, What stands out · Notice given · Merge suggestions, in place of the switch that sat in the toolbar
  below (one row less); the scan field stays at its right. A line in the switch above goes back to Now and Schedule.

## Brief, second version (16 December): panels and What stands out

The second version of the brief (now `brief.md`; mockups 15 to 18 added) adds the drill panel (6.13), the record
panel (6.14) and What stands out as one screen (6.15). Decisions with the owner: the task window keeps its current
layout, restyled (not mockup 17's two columns); the findings get labels from the server (type, grouping, rows,
figures; nothing recalculated); a finding caused by bad-looking data stays, with a warning. Mine / Everyone stays
out and Insights keeps its reports as the tabs (the owner's earlier decisions, over the brief's).

### Phase 9a: the drill panel (done)

- `public/nl-drill.js`: Production runs (Explode) as a panel from the right over the dimmed page, one scroll area,
  Esc / ✕ / a click on the page close it. Explode's own state, loading, drilling, comparing and CSV are reused
  (`plx`, `plxLoad`, `plxClick`, `plxChange`, `plxPush`); only the drawing is new (`plxDraw` and `pllExplode`
  are wrapped while the trial is on), so the figures and the CSV are as before.
- Header: title, the drill path as chips (✕ steps back out to how it was before looking inside: the grouping, sort
  and dates then, from Explode's step-back history), Open as a page (`#/runs/<query>`), ⋯ (CSV, copy link), ✕.
- Filters: the shared period control (Explode's quick ranges as presets), Group by Customer · Machine · Shift and
  More for the other groupings, Runs from, Compare with the period before (± line under the tiles, ± columns).
- Table: the grouped item, Cards, Share (bar and %), Runs, Hours, Cards/h, Avg run, Pace, Remakes, ›; Measure
  (Cards, Runs, Hours, Remakes) sets the share and the default sort; Columns adds Avg cards and Days with runs;
  sortable sticky headings with a mark; a filter box (keeps its cursor); the first 15 rows, then "Show all".
- Outliers (thresholds chosen here, from the explode rows): a row is bad data when its hours are under
  max(0.5, 0.05 × runs) or its average run is under a minute, or it runs at 8× the whole's cards an hour (3 runs
  or more): amber row, the reason in words ("22 runs in 0.1 hours: check the source"). A figure far from the whole
  (10 runs or more): pace at half or under, or double or over; remakes 5% or more and 3× the whole: amber ▲.
  In Over time, a week at 3× the middle week or more is marked and the bars are sized on the others.
- Checked: grouping, More, Measure, sort, filter, drill in and out, compare, Matching, CSV (same file name and
  columns), Esc, Open as a page; the "678" case (22 runs in 6 minutes) added to the demo; axe 0 dark and light;
  Explode with the trial off is the window it was.

### Phase 9b: the task window, restyled (done)

The user reviewed mockup 17 (the record panel, brief 6.14) and chose to keep today's task window layout, with the
new look only. So the window stays centred with its chips under the title, three columns and the footer.
- `public/nl-taskwin.js` (trial only): an observer on the window dresses whatever it draws, including the parts it
  draws again after a change: line icons in place of the emoji, and an empty property reads "+ Start", "+ Due",
  "+ % done", "+ Repeat", "+ Project", "+ Phase" (dashed) rather than "Start none" or "Doesn't repeat". It also
  names the controls that had no name (close, the subtask boxes, Depends on, Invite).
- `nl.css` (`body.nl #modal.task-modal`): panels as the shell's (14px radius, 16px padding), chips and buttons
  36px with 10px corners, a 26px title, icon buttons in the head, Done as the main button, Delete quiet until
  pointed at, no focus frame round the whole window on opening (each control still shows its own).
- Not taken from 6.14, by the user's choice: the right-hand panel, the properties list, Mark done in the title
  row, "Seen by" as one line, the add buttons under the notes and the ⋯ menu. The two icons at the top right
  are the Notebook link (link the task to a note, or start one about it) and History (every change, with who
  made it); both stay.
- Checked: axe 0 dark and light; no emoji left in the window; a subtask, a note and Repeat each redraw it, and it
  stays dressed; 1440 and 800 (stacks); with the trial off the window is the one it was.

### Phase 10: What stands out as one screen (done)

Brief 6.15, mockup 18. The user's answers: label the findings on the server; a finding caused by bad-looking data
stays, amber, and says so.
- Server (`src/planlearn.js` learn()): each finding keeps its `text` (the classic page still shows it) and gains
  labels, with nothing worked out again: `tag` (Plan, Time, Customer, Cards, Machine, Quality), `short` (the line
  without the figures in brackets), `figures` (those), `look` (mode breakdown with `by`, exceptions or tune with
  `list`, and the `rows` to mark), `weeks` (the last-4-weeks finding), `warn`, and `anomaly` ({ row, why }). A row
  behind a comparison that looks like bad data (the drill panel's test: under max(0.5, 0.05 × runs) hours, runs under
  a minute, or 8× the whole's cards an hour) makes the line say "which looks like an anomaly"; the last-4-weeks
  finding says so when a week's pace is 2× the middle week or half of it. Remakes and lateness are `warn` too.
- `public/nl-wso.js` wraps `planLearnHtml` in the trial:
  - Strip: Plan accuracy (as set up now, learned + OEE, card by card; the closest ticked; its button: Use card by
    card, or Use the learned speeds which opens Tune the plan, or "in use" with Go back), Runs vs plan, Set-up a run,
    Remakes. Runs, cards and days in the header; "N anomalies left out" beside the period.
  - What stands out: pills by type with counts; each finding one line with its tag, amber with a warning mark when
    `warn`, the anomaly's row and reason under it. Picking one (again to unpick) switches Look closer.
  - Look closer: Breakdown (Customer, Machine, Shift, Weekday, Job size, Week; the drill panel's table, smaller,
    with its row warnings and far-off marks; by machine adds each machine's usual set-up), Exceptions (cards unlike
    their kind, jobs that ran long, remakes, late), Tune the plan with the count waiting (speeds, OEE, Matching
    speeds, each with Apply and Apply the N confident). The marked rows and the finding's figures under the table.
    Open in full: the drill panel on the same grouping.
  - Week by week: cards an hour, pace under; the finding's weeks marked; a week far off the others marked with a
    warning and left out of the bar sizes.
  - Explode, Excel and Export the anomalies go to ⋯ (the head gathers the row's buttons as for the other reports).
- The notes under the old tables stay on screen as one line under the table they belong to, rather than moving to
  the guide: the per-machine set-ups are figures, so they became a column. (11.4's guide page and video still wait.)
- Checked: the 678 case added to the demo (two findings say it, amber; its row amber in the table; its week marked);
  each finding type switches the panel and marks rows; pills; every Exceptions and Tune list; Apply redraws; Open in
  full; ⋯; fits 1920×1080 with the demo; 1440 and 800; axe 0 dark and light; the classic page unchanged with the
  trial off (same sections, same sentences).

### Team under the same head as Tasks (done)

The user asked for the head to stay the same on Tasks and Team, with every button given a use there.
- Chips, + Save view, Board | List, + New task, ⋯ and the filter row are the same on both (`nlTasksHead`).
- In Team: List is the people cards; Board is the status board with a lane per person over everyone's open tasks
  (project tasks too), dragging changes the status; + New task goes to an add box at the top (Enter makes the task
  and opens its window to pick who it's for); the filters are the Tasks ones (shared), counted over the team's
  tasks, each person's list narrowed to them and anyone left with none hidden (a hook in `renderTeam`); + Save view
  keeps Team with its filters, order, search and layout as a chip; ⋯ has Stop access for the top manager.
- Team's own controls (find a person, order, only people with open work, my team) sit in the filter row; its own
  row is hidden. The totals on the right: people and open tasks.
- Checked: the head's chips, buttons and filters match on both pages; each control in Team; axe 0 on the head.


### A plain page drawn again keeps its head (done)

Ideas' List / Quick wins (and any plain page that runs the route again) cleared the head first and drew it again
once the page had its data: one frame with no head, the page jumping up and back. The head now stays when it is the
same page's (`nlHeadReset` checks the head's page), and goes if that page then has no row of its own (an idea opened).
Checked frame by frame: one bad frame each switch before, none after; the other pages' heads unchanged.

### CPM Daily: one compact cut-off message (done)

The user found the "pushed past its cut-off" banner beside the tiles far too big, and it repeated the page's own
box with the details. Now: late, the page's box is the warning (amber, its mark, about 60px); all on time, one short
green line above the tiles. The tiles keep the full width.

### Task window: subtask box on top, a tighter head (done)

- The box to add a subtask sits under the Subtasks heading, the list working down from it; it keeps the cursor after
  each one is added (the window is drawn again), and new ones go to the end of the list.
- The head in two lines, not three: where it lives as a small line over the title, the icons beside the title; the
  window a little less padded. The chips a little tighter (the % done slider narrower, less side padding, still 36px
  high), so most tasks have them on one line; the fullest (project, phase, % done, overdue) wraps the last chip.

### Notebook: no flash of the old version (done)

Folding a notebook sometimes showed today's heading and a tree without Unsorted for a moment: the trial fetched the
quick notes after Notebook drew, and added its parts once they came. Now today's heading, Export, switch and search are
hidden by the style sheet from the start, the quick notes are fetched while Notebook draws, and the last ones read are
used at once (the fresh ones update the count after); on Unsorted, where the list is the page, the fresh ones come
first. Frame counts: 2 bad frames in 6 folds before (290 with a slow fetch), none after (normal or slow).

### The account in the sidebar: initials, not the My work icon (done)

The account item used the same person icon as My work. It is now a round badge with the initials of the username
(jacob.murphy: JM; a one-part username with a two-part name, sam / Sam Patel: SP) in the person's own colour (the
app's person colours, set on People or picked from the name). With accounts off, the icon stays.

### Fixes from the guide recordings (done)

The recordings of the Tasks and Insights guide pages found five problems:
- The Tasks board in the new layout: an opened card squeezed its title to a letter wide (narrow columns, one-line top
  row). `nl.css`: an opened card's top line wraps, the title on the full width, its count, status and priority under it.
- On dev (both layouts): the task window under 760 px tall scrolls as one; redrawing the same task keeps each part's
  scroll; My lists files only a card dragged from the board (a link dropped on a list gave "404 Not Found"); the open
  subtasks question explains repeating tasks. Checked here with the new layout on (parity row).
- "Ticking a repeating task doesn't offer to tick its subtasks" was the recording tool declining the question for us.

### Boards fill the screen (done)

The user wanted a board's sideways scrollbar always at the bottom of the screen and grab-and-drag anywhere above it.
Now shared by both layouts (app.js boardFit, on dev; the new layout's nl.js copy removed). When the page shows one board (My lists, the Tasks board, Projects), it gets the height down to the
bottom edge (the page keeps 10 px), scrolls both ways itself, and the help line under it moves above it; it's fitted
again on every redraw and on resize. Boards in lanes (Team, a lane per person) are left as they were. On dev, the grab
now also moves a board that scrolls up and down on its own. Checked: 10 px from the bottom on 1920x1000 and 1280x700,
the page itself doesn't scroll, grabbing the empty space under the columns moves the board sideways.


### The sidebar's symbols a size up (done)

The user found the sidebar's symbols small. They are 21 px with the sidebar open and 24 px folded to its icons (were 18
px in both); the account badge 25 / 28 px. The page list still fits without scrolling at 1440x900.

### The folded sidebar's symbols centred (done)

Folded to its icons, every symbol sat 3 px right of the sidebar's centre (the open layout's left padding and gap still
applied). The folded rows now centre their content with no side padding: each symbol is within half a pixel of the
centre, the count badges and the account badge unchanged. The open sidebar was already in one straight column.
The SITHUB logo at the top went up with them, from 22 px to 28 px, and is centred like the symbols when folded.
A thin line now parts the page groups in the open sidebar (My work, Operations), as the folded sidebar already had.

### The sidebar folds smoothly again (done)

The bigger symbols were 21 px open and 24 px folded, and the folded ones were centred by a rule that only applied once
folded, so while the sidebar folded each symbol slid with the shrinking width and then snapped a size: a jitter the
first 18 px symbols never had. Now they are one size in both states (22 px; the account badge 26 px, the logo 28 px)
and each is placed so its middle is the folded sidebar's middle. Folding only narrows the sidebar: measured through the
fold, no symbol moves or changes size.
The divider between the page groups had a different box open (space and a line above the word) than folded (a line
drawn through a shorter heading), so opening or peeking the sidebar pushed every Operations row down 11 px. The heading
now has one box in both states, the word only hidden when folded: measured, no row in the sidebar moves up or down.
The round fold button on the sidebar's edge went back to 28 px (it had grown to 36 px in the accessibility pass and
touched the bigger logo when folded); its invisible target stays 36 px, so it's as easy to hit.
It also came down 3 px, its middle level with the logo's (the logo row grew taller with the logo), open and folded.
The search box in the sidebar is 36 px tall, as the page rows below it (was 38 px), open and folded.

A page's row of controls comes up into the head with up to five when they're all plain buttons (three otherwise):
Maintenance › Inventory's Blank cards, Lists, ABC and Report now sit beside + Add a part, and the row under the tabs
is gone. Swept every page at 1440 and 1280 wide: only Inventory changed, and no head runs over.
Machine tickets the same way: its section heading (Maintenance issues, a line, Excel, PDF, + New issue) went; + New
issue is the head's main action, Excel and PDF are under ⋯ (as every page's exports), the line is the ⓘ beside the title.
The page listens for clicks on #main as a whole, so the moved button hands its clicks to that listener.

A page's less-used buttons can go in the head's ⋯ menu: one marked data-nl-more="label" in the page's row is listed there
(and hidden in the row, where the menu clicks it). First used for Inventory's Blank cards and Config.
