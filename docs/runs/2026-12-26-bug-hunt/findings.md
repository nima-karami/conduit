# Bug hunt findings (CON-192)

Most severe first. Checked against 0.84.0 (`6dd2a133`). Exploitable security defects are not listed here.

| # | Severity | Finding | Evidence | Where | Fix | Owner |
|---|---|---|---|---|---|---|
| 21 | High | A window that shows another machine got the whole list of its agents again at every step of an agent's moving status, several times a second, and each machine reported the same to the Cloud. | Local Cloud, 25 agents, sent out by the Cloud before and after: list only with one agent moving 195 and 5 KB/s, list and one terminal 211 and 24, two windows 420 and 39 | `apps/engine/domain/index.ts`, `apps/engine/runtime/runtime.ts`, `packages/workspace/agents/agent-status-text.ts` | Fixed on its own branch for 0.85.1: what only moves on a terminal is no longer part of the list. Test `test/integration/engine/network-terminal-animation.test.ts` there. | CON-192 |
| 1 | High | An agent with an open task could not direct subagents it opened on its own machine. They took its instructions for a stranger's, it could not read their screens, and a reply to its full address was refused. | Test "an agent that opens one on its own machine with a task directs it…" fails on 0.84.0 | `apps/engine/domain/index.ts`, `apps/engine/conduit-mcp/host.ts`, `apps/engine/network/tasks/network-port.ts` | Fixed in 46b6b0b6. Saved sessions are repaired. | CON-192 |
| 2 | High | Adding a folder, removing one, making one home, and telling a running agent about new folders always failed from another device. | All four were refused by a real engine, while a rename worked. Test "the owner changes an agent's folders from another device…" | `apps/engine/workbench/sessions/session-edits.ts` | Fixed in d41cbff3 | CON-192 |
| 22 | Medium | Agents of another machine kept an old name and state after the connection dropped, when none of them was on screen at that moment. | Two tests that drop the channel and the whole line fail before the fix | `packages/client/host/transport.ts` | Fixed on the same branch: the list is asked for again whenever the window still shows one. While the machine is offline its row can still show an old name. | CON-192 |
| 23 | Medium | A terminal of another machine showed its older text twice after a drop. | Scenario `terminal-reconnect-history` without the fix: 143 lines where 82 were printed | `packages/client/terminal/terminal-pane.tsx` | Fix on its own branch, in review: the window joins what it has with what it is sent. | CON-192 |
| 25 | High | A full disk ended the engine within a second: saving failed, writing that to the log failed too, and nothing caught it. | Real engine and `hc` with their profile on a 24 MB disk image: exit code 1 after 995 ms | `apps/engine/main.ts` | Fixed for 0.85.1 with a small safe writer, which the logging work (CON-193) replaces. Both kept running in the same test. If the disk is already full when Conduit starts, the start can still fail. | CON-192 |
| 26 | Medium | What could not be saved was not tried again until something else changed. A restart before that forgot it. | Same test: 101 agents made on a full disk were still not in `sessions.json` 8 s after there was space again. Two new tests fail before the fix | `apps/engine/domain/index.ts`, `apps/engine/conduit-mcp/requests/request-service.ts` | Fixed: tried again every 30 s, and at once with the next change. With both fixes the same test saved all 102 agents. The list of agent launchers is not tried again, only written with its next change. | CON-192 |
| 27 | Medium | Two rarer writes could end a signed-in engine on a full disk: who is in a space, and the note that a subagent's machine went offline. | Two tests with a database that refuses the write. The first ended in an uncaught error before the fix | `apps/engine/network/session/lifecycle.ts`, `apps/engine/network/session/attention.ts` | Fixed: a warning. The note is tried again after a minute, and who is in a space with the next news. A removed space whose link could not be deleted waits for the next full list, usually at the next connection. | CON-192 |
| 3 | Medium | Locate for a missing folder could not work from another device. | The engine answered `server-unavailable` every time. The Locate steps in "the owner changes an agent's folders from another device…" cover it now. | `apps/engine/workbench/sessions/session-edits.ts`, `packages/client/folder-browser/remote-add-folder.tsx` | Fixed: the owner picks the folder in the remote folder browser. A 0.84.0 machine still refuses, and the dialog says it may need a newer Conduit. | CON-192 |
| 8 | Medium | Retry launch, Discard, resuming or starting a new conversation, and closing the folder notice always failed for an agent on another machine. | A real engine refused each one. Test "the owner answers what a session shows about its setup and its launch…" | `apps/engine/workbench/sessions/session-edits.ts` | Fixed: the engine already had the operations, nothing connected them. | CON-192 |
| 10 | Medium | Turning auto-resume on or off, and answering a usage limit, always failed for an agent on another machine. | A real engine refused both. Test "lets only the owner arm a resume…" | `apps/engine/workbench/timers-part.ts` | Fixed, for the machine's owner only. A possible later step: allow anyone with Control, record who armed it, and drop it when their access ends. | CON-192 |
| 11 | Medium | A timed message was still sent after the person cancelled it, if it was waiting behind another send to the same agent. | Test "does not send a job cancelled while it waits behind another send" fails before the fix | `apps/engine/sessions/scheduler.ts` | Fixed in 73e1e949 | CON-192 |
| 13 | Medium | A timed message is typed twice if the engine stops while sending it. It is saved as sent only after the send, which takes up to about 5 seconds. | Measured by saving the scheduler mid-send and loading it again: 2 writes, against 1 without a stop. The `timed-message-engine-restart` scenario restarts and kills a real engine mid-send | `apps/engine/sessions/scheduler.ts`, `apps/engine/domain/index.ts` | Fixed in 56161eb2: it is saved as being sent before the first key, a normal stop waits up to 6 seconds, and after a crash the person decides with **Send again**. | CON-192 |
| 14 | Medium | If the engine stopped while making the Library's local key, the short file stayed, and the Library failed to open on every start. | Test "replaces a mirror key whose first write was cut off" fails before the fix | `apps/engine/library/compose.ts` | Fixed in 5ff39da9 | CON-192 |
| 16 | Medium | An idle machine asks the Cloud for its Library every 5 seconds, twice each time, though the Cloud already announces changes. Each round also rewrites a row in the local Library database. | One idle signed-in engine and a local Cloud, 45 seconds: 27 requests, 18 of them for the Library. That is about 34,500 Library requests a day for each machine and network | `apps/engine/library/reader.ts`, `apps/engine/library/mirror.ts` | Fixed: a machine asks when the Cloud announces a change, when it reconnects and after an agent's own proposal, and otherwise every 50 to 60 seconds, or sooner after a failure. Measured again over 135 seconds: 4 Library requests, so under 2 a minute instead of 24. An unchanged Library is written to disk at most once an hour and on close. The 5 seconds also hid a lost announcement: one that came during a refresh was dropped. It now starts another refresh. News about sessions and machines alone no longer causes a Library request. A connected folder that is missing is looked for on the disk every 5 seconds, without asking the Cloud. An edit there that the Cloud did not get is tried again within seconds. | CON-192 |
| 17 | Low | Every report from a machine (each 15 seconds) read all shares on the server, also those of people it has nothing to do with. The work grew with the whole server. | Local Cloud with 1,000 shares by someone else: 2.5 ms for an idle report. The same machine without them takes about 0.5 ms | `apps/cloud/directory/snapshots.ts`, `apps/cloud/people/grants.ts` | Fixed in b9484cd4: it reads the shares of the machine's owner and of the owners of the spaces its sessions are in. The same report now takes 0.4 ms. An owner with 1,000 shares of their own still takes about 7 ms. | CON-192 |
| 18 | Low | Twice a second the engine reads every agent's screen and goes through all stored messages once per agent, also when nothing was printed or sent. | Timed in isolation with 20 idle agents, per pass: screens 0.8 ms of processor time at 120 by 40, 11 ms at 200 by 120. A copy of the message scan: 0.7 ms with 1,000 messages, 4.6 ms with 10,000. So about 0.3% of one core normally and about 3% at worst | `apps/engine/conduit-mcp/host.ts`, `apps/engine/runtime/session-screens.ts` | No change: too little to gain. If it ever matters, keep a screen's last reading until something is printed. | CON-192 |
| 19 | Low | On a Mac, a connected folder that disappears together with the folder above it stays **connected** on screen until a new Library version comes. The Mac's file watch usually reports nothing. | A watch on a folder whose parent is deleted: no event in 9 of 10 tries, while all 8 edits were reported | `apps/engine/library/connected-folders.ts` | Fixed: every Library round, about once a minute, also checks that the folder is there. | CON-192 |
| 20 | Low | What the Cloud sends out grows with machines times machines: a change in one session is announced to every connected device, and each announcement repeats the machine and its owner because their "last seen" moved. | Local Cloud, 5 engines, 20 sessions and one window: 51 MB out a day while idle, plus 9 KB for each change of a session. Two thirds of the idle part are the answers to reports, a quarter is asking for mail every 15 seconds | `apps/cloud/directory/view.ts`, `apps/cloud/directory/module.ts` | No change to this part. An earlier version of this line gave 3.4 GB a month in all. That was wrong: it left out windows that watch another machine, which finding 21 measures. Later options: ask for mail when it is announced and once a minute, which saves about a quarter of the idle traffic; or a hosting network with a larger free allowance. Count the real relay traffic before choosing the second. | CON-192 |
| 24 | Low | A changed file on another machine is announced to a window twice in a row. | Seen in the traffic measurement: four small messages for each change, one of them double | `apps/engine/workbench/search/window-search.ts:226` | None: the messages are small. | CON-192 |
| 12 | Low | Renewing a timed message during its own send used up the renewed one without sending it. | Test "refuses to renew a job that is being sent" fails before the fix | `apps/engine/sessions/scheduler.ts` | Fixed in 73e1e949: refused with a message, as editing already was. | CON-192 |
| 15 | Low | "stops telling about a file once its project is no longer shared" can fail on a busy machine: the file change arrives too late. | Failed once in a full run with two shards at once, passed 3 of 3 alone | `apps/engine/workbench/channel.test.ts:634` | Not looked into | CON-190 |
| 4 | Low | `list_sessions` gave `home: ""` and `roots: [""]` for sessions on another machine. | Seen in a live 0.84.0 list | `apps/engine/conduit-mcp/tools.ts` | Fixed: the fields are left out. Folder paths are kept out of the Cloud on purpose (`apps/engine/network/session/heartbeat.ts:64`). | CON-192 |
| 9 | Low | A missing folder on another machine was shown as `machine:<id>:/path`. | Seen in the `locate-missing-home` scene | `packages/client/agent-setup/agent-scope-copy.ts` | Fixed: the prefix is left out. | CON-192 |
| 5 | Low | `survives_logout` was `null` for every machine, so it said nothing. | Seen in a live 0.84.0 list | `apps/engine/network/tasks/network-port.ts`, hard-coded | Fixed: the field is gone. | CON-192 |
| 6 | Low | 31 unit tests in the workbench and network session suites fail on a Mac. 28 pass when `TMPDIR` is a real path. The other 3 fail on unchanged code too; one of them looks for the word "private", which is in every Mac temp path. | Runs with and without a real `TMPDIR`, and on unchanged code | `apps/engine/workbench`, `apps/engine/network/session` | Use real paths in the test helpers, and a rarer word | CON-190 |
| 7 | Low | "does not change how Linux ends" fails on a Mac. It runs the Linux teardown there. "is swept by the runner under the app's instance name" fails there too: it starts a scenario that a Mac refuses to run. | The first fails on unchanged code too; the second fails every time alone, in files this branch does not touch | `test/repository/mac-e2e-not-run.test.ts:114`, `test/e2e/mac-e2e-profile.test.ts:85` | Not looked into | CON-190 |

## Checked, and works in 0.84.0

- A session opened from another machine can reply to its parent. Checked live.
- Its start note names the parent with its machine. Checked live.
- Another machine cannot speak as an agent here. Three tests added in e4842dc0; each fails when the sender checks are removed.
- On one machine, `open_session` and `send_message` are safe to repeat. The same request sent twice, in turn or
  at once, makes one session or one message. Measured on a real engine; no permanent test yet.
- A repeated Library proposal or friction entry is stored once: the Cloud handles one request per network at a time
  and checks the id. Read in the code (`apps/cloud/library/module.ts`, `changes.ts`, `friction.ts`), not measured.
- Starting an agent is safe to repeat, also after a crash: one id makes at most one session. The existing tests in
  `apps/engine/network/session/launch.test.ts` cover a crash on both sides of making it. They pass.
- The engine saves its lists through a temporary file and a rename, so a stop leaves the old or the new file.
  Read in the code (`packages/workspace/atomic-write.ts`).
- Locate works between two engines. The `network/folder-browser` scenario passed at 58c7bc8a.
- Signing in, passkeys, and joining a machine or a desktop app: a challenge works once and expires, codes allow few
  tries, and removing a passkey needs a recent sign-in. Read in `apps/cloud/identity`; its 45 tests pass on a local Cloud.
- Permissions between machines do what the people and access spec says. New tests cover what View lets through, what a
  Guest sees, and that only a machine's owner can share it. Each fails when its rule is loosened.

## Many agents at once (0.85.0, on a MacBook Air)

| Question | Result |
|---|---|
| Does the engine hold up when many agents start together? | Yes. 20 pretend agents started in 48 ms. |
| Do Codex's app servers get in each other's way? | No. One is ready in 37 ms, the slowest of 20 together in 281 ms, and in 1.1 s at the lowest processor priority. The start gives up after 15 s. Each takes about 58 MB. The very first start took about 2 s. |
| What limits agents that open agents? | 10 a minute for each caller and 20 in all. Nothing limits how many run (read in the code). A Claude agent took about 332 MB on average, so memory runs out first. |
| What does **Relaunch all stale** do? | It restarts every stale agent at once (read in the code). With the numbers above that needs no queue. Real Claude agents were not started together (ASSUMED to behave alike). |
| Does choosing the freest machine look at memory? | Only as a last resort: a machine above 85% comes last. |

## A slow disk

No defect. The real engine with 8 agents that print all the time, once on a normal disk and once with 50 ms added to each of
the engine's blocking file writes, 12 seconds each:

| | Normal | 50 ms more per write |
|---|---|---|
| Typical answer | 0.3 ms | 0.3 ms |
| Slowest 1% | 0.9 ms or more | 45 ms or more |
| Longest answer | 1.3 ms | 59 ms |
| Starting 8 agents | 0.12 s | 5.4 s |

While agents work, the engine makes one or two blocking writes a second, all for terminal history. Starting an agent makes
about ten in a row. That is left as it is, since 50 ms for each write is a very slow disk.

Not covered: the engine was not signed in, each speed ran once, and the database, background writes, reads and `hc` were not
slowed.

## Other messages without a handler in the engine

- The rest carry no machine in any field, so the client never sends them to another one, or the Cloud answers them (spaces).
- `folder:probe` and `brief:probe` never leave this computer. New agent checks folders only for this computer and sends a brief as text. Files dropped on another machine's folder are uploaded.
