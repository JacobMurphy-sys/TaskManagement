# Feature parity: dev changes in the new layout

Every change a user would notice, made on `dev`, is checked in the new layout too (CLAUDE.md, "Feature parity").
One row per change, newest first. **Status**: *works as is* (nothing to do), *adapted* (the new layout's files were
changed so it fits), or **open** (needs a design decision in the redesign conversation).

| Date | Dev change | Status | In the new layout |
|---|---|---|---|
| 2026-12-17 | Smoke test uses its own database (b951726) | not needed | Test-only: nothing a user sees. |
| 2026-12-17 | Work order window: "Also looked in" line (7e38393) | works as is | The work order window is the same window in both layouts; the line shows under its name. |
| 2026-12-17 | Long help shortened as the page draws, no jumping (5e8bcc7) | works as is | Core; checked on CAPEX's tabs and six other pages with the new layout on: no frame with the full text. |
| 2026-12-17 | Library videos play their .vtt captions (1166500) | works as is | Library pages render the same; captions shown on the redesign demo. |
| 2026-12-16 | Library keeps %% in inline code; closing a Maintenance issue makes it 100% (1ca2bc5) | works as is | Rendering and saving are shared; nothing layout-specific. |
| 2026-12-16 | Search finds Maintenance tickets and spare parts (21e1e7c) | adapted | Ctrl K (the new layout's search) got a Maintenance group with tickets and parts (bee14ea). |
