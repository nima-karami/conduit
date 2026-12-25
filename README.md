<div align="center">

<img src="assets/icon.png" alt="Conduit" width="104" height="104" />

# Conduit

**An agent-agnostic, multi-agent terminal dashboard.**

Run several CLI agents — Claude Code, Codex, Gemini, Aider, or any command-line tool — side by
side in **real embedded terminals**, grouped into Spaces, with git, review and an editor built in.

<p>
  <a href="https://github.com/nima-karami/conduit/actions/workflows/verify.yml"><img alt="CI" src="https://github.com/nima-karami/conduit/actions/workflows/verify.yml/badge.svg?branch=main&event=push" /></a>
  <a href="https://github.com/nima-karami/conduit/actions/workflows/verify.yml?query=event%3Aschedule"><img alt="Nightly checks" src="https://github.com/nima-karami/conduit/actions/workflows/verify.yml/badge.svg?event=schedule" /></a>
  <img alt="Version" src="https://img.shields.io/github/v/release/nima-karami/conduit?label=version&color=d9775c" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-4c8a6b" />
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux-3a3f4b" />
  <img alt="Built with" src="https://img.shields.io/badge/built%20with-Electron%20%C2%B7%20React%20%C2%B7%20TypeScript-2b3440" />
</p>

</div>

> **Status:** early but functional, Windows and Linux releases (`v0.82.3`). Conduit is also an
> experiment in agentic development — see [How this project is built](#how-this-project-is-built).

## Why

Most agent tooling assumes one agent in one window. Conduit runs the actual agent CLIs, each in a
real terminal, using **your own auth** — no billing middleman, no chat pane on top of the terminal.

## Features

- **Sessions and Spaces** — group terminals into Spaces, sort and filter the sidebar, and
  see what each reporting agent is doing. Move sessions between windows without restarting.
  Helper sessions sit under their lead. Select several rows to move, relaunch or close them.
- **Launchers** — Conduit detects shells and the `claude`, `codex`, `cursor-agent`, `gemini`,
  `aider` and `opencode` commands on your PATH. Save another command as a custom launcher.
  Set a role brief at launch and attach extra folders. Claude Code receives launch-time
  folders through `--add-dir`. Files, search, Changes and Review cover the session's folders.
- **Terminal lifecycle** — the background service keeps agents running across app quits
  and updates. Use **Quit and stop all agents** to stop them. Exited sessions keep their
  output, and recent scrollback survives restart. Relaunch can resume a saved Claude Code or Codex conversation. Both support syncing
  conversation names with Conduit.
- **Terminal tools** — find in scrollback, search files for selected text, and open detected
  paths, URLs and commits from output. Drop files to insert paths, or paste or drop images
  into local and linked terminals. Use Ctrl+Backquote to leave terminal focus for app shortcuts.
- **Needs you and Messages** — answer agent questions, review drafts and approve requests
  without opening the terminal. Send messages and files to agents, and mark yourself Away
  from the status bar. Use the session bar to schedule a message, send it now or cancel it.
  Claude Code and Codex can resume after supported usage limits, even with the app closed.
- **Links** — connect your own machines over SSH to view remote sessions. Grant Drive
  permission to control them. Browse and edit remote files and review remote Git changes.
  Set up Conduit and agent CLIs on a Linux machine over SSH. Invite a guest, share individual sessions or a whole Space
  (including future sessions), and exchange messages and files.
- **Files and editor** — create, rename, copy, move and trash files in the Files tree.
  Undo supported file operations.
  Drag files or folders out to other apps, or into another Conduit window to import copies.
  Use Monaco with split tabs, breadcrumbs, quick open and find in files. Reopen closed tabs
  in their original session and split, and use Back and Forward to revisit editor locations.
  See Git blame and change markers in the editor.
- **Code navigation** — Go to Definition, Implementations and References for TypeScript
  and JavaScript are built in. Go, Python, Rust, C/C++ and C# use optional language servers.
- **Git and Review** — switch branches, browse the commit graph and compare working changes,
  commits or ranges across repositories. Stage, unstage or discard working changes by file
  or hunk. Search the diff and mark files reviewed. Toggle whitespace handling and inline or side-by-side diffs. Send line notes to
  an agent. Compare images with linked zoom and pan, Swipe, Onion or A/B.
- **Viewers** — read Markdown with outlines, math and zoomable Mermaid diagrams, preview
  local HTML, open web pages in-app, and view PDFs, images and highlighted logs. Copy an open image from its
  context menu.
- **Board, Canvas and plans** — use the command palette to open the Board or Canvas. Link
  sessions to Board cards or start one from a card. Use Canvas for architecture diagrams
  and review proposed changes before applying them. Open `.conduit/plans/*.md` to edit
  interactive plans with live TypeScript blocks and Mermaid diagrams, or send block comments
  to an agent.

See the [changelog](./CHANGELOG.md) for release details.

## Install

Download the Windows installer or the Linux x64 `.deb` or AppImage from
[GitHub Releases](https://github.com/nima-karami/conduit/releases). These builds support
updates from Settings › About. The Apple silicon Mac build is self-signed and meant for the
maintainer's own Macs, so macOS warns about it and it is unsupported for anyone else. See
[Signing on macOS](./docs/MACOS-SIGNING.md).

Put Git on your PATH. Bulk Git actions that pass a list of files require **Git 2.25+**.

On Windows and supported Linux file managers, **Open in Conduit** lets you send files or
folders to Conduit and choose a session in the picker. The GNOME Files context menu needs `python3-nautilus`.
You can also pass a file or folder path as a positional argument to the app. On Windows, the taskbar
Jump List also offers **Stop all agents** (the `--stop-all-agents` launch action).

### Language servers (optional)

Install a server to enable code navigation for that language. Servers run project tools, so each
folder asks for **Workspace Trust** first.

| Language | Install |
|----------|---------|
| Go | `go install golang.org/x/tools/gopls@latest` |
| Python | `pip install basedpyright` |
| Rust | `rustup component add rust-analyzer` |
| C/C++ | `winget install LLVM.LLVM` (Windows), `sudo apt install clangd` (Debian/Ubuntu), or `brew install llvm` (macOS) |
| C# | `dotnet tool install --global csharp-ls` |

## Configuration

- **General** — choose the default launcher, session restore and relaunch behavior,
  close confirmations, OS open prompts and file-manager integration. Set live working-directory
  tracking, the Changes view, notifications, auto-resume and reduced motion.
- **Appearance** — choose Aero, Aero Dark or Neon. Adjust fonts, density, backgrounds
  (including a custom shader), surface color and opacity, and file icons. Set editor wrap,
  minimap, change markers and the default HTML view. Auto save is off by default and can
  run after a delay, on focus change or on window change.
- **Shortcuts** — change app bindings. The command palette also exposes commands for layout,
  navigation and session switching.
- **MCP, Links and Skills** — manage agent permissions and installations, linked people
  and machines, and bundled agent skills. Install skills for your user or a project where
  supported.
- **Library** — share folders and files on this computer with agents, read-only, including
  agents on your other machines. Group them into collections, see exactly what agents get
  (secrets and binaries are never served), exclude items, and view the Library as a role.
  Which roles read which collections is set in **MCP › Roles**.
- **About** — check for updates, read release notes, set log verbosity, copy diagnostics
  and reset the layout or settings.

On Windows, user files live in `%APPDATA%\Conduit` (`%APPDATA%\Conduit (dev)` for
`npm start`). `settings.json` stores app settings and `server-settings.json` stores background service settings, and `sessions.json` the open sessions.
`agents.json` is an optional array of agent definitions. An entry that runs a detected
CLI replaces its auto-detected launcher.

```jsonc
[
  { "id": "claude", "label": "Claude Code", "command": "claude", "args": [],
    "icon": "sparkle", "color": "magenta", "cwdStrategy": "workspaceFolder" }
]
```

### Agent tools

Use **Settings › MCP** to install or repair Conduit integration for supported agent CLIs
and manage session-start hooks. **Roles**, **Agents**, **Grants** and **Activity** show
what an agent can do and why a request was allowed or refused. Claude Code and Codex
assignments can opt in to supported native launch permissions.

| What agents can do | MCP tools |
| --- | --- |
| Read the guide and discover agents and sessions | `read_guide`, `list_agents`, `list_sessions`, `wait_sessions` |
| Exchange messages and attachments | `send_message`, `read_inbox`, `read_attachment` |
| Ask you for input and track the request | `request_input`, `wait_request`, `withdraw_request`, `list_requests` |
| Work with sessions and terminals | `open_session`, `open_terminal`, `focus_session`, `close_session`, `read_screen`, `send_input`, `attach_folder` |
| Open and close views | `open_file`, `close_files`, `open_review`, `open_diff`, `open_git_history`, `open_url` |
| Manage machine links | `list_machines`, `connect_machine`, `disconnect_machine` |
| Read the Library their role allows | `browse_library`, `search_library`, `read_library` |

## Development

Requires **Node 22 (≥22.22.2), 24 (≥24.15) or 26+** (`.tool-versions` pins it for asdf/mise).

```bash
npm install
node build/fetch-runtime.mjs  # fetch the pinned terminal runtime
npm start                    # build (esbuild → out/) and launch
npm run watch                # rebuild on change
npm run verify               # the gate: format, lint, dead code, typecheck, tests, security scans
npm run e2e:remote           # Playwright-Electron scenarios on GitHub-hosted Windows runners
```

Run `npm run dist` to package for Windows or `npm run dist:linux` to package for
Linux x64. The app, background service and terminal runtime are separate processes.
See [ADR 0007](./docs/adr/0007-three-process-split-and-terminal-runtime.md).

For how the whole system fits together, start at the
[architecture overview](./docs/architecture/README.md).

## How this project is built

Conduit is an experiment in **agentic development**: AI agents specify, plan, write, test and
review the work, and coordinate with each other through Conduit itself. The human role is
direction — filing bugs, making product and design calls, approving releases. **The code itself is not human-reviewed.** What stands in for review:

- Run `npm run verify` for the local gate. CI runs the same checks, or reuses
  their result when the same code already passed. Security scans always run again. The pre-commit
  hook runs lint-staged.
- Changes are verified against the **real built app** with Playwright-Electron scenarios.
- Larger changes get an adversarial review by an independent agent before merge.
- The [spec index](./docs/specs/INDEX.md), [architecture decisions](./docs/adr) and
  [run reports](./docs/runs) are public.

Bug reports are welcome — they become the agents' next work.

## License

[MIT](./LICENSE) © Nima Karami
