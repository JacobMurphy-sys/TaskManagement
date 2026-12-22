# Plan: Breakaway — a portable copy of chosen modules

**Status: the one-way breakaway is built (on dev, 22 December 2026); Maintenance's way back is not.** Agreed 22 December 2026. Replaces `maintenance-copy.md` (kept for its background).

## What's wanted

From the main (server) SITHUB, an admin **breaks away** one or more modules into a folder. The folder is copied to a
laptop and runs there as a local SITHUB with only those modules. For example: a Maintenance copy for a laptop on the floor.

## Decided

- **Breakaway is one-way, for any module.** The copy starts from the server's data for the chosen modules and from then
  on lives its own life. Nothing goes back, except for Maintenance (below).
- **Maintenance has a way back: a file.** On the laptop copy, *Export changes* writes a data file; it's put on a shared
  drive and imported into the main SITHUB, which **updates its data from it**. No live sync, no network link needed.
- **One codebase.** The copy is the same SITHUB code (the `server` branch's self-contained folder: the app, its packages
  and its own Node.js), with a setting that switches on only the chosen modules (and the basic pack). Not a separate app.

## How the breakaway would work (proposed)

- **Settings › Server › Breakaway** (admin): tick the modules, pick a folder (or get a zip). SITHUB writes:
  - the app folder (as the `server` branch zip) with `runtime\node.exe`;
  - a data folder with a database holding only what those modules need: built like the training copy (a copy of live,
    then everything else emptied), plus the data the modules rely on (for Maintenance: its tickets, parts, stock changes,
    inventory lists, the machine list, the contacts and accounts it names);
  - `.env` with the data folder beside it (so the whole folder is portable), the modules to show, and the copy's name
    (e.g. *SITHUB Maintenance (portable), broken away 22 Dec from …*);
  - a start shortcut / `start.bat`.
- The copy shows which server it came from and when, so an import can check it's the right one.
- Updating a copy: as the server is updated (the new zip copied over it, its data folder kept).

## Built: the one-way breakaway (dev, 22 Dec 2026)

Code: `src/breakaway.js` (the copy), the copy-wide limit in `src/accounts.js` (`ONLY_MODULES`), `src/config.js`,
`src/edition.js` (`SITHUB_NAME`, `SITHUB_TAG`), the card in `public/accounts.js` (`breakawayCardHtml`), API
`GET/POST /api/server/breakaway`. Tested in `scripts/smoke-test.js` (a Maintenance copy made, its database checked and
the copy started on its own port).

Decisions made while building (open to change):
- **The copy-wide limit** is `ONLY_MODULES=maintenance,ci` in `.env`: on top of each account's modules, for everyone,
  accounts on or off. Other modules' pages and top-bar links are hidden and their API refused ("isn't part of this copy").
  The public forecast upload link is off in a copy without Forecast; Planning's shared setup isn't taken without Prod
  Management.
- **Where:** Settings › Accounts & server › *Server: Breakaway*; needs the Server right (accounts off: only on the server
  itself). A copy doesn't offer it again (it shows *Server: this copy*: from where and when).
- **The folder:** the running app's own folder copied (async, so the server keeps answering), leaving out `.git`, `.github`,
  `.claude`, `.env`, `data`, `backups`, `logs`, `plans`, the shared paths file and shortcuts; `runtime\node.exe` comes
  along if the app has one, otherwise (on Windows) the `node.exe` running the server is copied into `runtime\`. Beside it:
  `data\taskmgr.db`, `.env` (`DATA_DIR=data`, `ONLY_MODULES`, `PORT` (3010 by default), `HOST=127.0.0.1`,
  `AUTO_UPDATE=0`, `SITHUB_EDITION=offline`, `SITHUB_NAME` (e.g. *SITHUB Maintenance*), `SITHUB_TAG=Portable`,
  `BROKEN_AWAY_FROM` (the server's computer name), `BROKEN_AWAY_AT`, `BROKEN_AWAY_ID` (the server's install id, for a
  future import to check) and `Start SITHUB.bat` (bundled Node.js, else the laptop's). A zip download isn't built yet.
- **The database** is built in a worker thread: `VACUUM INTO`, then every table emptied except the kept ones, then
  `VACUUM` (so the emptied rows are gone from the file, not just hidden). Kept for every copy: `settings`, `lookups`,
  `name_lists`, `name_list_items` (contacts), `areas`, `accounts` (as they are). The audit history is kept only for the
  module's own tables. The copy gets its own `install_id`. Links to emptied tables are cleared (a ticket's project).
- **Mapped modules** (only these are offered): **Maintenance** (`maint_issues`, `maint_parts`, `maint_stock`, the machine
  lists `plan_machines` and `plan_otto_machines`, and the data folder's `maintenance\` with the ticket form) and
  **Continuous Improvement** (`ideas`, `idea_notes`). Not offered yet: Management (projects are everyone's own work),
  Prod Management, Quality, Despatch, Forecast (they read the network's files or the planner's data), Archive, Admin.
- The Library and everyone's own work (projects, tasks, notes, meetings, messages, the Notebook, calendars, Home panels)
  are left out; sessions too.

Still open from this part: **sign-in on the laptop** (accounts are copied as they are, so a copy from a server with
accounts asks for the same usernames and passwords; nothing else decided); a zip download instead of a folder on the
server; mapping the other modules.

## Maintenance's way back (proposed)

- **The export file carries:** machine tickets, parts, every stock change, the inventory lists and machine list, with
  when each was made and last changed and by whom, and deletions. Each record keeps an id that is the same in both
  copies (given when it's made), so the server recognises what it already has.
- **Stock changes are only ever added, never overwritten:** the import adds the changes it hasn't seen and works the
  stock out from them, so takings on the laptop and on the server both count.
- **Tickets and part details:** what changed on the laptop since the breakaway (or the last import) updates the server's
  record.
- **The import shows a preview first** (new, updated, unchanged, and anything also changed on the server since) and
  writes nothing until confirmed. Importing the same file twice changes nothing.

## Decided for Maintenance's way back (22 December 2026)

- **Numbers: a block set aside.** At breakaway the server reserves a block of MNT- and INV- numbers for the copy
  (e.g. MNT-5000 to MNT-5099); the laptop numbers new tickets and parts from its block, so what's printed on the laptop
  (shelf cards, paper forms) keeps its number for good. The server never gives out a number from a reserved block.
- **Changed on both sides: the laptop wins, and it's listed.** The import applies the laptop's change and lists every
  record that had also changed on the server since the breakaway (or the last import), for someone to look at.
- **Sign-in: only Maintenance people.** A copy brings only the accounts that have the Maintenance module (with their
  passwords); nobody else can sign in on the laptop. (The built breakaway still copies every account: to change.)

## Still to decide

- **Can the copy be broken away again** from the server later (a fresh copy), and what happens to a laptop copy that
  hasn't been imported yet?
- **A block running out:** how big a block, and what the laptop does when it's used up (a new block needs the server).
- **Which other modules make sense to break away:** Maintenance is fairly self-contained; Prod Management reads many
  network files and would be little use away from them.

## Effort (estimated)

- Breakaway, one-way, any module: about 2–4 days (the most work: listing what each module needs to come along).
- Maintenance's export and import: about 1–2 weeks (stock changes, numbering, preview, files attached to tickets).

## Notes

- Windows only (the bundled Node.js is the Windows build).
- A copy holds real company data on a laptop: only the chosen modules' data goes into it.
