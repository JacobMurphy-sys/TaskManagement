# Plan: Breakaway — a portable copy of chosen modules

**Status: agreed, not built** (22 December 2026). Replaces `maintenance-copy.md` (kept for its background).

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

## Still to decide

- **New tickets and parts on the laptop: their numbers.** MNT- and INV- numbers come from one list for the site. A copy
  can't take numbers from the server while it's away. Options: the laptop gives temporary numbers (e.g. `MNT-L-0001`)
  and the server gives the real ones on import (printed shelf cards would then change); or the server sets aside a block
  of numbers for the copy at breakaway (cards keep their numbers).
- **A record changed on both sides** since the breakaway: does the laptop's change always win ("updating any data based
  on the import"), or is it listed for someone to check?
- **Can the copy be broken away again** from the server later (a fresh copy), and what happens to a laptop copy that
  hasn't been imported yet?
- **Sign-in on the laptop:** its own accounts (copied from the server, the people Maintenance names), or open to whoever
  has the laptop.
- **Which other modules make sense to break away:** Maintenance is fairly self-contained; Prod Management reads many
  network files and would be little use away from them.

## Effort (estimated)

- Breakaway, one-way, any module: about 2–4 days (the most work: listing what each module needs to come along).
- Maintenance's export and import: about 1–2 weeks (stock changes, numbering, preview, files attached to tickets).

## Notes

- Windows only (the bundled Node.js is the Windows build).
- A copy holds real company data on a laptop: only the chosen modules' data goes into it.
