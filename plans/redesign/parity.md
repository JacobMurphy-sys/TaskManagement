# Feature parity: dev changes in the new layout

Every change a user would notice, made on `dev`, is checked in the new layout too (CLAUDE.md, "Feature parity").
One row per change, newest first. **Status**: *works as is* (nothing to do), *adapted* (the new layout's files were
changed so it fits), or **open** (needs a design decision in the redesign conversation).

| Date | Dev change | Status | In the new layout |
|---|---|---|---|
| 2026-12-17 | Boards: grab the background and drag to move a wide board (3f15a53) | works as is | The new layout's My lists board, Board (status) and Team board are today's `.tboard`, so the same code reaches them: pressing on a list's heading or between cards and dragging moves the board sideways and the page (`#main`, or the page on the status board) up and down, with the grab hand; a card still drags into a list, buttons and task titles still click, and the release after a drag opens nothing. |
| 2026-12-17 | Tasks: Hide menu for projects, departments and people, with a Hidden line (7ee38e2) | adapted | The new layout's Tasks page draws its own list and board, so `nl-tasks.js` now runs its tasks through the same Hide filter: the Hide menu sits in the filter row after Group, the "Hidden: ... Show all" line under it in the head, and the menu reopens after each tick. All and My tasks (list and board) hide people, departments and No owner; a list's chip (list layout) also offers its projects; a list's board (today's My lists board) has no Hide, as today. The view chips' counts stay the totals; the filter counts and the totals line follow what's shown. |
| 2026-12-17 | Smoke test uses its own database (b951726) | not needed | Test-only: nothing a user sees. |
| 2026-12-17 | Work order window: "Also looked in" line (7e38393) | works as is | The work order window is the same window in both layouts; the line shows under its name. |
| 2026-12-17 | Long help shortened as the page draws, no jumping (5e8bcc7) | works as is | Core; checked on CAPEX's tabs and six other pages with the new layout on: no frame with the full text. |
| 2026-12-17 | Library videos play their .vtt captions (1166500) | works as is | Library pages render the same; captions shown on the redesign demo. |
| 2026-12-16 | Library keeps %% in inline code; closing a Maintenance issue makes it 100% (1ca2bc5) | works as is | Rendering and saving are shared; nothing layout-specific. |
| 2026-12-16 | Search finds Maintenance tickets and spare parts (21e1e7c) | adapted | Ctrl K (the new layout's search) got a Maintenance group with tickets and parts (bee14ea). |
