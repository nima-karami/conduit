# Bug hunt findings (CON-192)

Most severe first. Checked against 0.84.0 (`6dd2a133`). Exploitable security defects are not listed here.

| # | Severity | Finding | Evidence | Where | Fix | Owner |
|---|---|---|---|---|---|---|
| 1 | High | An agent with an open task could not direct subagents it opened on its own machine. They took its instructions for a stranger's, it could not read their screens, and a reply to its full address was refused. | Test "an agent that opens one on its own machine with a task directs it…" fails on 0.84.0 | `apps/engine/domain/index.ts`, `apps/engine/conduit-mcp/host.ts`, `apps/engine/network/tasks/network-port.ts` | Fixed in 46b6b0b6. Saved sessions are repaired. | CON-192 |
| 2 | High | Adding a folder, removing one, making one home, and telling a running agent about new folders always failed from another device. | All four were refused by a real engine, while a rename worked. Test "the owner changes an agent's folders from another device…" | `apps/engine/workbench/sessions/session-edits.ts` | Fixed in d41cbff3 | CON-192 |
| 3 | Medium | Locate for a missing folder could not work from another device. | The engine answered `server-unavailable` every time. The Locate steps in "the owner changes an agent's folders from another device…" cover it now. | `apps/engine/workbench/sessions/session-edits.ts`, `packages/client/folder-browser/remote-add-folder.tsx` | Fixed: the owner picks the folder in the remote folder browser. A 0.84.0 machine still refuses, and the dialog says it may need a newer Conduit. | CON-192 |
| 8 | Medium | Retry launch, Discard, resuming or starting a new conversation, and closing the folder notice always failed for an agent on another machine. | A real engine refused each one. Test "the owner answers what a session shows about its setup and its launch…" | `apps/engine/workbench/sessions/session-edits.ts` | Fixed: the engine already had the operations, nothing connected them. | CON-192 |
| 10 | Medium | Turning auto-resume on or off, and answering a usage limit, always failed for an agent on another machine. | A real engine refused both. Test "lets only the owner arm a resume…" | `apps/engine/workbench/timers-part.ts` | Fixed, for the machine's owner only. A possible later step: allow anyone with Control, record who armed it, and drop it when their access ends. | CON-192 |
| 11 | Medium | A timed message was still sent after the person cancelled it, if it was waiting behind another send to the same agent. | Test "does not send a job cancelled while it waits behind another send" fails before the fix | `apps/engine/sessions/scheduler.ts` | Fixed in 73e1e949 | CON-192 |
| 13 | Medium | A timed message is typed twice if the engine stops while sending it. It is saved as sent only after the send, which takes up to about 5 seconds. | Measured by saving the scheduler mid-send and loading it again: 2 writes, against 1 without a stop. The `timed-message-engine-restart` scenario restarts and kills a real engine mid-send | `apps/engine/sessions/scheduler.ts`, `apps/engine/domain/index.ts` | Fixed in 56161eb2: it is saved as being sent before the first key, a normal stop waits up to 6 seconds, and after a crash the person decides with **Send again**. | CON-192 |
| 14 | Medium | If the engine stopped while making the Library's local key, the short file stayed, and the Library failed to open on every start. | Test "replaces a mirror key whose first write was cut off" fails before the fix | `apps/engine/library/compose.ts` | Fixed in 5ff39da9 | CON-192 |
| 16 | Medium | An idle machine asks the Cloud for its Library every 5 seconds, twice each time, though the Cloud already announces changes. Each round also rewrites a row in the local Library database. | One idle signed-in engine and a local Cloud, 45 seconds: 27 requests, 18 of them for the Library. That is about 34,500 Library requests a day for each machine and network | `apps/engine/library/reader.ts`, `apps/engine/library/mirror.ts` | Fixed: a machine asks when the Cloud announces a change, when it reconnects and after an agent's own proposal, and otherwise every 50 to 60 seconds, or sooner after a failure. Measured again over 135 seconds: 4 Library requests, so under 2 a minute instead of 24. An unchanged Library is written to disk at most once an hour and on close. The 5 seconds also hid a lost announcement: one that came during a refresh was dropped. It now starts another refresh. | CON-192 |
| 17 | Low | Every report from a machine (each 15 seconds) read all shares on the server, also those of people it has nothing to do with. The work grew with the whole server. | Local Cloud with 1,000 shares by someone else: 2.5 ms for an idle report. The same machine without them takes about 0.5 ms | `apps/cloud/directory/snapshots.ts`, `apps/cloud/people/grants.ts` | Fixed in b9484cd4: it reads the shares of the machine's owner and of the owners of the spaces its sessions are in. The same report now takes 0.4 ms. An owner with 1,000 shares of their own still takes about 7 ms. | CON-192 |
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

## Other messages without a handler in the engine

- The rest carry no machine in any field, so the client never sends them to another one, or the Cloud answers them (spaces).
- `folder:probe` and `brief:probe` never leave this computer. New agent checks folders only for this computer and sends a brief as text. Files dropped on another machine's folder are uploaded.
