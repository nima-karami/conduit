<div align="center">

<img src="packages/assets/icon.png" alt="Conduit" width="104" height="104" />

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

> **Status:** early but functional, Windows and Linux releases (`v0.84.0`). Conduit is also an
> experiment in agentic development — see [How this project is built](#how-this-project-is-built).

## Why

Most agent tooling assumes one agent in one window. Conduit runs the actual agent CLIs, each in a
real terminal, using **your own auth** — no billing middleman, no chat pane on top of the terminal.

## Features

- **Sessions and Spaces** — group terminals into Spaces, sort and filter the sidebar, and
  see what each reporting agent is doing. Move sessions between windows without restarting.
  Subagents sit under their parent, on any machine. Drag an agent onto another to move it there. Select several rows to move, relaunch or close them.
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
  into terminals on this and your other machines. Use Ctrl+Backquote to leave terminal focus for app shortcuts.
- **Needs you and Messages** — answer agent questions, review drafts and approve requests
  without opening the terminal. Send messages and files to agents.
  Use the session bar to schedule a message, send it now or cancel it.
  Claude Code and Codex can resume after supported usage limits, even with the app closed.
- **Network** — sign in to reach your agents, terminals, files and Git changes on your other
  machines, from the desktop app or the browser. Add a machine with one command. Invite people
  and share a session, Space or machine with a role that limits what they can do.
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
- **Plans** — open `.conduit/plans/*.md` to edit interactive plans with live TypeScript
  blocks and Mermaid diagrams, or send block comments to an agent. To migrate an older
  `.conduit/plan.json`, copy decisions and unresolved feedback into a new Markdown plan.
  Keep the original until you have reviewed the copy.

See the [changelog](./CHANGELOG.md) for release details.

## Install

Download the Windows installer or the Linux x64 `.deb` or AppImage from
[GitHub Releases](https://github.com/nima-karami/conduit/releases). These builds support
updates from Settings › About. The Apple silicon Mac build is self-signed and meant for the
maintainer's own Macs, so macOS warns about it and it is unsupported for anyone else. See
[Signing on macOS](./docs/release/macos-signing.md).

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

Which sections you see depends on whether you are signed in, and whether you use the desktop app
or the browser.

- **Account** and **Network** — when signed in, manage your devices, sign-in methods and
  passkeys, and rename, hand over, leave or delete a network.
- **General** — choose the default terminal, session restore and relaunch behavior,
  close confirmations, OS open prompts and file-manager integration. Set live working-directory
  tracking, the Changes view, notifications and auto-resume. Set log verbosity, copy diagnostics,
  and reset the layout or all settings.
- **Agents and launchers** — add or remove launchers and edit `agents.json`.
- **Usage limits** — edit the rules that recognize an agent's usage-limit message.
- **Appearance** — pick the color of the Liquid Night theme: Magenta, Violet, Ember or Lagoon.
  Adjust fonts, density, code surface color and opacity, and file icons. Set editor wrap,
  minimap, change markers and the default HTML view. Turn animations off or reduce motion.
  Auto save is off by default and can run after a delay, on focus change or on window change.
- **Shortcuts** — change app bindings. The command palette also exposes commands for layout,
  navigation and session switching.
- **MCP** — manage agent permissions and CLI connections.
- **Library** — signed out, share folders and files on this computer with its agents, read-only.
  Group them into collections, see exactly what agents get (secrets and binaries are never
  served), exclude items, and view the Library as a role. Which roles read which collections is
  set in **MCP › Roles**. Signed in, this section opens the Library in the Dashboard, which
  your network shares. Agents can propose changes there, and a person approves them.
- **About** — check for updates and read release notes.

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
| See your machines, how busy they are and which is freest | `list_machines` |
| Read the Library their role allows | `browse_library`, `search_library`, `read_library` |
| When signed in, propose Library changes and use the friction log | `submit_library_proposal`, `record_friction`, `read_friction` |
| When signed in, report on a task or cancel one they gave | `submit_worker_report`, `cancel_task` |

## Development

Conduit keeps Desktop, Engine, Cloud and Web in `apps/`, reusable code in `packages/`, and
developer commands in `tools/`. Tests and documentation live in `test/` and `docs/`. The [workspace guide](docs/architecture/workspaces.md) maps the shared packages, dependency rules and compatibility tests.

Requires **Node 22 (≥22.22.2), 24 (≥24.15) or 26+** (`.tool-versions` pins it for asdf/mise).

```bash
npm ci
npm ci --prefix tools/storybook    # install the separate Storybook toolchain used by verify
node apps/desktop/packaging/fetch-runtime.mjs  # fetch the pinned terminal runtime
npm start                    # build (esbuild → out/) and launch
npm run watch                # rebuild on change
npm run dev:web              # web app with demo data on localhost:6110, reloads on client changes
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
