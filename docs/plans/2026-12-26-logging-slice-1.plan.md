# Fix the logs we have

Tier: LITE. Slice 1 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193).
**State:** the owner said go on 2026-12-26: "I'm okay with deleting the old app logs." An independent review is worked in.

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

3. **Two exceptions happen once, at the update.** The first rolled `server.log` may hold lines up to 23 days past the 30, and if it is
   already over 20 MB it stays whole until the next roll. Otherwise today's lines would be deleted with the old ones.

Files made by Copy diagnostics are never deleted: a person made them.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Where does the shared code go? | Rules in `packages/workspace/logging.ts` (no file access). Files in a new `packages/node-support/log-file.ts` | The app and the server both already use both packages |
| Who hides secrets? | `formatRecord` itself | Every writer goes through it, so none can forget |
| File names | Active: `logs/conduit.log` and `server.log`. Rolled: the same name plus the UTC time and the process id, `server-20261226T213058341Z-4242.log`. Two processes can never pick the same name | A new file every day would turn a limit on files into a limit on days |
| When does a file roll? | At 5 MB, or when its first record is 7 days old | Without the age rule a quiet log would never roll, and would keep records for months |
| What is deleted? | Rolled files last written over 23 days ago, then the oldest until they total 20 MB or less. The newest one is only deleted for its age | 7 + 23 is 30 days; 20 + 5 is 25 MB |
| When is that checked? | At start, at each roll, and at the first write of each day. The active file's age is checked at the same times | A server can run for weeks. No timer, so nothing to stop |
| What may be touched? | Regular files only, looked at with `lstat`. Links and folders are never changed, counted or deleted | Changing the mode of a link would change the file it points to |
| How is the size known? | Read from the file before each write | Local test runs share one log folder, so a remembered size would be wrong |

## Contracts

```ts
// packages/workspace/logging.ts
export function redactText(text: string): string;              // known shapes only
export function redactRecord(r: LogRecord): LogRecord;         // scope, msg and data
export function formatRecord(r: LogRecord): string;            // JSON of redactRecord(r)
export function shouldRoll(size: number, firstTs: number | null, now: number): boolean; // replaces shouldRotate; null = can't be read
export type LogFileInfo = { name: string; size: number; mtimeMs: number };
export function logsToDelete(rolled: LogFileInfo[], now: number): string[];             // replaces pruneOldLogs

// packages/node-support/log-file.ts
export interface LogFile {
  /** Never throws. */
  append(line: string): void;
}
/** Changes nothing, so the app can read the server's log with it. Reads on into rolled files. */
export function readLogTail(o: { path: string; legacy?: RegExp }, lines: number, maxBytes: number): string;
/** Only the process that writes the log calls this: it also rolls and deletes. */
export function createLogFile(o: {
  path: string;
  /** Names of rolled files from before this version, matched whole. */
  legacy?: RegExp;
  now?: () => number;
  onFailure?: (error: unknown) => void;
}): LogFile;
```

## Tasks

One builder, in this order. Each task is one commit with its own tests, written to fail first.

### T1. Remove the scroll debugging
- Delete `packages/client/terminal/terminal-scroll-diagnostics.ts` and its test.
- `packages/client/terminal/terminal-pane.tsx`: remove the import (148), the block at 775–779 and the call at 1275.
- `docs/wishlist.md`: add the finding above to the scroll entry.
- **Done when:** `git grep -in "scrolldiag\|ScrollDiag"` finds only documents.

### T2. One redaction
- `packages/workspace/logging.ts`: a name is secret if it **contains** token, secret, password, authorization, cookie or apikey, as today;
  or if one of its words is `env`; or if it ends in `key` or `keys`. Words split at `_`, `-` and capitals. So `sshkey`, `STRIPE_KEY` and
  `authtoken` are hidden, and `environment` and `keyboard` are not.
- `redactText` hides known shapes: GitHub, `sk-`, Slack, npm, AWS and Google tokens; `Bearer …` and `Basic …`; signed tokens
  (`eyJ….….…`); private key blocks; the value in `NAME=value` and `--name value` when the name is secret by the rule above; a user and
  password in a web address, and everything after `?` or `#` in one. The rest of the string stays.
- `redactRecord` applies it to `scope`, `msg` and every string in `data`. `formatRecord` uses it, and so does the development console in
  `apps/desktop/main/logger.ts`.
- **Tests:** today's `redact` cases pass unchanged; the names above; each shape in `msg`, `scope`, nested data and an array; ordinary paths,
  commit ids and UUIDs are untouched; a value that contains itself doesn't hang or throw; 100 kB of text takes under 500 ms, which only a badly behaved pattern exceeds. Build fake
  secrets from parts, so the repository's secret scan doesn't trip.

### T3. The log file, used in both places
One commit: the old functions can only go when the logger stops using them.
- `packages/workspace/logging.ts`: `shouldRoll` and `logsToDelete`, with the limits as named constants. Remove `shouldRotate` and
  `pruneOldLogs`.
- `shouldRoll` is true at 5 MB, when the first record is 7 days old, and when a file that isn't empty has no readable first record.
- `packages/node-support/log-file.ts` plus its `exports` entry in `package.json`.
  - New files get mode `600`. At start, existing log files are set to `600` too, regular files only. Windows ignores this.
  - If the active file is a link, it is written to but never rolled.
  - It deletes only names that match exactly: `<name>-<time>-<pid>.log`, or `legacy`. For the app that is `conduit-YYYYMMDD.log`
    and `conduit-YYYYMMDD-<number>.log`. Upper and lower case matter. One failed deletion doesn't stop the others. **`server.log` sits in the profile folder, beside files that must never be touched.**
  - It checks the size again just before renaming. A file that is already gone is not a failure: another process rolled it.
  - If a roll fails, for example because another program holds the file on Windows, it goes on in the same file and tries again at the
    next write that is at least a minute later.
  - If a write fails, it drops the line, counts it, and tries again after a minute. The next line that works is preceded by one
    `warn` record, scope `log`, message `lines lost`, with the count. `onFailure` is called once for each run of failures.
- **Tests,** on real temporary folders with a set clock: roll by size and by age; delete by age and by total; neighbours in the
  folder untouched, `server-notes.log` and `sessions.json` included; 20 starts in a day keep the days before; the failed roll; the failed
  write and its count; a tail across a roll; file mode, not on Windows; a link and a folder with matching names, and the link's target,
  all untouched; a 30 MB file from before keeps its last lines; two writers on one path lose no line.
- `apps/desktop/main/logger.ts`: use `createLogFile` with `logs/conduit.log`. Remove its own rotation, size count and tail.
- `buildDiagnostics` and `readTail` use `readLogTail`, so a fresh roll doesn't leave them empty. Their lines go through
  `redactText`, because old `server.log` lines were never redacted, and the bundle gets mode `600`.
- `apps/engine/main.ts:174` and `:254`: one `LogFile`, made once after the server wins its address, replaces both `appendFileSync` calls.
  Today a failed write there throws into the code that logged; `append` doesn't.
- **Tests:** `logger-diagnostics.test.ts` keeps its cases; add one where the active file has just rolled, and one with
  31 old daily files: after one start the app's log is inside the limits and every other file is there, `server.log` included. Set
  `CONDUIT_E2E` to `0`, as that test does; otherwise the app uses the shared test folder. An engine test where the log
  can't be written: the server still starts and answers.

### T4. End-to-end tests and notes
- `test/e2e/scenarios/app-lifecycle/logging.e2e.mjs` and `terminal/terminal-gpu-reset.e2e.mjs` look for `conduit-*.log`. Read
  `conduit.log` and rolled files. In the first, also start the session in a folder whose name has a token's shape:
  the server logs that folder at `pty spawn`, and it must be hidden.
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
| Upgrade | The T3 test with 31 old daily files. An end-to-end test can't show it: test apps use another log folder |

No picture changes, so no screenshots.

## Risks

| Risk | Guard |
|---|---|
| Deleting something that isn't a log | Exact names, regular files only, and the tests for neighbours, links and folders |
| Two processes roll at once | Unique names and the second size check. The worst case is one small extra file |
| A secret in a shape nobody listed | Known gap. Slice 2 stops logging free text |
| A useful line loses text to a shape rule | Only the matched part is replaced |
| An older version runs again after an update | It writes its daily files as before; the next start of the new version clears them |
| Reading the file size and hiding secrets slow each line | Measured: about 34 microseconds a line, against 9 before. Accepted up to 50. The busiest day seen had under 10,000 lines, less than half a second in all |
