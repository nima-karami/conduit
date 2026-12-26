---
status: proposed
date: 2026-12-26
---

# Feature Spec: Typing on another machine feels local

**Tier:** LITE   **Feature type:** UI (the terminal; no new controls)
**Request:** "Entering commands and text in the window anywhere should be as smooth as possible, always."

## 1. Problem

A letter typed in a remote terminal was drawn only when the other machine's echo came back: at least one round trip through
Conduit Cloud. Measured from one Mac on 2026-12-26: 29 ms at best, 52 ms median, 116 ms at the 90th percentile, 267 ms at
worst to the Cloud alone, before the second machine's own leg. The variation is what feels uneven. Each key was also its own
message, and at most eight may be under way, so a held key or fast typing on a slow line queued up.

**Not goals:** the size of a shared terminal; local terminals; sending on an interval, which only adds delay; ranking keys
above other traffic between two machines.

## 2. Behavior

1. A typed letter, Backspace, Left or Right shows in the next frame. The machine's own output replaces it when it comes.
2. Nothing is written to the terminal. Its buffer, scrollback, copy and search hold only what the machine sent. The letters
   are drawn over the cursor's line, and the terminal's own cells there are cut out, as the surface may be see-through.
3. Conduit guesses only when it has reason to:
   - in the input box of an agent it knows, from the first letter or digit. A sign such as `!` or `?` can be a command there,
     so it needs the proof below;
   - anywhere else, once the program has echoed one letter since the last key nobody can foresee (Enter, Tab, Up, Ctrl, Escape,
     a paste). **A password is never drawn**, as its prompt echoes nothing.
4. It never guesses past the start of what the person typed, near the right edge, or for letters wider than one cell. Those
   keys work as before, a round trip later.
5. A guess the program contradicts is gone within 120 ms of the redraw, or 300 ms after the machine took the key when nothing
   is redrawn. Conduit then waits for proof again.
6. Lost connection, lost control, a new snapshot and a resize take all guesses back. Keys the machine never took become unsent
   text, as before, and are never sent again by themselves.
7. A key is sent at once while fewer than four are under way. After that, keys of one kind (text, Backspace, arrows) wait
   together and leave as one message. **Enter never joins text**: agents take that for a paste and don't send it. Resizes and
   control keep their place among the keys.

## 3. How

| Part | Where |
|---|---|
| What the line will look like, and when to show it (pure) | `packages/client/terminal/typing-prediction.ts` |
| Reading the cursor's line from xterm | `packages/client/terminal/terminal-line.ts` |
| Drawing | `packages/client/terminal/typing-overlay.ts` |
| Joining keys; `typing` and `typed` events | `packages/client/host/remote-session.ts` |

Matching the *screen* instead of the output bytes is what makes this work for agents: Claude Code and Codex redraw their line
with cursor moves, so the typed letter never comes back as a plain echo. Recordings of Claude Code 2.1.358, Codex 0.179.0, zsh
and vim are in `test/fixtures/typing-echo/`. The idea of proving an echo before showing guesses is Mosh's.

Nothing changes between machines: an older Conduit on the other side works.

## 4. Accessibility

The drawn letters are hidden from screen readers, which read the terminal itself. They don't move, blink or animate.

## 5. Acceptance

- On the recordings, every key in Claude Code and Codex shows at once and equals the real line, also three answers behind.
- In zsh the first letter waits, every later one shows, and none is wrong.
- `test/e2e/scenarios/network/remote-typing.e2e.mjs`, with 400 ms added to the relay: letters show in the next frame, a held key
  arrives whole, and a password is never drawn.

## 6. Known limits

- Letters moved by an edit in the middle of a line lose their colors until the machine redraws them.
- The lag between two real machines has not been measured before and after.
