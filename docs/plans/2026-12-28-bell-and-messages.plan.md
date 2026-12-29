# Bell and Messages: what needs me, what is new

Spec: `docs/specs/2026-12-26-ui-polish-and-search.md` §7 and §9. The owner approved the drawing on 2026-12-28, with one change to the
spec: the bell has no Open and History tabs. History is a toggle in its header, off by default, that adds what was read or answered
below the list.

## Two kinds, one rule

`packages/workspace/attention.ts` gets one function that says of every entry whether it needs me or is news. The bell, the tray, the
Dock and the phone all use it, so their numbers can't differ.

| Needs me | News |
|---|---|
| questions, approvals, access requests, Library changes, an agent that is blocked or stuck, a paused thread, an unread urgent message | an agent that finished unseen, one that rang its bell, a message to me, a message an agent didn't read after a second notice, a notice that wasn't sent, a failed action |

- The number counts Needs me. News alone gives a dot without a number.
- "Finished unseen" is the state `done` that the Agents list shows (`packages/workspace/sidebar-state.ts`). The bell takes it from the same
  place, so an agent is never new in one and seen in the other. This includes agents on other machines: their `turns` come with
  the directory already, so nothing changes in the Cloud.
- One agent has one row. If it needs me, its news waits.

## The calls

All four are sent by a person only (`sent-by.ts`), never by an agent, and need `machine.settings` on the machine they go to, as
`mcp:markRead` does today. A machine has one state, its owner's: marks by the owner count on all of the owner's devices, and nobody else's
marks exist. A guest is refused by the host and shown none of these controls, whatever the agent's sharing says.

| Call | Does | Refuses or leaves out | For whom it counts | A guest gets | An older machine |
|---|---|---|---|---|---|
| `mcp:markAllRead { requestId, upTo, sessionId? }` → `{ ok, ids, more? }` | marks messages to me read, up to the newest the window showed, for one agent or all | open questions, urgent messages, anything newer than `upTo` | the machine's owner | refused, no ids and no count | not sent, or answered `ok: false` with no ids: nothing is marked there, and Mark all read isn't offered for that machine's rows (it does not take `mcp:markRead` over the network either) |
| `attention:seen { episodes: [{ sessionId, episode }] }` | an agent's finish or bell was seen. Every finish and ring has a number, and only that number is cleared | blocked and stuck; a number that isn't the current one; an unknown agent (skipped without saying so) | the machine's owner | refused | not sent; seen in this window only, as today |
| `mcp:dismissItems { itemIds }` | clears a notice that wasn't sent and a message an agent didn't read. For the agents nothing changes | every other reason | the machine's owner | refused | not sent, and the row has no Mark read |
| `attention:quiet { target, until }`, `until` a time, `'muted'` or null | snoozes or mutes an agent or a thread | an unknown target; a time more than a day away | the machine's owner | refused | not sent; Snooze stays in this window's memory as today, Mute isn't offered |

- An older machine is known by a flag in its `state` (`quiets`), like `finds` and `readsAhead`.
- Known limit: the Agents list shows no ring for machines without a connection, since the directory has no field for it.
- A machine's snoozes and mutes reach this one only while the two are connected. The bell, the Dock and the alerts leave out what it
  says is quiet; without a connection they show what the directory says.
- Every list is limited (500 ids, 200 episodes), parsed strictly, and logged by count only.
- `ok: false` also comes with the ids that were marked before a write failed; the window brings back the rest. `more` says that a call
  marked its 500 and older ones are left: the window calls again.
- `attention:quiet` has no reply. The window shows what `state.quiet` says, so a refused one never looks as if it held.
- Agents that wait with `wait_sessions` see what they saw before: a ring counts as `needs_you`, and a person's snooze or mute doesn't matter.
- Known limits. Muting during a snooze ends it without a call for a need that began in between: the person has just looked at that agent.
  An agent on another machine whose snooze is ended early calls here only at the time it would have ended. The tray's own feed has no
  access requests, no Library changes and nothing of other machines, as before.
- The Dock takes the messages that need the owner on other connected machines from the window, as it takes the snoozes (slice 3), so it
  counts what the bell counts.
- A program may ring without end. While its ring is unseen, a later one gets a new number at most once a second, so seeing one can
  clear another that came within the same second.
- A need that starts during a snooze calls once when the snooze ends, if it still stands. One that called before doesn't call again.
- Muting hides news and its sound. What needs me still shows and still counts: a muted agent that is blocked stays in the bell.
- Snooze hides everything of the agent for ten minutes, as it does today, except what it asks: an approval a call waits on, or a question.
- Quiet state is kept with the engine's other state; an ended agent's or deleted thread's entry goes with it.

## Mark all read and Undo

- The rows go at once and the call goes out when the 5 s of Undo are over, or as the window closes. If Conduit stops before
  that, the rows are simply there again.
- `upTo` is what the window had when it was pressed, so a message that arrives during the 5 s stays new.
- Several machines each get their own call. A failure brings back that machine's rows and says so in one toast.
- The waiting marks live in one store that the bell, Messages and the Agents list read, so a row never stays in one of them.

## What the client shows

- **Row**, the same component in the bell and in Messages: icon, name, place, one line, time. On hover or focus: the check (news only)
  and "…" with Open, Mark read, Snooze 10 minutes, Mute or Unmute. A right click opens the same menu.
- **Bell header**: Mark all read, History, Sort, "…". Nothing of today's menu is dropped: filters, what cards show and the legend stay in "…".
- **Messages header**, on top in place of the bar at the bottom: New message, filter, Mark all read, "…". The filter has Unread, Urgent
  and This agent, each with its number. The chosen agent or Space stays visible while it filters.
- **Request rows** open as today, in the popup, the tab or the terminal. Permission requests open in place.
- **Keyboard**: arrows, j, k, Enter and o as today; h for History; e marks read; Shift+E marks all. "8 marked read" is announced.
- **Phone**: the "…" is always there, targets are 44 px.
- A muted agent or thread carries the mute icon in its list, where Unmute is in its menu.
- **Failed actions**: a toast with the variant `error` also becomes news until read. Toasts that confirm something leave nothing. They
  stay in the window's memory.

## Slices

1. **Rule and counts**: `attention.ts`, `tray-counts.ts`, `needs-counts.ts`, the tray's own copy of the number. Tests of the table above.
2. **Engine**: the four calls, episode numbers, quiet state, contracts, host rules, `resources.ts`, `sent-by.ts`, the flag. Tests for the owner,
   a guest, an agent and an older machine; a question and an urgent message survive Mark all read.
3. **Client state**: the store of waiting marks, Undo, sending as the window closes, `use-snooze.ts` on top of the engine's state.
4. **Bell and Messages**: the shared row, both headers, History toggle, keyboard, phone. Storybook states.
5. **Proof**: e2e with real mouse and keyboard (`attention/bell-news`, `messages/mark-all-read`), a visual scene for each state beside the
   drawing, changelog, spec.

Slices 1 and 2 are one builder's, 3 and 4 another's after them. Each part is committed by the lead of this branch after a review.
