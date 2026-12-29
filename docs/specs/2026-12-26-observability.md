---
status: active
date: 2026-12-26
---

# Feature Spec: Logging and observability

**Tier:** FULL   **Feature type:** non-UI, with one small Settings change
**One-line request:** CON-193: "Conduit records what happens well enough to find and explain a problem quickly." Consider
ready-made solutions first, for the log format and for storing and analyzing logs.
**State:** proposal, one decision open. No product code until the owner agrees.

## Decision in short

**Recommendation:** use OpenTelemetry's field names and id format, written by our own small logger. Keep local files on each
computer. Send only Conduit Cloud's own logs to Google Cloud Logging, whose Error Reporting groups errors at no extra charge.

**What could change it:** the memory Google's log agent needs beside Conduit on the 1 GB server. Google publishes no figure on
the pages read, so slice 5 measures it first. If it doesn't fit, the logs stay on the server and the owner decides again.

**Start with slice 1, whatever is decided about tools.** Today's logs have three faults that need no new tool:

1. 89% of the bytes in the app's log are leftover scroll debugging.
2. `server.log` is never rotated and never redacted.
3. The app's "keep 5 files" limit doesn't work in practice; one computer holds 31.

| Decision for the owner | Options | Default used here |
|---|---|---|
| May logs from your computers ever leave them? | A. Never, unless you send them. B. Errors only, automatically, after switching it on once. C. Never | **Settled: A.** The owner's answer, relayed by the lead, 2026-12-26 |
| **May Conduit Cloud's own logs go to Google Cloud Logging?** Open | Yes. No: keep them on the server only | Yes: no content, names or paths (§5) |

## 1. Problem frame

- **Job:** "Something went wrong. Show me what happened, on which machine, and why, in minutes."
- **Actors:** the owner; an agent diagnosing a bug; later, another person who reports one.
- **Success:**
  1. From any record of an action, its records in the app, the server, another machine and Conduit Cloud are found by id: at most
     one lookup for each step between them.
  2. The same error seen 500 times is one line with a count, a first time and a last time.
  3. A full disk, a crash loop or a wave of errors in Conduit Cloud raises an alert before a person reports it.
  4. Logs have a fixed maximum size, and nothing in §5's "never" list is in them.
- **Non-goals:** usage analytics; session replay; reading other people's logs; tracing every function; a log viewer in the app.

Terms: the **app** is the Electron process, the **server** is the engine on each computer (`server.log`), **Conduit Cloud** is
the hosted service. A **trace id** marks one action. A **call id** marks one request between two programs.

## 2. What exists today

Measured on 2026-12-26 at `6dd2a1333`. "Real logs" are one computer's files, 2026-11-11 to 2026-12-27, read as counts only.

| Claim | How it was measured | Result |
|---|---|---|
| The app writes JSON lines with a level gate and redaction | Read `packages/workspace/logging.ts`, `apps/desktop/main/logger.ts` | Confirmed |
| The app rotates at 5 MB and keeps 5 files | Read `rotate()`; listed the real folder | **Only partly.** Old files are pruned only when one file reaches 5 MB in a run. 31 files, 39 MB |
| Most app log lines are useful | Counted scopes in 81,691 real records | **No.** `scrolldiag` is 63.5% of lines and 89% of bytes |
| Errors stand out | Counted levels | App: 88 errors, 130 warnings, 81,473 info. Server: 0 errors, 365 warnings, 42,668 info |
| `server.log` is bounded | Read both writers (`apps/engine/main.ts:174`, `:254`) | **No.** It only appends. 6.4 MB since 2026-11-11, up to 2.1 MB in a day |
| A failed write to `server.log` is harmless | Read the same code | **No.** Nothing catches it, so a full disk makes the code that logged fail |
| `server.log` is redacted | Same code, and `apps/engine/compose.ts:93` | **No.** `redact()` is only called by the app's logger |
| Redaction catches secrets | Read `redact()` | **By field name only.** Secrets inside a message or an error's text pass. `environment` is masked because it contains `env` |
| Secrets are in the real logs | Searched for GitHub, `sk-`, JWT and bearer shapes and email addresses | None found. Home-folder paths: 27,280 app lines, 685 server lines |
| Conduit Cloud has little logging | Searched `apps/cloud` | Confirmed. `reportFault` writes an error class and a known code; no time, version or place. The Library adds a route, invites one warning, and start one line. Fastify's logger is off |
| nginx would show a failed upstream | Read `conduit.nginx.conf` | **No.** Access log off and error log to `/dev/null`, on purpose: URLs can carry codes |
| About 60 places swallow an error | Parsed 1,602 source files and classified every `catch` | **139** do nothing at all. 396 more use a fallback and drop the error. Many are deliberate |
| No id follows an action across machines | Read `packages/protocol/network`, `remote-session.ts`, `server-client.ts` | **Confirmed, but parts exist.** Each call to another machine has a UUID, for that call only. Tasks have one too. The app and its server use a counter. Terminal traffic, one-way messages and Cloud calls have no such id |
| `server.log` tells why the server keeps crashing | Read `apps/engine/supervise.ts` | **No.** The supervisor writes to its own terminal, and `tray.log` is a third file. Copy diagnostics has neither |
| Uncaught errors are recorded | Searched for handlers | App window: yes, in Desktop. App main process, server and Conduit Cloud: we have no handler |
| The browser client's lines are kept | Read `bridge.ts` and `host/transport.ts:1027` | **No**, by reading, not run. A `log` message has no receiver in a browser and is dropped |

**Copy diagnostics** joins the last 200 lines of each file. With this much scroll debugging, 200 app lines may hold little else.

## 3. Requirements

**Record shape.** One flat JSON object per line, the same in the app, the server and Conduit Cloud. Names map one to one to the
[OpenTelemetry log data model][otel-model].

| Field | OpenTelemetry | Example | Note |
|---|---|---|---|
| `time` | Timestamp | `2026-12-26T21:30:58.341Z` | UTC |
| `severity` | SeverityText | `ERROR` | TRACE, DEBUG, INFO, WARN, ERROR, FATAL |
| `event` | EventName | `pty.spawn` | Made from scope and message, which is fixed text (`pty` + `spawn`). The thing to count and group by |
| `message` | Body | `Terminal started` | Fixed text. Values go in `attributes` |
| `scope` | InstrumentationScope | `pty` | As today |
| `trace_id` | TraceId | 32 hex digits | Present when the record belongs to an action |
| `service`, `version`, `instance` | Resource | `conduit-server`, `0.84.0`, a random id per start | `instance` separates two runs |
| `attributes` | Attributes | `{ "sessionId": "…", "callId": "…", "durationMs": 41 }` | See §5 for what may be in it |
| `error` | `exception.*` attributes | `{ "type", "code", "frames", "group" }` | See Errors. Never the error's text |

**Correlation**
- An action starts where a person or an agent starts it. That place makes the trace id: a random [W3C trace id][w3c].
- **Between the app and its server,** the request gets an optional `trace_id` field, so both log the same one.
- **Between machines,** each call keeps its own id. It can't double as the trace id: the other side treats a repeated id as the same
  request and won't run it again. The caller logs `trace_id` and `call_id` together, and the other machine logs `call_id`. The
  messages don't change.
- **Terminal traffic** is joined by session id and connection id, logged on both sides. Keys and output are not logged.
- **Calls to Conduit Cloud** send the trace id in the standard `traceparent` header. Conduit Cloud sees a random id and nothing else.
- **A delegated task** keeps its task id as an attribute. A task can last hours, so it is not one trace.
- Later, one shared trace id across machines needs a new optional field. The frames are strict objects, so **an older version refuses
  an unknown field**. It may be sent only to a machine known to accept it.

**Errors**
- One helper logs an error's type, code and stack frames, and never its text. A JavaScript stack begins with the text, so only the
  parsed frames are kept. `apps/engine/services.ts:571` already does this for network calls.
- The cost is real: error text often helps. The fixed `message`, the code and the frames have to be enough.
- The app and the server record an uncaught error with a direct write, through Node's `uncaughtExceptionMonitor`. That event only
  observes, so how the process ends doesn't change. In the app's main process a rejection doesn't reach it, so the app also listens
  for unhandled rejections, and goes on as before. The supervisor's own failures stay in its terminal.
- For Google's Error Reporting, Conduit Cloud adds a `stack_trace` built from the fixed message and the frames.
- `error.group` is a hash of the event, type, code and the top 3 frames, without line numbers. The same fault keeps
  its group when ids differ.
- Repeats are limited. A window of one minute opens at a group's first record. After 10 records in it, one summary carries the
  count of the rest. It is also written when the process stops normally.
- A `catch` that ignores an error on purpose says why in a comment. Any other logs it.

**Metrics.** No metrics system. Conduit Cloud writes one `health.summary` record every 5 minutes: memory, event loop delay (p99),
requests by route and result, request time (p50, p95), live relay connections, errors by group, database size and free disk. The app
and the server get one only if a real problem needs it.

**Retention and size**

| Where | Limit | Why |
|---|---|---|
| App log | 25 MB in all, at most 30 days | Without scroll debugging, 47 days came to about 4 MB |
| `server.log` | 25 MB in all, at most 30 days | About 10 days at the busiest rate seen; months at the usual one |
| Conduit Cloud, on the server | 200 MB in the system journal | Enough to diagnose if Google can't be reached |
| Google Cloud Logging | 30 days | Included in the price |

Each log has **one active file with a fixed name**, `server.log` as today, and rolls at 5 MB or after 7 days. A file for each day would make any limit on
the number of files a limit on days. Pruning runs at start, at every roll and once a day, by total size and age. Log files are readable by their user only
(today `664`, inside a `700` folder).

## 4. Comparison

**Our first-load budget decides the browser side.** The browser client's first load is 393.2 kB of its 400 kB limit (measured with
the calculation in `browser-first-load.test.ts`). **6.8 kB is left.**

### Format

| | OpenTelemetry SDK | OpenTelemetry names, our writer | Our format as it is |
|---|---|---|---|
| Shared ids and standard names | Yes | Yes | No |
| Status | JavaScript logs [stable since SDK 3.0][otel3]. The [docs page][otel-js] still says Development, and calls browser use experimental | The data model is what we depend on | Ours |
| Node and Electron | Node 22.15 or later. We ship Node 22.22+ and Electron 43.8.3 with [Node 24.22][electron] | No limit | No limit |
| Compressed size in the browser | API 2.9 kB; logs 9.0 kB; logs with sending 14.0 kB | Close to today's | None |
| Size in the app and server | About 49 kB, minified | Close to today's | None |
| Writes local files | The [file format][otel-file] is still marked Development, and nests each record | Yes, flat lines | Yes |
| Still ours to write | Redaction, rotation, field rules, error groups | The same | The same |
| Licence | Apache 2.0 | — | — |

**Choice: OpenTelemetry names, our writer.** The SDK's main gain is sending to many tools, and we send from one place. Because
the names match, adding the SDK later changes the writer, not the call sites.

### Storage and analysis

Memory for VictoriaLogs and OpenObserve was measured here: 500,000 made-up records (176 MB) sent in 10 seconds, far faster than
we expect. The server has 1 GB for everything.

| | Google Cloud Logging | VictoriaLogs | OpenObserve | Sentry | Local files only |
|---|---|---|---|---|---|
| **Price** | [First 50 GiB a month free][gcp-price], then $0.50/GiB, 30 days included | Free | Self-hosted free; [cloud from $0.50/GB][oo-price] | [Free: 1 user, 5,000 errors, 5 GB logs][sentry-price]. Team from $26 a month | Free |
| **Memory on our server** | The log agent only. **Not published on the pages read; to measure** | 14 MB idle, 348 MB peak | 221 MB idle, 769 MB peak | Hosted: none. Self-hosted: [at least 7 GB][sentry-self] | None |
| **Licence** | Hosted service | [Apache 2.0][vl-lic] | [AGPL 3.0][oo-lic] | SDK MIT; server [FSL][sentry-lic], not open source by the usual definition | — |
| **Groups errors** | Yes, [Error Reporting, no charge][gcp-price] | By query on `error.group` | By query; also has its own error tracking | Yes, the best of these | By `error.group` in Copy diagnostics |
| **Survives losing the server** | Yes | No | No | Yes, if hosted | No |
| **Takes our records** | Yes, [JSON with trace fields][gcp-json] | Yes, JSON lines and OpenTelemetry | Yes, JSON and OpenTelemetry | Through its SDK | Yes |
| **Electron and Node 22** | Not needed there | Not needed there | Not needed there | [Electron 35 or later][sentry-electron]; Node 22.12 or later | Yes |
| **Browser size** | None | None | None | 32.3 kB; 34.3 kB in an Electron window. **Over the limit** | None |
| **Fits "never leaves"** | Conduit Cloud only | Yes, run locally | Yes, run locally | No: it sends errors automatically by design | Yes |

- **50 GiB is a lot of room.** At the test's 352 bytes a record it is about 58 records a second, all month. Our real rate is
  unknown (ASSUMED far below that); slice 4 measures it.
- **VictoriaLogs is a good optional tool on a computer.** It is one 25 MB program that loads our lines directly, for a hard
  investigation. It should not run on the 1 GB server, where it would share memory with Conduit and be lost with it.
- **Google will [charge for alerts from 2027-09-01][gcp-price]:** $0.35 a month for each metric used in a rule, plus a query
  charge. A few rules stay cheap.
- **Not chosen:** OpenObserve (memory; it also reports usage to its makers unless switched off), Sentry (browser size, a
  second company holding data, automatic sending).

### Getting logs from the server to Google

| | Google's Ops Agent reads the journal | Conduit sends them itself |
|---|---|---|
| Records the last words of a crash | Yes | Often not |
| Extra memory | Unknown, to measure | Small (ASSUMED) |
| Code | None: Conduit prints JSON lines | A sender with retries and sign-in |

**Choice:** the agent, if it measures under 150 MB and leaves at least 200 MB free. Otherwise the logs stay in the journal, and the owner
gets a new decision: a larger server, or a sender of our own.

## 5. What must never be logged

Applies on every level, `trace` included, and to errors.

| | On your computer | In Conduit Cloud |
|---|---|---|
| Passwords, tokens, keys, cookies, sign-in codes, the environment | Never | Never |
| Message text, prompts, plans, notes | Never | Never |
| Terminal text, typed keys, clipboard | Never | Never |
| File contents and diffs | Never | Never |
| Web addresses beyond the host and our own route name | Never | Never |
| Names, email and IP addresses | Never | Never |
| Titles of sessions and spaces, machine names | Ids instead | Never |
| Paths and commands | Yes. This computer's own home folder as `~`; program name without arguments | Never (network-core §3 already says so) |
| Ids of people, devices, sessions | Yes | Yes, as random ids |

Enforced in several ways, so that one mistake is not enough to leak:
1. **No free text.** `message` is fixed text, and errors give no text (§3).
2. **Declared fields in Conduit Cloud.** Each event lists its fields and their kinds (id, number, choice). Anything else is dropped and
   counted. On computers, declared fields come only if the other rules prove too weak.
3. **Name and pattern check** in the writer, everywhere: known secret names, matched as whole words so `environment` passes, and known
   secret shapes in every string.
4. **A marker test.** Put a marker in a terminal, a file, a message, a folder name and a header, and search every log for it.

## 6. Edge cases

| Condition | Expected behavior |
|---|---|
| Disk full or log folder not writable | The app goes on. It tries again every minute, then records how many lines were lost. Today it stops for the whole run |
| Two processes write one file | Not allowed: each process has its own file |
| The app or server starts many times a day | It goes on in the same active file |
| A crash while writing | The last line may be cut. Readers skip a line that isn't valid JSON |
| A wave of the same error | Limited by group, with a count |
| Clocks differ between machines | Each file keeps its own time. Trace ids join records, not times |
| Old and new record shapes in one folder | Copy diagnostics reads both for one release |
| Another machine runs an older version | Its log has no call id, so that step can't be followed. Nothing fails |
| A letter to another machine (mailbox) | **Known gap:** the sending machine writes no record of the call. A missing record doesn't mean it wasn't sent |
| Desktop or a browser works in another machine's workbench | **Known gap:** only the other machine writes the call. The calling side writes none, so its id can't be looked up there |
| Google can't be reached | The journal keeps 200 MB. Conduit Cloud never waits for a log to be sent |
| Logging switched off | The app and server write nothing, uncaught errors included. The supervisor still notes each server exit, by time and exit code or signal only, and the signal that ends itself, within the same size limits. Conduit Cloud has no such switch |

## 7. Defaults and settings

| Decision | Default | Setting? | Why |
|---|---|---|---|
| Logging on computers | On, `info` | Yes, as today | A first bug report needs a trail |
| Size and age limits | §3 | No | Nobody should need to tune them |
| Logs leave a computer | Only when its person sends them | No setting; an action | The owner's decision |
| Copy diagnostics | Errors by group first, then the ten slowest opens (§12), then the last 24 hours of the app, server and supervisor logs, and the time, level and source of each tray line, up to 5 MB. `tray.log` is free text, which can hold an error's text and full paths, so its words stay out | No | 200 lines is too few to explain a problem |

## 8. Slices

Each slice is useful alone and is released alone.

| # | Slice | Contains | Depends on |
|---|---|---|---|
| 1 | **Fix what we have** ([plan](../plans/2026-12-26-logging-slice-1.plan.md)) | Scroll debugging removed; both logs bounded by size and age; one redaction for both; files readable by their user only | — |
| 2 | **One record, better errors** ([plan](../plans/2026-12-26-logging-slice-2.plan.md)) | Shared shape and writer; error helper and groups; uncaught errors in every process; supervisor output kept in a file; new Copy diagnostics | 1 |
| 3 | **Follow an action** ([plan](../plans/2026-12-26-logging-slice-3.plan.md)) | Trace id between app and server; call, session and connection ids logged on both machines; `traceparent` to Conduit Cloud | 2 |
| 4 | **Conduit Cloud speaks** ([plan](../plans/2026-12-26-logging-slice-4.plan.md)) | Every Cloud writer uses the shared shape, with route, result and time; declared fields; `health.summary`; journal limit; marker test | 2 |
| 5 | **Google Cloud Logging** ([plan](../plans/2026-12-26-logging-slice-5.plan.md)) | Agent memory measured; logs and Error Reporting on; alerts for errors, restarts, disk and memory. The lead or owner makes the cloud changes | 4, owner's yes |
| 6 | **Silent errors** | The 139 silent places reviewed one area at a time, network and cloud first; a check that stops new ones | 2 |
| 7 | **Later** | One trace id across machines (opens have one since slice 8); browser client records kept; an action to send logs, which shows what will go | 3 |
| 8 | **How long things take to load** | §12: a record of each open, with its steps, on this machine and another | 3 |

**Producers and consumers**

| Data | Produced by | Consumed by | Both in scope? |
|---|---|---|---|
| App log and `server.log` | App, server | Copy diagnostics, Reveal logs, the log tail in Settings, the server's "unavailable" message, tests, people | Yes. See below |
| Trace id | App | Server on the same computer | Yes |
| Call, session and connection ids | Both machines | Whoever reads both logs | Yes |
| `traceparent` | App, server, browser | Conduit Cloud | Yes. Conduit Cloud's refusal of other origins stays as it is |
| Conduit Cloud's lines | Conduit Cloud | Journal, then Google | Yes |

**Tests that read these logs.** `git grep -lE "server\.log|conduit-e2e-logs|copyDiagnostics" test tools apps packages` lists them.
`app-lifecycle/logging.e2e.mjs` checks today's field names. `network/machine-page.e2e.mjs:113` checks that a text is **absent**, so a new
shape could make it pass while testing nothing. Slices 1 and 2 update each one on purpose.

## 9. Acceptance criteria

- The app and the server shall each keep at most 25 MB of logs, none older than 30 days.
- When the app starts 20 times in a day, the logs of the days before shall still be there.
- When a person scrolls a terminal, the app shall write no log line at `info`.
- When a call to another machine fails, both logs shall hold its call id, and the caller's record shall also hold the trace id.
- When a remote terminal fails to open, both logs shall hold its session id and connection id.
- When a call to Conduit Cloud fails, the caller's log and Conduit Cloud's log shall hold the same trace id.
- While logging is on, when an uncaught error ends a process, its log shall hold the type and frames.
- When one fault happens 500 times within one window, the log shall hold at most 11 records of it, and their counts shall add up to 500.
  A hard crash may lose the last count.
- If the log can't be written, then the app shall go on, and shall later record how many lines were lost.
- If a Conduit Cloud event carries an undeclared field, then the writer shall drop the field and count it.
- When a test fault repeats in Conduit Cloud, Error Reporting shall show it as one group, and an alert shall reach the owner.
- While Google can't be reached, Conduit Cloud shall answer requests as fast as before.
- The browser client's first load shall stay under 400 kB.

```gherkin
Scenario: Nothing private reaches a log
  Given logging is at "trace" on two linked machines
  And a unique marker is in a terminal, a file, a message, a folder name and a request header
  When an agent on one machine works with all of them on the other, and one call fails
  Then the marker is in neither Conduit Cloud's logs nor Google's
  And on the two machines it appears only as part of a path
```

## 10. Assumptions

- ASSUMED: Conduit Cloud's log volume is far below 50 GiB a month. Slice 4 measures it.
- ASSUMED: the server has room for a log agent. Its real memory use was not read; that needs server access.
- Frames from the packaged app keep readable function names, since the build doesn't minify. Exact source lines need that build's sourcemap.
- ASSUMED: the browser client drops its log lines, read from the code and not run.
- The log counts come from one Linux computer. macOS and Windows were not measured.
- Trials ran locally with made-up records. No accounts or cloud resources were made.

## 11. Decisions Needed

- [high] May Conduit Cloud's own logs go to Google Cloud Logging? Default taken: yes, with §5's limits. Nothing is switched on
  before slice 5.
- [normal] Is 30 days the right age limit? Default taken: yes. Longer in Google costs $0.01 per GiB a month.

When the owner agrees, the choice becomes an ADR and the slices get a plan.

## 12. How long things take to load

The app measures what a person waits for, from the click or key to the content on screen: a file, a folder, a diff, the Changes list, a
terminal, and an agent. Each side measures only with its own clock; no time of one machine is subtracted from another's.

**Records** (scope `load`, written by the app)

| Record | When |
|---|---|
| `opened` | A line for each file, diff, Changes list and agent; for anything on another machine; for anything slow or failed. Slow and failed ones are `warn` |
| `opens summed up` | Every 10 minutes: fast folders and terminals of this machine, as count, median and longest |
| `abandoned` | It never got on screen. `why`: `left` (closed, or went elsewhere), `paused` (the machine slept, so no duration), `no-answer` (2 minutes) |

The server of the machine that has the file writes `answered slowly` when its own part was slow, and else sums up every 10 minutes
(`answers summed up`). `kind`, size, place and durations are all a record holds: never a name, a path or a content.

**Steps.** They add up to `durationMs`, apart from rounding.

| Step | Measures |
|---|---|
| `arriveMs` | Agent only: until this window has the agent |
| `connectMs` | Another machine only: until the request left. After a reconnect it is the request that was answered, so the lost time is in here |
| `accessMs` | On the answering machine: checks whether the reader may see it. For diffs most checks run inside `readMs` |
| `readMs` | On the answering machine: the read, from its disk or git |
| `queueMs` | On the answering machine, for another one: how long the answer waited for its turn among the messages to the same window. `ahead` beside it is a count: the messages still on their way when it joined, and those that left before it |
| `restMs` | What is left between request and answer. **Not only the network:** also any wait on the other machine before it starts, and at the link that its windows and terminals share. Never below 0 |
| `waitMs` | In place of these four when the answer has no `times` |
| `attachMs` | Terminals: from the request to the first output |
| `drawMs` | From the answer to the content on screen |

`bytes` is the size of what was shown: of an image or PDF its file, of text and of both sides of a diff their size as UTF-8.

**`times` on an answer.** `fileContent`, `dirEntries`, `fileDiff` and `repoDelta` may carry `times: { trace?, accessMs, readMs, queueMs?, ahead? }`. The
record takes that trace id, so both machines' lines can be joined; a terminal is joined by its `connectionId`. It is optional both ways:
0.84.0 and 0.85.2 ignore it, and an answer without it gives `waitMs`. The receiver checks it like any input; bad `times` are dropped and
the file opens as ever. A refused or failed answer carries none, since its duration could tell a guest whether a file exists. `ahead` counts only messages that
this window got: one that the last access check dropped would tell a guest of something it may not see.

**Slow** is one table, `SLOW_MS` in `packages/workspace/contracts/load-times.ts`. The limits are first guesses, to be set again from
real records: half a second is where waiting for a small file is noticed, git and media get a second, and another machine gets more for
the way there and back.

**Not counted:** what the app reads ahead by itself; anything while the window is hidden; plans; the diffs inside Review and of commits.
A browser keeps no log, so opens there are not recorded. On this machine the wait for the local server is in `restMs` or `waitMs`.

## 13. Sources

Read on 2026-12-26: [OpenTelemetry log data model][otel-model], [JavaScript SDK 3.0][otel3], [JavaScript status][otel-js],
[file exporter][otel-file], [W3C Trace Context][w3c], [Electron releases][electron], [Google Cloud Observability prices][gcp-price],
[structured logging][gcp-json], [Ops Agent][gcp-agent], [VictoriaLogs][vl], [OpenObserve prices][oo-price],
[OpenObserve settings][oo-env], [Sentry prices][sentry-price], [Sentry for Electron][sentry-electron],
[Sentry self-hosted minimums][sentry-self], [Sentry licences][sentry-lic]. Versions, licences and Node ranges also from the npm
registry: `@opentelemetry/sdk-logs` 3.2.0, `@sentry/electron` 8.6.0, `@sentry/browser` 11.29.0.

Trials: VictoriaLogs 1.57.0 capped at 512 MB and OpenObserve 1.3.0 capped at 1 GB; peaks are the memory of the whole process group,
file cache included. Browser sizes: bundled with esbuild for ES2022, minified, gzip.

[otel-model]: https://opentelemetry.io/docs/specs/otel/logs/data-model/
[otel3]: https://opentelemetry.io/blog/2026/otel-js-sdk-3-0/
[otel-js]: https://opentelemetry.io/docs/languages/js/
[otel-file]: https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/
[w3c]: https://www.w3.org/TR/trace-context/
[electron]: https://releases.electronjs.org/releases.json
[gcp-price]: https://cloud.google.com/products/observability/pricing
[gcp-json]: https://docs.cloud.google.com/logging/docs/structured-logging
[gcp-agent]: https://docs.cloud.google.com/stackdriver/docs/solutions/agents/ops-agent
[vl]: https://docs.victoriametrics.com/victorialogs/
[vl-lic]: https://github.com/VictoriaMetrics/VictoriaLogs/blob/master/LICENSE
[oo-price]: https://openobserve.ai/pricing/
[oo-lic]: https://github.com/openobserve/openobserve/blob/main/LICENSE
[oo-env]: https://openobserve.ai/docs/environment-variables/
[sentry-price]: https://sentry.io/pricing/
[sentry-electron]: https://docs.sentry.io/platforms/javascript/guides/electron/
[sentry-self]: https://github.com/getsentry/self-hosted/blob/master/install/_min-requirements.sh
[sentry-lic]: https://open.sentry.io/licensing/
