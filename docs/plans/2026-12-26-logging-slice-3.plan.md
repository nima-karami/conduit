# Follow an action

Tier: FULL. Slice 3 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193). Builds on slice 2.

**Result:** from a failed action's record, its records in the server, on the other machine and in Conduit Cloud are found by id.

**Not in this slice:** one id across machines (slice 7; older versions refuse unknown fields), Conduit Cloud's own records (slice 4: it reads
the header there), browser client records kept (slice 7).

## How it works

| Step | Id in both logs | Change to the messages |
|---|---|---|
| App to its server | `trace_id` | One optional field beside `method`. The server's reader takes only the fields it knows, so an older server ignores it |
| Server to another machine | `callId`: the id the call already has | None |
| Terminal on another machine | `sessionId` and `connectionId`: the opener's connection `epoch`, which both sides already hold | None |
| App or server to Conduit Cloud | `trace_id`, in the standard `traceparent` header | One header |

## Decisions

| Question | Choice | Why |
|---|---|---|
| How does a record get its trace id? | The server runs each request inside an `AsyncLocalStorage` context; the log file reads the id from it when a record is written | No call site changes, so none can forget. `packages/git/git-exec.ts` already uses the same tool |
| Where does the app start one? | In `ServerClient.call` and in its Cloud calls, unless the work already runs in a context | Every action that leaves the app passes there |
| Work the server starts itself (timers, watchers) | No trace id. A call it makes to another machine or to the Cloud starts one | An id shared by unrelated work would mislead |
| Work that outlives its request | Must not keep the id: a session's process, watchers and timers started by a request run outside the context | Otherwise a terminal's records all carry the id of the click that opened it, for days |
| What is logged for each call | One record at its end: name, `callId`, result, `durationMs`. `debug` when it worked, `warn` when it failed | `info` for every call would fill the log |
| The browser client | Sends no `traceparent` yet | Its records are dropped, so the id would lead nowhere, and it has little room left |

Ids come from peers, so each is checked before it is logged: 32 hex digits for a trace id, not all zeros; a UUID for the others. A trace id that doesn't
match is ignored, never refused.

**What the other machine learns:** nothing new. **What Conduit Cloud learns:** a random id for each action, so that it can tell which of its requests
belong together.

## Contracts

```ts
// packages/node-support/trace.ts
export function currentTrace(): string | undefined;
export function withTrace<T>(id: string | undefined, run: () => T): T;   // undefined runs outside any trace
export function ensureTrace<T>(run: () => T): T;                         // the current one, or a new one
export function traceparent(): string | undefined;                       // 00-<trace>-<span>-01
// packages/workspace/logging.ts: LogRecord gains traceId?; the line gains "trace_id" after "scope"
// packages/protocol/network/cloud-caller.ts: createCloudCaller takes headers?: () => Record<string, string>
// packages/protocol/network/channel.ts: Channel gains readonly connectionId: string
```

`packages/protocol` runs in the browser too, so it gets the header through an option and never imports Node.

## Tasks

**T1. The trace on one computer.** `trace.ts`; the log file adds the id; `ServerClient.call` sends it and logs a failed call; `PipeTransport` reads it and runs the
handler inside it; long-lived work leaves it.
- Checks: a failed call gives the same `trace_id` in both logs; two calls at once don't mix; an older server (the field ignored) and an older app
  (no field) work; a bad id is ignored; a session opened by a request writes its later records without the request's id.

**T2. Calls between machines.** The caller logs `callId` with its trace; `acceptChannel` runs each request in a new trace and logs `callId`, the kind of
action and the result.
- Checks: with two engines, a call that fails leaves its `callId` in both logs, and the caller's record also has the trace id; the
  arguments are in neither; a repeated id still runs once.

**T3. Terminals between machines.** Attach, refusal and close are logged on both sides with `sessionId` and `connectionId`.
- Checks: a terminal that is refused leaves both ids in both logs; typing and output add no record; the marker typed is in neither log.

**T4. Conduit Cloud calls.** `traceparent` from the app and the server; a failed call is logged with route name, result and time, never the address.
- Checks: the header reaches a test Cloud and parses; the Cloud accepts requests with and without it; the token is in no record; browser first load unchanged.

## Risks

| Risk | Guard |
|---|---|
| The context follows work it shouldn't | T1's check on sessions; long-lived starts go through `withTrace(undefined, …)` |
| Too many records | Successful calls only at `debug`; failures limited as in slice 2 only when they carry an error, so a machine that stays offline is logged once per change of state, not per try |
| Conduit Cloud refuses the header | Its checks look at host, origin and cookies only (`apps/cloud/main.ts`); T4 proves it |
| Files another session is changing | `conduit-mcp/host.ts` isn't needed: agent calls are logged in `network/tasks/calls.ts` |

## Verification

Named tests, type check, boundaries, lint, fallow and secret scan here. On GitHub: `logging`, `machine-page`, and the scenarios that drive a remote terminal and a
remote agent call.
