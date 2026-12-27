# One record, better errors

Tier: FULL. Slice 2 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193). Builds on slice 1.

**Result:** the app, the server and the supervisor write the same kind of line. An error is logged by type, code and place, never by its
text. The same error 500 times is at most 11 lines. A crash leaves a record. Copy diagnostics starts with what went wrong.

**Not in this slice:** trace ids (slice 3), Conduit Cloud (4), places that drop an error silently (6), the home folder shown as `~`.

## Two parts

- **Part A, the writer (T1 to T4).** A few files. Call sites keep working: an `Error` anywhere in a record's data is reduced to type, code and
  frames by the writer itself.
- **Part B, the call sites (T5).** 171 of the 313 log calls, in 33 files, put an error's text or a changing text in the record. A
  wide change: the lead has seen the file list and agreed (2026-12-26). `conduit-mcp/host.ts` and `domain/index.ts` wait for another branch to merge.
  Client edits touch the log line only. Part A is useful without Part B.

## Decisions

| Question | Choice | Why |
|---|---|---|
| How does a call look? | As today: `log.warn(scope, message, data?)`, with an error passed as `{ error }` | 142 calls don't change |
| Where does `event` come from? | Scope and message: `pty` + `spawn` gives `pty.spawn` | A hand-kept list would repeat every message. It holds because messages are fixed text, which Part B makes true and a test keeps true |
| Attribute names | Stay as they are (`sessionId`) | Renaming them all gains nothing |
| Who limits repeats? | The writer, per `error.group`, in each process | No caller can forget |
| When is a repeat count written? | With the next record after the minute ends, and at a normal stop | No timer |
| Frames | At most 8: function, file name without folders, line, column. Read only from the end of the stack, after the text is cut off | An error's text can contain lines that look like frames |
| Frames from the packaged app | Bundle positions. `version` tells which build. Its function names are readable: `tools/build/esbuild.mjs` doesn't minify | Mapping needs that build's sourcemap; it isn't shipped |
| Uncaught errors, server and supervisor | `uncaughtExceptionMonitor`. It sees unhandled rejections too (run on Node 22) | It only observes, so the process ends as before |
| Uncaught errors, app | The same, plus an `unhandledRejection` listener | **Run in Electron: a rejection there doesn't reach the monitor, and the app goes on.** With the listener it still goes on |
| Supervisor's log | `supervisor.log`, same file rules. Its terminal output stays | One writer for each file. `tray.log` stays as it is |
| Logging switched off | App and server write nothing, uncaught errors included. **The supervisor still notes** each server exit: the time and the exit code or signal, nothing else, on or off. Its own failures stay in its terminal | The supervisor doesn't get the setting. The lead accepts exactly this much; the spec says so |

## Contracts

```ts
// packages/workspace/logging.ts (no file access; also used in the browser, which has 6.8 kB left)
export type LoggedError = {
  type: string; code?: string | number; cause?: { type: string; code?: string | number };
  frames: string[]; group?: string;
};
/** Never the error's text. A value that isn't an Error gives its type only. */
export function describeError(error: unknown): LoggedError;
export type LogSource = { service: 'conduit-app' | 'conduit-server' | 'conduit-supervisor'; version: string; instance: string };
/** LogRecord stays the input: { ts, level, scope, msg, data? }, level gaining 'fatal'. */
export function formatRecord(r: LogRecord, source: LogSource): string;
export function createErrorLimiter(): { admit(r: LogRecord): LogRecord[]; flush(now: number): LogRecord[] };
// packages/node-support/log-file.ts
export interface LogFile { write(r: LogRecord): void; close(): void }   // close writes the open counts
export function createLogFile(o: LogPath & { source: LogSource; now?: () => number }): LogFile;
```

One line, `time` first: `{"time","severity","event","message","scope","service","version","instance","attributes"?,"error"?}`.
`error` and `err` in `data` move to `error` when they hold an `Error` or the shape `describeError` gives (the window sends that, since an `Error`
can't cross). Any other text under those names stays an attribute until Part B. `type` and `code` must look like identifiers; anything else becomes
`unknown`, so text can't hide there.

`group` is a short non-secret hash of event, type, code and the first 3 function-and-file pairs, without line numbers.

## Tasks

Each is one commit, checks written first and seen failing.

**T1. The record.** `logging.ts` as above, `log-file.ts` writing records, both loggers and the server's `writeLog` passing a record. `shouldRoll`'s
first-record time reads both `{"time":"…"` and the old `{"ts":…`. Update each reader of today's names: the scenarios `logging`, `terminal-gpu-reset`,
`conduit-mcp-install`, `goto-matrix-packages`, `mf-live-edits`, `terminal-osc8-file-link`. `machine-page` checks that a text is
**absent**: give it a record that must be present in the same shape, so it can't pass on nothing. Text searches (`permissions-native-ui`,
`setup-terminal-private`) keep working only if the message text is unchanged: leave those.
- Checks: every field; `severity` for each level; the event name; an error whose text holds a secret, a path and fake frame lines leaves no
  trace of its text; `cause`; a thrown string, number, null and an object with a hostile `name`, `code` or getter that throws; a file with old lines rolls by age.

**T2. Repeats.** The limiter, used inside `LogFile`.
- Checks: 500 of one error in a minute give at most 11 records whose counts add up to 500; two groups don't share a limit; ids that differ don't
  split a group; a new minute starts afresh; `close` writes the count; records without an error are never limited; the table of groups is bounded.

**T3. Crashes and the supervisor.** One `recordCrashes` for each process, and `supervisor.log`: one record for each server exit, with its code or signal and nothing else.
- Checks: a real child process that throws, and one that rejects, each leaves one `FATAL` record and ends with the same exit code as without
  us; logging off leaves none; the supervisor's file has the exit code after a crash. In the app: an e2e step that rejects in the main process finds the record and a living app.

**T4. Copy diagnostics.** Header; errors by group (count, first, last, one sample); then the last 24 hours of app, server, supervisor and tray logs.
At most 5 MB: 2 MB each for app and server, 0.5 MB each for the other two, newest kept. Reads old and new lines.
- Checks: groups and counts across rolled files; only 24 hours; the limit; missing files named as missing; a secret in an old line hidden; old lines read; the time
  for 5 MB measured, under 1 second.

**T5. Call sites, last, on a fresh merge of main.** 31 files in one commit; the two held-back files in a second, when the lead says so. Every error goes in as `{ error }`. Every message becomes fixed text, its values moved to `data`. Loggers that take
one string (`hc`, `runtime`, `window`, `persist`) get a fixed message and put the text in a named attribute only when its source is ours and holds no error text.
- Check: a repository test parses every log call and fails on a message that isn't a plain string, and on error text in a call. A wrapper that forwards a
  message is listed by name in the test, and its callers are checked instead. Until the second commit the test names the two held-back files as exceptions.
The second commit also makes the writer treat anything under `error` or `err` as an error, so that a thrown string can't carry its text in. Before
that, the held-back files would lose their only detail. Slice 2 is released only with both commits.

**Notes with T4:** `CHANGELOG.md`; the spec's lines on `event`, attribute names and logging switched off.

## Risks

| Risk | Guard |
|---|---|
| Without its text, an error is hard to understand | The fixed message, code, cause and frames. If one isn't enough, its call site adds a named, safe attribute |
| The limiter hides something important | It limits only the same event, type, code and place, always says how many, and never limits other records |
| A slower line | Measured again; still under 50 microseconds |
| The browser's first load grows | `browser-first-load.test.ts`, run in T1 |
| A crash handler that fails | It never throws, and writes directly |

## Verification

Named tests, type check, boundaries, lint, fallow and secret scan here. On GitHub: the six updated scenarios plus `machine-page`, `setup-terminal-private` and
`hc-core-crash-env`. A full run only after asking the lead.
