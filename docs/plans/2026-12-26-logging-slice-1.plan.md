# Fix the logs we have

Tier: LITE. Slice 1 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193).
**State:** waiting for the owner's go. No code yet.

**Result:** scrolling no longer fills the app's log. Both logs stay under 25 MB and 30 days. Both hide secrets the same way. A full disk
can't make logging fail inside other work.

**Not in this slice:** the new record shape, ids, error groups, supervisor output, the home folder shown as `~`, a new Copy diagnostics.
The line format stays `{ts, level, scope, msg, data}`, with `ts` first.

## The owner should know

1. **Old logs are deleted at the first start.** Anything past 25 MB or 30 days goes. On the measured computer about 18 of
   the app's 39 MB stay: the last 10 of 31 files. Anyone who wants an old log should copy it before updating.
2. **The scroll debugging goes without the bug ever being reproduced.** It was added for "can't scroll back down after the session
   was in the background". 47 days of real use hold 31,478 wheel turns that had room to move. Never did 15 in a row on one terminal
   fail to move it. The one theory left is stale pixels, and this logging can't see pixels. The bug stays on the wishlist.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Where does the shared code go? | Rules in `packages/workspace/logging.ts` (no file access). Files in a new `packages/node-support/log-file.ts` | The app and the server both already use both packages |
| Who hides secrets? | `formatRecord` itself | Every writer goes through it, so none can forget |
| File names | Active: `logs/conduit.log` and `server.log`. Rolled: the same name plus the UTC time, `server-20261226T213058341Z.log` | A new file every day would turn a limit on files into a limit on days |
| When does a file roll? | At 5 MB, or when its first record is 7 days old | Without the age rule a quiet log would never roll, and would keep records for months |
| What is deleted? | Rolled files last written over 23 days ago, then the oldest until they total 20 MB or less | 7 + 23 is 30 days; 20 + 5 is 25 MB |
| When is that checked? | At start, at each roll, and once a day while running | A server can run for weeks |
| How is the size known? | Read from the file before each write | Local test runs share one log folder, so a remembered size would be wrong |

## Contracts

```ts
// packages/workspace/logging.ts
export function formatRecord(r: LogRecord): string;            // now also redacts msg and data
export function shouldRoll(size: number, firstTs: number | null, now: number): boolean; // replaces shouldRotate
export type LogFileInfo = { name: string; size: number; mtimeMs: number };
export function logsToDelete(rolled: LogFileInfo[], now: number): string[];             // replaces pruneOldLogs

// packages/node-support/log-file.ts
export interface LogFile {
  /** Never throws. */
  append(line: string): void;
  /** The last lines, reading on into rolled files when the active one is short. */
  tail(lines: number, maxBytes: number): string;
}
export function createLogFile(o: { path: string; now?: () => number; onFailure?: (error: unknown) => void }): LogFile;
```

## Tasks

One builder, in this order. Each task is one commit with its own tests, written to fail first.

### T1. Remove the scroll debugging
- Delete `packages/client/terminal/terminal-scroll-diagnostics.ts` and its test.
- `packages/client/terminal/terminal-pane.tsx`: remove the import (148), the block at 775–779 and the call at 1275.
- `docs/wishlist.md`: add the finding above to the scroll entry.
- **Done when:** `git grep -in "scrolldiag\|ScrollDiag"` finds only documents.

### T2. One redaction
- `packages/workspace/logging.ts`: match secret names as whole words, split at `_`, `-` and capitals. The words: token(s), secret(s),
  password(s), authorization, cookie(s), key(s), apikey(s), env. So `STRIPE_KEY`, `apiKey` and `myPassword` are hidden and
  `environment` is not.
- Hide known shapes inside `msg` and every string in `data`: GitHub and `sk-` tokens, `Bearer …`, signed tokens (`eyJ….….…`), private key
  blocks, a user and password in a web address, and everything after `?` or `#` in one. The rest of the string stays.
- `formatRecord` applies both. `apps/desktop/main/logger.ts` uses the same result for the development console.
- **Tests:** today's `redact` cases pass unchanged; `environment` is kept; each shape in `msg`, in nested data and in an array; ordinary
  paths, commit ids and UUIDs are untouched; a value that contains itself doesn't hang or throw.

### T3. The log file
- `packages/workspace/logging.ts`: `shouldRoll` and `logsToDelete`, with the limits as named constants. Remove `shouldRotate` and
  `pruneOldLogs`.
- `packages/node-support/log-file.ts` plus its `exports` entry in `package.json`.
  - New files get mode `600`. At start, existing log files are set to `600` too. Windows ignores this.
  - It deletes only names that match exactly: `<name>-<time>.log`, and for the app also the old `conduit-YYYYMMDD.log` and
    `conduit-YYYYMMDD-<number>.log`. **`server.log` sits in the profile folder, beside files that must never be touched.**
  - If a roll fails, for example because another program holds the file on Windows, it goes on in the same file and tries again at the
    next write that is at least a minute later.
  - If a write fails, it drops the line, counts it, and tries again after a minute. The next line that works is preceded by one
    `warn` record, scope `log`, message `lines lost`, with the count. `onFailure` is called once for each run of failures.
- **Tests,** on real temporary folders with a set clock: roll by size and by age; delete by age and by total; neighbours in the
  folder untouched, `server-notes.log` and `sessions.json` included; 20 starts in a day keep the days before; the failed roll; the failed
  write and its count; a tail across a roll; file mode, not on Windows.

### T4. Use it in both places
- `apps/desktop/main/logger.ts`: use `createLogFile` with `logs/conduit.log`. Remove its own rotation, size count and tail. Delete
  `conduit-diagnostics-*.txt` older than 30 days, because they hold log lines.
- `buildDiagnostics` and `readTail` use `tail`, so a fresh roll doesn't leave them empty.
- `apps/engine/main.ts:174` and `:254`: one `LogFile`, made once after the server wins its address, replaces both `appendFileSync` calls.
  Today a failed write there throws into the code that logged; `append` doesn't.
- **Tests:** `logger-diagnostics.test.ts` keeps its cases; add one where the active file has just rolled. An engine test where the log
  can't be written: the server still starts and answers.

### T5. End-to-end tests and notes
- `test/e2e/scenarios/app-lifecycle/logging.e2e.mjs` and `terminal/terminal-gpu-reset.e2e.mjs` look for `conduit-*.log`. Read
  `conduit.log` and rolled files. In the first, also send a secret shape through a server log line and check that it is hidden.
- `test/e2e/failure-artifacts.mjs` reads every file by `ts`: no change, but check that a failure still saves the app's log.
- The other readers of `server.log` keep working: name, place and line format don't change. `network/machine-page.e2e.mjs:113` checks that a
  text is absent, so confirm that its text would still be written as is if it were logged.
- `CHANGELOG.md`, under Unreleased, Fixed: logs no longer grow without limit; secrets are hidden in the server's log too; old logs are
  deleted after 30 days or 25 MB.

## Proof

| What | How |
|---|---|
| Units | `npm test -- --focus <file> --local` for each file above, then `npm run verify:quick`. One at a time, capped |
| Whole gate | On GitHub, not on the owner's computer |
| Real app | `npm run e2e:remote -- logging terminal-gpu-reset machine-page` |
| Scrolling writes nothing | In `logging.e2e.mjs`: real wheel turns over a terminal add no line at `info` |
| Upgrade | A test profile with 31 old daily files and a 6 MB `server.log`: after one start both logs are inside the limits and every other file is there |

No picture changes, so no screenshots.

## Risks

| Risk | Guard |
|---|---|
| Deleting something that isn't a log | Exact names, and the neighbour test |
| A useful line loses text to a shape rule | Only the matched part is replaced |
| An older version runs again after an update | It writes its daily files as before; the next start of the new version clears them |
| Reading the file size on each write slows a burst | Measure 10,000 lines before and after; stop and report if it is over 20% slower |
