# Conduit Cloud speaks

Tier: FULL. Slice 4 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193). Builds on slices 2 and 3.

**Result:** a failed or refused request to Conduit Cloud can be found by the caller's trace id, and one record every 5 minutes shows how the
service is doing. Nothing private can enter its log, because every field is declared.

**Not in this slice:** sending anything to Google, the log agent, alerts (slice 5). Nothing is deployed and no server setting changes.

## Today

`reportFault` prints an error class and a known code, with no time, version or place. The Library adds a line with its route and git's own diagnostic.
Requests leave no record. The start line is `{"status":"ready","port":…}`, which the deployment proof reads. Nothing records an uncaught error.

## Decisions

| Question | Choice | Why |
|---|---|---|
| Where do lines go? | Standard output, one JSON line each. The system journal stores them | As today. The service writes no log file, so it can't fill its own state folder |
| Which requests get a record? | Refused ones at `INFO`, faults at `ERROR`, and those over 2 seconds at `WARN`. The rest are only counted in `health.summary` | Heartbeats and mail polling would drown the log |
| A flood of refused requests | At most 10 records a minute for one route and result, then one with the count. At most 40 records and 20 such counts a minute for each request event in all; the rest are counted | Anyone can cause refusals, over hundreds of routes and results, so they must not fill the journal |
| What names the route? | Our own pattern, such as `POST mail/batch`. An unknown address is `unmatched` | A real address can hold a code or an id |
| Is the caller's trace id trusted? | Read from `traceparent` when it has the standard form, otherwise absent. Never refused | It only joins records. A false one misleads nobody but its sender |
| Which ids are logged? | None but the trace id, in this slice | The trace id is enough to join both logs. Ids of people and devices would make the log personal data |
| Git's diagnostic from the Library | Replaced by the exit code and a fixed choice for the step that failed | The text can hold paths |
| The start line | A `cloud.ready` record with the port. The proof reads that | One shape for every line |

## The declared fields

One table holds every event Conduit Cloud can write, with its message, severity and fields. A field is an `id`, a `number` or a `choice` from a
fixed list. The writer takes only names from the table, so a new event can't be logged before it is declared. A field that isn't declared, or whose
value doesn't fit its kind, is dropped and counted in `health.summary` as `droppedFields`.

```ts
// apps/cloud/log.ts
export const events: Record<string, { severity; message: string; fields: Record<string, Kind> }>;
export function createCloudLog(o: { version: string; write?: (line: string) => void; now?: () => number }): CloudLog;
export interface CloudLog {
  event(name: EventName, fields?: Record<string, unknown>, error?: unknown): void;   // never throws
  close(): void;                                                                     // writes the open counts
}
// apps/cloud/fault.ts: reportFault(place, error) keeps its answer, cloud_unreachable
```

- The line comes from `formatRecord`, so it has the shape, redaction, error groups and repeat limit that the other programs have.
- `code` is kept only when it is on the known list in `fault.ts`, as today. Any other becomes `UNKNOWN`.
- An error also gives a top-level `stack_trace`: the fixed message, then the frames. Frames keep the file's name inside our bundle, never a folder.
- The version is built in by `build-network.mjs`, from `package.json`.

## `health.summary`, every 5 minutes and at a normal stop

| Field | Note |
|---|---|
| `rssMb`, `heapMb` | Memory |
| `loopDelayP99Ms` | From Node's `monitorEventLoopDelay`, reset each time |
| `requests`, `refused`, `faults`, `aborted` | Counts since the last summary |
| `routes` | For each declared route used: count, faults, p50 and p95 in ms. From fixed time buckets, so memory stays the same under load |
| `relayConnections`, `relayRefused` | Live now; connections refused since the last summary |
| `errorGroups` | The 10 most frequent: group and count |
| `databaseMb`, `freeDiskMb` | The free space of the state folder's disk |
| `droppedFields`, `droppedLines`, `limitedRequests` | Lines are dropped when standard output is more than 1 MB behind, and requests are left out past their limit |

A value that can't be read is left out. It never stops the summary.

## `traffic.summary`, every hour and at a normal stop

Asked for by the lead on 2026-12-27, to decide whether the server's network plan should change. It holds two numbers: the seconds it covers and
`relayBytes`, the bytes the relay sent. No person, machine or address.

- Counted in `relay-output.ts`, in the callback that runs once a piece was really sent. Bytes dropped with a closed connection don't count.
- **Not counted:** API answers, the web files (nginx sends them), and what encryption and WebSocket framing add. Google's own network graph shows the
  server's total. The README says so.

## Tasks

**T1. The writer.** `log.ts` with the table, `stack_trace`, the limit for refusals; version in the build.
The limit goes into the shared `createErrorLimiter`: a `WARN` record with a `result` and no error is grouped by event, `action`, `route`, `method`
and `result`. The server needs it too: since slice 3 a linked machine that is refused again and again writes a line for each try. Conduit Cloud's
refusals are `INFO`, so its writer asks for the limit by name.
- Checks: an undeclared field, a wrong kind and an unknown choice are dropped and counted; 500 refusals of one kind give 11 records that add up to
  500; an error's text, cause text and folder names never appear; a throwing output never reaches the caller.

**T2. Every writer uses it.** `reportFault` takes the place it was called from; the Library, invites, the start line and the failed start line in
`build-network.mjs`; uncaught errors through an `uncaughtException` handler that records and exits with 1. The monitor
event would let Node print the error's text to standard error, which goes to the same journal. The process always exits: a thread of its own ends it after a second if the record can't be written. `conduit-cloud backup` and `restore` keep their plain text: a person
reads it.
- Checks: each place gives its own event; a guard test refuses `console.` in `apps/cloud` outside `log.ts` and `operations/command.ts`; an uncaught
  error in a child process leaves a `FATAL` record and the same exit code as before.

**T3. Requests.** Route, result, status, `durationMs` and trace id for refused, failed and slow requests; one place sets a refusal's result.
- Checks: a refused call, a fault, an aborted upload and an unknown address each give the right record or count; a call from the engine's Cloud
  caller leaves the same trace id in both logs; a malformed `traceparent` changes nothing.

**T4. `health.summary`,** and the journal limit in `apps/cloud/deploy/`: a `journald` file with `SystemMaxUse=200M`, and a README section on
reading the log and what it holds.
- Checks: with a fake clock, a summary comes every 5 minutes and at stop; its counts match the requests made; the timer doesn't keep the process alive.

**T4b. `traffic.summary`.**
- Checks: with a fake clock, bytes that were sent are counted once, bytes dropped with a connection aren't, and the count starts again after each line;
  the line holds only the two declared numbers.

**T5. The marker test.** With one marker in a header, a query, a body, a name, a file path in the Library and a provider's answer, make calls that
succeed, are refused and fail. The marker is in no line. The test first proves it would see one that leaked.

## Risks

- **Cost for each request:** measured with the log on and off, 20,000 health requests, and reported. It should add under 0.05 ms.
- **`SystemMaxUse` covers the whole computer's journal,** not only Conduit Cloud. The README says so. The server is used for Conduit Cloud only
  (ASSUMED; the lead can confirm before slice 5).
- **The journal and slow disks:** Node writes to the journal's socket without waiting, so lines can pile up in memory. That is why there is a 1 MB limit.
- **Volume:** T4 estimates it from the size of a summary and of a refusal, so that slice 5 can state a cost.

## Done when

Named tests, typecheck, boundaries and the light checks pass; `verify:network:deployment` passes on GitHub or is reported as not run; the measured
cost for each request and the estimated volume a month are in the slice report.
