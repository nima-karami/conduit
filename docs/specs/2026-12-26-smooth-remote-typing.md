---
status: active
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
   - in the input box of an agent it knows, from the first letter or digit, if nothing but the prompt sign and
     what the person typed stands before the cursor. Other text there, such as an earlier message or a question, needs the
     proof below. The cursor has to be between the box's rules, on its prompt row, or on an indented row of the same draft
     with no blank line above it. That is stricter than for links in a terminal, as an agent that ended can leave its prompt row on screen.
     Cursor keeps its cursor below its input, so its letters wait for the machine. A sign such as `!` or `?` can be a command there,
     so it needs the proof below, unless it follows a letter typed there;
   - anywhere else, once the program has echoed one letter since the last key nobody can foresee (Enter, Tab, Up, Ctrl, Escape,
     a paste). Password prompts outside a trusted input box keep guesses off while they echo nothing or show a recognized mask.
     See section 7 for the cases where a prompt or mask can look like ordinary typing. A typed `*` or `•` that comes back proves
     nothing. Conduit also learns masks of one or two different signs that come back in place of typed letters. Output with
     three or more different signs is outside that rule. When earlier letters are unaccounted for, it takes two different
     letters or digits to prove an echo.
4. It never guesses past the start of what the person typed, near the right edge, or for letters wider than one cell. Those
   keys work as before, a round trip later.
5. **What was typed never goes back while the program is only late.** Letters go when the program shows something else:
   - at once and for good when the cursor is no longer in the agent's input box, or another prompt stands there (a permission
     question, a menu, a request for a password). Codex's questions, server forms and Bedrock and AWS sign-in screens replace
     its usual input box and stop early drawing while they are on screen. A Codex pane below 13 rows also waits for the machine
     because a question can lose both its heading and its footer.
     What is typed until the box is back is not drawn early, then or later, and
     what is typed after that waits until the program has shown a letter again;
   - at once, in a shell too, when the text before the cursor is no beginning of what was or will be there, as when a question comes;
   - at once when Enter took letters that the program had shown, also before the machine has confirmed the keys, or only some.
     After Tab or Up the same picture can be half a redraw, so there they stay;
   - within 120 ms when the line stays at such a beginning, which is how half a redraw looks;
   - when the line doesn't change at all, 5 s after the machine took the key in an agent's input box, and 300 ms after it
     everywhere else, where a program could be asking for a password.

   Conduit then waits for proof again, so a key that an agent ignores leaves a wrong letter once, for up to 5 s. Nothing in a
   terminal's output tells a busy agent from one that ignored the key. The limit was 300 ms everywhere until 0.85.2, and a
   busy agent made right letters jump back (section 6).
6. The letters change together with the terminal's picture. While a program holds its redraw back (terminal mode 2026), both
   stay as they are. xterm shows what there is after one second if the program never ends the redraw.
7. After a key nobody can foresee, or where a line wraps, Conduit guesses again once the line shows letters typed since then.
8. Lost connection, lost control, a new snapshot and a resize take all guesses back. Keys the machine never took become unsent
   text, as before, and are never sent again by themselves. A terminal opens in the other machine's size and then gets its
   own, so a person who types at that moment sees the letters go, and come back when the agent has drawn them.
9. A key is sent at once while fewer than four are under way. After that, keys of one kind (text, Backspace, arrows) wait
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
with cursor moves, so the typed letter never comes back as a plain echo. Recordings of Claude Code 2.1.358, Codex 0.179.0 and zsh
are in `test/fixtures/typing-echo/`, also of both agents while they stream an answer and while they ask for permission. The idea of
proving an echo before showing guesses is Mosh's.

Nothing changes between machines: an older Conduit on the other side works.

## 4. Accessibility

The drawn letters are hidden from screen readers, which read the terminal itself. They don't move, blink or animate.

## 5. Acceptance

- On the recordings, every key in Claude Code and Codex shows at once and equals the real line, also three answers behind.
- In zsh the first letter waits, every later one shows, and none is wrong.
- `test/e2e/scenarios/network/remote-typing.e2e.mjs`, with 400 ms added to the relay: letters show in the next frame, a held key
  arrives whole, and a password is never drawn. What is typed while a terminal opens or changes its size arrives once and whole, and no letter is
  ever drawn outside the input line.
- `typing-replay.test.ts` replays the recordings of working agents over slow, uneven and stalling links and looks at every
  frame: no letter goes back, and no frame shows a line nobody typed.

## 6. Measured

2026-12-28, replay of 245 keys in working agents (fast typing, held Backspace, an edit in the middle, a line that wraps), 100 ms
round trip where not said otherwise. *Back* is how often the line went back, and by how many keys in total; *garbled* is the
number of frames with a line nobody typed. It is a simulation of the link, with the app's own drawing code. With the rules above,
every number below is 0.

| Link | Claude Code, 0.85.2: back (keys) / garbled | Codex, 0.85.2: back (keys) / garbled |
|---|---|---|
| Round trip of 50, 100 or 200 ms | 0 / 0 | 0 / 0 |
| 80 ms jitter | 0 / 2 | 1 (2) / 35 |
| Output in 3 pieces | 0 / 26 | 6 (9) / 282 |
| Output stalls for 600 ms every 3 s | 6 (24) / 20 | 7 (30) / 34 |
| Output always 1 s late | 1 (3) / 49, then few letters are drawn early | 1 (2) / 77, the same |

What was wrong: the 300 ms limit; letters drawn over the terminal's old picture while its text was already newer; waiting letters
that took over the age of the oldest one; and a line taken for current 40 ms after a wrap or a withdrawn guess.

## 7. Known limits

- In a plain shell on another machine, output that is more than 300 ms late can still make letters jump back. The limit stays
  short there because of passwords (rule 5).
- Letters that an agent hasn't shown when Enter is pressed can be gone for a moment, if its output stalls just then and nothing
  of the line had come back yet.
- Letters typed ahead in a shell, before a request for a password is on screen, can't be told from ordinary typing. The
  terminal shows them itself.
- A prompt that masks with an unusual sign, such as `#`, looks like an echo when the password begins with that very sign.
  Every letter already typed can be drawn until the next mask sign comes back, within the usual limits on drawing ahead.
  The same can happen later if the password contains that sign and the person pressed Left or the connection stalled.
  Rule 3 knows the usual signs from the start.
- An agent or screen Conduit doesn't know can ask for a password behind only its prompt sign, which looks like ordinary typing.
- In a Codex pane below 13 rows, all letters wait for the machine, including in its normal input box.
- After Enter, a partial redraw through an empty box can take the letters away for one picture before the line returns.
- When Tab completes one letter and the person types the same letter, that letter is drawn a round trip later.
- When an agent ends and leaves a shell in the same terminal, that shell shows letters only when the machine does.
- An answer that takes an agent more than 5 s makes the letters jump back once.
- In a Codex draft with a blank line, letters after that line wait for the machine: the rows above it could be an old prompt
  that something else is asking below.
- After a wrapped line, letters wait for the machine until the next word has begun, as programs move whole words between rows.
- Letters moved by an edit in the middle of a line lose their colors until the machine redraws them.
- The lag between two real machines has not been measured before and after.
- No recording of Claude Code or Codex from a Windows machine exists yet. The rules are tested with recordings from a Mac.
