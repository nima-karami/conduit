# 2. Terminal data path

[← Architecture overview](README.md) · Previous: [1. Process model](01-process-model.md) ·
Next: [3. Sessions and agents](03-sessions-and-agents.md)

The terminal is the heart of the product. This page follows a keystroke to the agent and the
agent's output back to the screen, and covers resize, scrollback, reconnects and rendering.
Read [1. Process model](01-process-model.md) first: the three processes are assumed here.

## Requirements

| # | Requirement | Why |
|---|---|---|
| T1 | Exactly one process writes to a terminal | Two writers interleave bytes. An agent's prompt and a typed notice must never mix |
| T2 | The PTY and the on-screen terminal always have the same size | A program lays out for the size it is told. A mismatch wraps or truncates everything |
| T3 | Resizing never loses lines | On Windows, ConPTY repaints from the top after a resize and can overwrite history |
| T4 | Output keeps flowing while the server restarts | The server restarts on every update |
| T5 | Recent scrollback survives an app restart, a server restart and a reboot | Coming back to a blank terminal loses the context for what the agent did |
| T6 | What is stored is exactly what was shown | A replay that differs from the original is a bug nobody can reproduce |
| T7 | Dozens of terminals stay responsive, including hidden ones | The owner runs 5 to 20 agents at once |

## Components

```mermaid
flowchart LR
  subgraph Renderer
    X["xterm.js<br/>webview/components/terminal-pane.tsx"]
  end
  subgraph Main["Electron main"]
    TH["Terminal host<br/>electron/terminal-host.ts"]
    TL["Observer link<br/>electron/terminal-link.ts"]
  end
  subgraph Server
    RT["Runtime<br/>server/runtime/runtime.ts"]
    TY["Typing port + PTY writer<br/>server/runtime/typing.ts<br/>src/pty-writer.ts"]
    SB["Scrollback ring<br/>server/scrollback/index.ts"]
    SC["Headless screen model<br/>server/runtime/screens.ts"]
  end
  HC["conduit-hc<br/>PTY + screen"]
  P["Agent CLI"]

  X -- "term:input / term:resize" --> TH
  TH -- "C2: term.input, term.resize" --> TY
  TY --> RT
  RT -- "active attach: write, resize" --> HC
  HC <--> P
  HC -- "active attach: output" --> RT
  RT --> SB
  RT --> SC
  HC -. "observe attach: output" .-> TL
  TL --> TH
  TH -- "term:data" --> X
```

Solid arrows are the control path. The dotted arrow is the display path. They are separate on
purpose.

## Input: keystroke to PTY

1. xterm's `onData` fires in
   [webview/components/terminal-pane.tsx](../../webview/components/terminal-pane.tsx) and
   posts `term:input` over the bridge. Keys under the Kitty keyboard protocol are encoded
   first by [webview/kitty-keyboard.ts](../../webview/kitty-keyboard.ts).
2. [electron/terminal-host.ts](../../electron/terminal-host.ts) forwards it to the server as
   a `term.input` notification, tagged with the session's launch generation. If the server is
   unreachable, the input is dropped.
3. The server checks the generation, so a keystroke meant for a previous launch of the same
   session is ignored. It records the input for draft detection (used when deciding whether
   it is safe to type a notice) and passes it to the runtime.
4. [server/runtime/runtime.ts](../../server/runtime/runtime.ts) writes the bytes to its
   attach on `hc`, which writes them to the PTY.

### One writer (T1)

Only the server holds a writable attach. The app's attach is created in observe mode, and the
client refuses to write on it ([src/hc-client/stream.ts](../../src/hc-client/stream.ts)).

Conduit itself also types into terminals: message notices, timed messages, review notes sent
to an agent. Those go through [src/pty-writer.ts](../../src/pty-writer.ts), which gives each
session a queue. It writes the text and the Enter key as two separate writes, waits at least
120 ms between them, optionally waits for the terminal to go quiet, and rechecks the launch
generation before pressing Enter. The reasoning for the gap and the recheck is in the
[scheduler and auto-resume spec](../specs/archive/2026-11-13-scheduler-auto-resume.md), R5.

Human keystrokes do not queue behind that writer. They go straight to the runtime, so typing
is never delayed by a notice in progress. Both still pass through the one server process,
which is what T1 requires.

## Output: PTY to pixels

`hc` sends each chunk of output to two consumers that do not depend on each other.

**The server records it.** For each chunk, the runtime appends to the scrollback ring, feeds
its headless screen model, and only then grants `hc` more credit. Credit is granted after the
append and never before, so the ring cannot fall behind what was acknowledged. The screen
model is what `read_screen` and the stuck-screen detector read; see
[3. Sessions and agents](03-sessions-and-agents.md).

**The app displays it.** [electron/terminal-link.ts](../../electron/terminal-link.ts)
attaches in observe mode and asks for the last 2000 lines of history. It collects the first
paint, holds any live data that arrives early so order is kept, then sends `term:data` to the
window that owns the session. The renderer writes it to xterm and keeps the view pinned to
the bottom if it was there ([webview/terminal-scroll.ts](../../webview/terminal-scroll.ts)).

Because the app's path does not pass through the server, output continues during a server
restart (T4).

### Terminal queries

Programs ask the terminal questions: cursor position, colours, device attributes. If both
`hc` and xterm answered, the program would get two replies. `hc` answers from display facts
the renderer reports (colours, cell size), and
[webview/terminal-query-replies.ts](../../webview/terminal-query-replies.ts) silences xterm's
own handlers.

## Resize

```mermaid
sequenceDiagram
  participant X as xterm (renderer)
  participant TH as Terminal host (main)
  participant S as Server
  participant HC as conduit-hc
  participant P as Program

  X->>X: Pane resized → fit, but only if visible and the font is measured
  X->>TH: term:resize (cols, rows)
  TH->>S: term.resize
  S->>HC: resize the PTY
  HC->>P: SIGWINCH / ConPTY resize
  HC-->>S: size event
  S->>S: Start a new scrollback segment at this size
```

- **The renderer measures; the server applies.** The app never resizes the PTY itself. As an
  observer it only tells `hc` what size it is displaying.
- **A size is reported only when it is real.**
  [webview/terminal-size.ts](../../webview/terminal-size.ts) waits until the chosen font has
  loaded and been measured. A hidden pane has zero size and is never fitted: fitting it would
  give a column count of about two and wrap the whole terminal.
- **Windows needs `windowsPty`.** Each xterm is told it is talking to ConPTY and which build
  ([webview/terminal-conpty.ts](../../webview/terminal-conpty.ts)). Without it, growing the
  terminal pulls scrollback into the viewport, where ConPTY's repaint overwrites it (T3). The
  investigation is in the
  [render-triad report](../runs/2026-10-11-render-triad/report.md).

## Scrollback

`hc` keeps history for each live terminal, but it prunes it, and nothing in `hc` survives a
reboot. So the server keeps its own record.

**What is stored.** The raw bytes the terminal was sent, escape sequences included, split
into segments by the PTY size they were written for
([src/scrollback-persistence.ts](../../src/scrollback-persistence.ts)). The size matters:
ConPTY positions text absolutely, so bytes only make sense at the width they were produced
for.

**Where.** One JSON file per session in the server's user-data folder, capped at 256 KiB with
the oldest output trimmed first, written atomically and debounced
([src/scrollback-store.ts](../../src/scrollback-store.ts)).

**Everything shown goes in the ring (T6).** That includes text Conduit composes itself, such
as the "relaunched" marker. The server appends it to the ring and then tells the app to show
it. When the server knows output was missed, it writes a visible gap marker instead of
pretending the record is complete.

### Replay

```mermaid
flowchart TD
  Q{Is the program still running?}
  Q -->|"Yes: app reopened,<br/>or server restarted"| L["Live reattach"]
  Q -->|"No: relaunch after exit or reboot"| C["Cold start"]
  L --> L1["Ring up to the current launch mark<br/>+ 2000 lines of hc history"]
  L1 --> L2["No mode reset: the program's modes are real"]
  C --> C1["Whole ring, replayed segment by segment<br/>at each segment's recorded size"]
  C1 --> C2["Neutralizer: turn off mouse tracking,<br/>alternate screen, bracketed paste"]
  C2 --> C3["Relaunch marker, then the new program"]
```

The neutralizer exists because old output can leave the terminal in a mode the dead program
set. A replay once re-armed mouse tracking, and moving the mouse typed escape codes into the
new shell
([neutralizer spec](../specs/archive/2026-08-20-scrollback-replay-neutralizer.md)).

**Injected bytes are framed.** Anything Conduit writes into the middle of a stream is wrapped
in save-cursor and restore-cursor (`ESC 7` … `ESC 8`). Some of the reset sequences move the
cursor home. Unframed, the next write landed on top of history. This rule is in
[CLAUDE.md](../../CLAUDE.md) and in the C2 contract for composed output.

## Reconnects

| Event | What the terminal host does |
|---|---|
| Server reconnects | Re-sends size and display facts, or reruns the start if one was in flight |
| `hc` reconnects | Reattaches with no history, because the xterm already holds it |
| Pane unmounts | Detaches only. The program keeps running in `hc` |
| Link closes | Nothing. A session's exit is reported only by the server's session events, never inferred from a closed stream |

## Rendering

- **WebGL through one module.** Every WebGL addon is created by
  [webview/terminal-gpu.ts](../../webview/terminal-gpu.ts). The xterm WebGL addon shares one
  glyph atlas per document. When the GPU process restarts, the atlas is wiped but the
  per-terminal contexts are restored, so no context-lost event fires and every terminal draws
  only its cursor. The module listens for the loss at the document level, drops all terminals
  to the DOM renderer, and reattaches them together a second later. Repeated losses stop the
  retries.
- **At most 12 WebGL terminals.** Chromium evicts contexts beyond about 16. The twelve most
  recently shown keep theirs; the rest use the DOM renderer (T7).
- **Hidden panes stay mounted** while their session runs, so their stream is never cut
  ([webview/terminal-pane-mounts.ts](../../webview/terminal-pane-mounts.ts)).
- **Shared options** are in [webview/terminal-options.ts](../../webview/terminal-options.ts).

## Working directory tracking

Conduit follows each terminal's working directory so Files, Changes and path links point at
the right place. Shells are started with a prompt hook that emits a standard escape sequence
([src/cwd-reporting.ts](../../src/cwd-reporting.ts)), and the server parses it from the
output stream ([src/osc-cwd.ts](../../src/osc-cwd.ts)).

## Alternatives we rejected

| Alternative | Why not | Recorded in |
|---|---|---|
| `node-pty` in the Electron main process (the original design) | Terminals died with the app | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| Relay output through the server | An extra hop on the hottest path, and output would stop during a server restart | [Architecture spec](../specs/archive/2026-11-01-three-process-architecture.md), D3 |
| Let the app write keystrokes directly to `hc` | Two writers in two processes, with no way to order a notice against typing | Architecture spec, D19 |
| Use the runtime's own "send text" call for notices | It cannot recheck state between the text and Enter | Architecture spec, D19 |
| Drop our ring and rely on `hc` history | `hc` prunes history and nothing survives a reboot | Architecture spec, D18 |
| Reset the ring when output is missed | It throws away good history. A visible gap marker is honest and keeps the rest | Architecture spec, D18 |
| Persist xterm's serialized buffer | It makes the renderer the producer of persisted state, and the renderer is the least reliable process | [Render-triad report](../runs/2026-10-11-render-triad/report.md) |
| Buffer keystrokes while the server is down | Input replayed seconds later lands in the wrong prompt | [ADR 0007](../adr/0007-three-process-split-and-terminal-runtime.md) |
| Ask `hc` for the foreground process to learn the working directory | On Windows it reports only the root process and misses `cd` inside a shell | [hc spike report](../runs/2026-11-02-hc-spike/report.md) |

## Trade-offs and known limits

- A fast drag-resize can duplicate a few lines. This was accepted in the render-triad work.
- Scrollback is capped at 256 KiB per session, so a long session's early output is gone after
  a reboot.
- One scenario is quarantined for an upstream `hc` issue with in-run scrollback; see
  [test/e2e/quarantine.json](../../test/e2e/quarantine.json).
- The header comment in [src/windows-pty-info.ts](../../src/windows-pty-info.ts) still refers
  to the old PTY library. The value it provides is still used.

Next: [3. Sessions and agents](03-sessions-and-agents.md)
