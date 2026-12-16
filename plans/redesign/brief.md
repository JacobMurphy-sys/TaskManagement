# SITHUB interface redesign: trial brief for Claude Code

Date: 16 December 2026 (second version; the first was dated 15 December)
Status: agreed direction. The trial is partly built from the first version. Section 0 lists what is new.

## 0. What changed since the 15 December version

If you have already built from the first version, these are the only differences. Everything else is unchanged.

**New sections**

- 6.12 Settings, redesigned as three tabs.
- 6.13 Drill panel, the pattern for every analysis popout.
- 6.14 Record panel, the pattern for every single item popout (tasks first).
- 6.15 Production › Insights › What stands out, rebuilt as one screen.

**Amendments**

- Sidebar (4.1): Calendar and People are added under MY WORK. The collapsed icon rail you have already built is fine; keep it, with the expanded state matching the mockups.
- Tasks (6.7): the details panel is now specified by the record panel in 6.14.
- Insights (6.5): "What stands out" is now specified by 6.15.
- Team pack: removed from the trial interface (6.12).
- Phases (9): three phases added at the end.
- Seven new mockups, numbered 12 to 18. Mockups 01 to 11 are re-exported with the two extra sidebar entries and are otherwise unchanged.

## 1. What this is

SITHUB has grown to the point where reaching information takes too many buttons, tabs, sub tabs and separate searches. This brief describes a restructured interface that keeps the current look (dark plum and magenta theme) but changes placement, navigation and how information is presented.

You are asked to build it as a **trial that can be switched on and off**, so the current interface keeps working untouched.

The folder that came with this brief contains:

| Folder | Contents | How to use it |
|---|---|---|
| `mockups/` | 18 PNG mockups at 1440px wide (880px for the search palette) | The visual target. Match layout and hierarchy, not pixels. |
| `reference-html/` | The same 18 screens as static HTML with inline styles | Read these for exact spacing, sizes and colours. They are static pictures, not components to copy in. |

The mockups use real figures taken from screenshots of the dev site on 15 and 16 December 2026, so you can recognise which existing data feeds each element.

## 2. Ground rules

1. **Presentation only.** Do not change calculations, data models, file readers, endpoints, permissions or export contents. Every number shown must come from the code that produces it today.
2. **Trial switch.** Put the whole redesign behind one user level toggle (for example "New layout, trial"), remembered per user. Home already has a "Panels, TRIAL" switch; follow that precedent if it suits. With the toggle off, the site must behave exactly as it does today.
3. **Read before you build.** Start by mapping the existing routes, components, theme tokens and shared state. Then write a short plan and wait for approval before changing code.
4. **Work in phases** (section 9). Stop after each phase with a summary and screenshots so it can be reviewed.
5. **Keep the existing theme tokens and font.** The mockups approximate the site's colours and use Baloo 2 as a stand in font. Where the site already has a token, use the site's. Section 8 lists the mockup values for anything new.
6. **Nothing gets lost.** Every view, filter and action that exists today must remain reachable. Section 5 gives the mapping. If something has no home in this brief, keep it where it is and list it in your phase summary.
7. **Do not invent content.** Section 10 lists what is a placeholder in the mockups.

## 3. Decisions already made

These were discussed and settled. Do not reopen them.

- Navigation moves from the top bar to a grouped left sidebar.
- **Ideas, Projects and CAPEX stay three separate modules.** They serve three different departments.
- **Library leaves the navigation.** Guides are reached from a floating "?" button on each page, and the full guide is a read only notebook inside Notebook.
- **Quick notes stay as a feature**, and every quick note lands automatically in Notebook, in "My notebook › Unsorted".
- The guide button floats in the bottom right corner. It is not part of the header.
- **The barcode scanning accommodation on Production is kept**, as a permanent field (section 6.3).
- Insights "Timing" is removed as a separate report. Its content moves to History and Schedule as planned vs actual.
- One "Mine / Everyone" switch in the sidebar replaces the per page person dropdowns.
- Export moves into one "⋯" menu per page.
- Inline explainer lines and "more…" links are removed in favour of the guide.
- Settings has three tabs: Preferences, Accounts, Server. Lists, money and the charter template live in Preferences.
- The team pack is removed from the new interface.
- Popout windows become panels that slide in from the right, in two kinds: a drill panel for analysis and a record panel for one item.
- Production › Insights › What stands out becomes one screen where the findings list is the index to the figures.

## 4. The shell (every page)

Mockup: any screen. `mockups/SITHUB 02 Production Now.png` is the reference.

### 4.1 Sidebar

Fixed on the left, about 228px wide, plum background. From top to bottom:

1. "SITHUB" wordmark with the existing DEV badge.
2. "Search or jump to…" button showing "Ctrl K". Opens the palette (4.3).
3. "Mine | Everyone" switch (4.2).
4. Group **MY WORK**: Home, Tasks, Calendar, Projects, Notebook, People, Ideas, CAPEX.
5. Group **OPERATIONS**: Production, Capacity, Forecast, Maintenance, SIM, Reporting.
6. Pinned at the bottom: Notifications (with count), Quick note (shows its shortcut), user name and Settings.

Rules:

- The current page is a filled magenta pill with white bold text.
- Items can carry a small live count where one already exists in the data: Tasks shows overdue, Production shows projected late. Do not add counts that need new queries.
- Below about 900px wide the sidebar stacks above the content. A collapsed icon rail is out of scope for the trial.
- The old top bar icons (new note, mail, chat, bell, more) move to the bottom group or into the palette. Keep every function they had.

### 4.2 Mine / Everyone

One switch, stored per user, read by every page that today has its own person dropdown (Home, Tasks, Projects, CAPEX at least). Remove those dropdowns when the trial is on. Pages that have no person filter today ignore the switch.

If a page today can filter by a specific other person, keep that ability inside the page's own filter row. The global switch covers only "me" versus "everyone".

### 4.3 Search palette (Ctrl K, and "/" as today)

Mockup: `mockups/SITHUB 11 Search palette.png`

One dialog replaces the global search box and the per page search boxes in Library, Notebook, CAPEX and Ideas. Results are grouped:

- **Go to:** every page and view, written as "Module › View".
- **Tasks and projects**, and the other record types the current global search already covers.
- **Actions:** commands such as "Generate plan", "New task", "Quick note", "Prepare this week".
- **Guides:** pages of the SITHUB guide.
- **Work orders and cards:** typing or scanning a number jumps straight to it.

Arrow keys move, Enter opens, Esc closes. Reuse the existing search back end. Where a record type is not searchable today, leave it out and say so in the summary.

### 4.4 Guide button

Mockups: closed in `SITHUB 02 Production Now.png`, open in `SITHUB 06 Capacity by day.png`.

- A round "?" button, about 52px, fixed to the bottom right of the viewport on every page. Muted at rest, filled magenta while open.
- Opens a floating card anchored above the button, about 380px wide, over the page content. It does not push the layout.
- The card shows the guide page that matches the current module and view: title, "read only", last updated date, links to the sections relevant to this view, the text, and "Open the whole guide in Notebook".
- You need a mapping from route to guide page. The guide has 22 numbered pages (for example "11 Production planning", "12 Capacity planning", "10 Weekly SC Report", "09 CAPEX", "03 Work with tasks"). Build the mapping as a small config and list any route with no obvious guide.
- Esc and the "✕" close it.

### 4.5 Quick note

- Reached from the sidebar and by a keyboard shortcut from any page. The mockups show "Alt N", which is a suggestion. Pick one that does not clash with existing shortcuts.
- Opens a small capture box. Saving creates the note in "My notebook › Unsorted".
- The existing "Assign" behaviour for quick notes is kept and shown as "File" on Home and as three explicit actions in Notebook (section 6.6).

## 5. The page pattern

Every module page uses the same three rows, in this order. This is the core of the redesign: no page may have more than these levels of navigation.

| Row | Left | Right |
|---|---|---|
| 1. Header | Page title, then the stream switch if the module has one (Perso, Matching, Dispatch), then one context selector if needed (BAU, scenario, week) | Data freshness text, Refresh, the single primary action, settings gear, "⋯" menu |
| 2. View tabs | Underlined text tabs, one row | On Production only: the scan field |
| 3. Toolbar (only if the view needs it) | Report or mode switch as a segmented control | Period control: previous, range, next |

Rules:

- **Stream switch.** Perso / Matching / Dispatch is always the first control after the title. Today it appears as a main tab in Production, a secondary toggle in Insights and in two places in Capacity. Make it one shared control whose value persists per module.
- **Settings gear.** Every "Config" tab becomes the gear in row 1. The config screens themselves are unchanged for the trial; only their entry point moves.
- **"⋯" menu.** Holds "Export this view to Excel", "Copy link to this view", "Print", plus any secondary page action that today has its own button (for example "Explode", "Anomalies to Excel", "Load reports…", "Read all again"). Remove the separate Excel and Export buttons. The export must produce the same file as today.
- **Primary action.** At most one filled magenta button per page: "Generate plan", "Prepare this week", "+ New task", "+ New page".
- **KPI strip.** One row of tiles under the tabs. Tiles keep the same position and size on every view of a module. A tile that needs attention gets an amber border and amber figure.
- **Period control.** The site currently has four different period pickers (day pills, From/To with Quick, "Open now / Last 4 weeks", a date stepper). Use one component everywhere: previous arrow, a button showing the range that opens presets and a custom range, next arrow.
- **Cards.** Content sits in rounded panels with a plain heading. No explainer sentences inside cards.
- **Tables.** Left align text, right align numbers, header in muted smaller text. Rows read as plain text; editing happens on selecting a row, not as a grid of always visible inputs (this matters most for Capacity settings, which are out of scope for now).
- **Detail panels.** Selecting a row opens details beside the list, not in a modal, so the list stays visible (see Tasks).
- **Constrain width.** Do not stretch one row of data across a 1900px screen with the title at one edge and the status at the other.

### Old to new mapping

| Today | Trial |
|---|---|
| Top bar | Sidebar with two groups, 14 items |
| Library (nav item) | Guide button on every page, plus read only "SITHUB guide" notebook |
| Global search, floating work order finder, per page search boxes | Ctrl K palette, plus the scan field on Production |
| Home Classic and Home Panels | One Home layout |
| Production › Perso › Dashboard and Jobs | Production › Now |
| Production › Perso › Gantt and Load | Production › Schedule |
| Production › Perso › History | Production › History, "Finished jobs" |
| Production › Insights › Timing (Gantt, Load, Runs) | History "Runs, planned vs actual", and Schedule "Actual" |
| Production › Insights › Learned, D+ due out, Optimisation | Insights › What stands out, Notice given, Merge suggestions |
| Production › Matching and Dispatch tabs | Stream switch values |
| Production › Config, Capacity › Config, Reporting › Config | Settings gear on each module |
| Capacity › CPM Monthly, CPM Daily, Site Capacity, Headcount, Flex | Capacity › By month, By day, Site, Headcount, Flex |
| Reporting › Database and Legacy Data | Reporting › Data |
| Reporting weekly edit mode | Commentary always beside the preview |
| Tasks › Standalone, All open tasks, My lists | Saved view chips on one Tasks page |
| Tasks status tiles | Filter buttons |
| CAPEX popout | Full page per request |
| Per page "Everyone" dropdowns | Sidebar Mine / Everyone |
| Excel and Export buttons | "⋯" menu |
| Inline help lines and "more…" | Guide button |
| Settings › General, Accounts & server, Lists & team pack, Charter template | Settings › Preferences, Accounts, Server |
| Team pack export and import | Removed from the new interface |
| "Production runs" popout and similar analysis popouts | Drill panel (6.13) |
| Task popout and similar single item popouts | Record panel (6.14) |
| What stands out: about twelve stacked sections | One screen: findings list plus a "Look closer" panel (6.15) |
| By shift, By job size, By machine, By weekday, By customer tables | One Breakdown table with a group switch |

## 6. Page specifications

### 6.1 Home

Mockup: `mockups/SITHUB 01 Home.png`

- Header: "Home", today's date and week number, "Edit layout".
- A row of status chips replaces the current counters. Each chip filters or links to the relevant list. Overdue is amber with a warning mark.
- Three columns:
  - **Left:** "Today" (focus items with add button, then today's meetings) and "This week" (focus items, the "suggested" link, this week's meetings, "Open calendar").
  - **Middle:** "Needs attention" (overdue, blocked and waiting tasks, each with the reason in words) and "Projects" (name, a short status, progress bar, done of total).
  - **Right:** "Operations" (one line per operations module that has something to report, each with a direct action link), and "Notes" (unsorted quick notes with "File", then latest notes).
- The Classic / Panels toggle and the large launcher tiles are removed. If "Edit layout" exists today, keep it working on these cards.

### 6.2 Production › Now

Mockup: `mockups/SITHUB 02 Production Now.png`

Merges today's Dashboard and Jobs.

- Header: stream switch, BAU selector, "Data saved today 10:00" (replaces the long file name line; put the file name in a tooltip), Refresh, "Generate plan", gear, "⋯".
- Tabs: Now, Schedule, History, Insights.
- KPI strip: In progress, Due today, Due tomorrow, Overdue, Done today, Scrap today.
- **Cut offs still open:** one table merging "Due by cut-off" and "Cards due by each cut-off". Columns: cut off, open (with job count), done, progress bar with percent, shippers, projected. Completed cut offs are hidden behind "Show N completed cut-offs". A cut off projected late gets an amber row.
- **Capacity by product type:** shown once here. Today the same table appears on both Jobs and Load.
- Right column: "Running now" (job, customer, machines, cards, finish time, due time), "Machine load today" (one bar per machine with percent and booked until, link to Schedule), "Pace, last 5 working days".
- "Pending by customer" and "Coming up" from today's Dashboard are not drawn. Keep them below the fold in the same card style rather than removing them.

### 6.3 Scan field (all Production views)

- A permanent field on the right of the view tabs row: barcode mark, placeholder "Scan or type a work order or card", and the "F" shortcut hint.
- Pressing F focuses it. Submitting behaves exactly like today's floating "Find a work order or card (AX)…" box, which this replaces.
- **Check how the scanner delivers input.** If it types into the focused element, also catch a scan anywhere on a Production page when no other input has focus and route it here. Do not break the existing scan flow under any circumstances; if in doubt, keep the old listener running alongside.

### 6.4 Production › Schedule

Mockup: `mockups/SITHUB 03 Production Schedule.png`

Gantt and Load on one page, since they are two views of the same plan.

- Toolbar: "Plan | Actual", range "1 day | 3 days | 4 days | 1 week", then the legend.
- "Actual" shows what really ran, using the timing report data that today feeds Insights › Timing › Gantt and Load.
- **Timeline by machine:** one row per machine with day columns. Raise the contrast substantially from today: solid bars with white labels. State is shown by colour **and** a symbol: check for on time, diamond for within 2 hours of cut off, triangle for late.
- **Load:** a table with one bar and percent per machine per day, cards, and booked until. Three levels: room under 70%, tight from 70%, full from 95%.
- Selecting a bar opens the job's details beside the timeline.

### 6.5 Production › History and Insights

Mockups: `mockups/SITHUB 04 Production History.png`, `mockups/SITHUB 05 Production Insights.png`

**History**

- Toolbar: "Finished jobs | Runs, planned vs actual", then the anomalies setting and the period control.
- "Finished jobs" is today's History view (KPI tiles, cards persoed per day, latest finished, compare with Power BI).
- "Runs, planned vs actual" is today's Insights › Timing › Runs: KPI tiles and the runs table. An anomaly is flagged in words under the job, in amber, not only by a red percentage.
- The "Read now", "Anomalies to Excel" and "Load reports…" actions move to the "⋯" menu. The report file paths belong in settings.

**Insights**

- Three reports as one segmented control in the toolbar: "What stands out" (today's Learned, specified in 6.15), "Notice given" (today's D+ due out), "Merge suggestions" (today's Optimisation).
- The stream switch in the header replaces the second Perso / Matching / Dispatch / All toggle. Offer "All" only on reports that support it today.
- One period control on the right replaces each report's own picker.
- Each report keeps its current content, restyled to the card and table rules.

### 6.6 Notebook, quick notes and the guide

Mockup: `mockups/SITHUB 09 Notebook.png`

- Header: "Notebook", "Mine | Team | Projects", "+ New page".
- Left tree: notebooks and sections with counts. "Unsorted" is marked "quick notes land here". "SITHUB guide" appears as a notebook marked "read only" containing the 22 guide pages. Editing controls are hidden for it.
- When "Unsorted" is selected, the right side shows: a quick note capture field, "Quick notes to file" (each with "Make a task", "Attach to a project", "Move to a section"), and the ordinary pages in the section.
- Opening an ordinary page shows the existing editor unchanged.
- "Update from vault…" (today on Library) moves to Notebook's "⋯" menu, available when the guide notebook is selected.
- Verify whether quick notes and notebook pages can share a section in the current data model. If they cannot, show quick notes as a virtual list at the top of Unsorted without migrating data, and report it.

### 6.7 Tasks

Mockup: `mockups/SITHUB 08 Tasks.png`

- Header: "Tasks", then saved view chips ("My tasks", "All open", "Standalone", one chip per personal list, "+ Save view"), then "Board | List" and "+ New task".
- Filter row: Overdue, Blocked, On hold, High priority as toggle buttons with counts, then "Project" and "Group" dropdowns, then the totals.
- **List layout:** grouped by status, each group a compact table: task (with subtask progress and a priority label where it matters), project or list, waiting on, due, owner. An overdue task gets an amber row. Long groups show a few rows then "Show N more". Groups can collapse.
- **Board layout:** today's board, with the status tiles removed because the columns already show the counts.
- **Details panel:** selecting a task opens the record panel described in 6.14.
- Keep the existing quick entry shortcuts (!high, @today, *weekly and so on) and drag to change status.

### 6.8 Capacity › By day

Mockup: `mockups/SITHUB 06 Capacity by day.png` (shown with the guide open)

- Header: stream switch, scenario selector, "Apply flex", generated time, Refresh, gear, "⋯".
- Tabs: By month, By day, Site, Headcount, Flex.
- Toolbar: month stepper, "Items | Capacity needed (÷ OEE)", "Split by priority".
- The sentence "Everything is done before its cut-off" becomes a status banner beside the two daily KPI tiles. Show it in amber with the reason when it is not true.
- "The day, hour by hour": the existing chart, with a clear legend and the cut off markers labelled so they do not overlap.
- "Campaigns": plain text rows, edited on selection.
- When the generated data is out of date, show that in amber next to Refresh, as today.
- Apply the same header, tabs and toolbar to By month, Site, Headcount and Flex without restructuring their content.

### 6.9 Reporting › Weekly report

Mockup: `mockups/SITHUB 07 Reporting weekly report.png`

- Header: week stepper, built time, Rebuild, "Prepare this week", gear, "⋯".
- Tabs: Weekly report, Data, Operations, OTD, Quality, EHS. "Data" holds today's Database (Source, KPI, Report tables) and Legacy Data.
- A four step strip under the tabs: Read source files, Check the figures, Write commentary, Save the A3. Each step shows its state. The "15 OTD report rows to check" warning becomes the state of step 2. Derive every state from what the app already knows; do not add tracking.
- Below: commentary on the left, A3 preview on the right, both always visible. There is no separate edit mode. Selecting a commentary box on the A3 opens its section on the left. Suggested lines keep their "+ Add" buttons, with a few shown and the rest behind a link.
- Changing a figure's colour or trend arrow by hand remains possible directly on the preview, as today.

### 6.10 CAPEX request

Mockup: `mockups/SITHUB 10 CAPEX request.png`

- The CAPEX list page keeps its content and gets the standard header.
- Opening a request goes to a full page instead of the popout: breadcrumb, title, status chip, then "One-pager", "Download IR pack" and "Withdraw" (or whichever approval actions apply to the viewer).
- A summary strip shows cost, payback, NPV, ROI and requester.
- Left: the 12 steps with a state each (done, check, to do). Right: the current step's form, with "Back" and "Next" naming the neighbouring steps.
- Replace the P1 / P2 / P3 badges with the words "Required" and "Important". Unmarked fields are optional.
- The "Step by step | Details" switch stays, placed in the step panel header.
- Permissions and approval logic are unchanged.

### 6.11 Modules not redesigned

Projects, Ideas, Forecast, Maintenance, SIM, Production › Dispatch, and the remaining Capacity and Reporting views were not reviewed in detail. For the trial, give them the shell and the page pattern only: standard header, settings behind the gear, export in "⋯", person dropdown removed in favour of the sidebar switch. Leave their content as it is.

### 6.12 Settings

Mockups: `mockups/SITHUB 12 Settings preferences.png`, `mockups/SITHUB 13 Settings accounts.png`, `mockups/SITHUB 14 Settings server.png`

Settings uses the standard page pattern with three view tabs.

**Preferences**

Three columns of cards:

- Left: **Appearance** (Follow Windows, Light, Dark as three visible choices), **Money** (currency symbol, and an "Edit rates" button opening the existing exchange rates editor), **Project charter template** (current state and "Upload .xlsx"), **My work** ("Export my work", "Import work…", with one line saying what is left out), **Shortcuts** (a read only list of the keyboard shortcuts).
- Middle: **Lists**. One editor serves three lists, chosen with pills: Idea areas, Project categories, Policy deployment. Columns: name, active, used by, remove. An add field sits under the table. "People and departments" is a link to the People page.
- Right: **Sidebar pages**. This replaces "Top bar" ordering. Pages are grouped under MY WORK and OPERATIONS, each with a drag handle, a shown checkbox, the open count, and up and down buttons for keyboard use. "Standard order" and "Hide rarely used" are kept.

Some of these cards are personal (appearance, sidebar, my work) and some change the site for everyone (lists, money, charter template). Proposed rule, to confirm with the owner: people without the "Change the setup" right see the site wide cards as read only. Do not loosen any permission that exists today.

**Accounts**

- A plain table: person, username, role, can use (a summary such as "All 9 modules" or "Everything"), last signed in, status. No checkboxes in the table.
- Selecting a row opens that account beside the table: role, training account, module presets as pills ("Basic only", "Production", "Quality", "Manager, everything"), the nine module checkboxes, the eight extra rights, then "Set a new password", "Deactivate" and "Remove account".
- "+ Add account" in the header opens the same panel empty, with person, username and first password fields at the top. There is one form, not a separate add form.
- The host account row is read only, as today.

**Server**

- "Shared SITHUB server": "Server log" and "Restart and update", with one line on what a restart does.
- "Server PC password": last checked date as a status, next reminder date and who receives it, the interval in weeks (0 turns reminders off), and "I have checked it".

**Team pack**

Remove the team pack card from the new interface. Because the site must behave as today with the trial toggle off, leave the underlying export and import code in place and reachable from the old interface. Do not delete it as part of this work.

**Not seen**

The General tab was only partly visible in the screenshots. Anything on it that is not listed above must be kept and placed in Preferences in the same card style, and reported.

### 6.13 Drill panel (analysis popouts)

Mockups: `mockups/SITHUB 15 Drill panel by customer.png`, `mockups/SITHUB 16 Drill panel by machine.png`

This replaces the centred "Production runs" popout and is the pattern for every popout that analyses a set of rows.

- **Container.** A panel that slides in from the right and covers most of the width, with the page dimmed behind it. One scroll area for the whole panel. Today's popout has separate scrollbars for the table, the chart and the window; remove those. Esc and "✕" close it.
- **Header.** The title, then the drill path as chips. It starts at "All runs". Opening a row adds a chip (for example a customer code), and removing a chip steps back out. On the right: "Open as a page" (a full page at a shareable address), the "⋯" menu (CSV export, copy link) and close.
- **Filter row.** The shared period control, "Group by" as a visible segmented control (Customer, Machine, Shift, then "More" for the remaining groupings), "Runs from" and "Compare with the period before".
- **KPI strip.** The six existing tiles, unchanged in content.
- **Table.** Nine columns by default: the grouped item, Cards, Share of cards (bar and percent), Runs, Hours, Cards/h, Avg run, Pace, Remakes, then a "›" button that opens the row. Sticky header, sortable columns with a visible sort mark, and a Total row.
  - "Measure" (Cards, Runs, Hours, Remakes) replaces "% bar shows". It changes the share bar, its column and the default sort together.
  - "% cards" is dropped because it duplicates the share. "% runs" and "% hours" appear as the share when their measure is chosen.
  - "Avg cards" and any other secondary column move behind "Columns".
  - A "Filter …" box above the table narrows rows as you type.
- **Outliers.** A value far from the overall figure gets an amber warning mark, and a row that looks like bad data gets an amber row with a short reason in words. Example: machine "678" shows 22 runs in 0.1 hours at 1,219% pace. Do not use red bars on every row, and do not show an anomaly as a green bar. Choose the thresholds from what the code already knows about anomalies, and report what you chose.
- **Over time.** Beside the table, always visible: one line per week with cards an hour as the bar and number, then pace. It follows the current filters and drill path.
- **Footer.** One line of definition. The longer explanation belongs in the guide.
- **Short tables.** With three or eight rows the panel simply ends sooner. Do not stretch rows or leave a tall empty table.

### 6.14 Record panel (single item popouts)

Mockup: `mockups/SITHUB 17 Task panel.png`

This replaces the task popout and is the pattern for viewing or editing one item. Apply it to tasks first. Projects and ideas should follow the same pattern later. CAPEX requests keep the full page in 6.10.

- **Container.** A right hand panel about 940px wide over the dimmed page. Header: where the item lives ("Tasks › no project"), "Open as a page", "⋯", close.
- **Title row.** The editable title and one primary action, "Mark done".
- **Left, the work:** Description, Subtasks, Notes. Each section takes only the height its content needs. The existing shortcuts stay (!high and @fri in subtasks, a line starting [ ] in a note becomes a subtask).
- **Right, properties:** one list of label and value: Status, Priority, Owner, Waiting on, Start, Due, Repeats, Project, Progress. A property with no value shows "+ Add" instead of a chip reading "none".
- **"Seen by"** is one line ("only you", or the names) with an "Invite" button. It expands to today's "Who sees it" detail when used.
- **Reminders, meetings and attachments** are three add buttons under the notes. Each becomes a section only once it has content. Dropping files or pasting a screenshot works anywhere in the panel.
- **Footer:** created line and "History".
- **"⋯" menu:** "Promote to a project", "Delete", "Copy link", and the two icon actions that sit at the top right of today's popout. Identify what those two icons do and keep both.

### 6.15 Production › Insights › What stands out

Mockup: `mockups/SITHUB 18 Insights what stands out.png`

Today this report is about twelve sections stacked on one long page. The new page has four areas and should fit one screen on a 1920 by 1080 display.

**Top strip**

- One "Plan accuracy" tile holds the three timing methods side by side (as set up now, learned speeds plus OEE, card by card), with the closest one marked and the button that applies it. This replaces three tiles and the amber banner.
- Then "Runs vs plan", "Set-up a run" and "Remakes".
- The run, card and day totals move to the header's freshness text. "N anomalies left out" sits next to the period control.

**Left: "What stands out"**

- Every finding as one short line with a type tag: Plan, Time, Customer, Cards, Machine, Quality. Pills above filter by type and show counts.
- The supporting numbers that today sit in brackets inside the sentence are left out of the line. They show in the table when the finding is selected.
- Findings that need attention are amber with a warning mark.
- A finding caused by an anomalous row (the machine "678" case) must say so, or be suppressed. Ask the owner which.

**Right: "Look closer"**

One panel with three modes, plus "Open in full", which opens the drill panel from 6.13 in the same state.

| Mode | Replaces today's sections |
|---|---|
| Breakdown, with a group switch: Customer, Machine, Shift, Weekday, Job size, Week | By shift, By job size, By machine, By weekday, By customer |
| Exceptions, with a switch between four lists | Cards that run unlike their kind, the jobs that ran long table, Remakes by customer, Late by customer and shipper |
| Tune the plan, with a count of waiting changes | Speeds by kind of card (with "Apply" per row and "Apply the N confident speeds"), Estimated OEE by customer (with "Apply") |

Selecting a finding switches the panel to the mode and grouping that explains it, and marks the rows involved. Example: "The morning shift runs 55% slower than the afternoon shift" shows Breakdown by Shift with Morning and Afternoon marked. You need a small mapping from each finding type to a mode, a grouping and the rows to mark.

Breakdown and the drill panel should be the same component at two sizes.

**Below: "Week by week"**

Always visible. Bars are cards an hour, with pace under each week. When a finding refers to specific weeks, mark them.

**Moved**

"Explode" and "Excel" go to the "⋯" menu. The small notes under each old table (shift start times, usual set up per machine) go to the guide.

Only Breakdown by Shift is drawn. Build Exceptions and Tune the plan in the same table style.

## 7. Accessibility and readability

- Body text at least 14px. Small labels at least 12px.
- Text contrast at least 4.5 to 1 against its background, including muted labels. White text on the magenta fill needs the darker magenta listed below.
- Never show state by colour alone. Pair it with a word or a symbol (on time, late, blocked, full).
- Use real buttons, links, inputs and labels so everything is reachable by keyboard. Icon only buttons need an accessible name.
- Visible focus outline on every control.
- Click targets at least 36px high, 44px for primary controls.
- No emoji as icons in the new shell. Use simple line icons or text.

## 8. Mockup colour values

Use the site's own tokens where they exist. These are the values the mockups used.

| Purpose | Value |
|---|---|
| Page background | `#13111c` |
| Panel | `#1c1829` |
| Raised panel (drawers, menus) | `#221d33` |
| Panel border | `#2c2540` |
| Control border | `#3a3152` |
| Strong border | `#5c4f7c` |
| Text | `#f1edf7` |
| Secondary text | `#cfc8de` |
| Muted text | `#b8b0cb` |
| Sidebar | `#4a0e36` |
| Sidebar inset | `#36092a` |
| Sidebar border | `#7a2a5c` |
| Accent fill (white text on it) | `#c4267f` |
| Accent line (active tab) | `#ff6fb5` |
| Link | `#ff9ccd` |
| Selected segment | `#3a2147` |
| Good | `#7fe0ae` |
| Warning | `#ffc46b` |
| Full or critical | `#ff9a6b` |
| Warning row background | `#33240f` |
| Timeline on time, near, late | `#24734f`, `#8a5a12`, `#a8323e` |
| Chart bars | `#4f7df0` |

Corner radius: 14px for panels, 10px for controls, 8px for small buttons. Panel padding about 16px by 18px. Gap between panels 18px.

## 9. Suggested phases

Stop after each phase for review.

0. **Survey and plan.** Map routes, shared components, theme tokens, search, the scan listener and where person filters live. Propose where the trial toggle sits. No code changes.
1. **Shell.** Trial toggle, sidebar, Mine / Everyone, Ctrl K palette, guide button with route mapping, quick note capture. All existing pages render inside the new shell unchanged.
2. **Page pattern components.** Header row, stream switch, view tabs, toolbar, period control, KPI strip, card, table, detail panel, "⋯" menu.
3. **Production.** Now, Schedule, History, Insights, scan field, settings gear.
4. **Tasks.**
5. **Home.**
6. **Notebook, quick notes, guide notebook.**
7. **Capacity, Reporting, CAPEX.**
8. **Remaining modules:** shell and pattern only.
9. **Panels.** The drill panel and record panel as shared components, then the "Production runs" popout and the task popout moved onto them.
10. **What stands out**, which reuses the drill panel's table.
11. **Settings.**

## 10. Placeholders and assumptions in the mockups

Do not treat these as specifications.

- The font is a stand in. Use the site's font.
- The hourly bars on the Capacity chart and the bar lengths on the Schedule timeline are approximate.
- "1 of 6 sections filled" and the per section states on Reporting are invented examples.
- The guide card text and its "For this view" section list are placeholders.
- "Alt N" is a suggested shortcut.
- Text in square brackets in a mockup marks where existing content goes.
- Notebook assumes quick notes can sit in the Unsorted section (see 6.6).
- The scan field assumes the scanner types into the focused field (see 6.3).
- Some sidebar counts and Home "Operations" lines assume the data is already available on the client.
- Settings: the Shortcuts card is new, "Edit rates" stands in for an editor that was not visible, and the read only rule for site wide cards is a proposal.
- Drill panel: the outlier thresholds and wording are invented, and "More" stands in for the groupings not shown.
- Record panel: the purpose of the two icons at the top right of today's task popout is unknown.
- What stands out: the type tags, their counts, the shortened sentences and the "15" on Tune the plan are illustrative. Derive them from the real findings.

## 11. What to report back after each phase

- What was built, with a screenshot of each changed page at 1440px and at about 800px wide.
- Anything from today's interface that has no home in the new layout.
- Any place where this brief conflicts with how the code works, with your recommendation.
- Confirmation that the site is unchanged with the trial toggle off.
