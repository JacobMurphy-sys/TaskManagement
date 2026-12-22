# SITHUB — notes for working in this repository

SITHUB (formerly CI Manager) is a Node/Express + SQLite app, run locally or as one shared server
with accounts. `npm test` runs the emoji check and the smoke test (`scripts/smoke-test.js`); run it before every commit
and don't pipe it in a way that hides its exit code.

## Keep the project timeline up to date (docs/)

`docs/` is the project's timeline on GitHub Pages (`docs/index.html`, data in `docs/data.js`).
It's part of the work, not an extra: whenever a change is something a user would notice — a new
feature, a new module, a visible fix, a change to how SITHUB is installed or run — add a pin to
`PINS` in `docs/data.js` in the same commit:

```js
{ id: 'short-id', date: 'YYYY-MM-DD', area: 'platform' | 'projects' | 'knowledge' | 'reporting' | 'production' | 'capacity' | 'look',
  title: 'Short title', text: 'One or two plain sentences.', points: ['optional', 'bullets'] },
```

- One pin per feature or update, not per commit; several commits on one thing share a pin (extend
  its `points`).
- A new stretch of work on one theme over several days gets a `PERIODS` entry (or extend `to`).
- Plain words, no customer names, file paths, figures or anything company-internal: the page may
  be public.
- The commits per day (`ACTIVITY`) are filled in by the Pages workflow at publish time; to see
  them locally run `node scripts/timeline-activity.js` (in a full clone).

### The blooper reel 🎬

`BLOOPERS` in `docs/data.js` is the hidden easter egg on the timeline (click the logo five times,
type "oops", or find the 🐞). When something goes memorably wrong or comic while working — a fix
that broke something else, a bug that came back, a misunderstanding, a name that changed again —
add a short, good-humoured entry: `{ date, title, text, lesson }`. Light-hearted, never at anyone's
expense, nothing company-internal.

## Update numbers and What's new (every release to the server)

Each release to the `server` branch is an **update** with its own number (1.1, 1.2, …; a big change of how SITHUB
works can start 2.0; a small fix on its own, a third number: 1.1.1). With every release:

1. Add an entry at the top of `RELEASES` in `docs/data.js`: `{ version, date, summary, pins: [...], also: [...] }` —
   `pins` names the `PINS` (by id) that went out in it (the pins dated since the last update that are on `server`;
   dev-only work such as SIM stays out), `also` the smaller visible changes, a line each. Plain words, as for pins.
2. Set `version` in `package.json` (and the two own entries at the top of `package-lock.json`) to `<update>.0` (a fix such
   as 1.1.1: as it is).
3. Give the user the announcement: `node scripts/changelog.js` prints the email (subject and body) to paste.

In SITHUB, ⋯ › What's new shows every update with **Copy for email**, and people see a note once after an update.
The smoke test checks the numbers match and every named pin exists.

### Dev-only work: left out of every release unless the user says otherwise

These stay on `dev` (and `redesign`) and are **not** taken into a release to `main` / `server` by default, even when the
user says "release what's on dev". Releases pick dev's commits across one by one (main's history is a straight line)
and leave these out, along with their parts of shared files (README rows, pins, mentions):

- **SIM** (the daily briefing): `src/sim.js`, `src/simauto.js`, `public/sim.js`, `public/simsvg.js`, its pins and README.
- **Panel Home (trial)**: `public/panels.js`, its README row ("Panel Home (trial)") and mentions ("the meetings panels").
- **Breakaway** (a portable copy of chosen modules, `plans/breakaway.md`): `src/breakaway.js`, the copy-wide module
  limit (`ONLY_MODULES`, the copy's name and tag in `src/config.js`, `src/edition.js`, `src/accounts.js`), the Breakaway
  card, its pin (`breakaway`) and README section; first commit 71113d6. Its way back for Maintenance (export on a copy,
  import on the server, number blocks; commits b81deb7, 40699e7) also reaches into shared files: `src/wayback.js`, the
  `uid` columns and deletion triggers on the maintenance tables and the `breakaway_*` tables in `src/schema.js`, the
  number-block check in `insertRow` (`src/api.js`), and the copy's accounts in `src/accounts.js` — leave those hunks
  out of a release too (the list is in `plans/breakaway.md`, "Built: Maintenance's way back").

A later commit that builds on one of these stays out with it. Say what was left out when reporting a release.

## Branches: dev and live

- **`main` is live**: the shared server installs from it and pulls it every night, and the timeline publishes from
  it. Never push to `main` unless the user asks for a release; never commit work in progress there.
- **`dev` is where work happens: commit and push to `dev` by default** (`git push -u origin dev`), whatever branch a
  session was started on. Features are finished and tested there, then merged into `main` only when the user
  explicitly asks to merge into live (a pull request from `dev` to `main`, or a merge).

### The `redesign` branch (the new layout) and its own conversation

- **`redesign`** holds the new layout (the per-person "New layout (trial)"): its own files are `public/nl-*.js`,
  `public/nl.css` and `plans/redesign/`. Those are changed only on `redesign`, never on `dev` or `main`.
- The two streams are worked in **separate conversations**: the dev conversation does everyday work on `dev`; the
  redesign conversation does the new layout on `redesign`. Each stays on its own branch.
- `dev` flows into `redesign` (the redesign conversation merges it in), never the other way, until the user decides
  the new layout is ready to go live. A core change the new layout needs (app.js, shared helpers) is made on `dev`
  and merged across; say so when it happens so the other conversation knows.

### Feature parity: every dev change is carried into the new layout, in parallel

The new layout must do everything the current one does (laid out its own way). So **every change a user would
notice, made on `dev`, is also checked in the new layout, at the same time**:

- When the dev conversation has pushed such a change, it starts a **background subagent** for the parity work (the
  dev work carries on meanwhile). The subagent works in its own worktree of `redesign` (never the dev checkout):
  1. merge `origin/dev` into `redesign`;
  2. run the app with the new layout switched on (the per-person "New layout (trial)" preference) and use the
     change there: does it show, does it work, does it sit right in the new layout's page pattern;
  3. if not, adapt the new layout's own files (`public/nl-*.js`, `public/nl.css`) so the feature is there and fits,
     without changing what the feature does; follow `plans/redesign/plan.md` and `brief.md`;
  4. add a row to `plans/redesign/parity.md` (the dev commit, what changed, "works as is" or what was adapted);
  5. `npm test`, commit, and push `redesign` (fetch and merge first if it moved).
- Changes no one would see (tests, scripts, docs) need no parity step. If the new layout can't carry a change
  without a design decision, the subagent writes it in `parity.md` as **open** and the dev conversation tells the
  user, so it's settled in the redesign conversation.
- The dev conversation reports the parity result in the same reply as the dev change ("in the new layout: works as
  is" or what was adapted, or what's open).

### The `server` branch (the office server)

- **`server`** is what the office server runs: **live (`main`) plus what hosting it needs** — `node_modules`
  committed (so GitHub's zip of the branch is the whole app; the server keeps its own `runtime\node.exe`), no
  self-updating (`server-run.bat` only keeps it running; an update is the branch's zip copied in by hand, then
  Settings › Server › Restart), the timeline served by SITHUB. Work on that goes to `server`, not `dev`, so local
  installs (`dev`, `main`) stay as they are.
- **After each release to `main`, merge `main` into `server`** (a merge, never a rebase), then on `server`:
  - if `package.json` or `package-lock.json` changed: `rm -rf node_modules && npm ci --omit=dev --omit=optional`
    and commit `node_modules` (production packages only; the optional ones are native, for other platforms);
  - refresh the timeline's commits per day (`node scripts/timeline-activity.js`, in a full clone) and commit it;
  - `npm test`, push. The user then downloads the branch's zip and copies it onto the server.
- Releasing to `main` never takes anything from `server`, unless the user asks for a piece of it.

## Plans on hold

`plans/` holds plans agreed with the user but not built yet (what's decided, what's still open). Read the
relevant one before picking a topic back up, and update it as decisions are made.

## House rules

- **No new emoji, except on the top bar.** Nothing people see gets an emoji: not tab or page names, headings, buttons,
  labels, markers, messages, toasts, exports, emails or the timeline's text. Use words instead (*Excel*, *PDF*, *Next:*,
  *What's new*). The one exception is a page's icon on the top bar. The ones already there stay, but don't copy them
  into new work. `scripts/emoji-check.js` (run by `npm test`) fails on any emoji beyond `scripts/emoji-baseline.json`;
  code comments don't count. After removing emoji, or for a new top-bar icon, run `node scripts/emoji-check.js --update`.
- Don't commit company data or paths: `cimanager-defaults.json` and example files stay local.
- Display name is SITHUB (SITHUB Offline for a computer's own copy from `main`, SITHUB + a Dev tag on `dev`: `src/edition.js`, each in its own colours; the server keeps the original ones); internal names (the `CIManager` folder, `cimanager-*.json`,
  `CIManager-Setup.bat`) are kept so existing installs keep working.
- Keep the README in step with user-visible changes.
- When telling the user about a change you pushed, end with how it takes effect:
  **🔄 Refresh fix** — only browser files changed (`public/`): once the code is pulled, Ctrl+F5 shows it, no restart;
  **🔁 Full update fix** — server code, the database, settings or packages changed (`src/`, `package.json`, …):
  the server must take the update and restart (`update.bat`, or the shared server's nightly update).
