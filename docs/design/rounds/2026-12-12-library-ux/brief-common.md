# Design round: Library collections · UX · 4 directions

**Target.** How the owner manages Conduit's **Library**: named **collections** of folders and files on
this computer that agents read through Conduit's tools (read-only), including agents running on the
owner's other linked computers. The owner rejected the first built version: the UX felt wrong as a
whole, not in details. This round is about structure and flow only, in grayscale wireframes.

## The product facts (what exists; how it looks is yours)
- A **collection** has a name (e.g. "Skills", "Notes", "Home repo") and one or more **sources**: a
  folder or a single file on this computer, each with its own name (default: the folder's name).
- Each source can have **excludes** (glob patterns). Some things are never shared, whatever the owner
  does: credentials and secrets (`.env*`, keys, `~/.ssh`), `node_modules`, `.gitignore`d files. Binary
  files are listed but never read. Adding `~/.ssh` or `~/.codex` is refused ("Conduit never shares
  credential folders"). Adding the home folder itself is allowed after a warning with the file count.
- Agents see files as `<collection>/<source>/<path>`, never the real path. Agents can browse, search
  and read; never write.
- **Who can read is decided by role, and roles live in Settings › MCP › Roles** (owner decision,
  2026-12-12; do not move it). Built-in roles: **Lead, Worker, Observer**; the owner may add custom
  roles (e.g. "Reviewer"). Every session gets a role: sessions on this computer by session/agent
  rule; sessions on a linked computer get that computer's role. Guests (other people's computers)
  never read the Library. A role either can or can't read each collection.
- Computers: **this computer (Awby)** holds the Library. **TimePlay Laptop** is linked; its sessions
  run as **Worker** today.
- Conduit records each read in Activity (who read what, when, and refusals).

## Read
- `docs/UX.md`: all of it, especially §2 users (the owner: expert, dictates, uses the mouse), §3
  interfaces, §8 words, §9 rules ("Undo over confirm", "Dense is fine; noisy isn't", feel like VS
  Code / Apple / Notion).
- The product, read-only, for real names and copy: `webview/components/settings-page.tsx`,
  `webview/components/mcp-section.tsx`, `webview/components/permissions-roles.tsx`,
  `webview/components/permissions-role-drawer.tsx`.
- The kit: `docs/design/kit/wireframe.css`.

## Do not read
`docs/specs/`, `docs/plans/`, `docs/design-handoff/`, `webview/components/library-*`,
`webview/library-*`, any `design/reference/` or `.autoloop/` folder, `/home/namemenima/projects/.wt/`,
other designers' folders in this round, and git history. You are designing fresh.

## Draw: 4 moments, the same for every designer
Each is a full 1440×900 window with real content, never placeholder text. Settings is a page that
takes the centre (and may use the right region); the left sidebar stays as it is.
1. **Arriving.** The owner opens the Library. It already has three collections: **Skills** (sources
   `~/.claude/skills`, `~/projects/nimbus-skills`, 214 files), **Notes** (`~/notes`, 1,180 files),
   **Home repo** (`~/projects/home`, 96 files, with `drafts/**` excluded). Skills is readable by Lead
   and Worker; Notes by Lead only; Home repo by Lead and Reviewer. At a glance: what each holds and
   who can read it.
2. **Making one.** The owner creates a new collection "Design refs" from `~/projects/conduit/docs/design`
   and the single file `~/projects/conduit/docs/UX.md`, and excludes `rounds/**`.
3. **Giving access.** The owner wants agents on TimePlay Laptop (Worker) to read **Design refs** too,
   but still not Notes. Show the path from the Library to where that's set, and setting it.
4. **Checking what an agent sees.** Before trusting it, the owner checks exactly what a Worker can
   read. `~/notes` was moved, so Notes' source is **missing**; show that problem and its fix too.

## Rules for drawing
- Copy `docs/design/rounds/2026-12-12-library-ux/frame.html` into your folder for every screen, and
  change its stylesheet link to `../../../kit/wireframe.css`.
- **Free regions:** the centre and right regions (the unmarked blocks between the sidebar and the
  status bar), and the `wf-body` column widths. You may add overlay elements inside `.wf-frame`
  (after the status bar) using `wf-overlay`, `wf-scrim` and absolute positioning. The **topbar,
  sidebar and statusbar** are locked and must stay byte-identical.
- Use only `wireframe.css` classes (`wf-*`, `is-*`). Inline styles for layout only. No `<style>`,
  other CSS, fonts, images or SVG.
- `python3 docs/design/tools/kit-lint.py --frame docs/design/rounds/2026-12-12-library-ux/frame.html <your screens>` must pass.
- At most one `wf-note` per screen, naming the mechanism in play. Notes are hidden with `body.wf-clean`.

## Deliver to `docs/design/rounds/2026-12-12-library-ux/<your folder>/`
- `screen-1.html` … `screen-4.html`
- `shots/screen-1.png` … `screen-4.png` at 1440×900, clean (`wf-clean` on body for the shot)
- `README.md`, at most 12 lines: your mechanism in two lines, one line per screen, any decision the
  owner should know.

## Check before finishing
Render every screen headless and look at each image; fix unreadable, overlapping or clipped text.
- Serve with `python3 -m http.server <your port> --bind 127.0.0.1` from the repo's `docs/` folder
  (run it in the background; note its PID and stop only that PID afterwards).
- Use `playwright-cli -s=<your folder name> …` (headless by default): open the URL, `resize 1440 900`,
  `screenshot`, then `close`.
- **Apps tested on this machine stay hidden.** Never open a visible browser window, never launch the
  Conduit app, never kill processes by name. Don't commit or touch git. Don't launch any agents.
- Be quick: this is a fast round. Aim for clear structure over polish.
