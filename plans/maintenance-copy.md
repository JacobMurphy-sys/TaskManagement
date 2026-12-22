# Plan: a separate Maintenance copy of SITHUB

**Status: replaced by `breakaway.md`** (22 December 2026): the Maintenance copy is now broken away from the main SITHUB
(a portable folder), and its changes come back to the server by an export file. Kept here for its background.

## What's wanted

Maintenance (machine tickets and the spare parts inventory) runs as its own, self-contained copy of SITHUB, for the
maintenance team, while main SITHUB still shows all of Maintenance. The two are kept in step by exporting and importing
files.

## Decided

- **One codebase, a Maintenance edition.** The same SITHUB code, installed separately with its own database, with only
  Maintenance and the basic pack switched on (SITHUB's edition mechanism). Not a separate application.
- **The Maintenance copy is where new parts are registered** (and new machine tickets), so it alone gives out INV- and
  MNT- numbers. Numbers printed on shelf cards and paper forms can never clash.
- **Main SITHUB receives updates.** The Maintenance copy exports; main SITHUB imports, replacing its maintenance data
  with the latest. One source of truth: nothing to merge, nothing to conflict.
- **Main SITHUB still shows everything:** the inventory, the week strip, Review week, Report (PDF and Excel), machine
  tickets and the full history. Adding parts is switched off there, with a note saying where to add them.
- **The way back is a restore.** If the Maintenance copy is lost or reinstalled, it can be filled again from main
  SITHUB's latest copy, which holds everything, every stock change included.

## Still to decide

- **In main SITHUB, is Maintenance view-only?** View-only keeps updates strictly one way. If people there can still
  change stock or tickets, those changes have to go back to the Maintenance copy: a two-way merge (below).
- **Automatic or by hand?** Files exchanged by hand work anywhere; if the two copies can reach each other on the network,
  the same export and import could run on a schedule.

## What the export file carries

- Machine tickets, parts, every stock change, the inventory lists (machine groups, sources, categories) and the
  machine list (so both offer the same machines).
- When each record was made and last changed, and by whom.
- Deletions (so a deleted part doesn't come back).

## If main SITHUB may make changes too (two-way)

- Stock changes are only ever added, never edited: an import adds the ones it hasn't seen (each needs an id that is the
  same in both copies), and a part's stock is worked out from its changes, so changes made in both copies all count.
- Tickets and part details: the latest change wins, field by field where possible; anything changed in both since the
  last exchange is listed after the import for someone to check.
- An import shows what's new, updated and in conflict before anything is written.

## What the Maintenance copy needs of its own

- **Machine list:** today it comes from Production's machines; the Maintenance copy keeps its own (and sends it across).
- **People:** its own accounts and contacts (owner, reported by).
- **Improvement project link** on a ticket: only meaningful in main SITHUB; the Maintenance copy shows it as plain text.
- Backups, and the usual install and nightly update, as for any SITHUB server.
