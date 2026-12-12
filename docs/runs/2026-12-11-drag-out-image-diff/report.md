# Run 2026-12-11b: file drag-out and image diffs

Shipped in **v0.79.0** (tag on `5981f380`). Lead: Claude session; lanes: two Codex sessions.

## What shipped

| Card | Change |
|---|---|
| CON-126 | Files-tree drags hand the real files to the OS (`webContents.startDrag`). Outside Conduit the drop copies or links; inside Conduit drops keep their old behaviour (tree move, Ctrl copies; terminal, editor and text fields get the path text). The host checks the sender frame, validates every path against the session's folders and allows one drag per window. |
| CON-127 | Image diffs share one zoom/pan state across Side by side, Swipe, Onion and the new A/B mode. Review cards keep a bounded height. Swipe is a draggable divider (no slider). Both sides show size and bytes with the delta. Unreadable or over-25 MB images show a notice, not "Deleted". New visual scene `image-diff`. |

## Decisions

- The owner accepted that the Windows main process blocks while a native drag is held.
- External drops are copy-only: Electron's `startDrag` offers only copy/link and reports no result. Shift-to-move is CON-128 (Backlog).
- The owner asked to drop the Swipe slider and drag the divider itself; the Onion opacity slider stays.
- Difference mode is deferred.

## Verification

- Each lane commit got an independent Opus review; CON-126 took three rounds, CON-127 three (the third was the owner's divider change).
- The lead gated every pinned SHA in a detached checkout (`verify:quick` plus named units).
- Integration `4a15c9a3`: full `npm run verify` passed. Remote `--full` passed cleanly on the third run (324 pass, run 48897946046). The first run caught a Windows race in the new `native-file-drag` e2e (late tree refresh after a copy moved the target row); the test was fixed to press only on a settled row. The second had two unrelated retry-passes (`net-remote-files`, `commit-detail-resize`).
- Runner-excluded scenarios run locally: 8/9 pass; `terminal-focus` fails as on main (CON-124).
- Release tree `5981f380`: remote `--full` clean (run 48903105239); `release.yml` run 48905409012 published the Windows and Linux builds.
- The owner signed off the screens ledger (all three themes, 1320 and 1024).

## Lessons

- Gate a lane in a detached checkout of the pinned SHA, never its live worktree: the first CON-126 gate picked up the lane's next round of red tests.
- e2e drags on the Windows runner must wait for a stable target box and check the element under the pointer before pressing.

## Follow-ups

- CON-128 Shift-drag to move.
- Drag-out for tabs, Changes rows and search heads (still DownloadURL).
- Nested symlinks inside exported folders.
- Difference mode for image diffs; LFS/SVG header line counts.
- `scrollback-inrun` has been quarantined since 2026-11-02.
- The owner's manual Windows checks for CON-126 (browser, Teams, Explorer, drag back in, drag during terminal output).
