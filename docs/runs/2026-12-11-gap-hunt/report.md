# Gap hunt · CON-117 to CON-123, released in v0.78.0

One Claude lead and five Codex sessions hunted for gaps and built fixes in five areas:

- image paste into terminals;
- terminal keys;
- navigation history;
- the session tree;
- the context menu for several selected sessions.

Two additions joined the run partway through. One copies an opened image to the clipboard; the other replaces the sun-like Settings icon with a gear.

Everything shipped in [v0.78.0](https://github.com/nima-karami/conduit/releases/tag/v0.78.0). The CHANGELOG has the user-facing summary.

## What shipped

| Card | Area | Lane | Outcome |
|---|---|---|---|
| CON-117 | Image paste | codex-89 | Paste or drop an image into local and linked terminals. The image is staged on the machine running the session. |
| CON-118 | Terminal keys | codex-90 | A focused terminal keeps every key it uses, including Tab, Shift+Tab and Control chords. Ctrl+Backquote is the way out. |
| CON-119 | Navigation | codex-91 | Reopen closed tabs in their original place. Back and Forward follow split-editor locations. |
| CON-120, CON-121 | Session tree | codex-92 | Move under…, selecting several sessions, and acting on all of them together. Children of a closed parent stay in the tree. |
| CON-122 | Linux middle-click | codex-91 | Closing a tab with a middle-click no longer pastes the primary selection. |
| CON-123 | Image copy | codex-93 | Copy image in the image viewer's right-click menu writes the bitmap to the clipboard. Copy path is a secondary item. |
| — | Settings icon | lead | A gear replaces the sun-like icon in both icon sets. |

## How it ran

Each lane first hunted for gaps and wrote a plan without editing product code. The lead then approved the paths the lane would own, and only after that did the lane build.

Each lane SHA was committed by the lead, reviewed by an independent Opus subagent, and merged by SHA into `integ/2026-12-11`. CON-123's review asked for seven changes, and all seven were fixed before merge.

The decision on terminal keys was the owner's: a focused terminal keeps all of its commands, Claude Code and Codex keep Ctrl+Shift+Tab, and Ctrl+Backquote leaves the terminal.

## Getting the merged tree to a clean full run

It took four full remote runs on Windows before one came back clean. Every failure was in a test fixture or in a test expectation that the run's own changes had made out of date.

| Run | Head | Result | Causes |
|---|---|---|---|
| 1 | 8db80104 | 3 fail | Session menu order changed after Move under was added. `status-bar` relied on the old meaning of aria-selected. A terminal focus report (`ESC[I`) arrived before the paste. |
| 2 | fa594ae1 | 4 fail | The editor tab menu gained Reopen closed tab. Windows returned EBUSY when removing the image-copy fixture folder. ConPTY sends DECSET 1004 again. The Windows temp path was a short name (`RUNNER~1`). |
| 3 | 58500a2b | 1 fail, 1 flaky | `terminal-image-paste` could not set the receiving session's TEMP, because hc starts that session in another logon session. |
| 4 | 70e9fbcd | clean, 322 passed | The test now identifies the receiving session by its staging folder name, which is derived from userData. |

The release commit 2e63acb8 also passed clean, with 322 passed, in run 48842845176.

The runner skips nine scenarios, so I ran them locally. Eight passed. `terminal-focus` failed the same way on the base commit 316daafb, so the failure predates this run; it is filed as CON-124.

The screens ledger had 21 new captures and 12 base captures across three themes: aero, aero-dark and neon. The lead reviewed them and the owner signed off before the tag was pushed.

## Lessons

- Merging two lanes can each be correct on its own and still conflict. CON-118 and CON-119 disagreed on where Ctrl+Backquote lands. I first added a fallback in the focus code; it broke two other tests, so I took it out. The fix was to settle on one landing order and update the test that assumed the other one.
- On Windows, a test can't control the temp folder of a session started through hc. Tests should identify a session's files by a name the test can compute, not by the folder they live in.
- ConPTY sends focus-mode sequences again on its own, so a paste test should wait only for bracketed-paste mode, and then parse complete paste frames (see `test/e2e/paste-input.mjs`).
- `tools/release.mjs` makes the release commit without the attribution line, so I had to amend it, and its tag step refuses to run if the main checkout has untracked files.

## Follow-ups

- CON-124: `terminal-focus` is blocked by an open dialog. This failure predates the run.
- CON-125: stop several selected sessions at once.
- Not built in this run:
  - Reopening closed sessions, and more kinds of reopenable tabs.
  - Mouse back and forward buttons (X1/X2).
- Still to check on real Windows and macOS: image paste and image copy, including pasting into Teams.
- `scrollback-inrun` has been in quarantine for more than 14 days.
