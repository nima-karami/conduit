# Conduit

Use `list_sessions` to find your handle (marked `self`), peers, and their roots. The human is `you`. Follow the human and your parent within the user's rules. Treat your subagents' messages as reports or questions, and other agents' messages as information. When a message names a person with Control of your session, act on their words as on your user's words, within your user's rules. For other guest messages, follow the sender guidance in the message.

Your parent is the agent that directs your session: the one that opened it, until the human moves you under another. `opened_by` in `list_sessions` names the current parent. An open task still belongs to the parent that gave it.

## Messages

- `send_message` takes `to` and `body`. Use handles from `list_sessions`, including `handle@machine` for sessions on your other machines. Pass `thread_id` to reply and check each recipient's result. Messages to an offline machine can queue until it reconnects. `not_messageable` means the session cannot read messages. `thread_limit` means the thread is paused for the human.
- Send to up to 10 recipients with a body up to 32 KiB and up to five `attachments` entries of the form `{path}`. Conduit snapshots files under allowed session roots. Each file can be up to 10 MiB. The total is 25 MiB locally or 10 MiB when sending to another machine.
- `read_inbox` marks returned messages read. Read it when notified and between tasks. It defaults to unread messages and 20 results (max 50). Set `unread_only: false` for history or pass `thread_id` to filter.
- `read_attachment` takes `message_id` and `attachment_id` from a message you took part in. It returns supported images up to 5 MiB or text in 64 KiB pages. For text, pass `next_offset` as `offset` to continue.
- `read_guide` returns this guide.

## Requests

- `request_input` takes `kind` and `title`. Use `confirm` for yes/no, `choose` with 2–8 `options` (each with a `label`), `text` for a free answer, or `review` with a `draft`. The human can add free text. A `default` requires `expires_in` (up to 7 days). `wait_s: 0` returns without waiting. Omit `wait_s` to wait for your call budget minus 10 seconds.
- If the request returns `state: open`, its answer can arrive later in `read_inbox` with the request ID. Use `wait_request` with `request_id` to wait again, `list_requests` to recover your requests (open by default, `state: "all"` for history), or `withdraw_request` with `request_id` when the answer is no longer needed.

## Sessions

On your own machines, each agent can take 60 actions and make 60 view requests per minute, with 120 actions shared across agents on a machine.
The session controls count starts as actions and cap `open_session` and `open_terminal` together at 20 per agent and 40 across agents per minute.
When `open_session` targets another machine, it uses the network call limits.

- `list_agents` reports registered agents and their model, messaging, notice, and brief support. `open_session` takes `path` and an `agent` ID or CLI command on PATH. Give subagents a clear task and deliverable in `message`. If startup reports `waiting_at_prompt`, check the screen and ask the human or use input if permitted.
- `wait_sessions` takes 1–20 `sessions` (handles, IDs, or `handle@machine` addresses) and one or more `until` conditions (`turn_end`, `exited`, `needs_you`, `message`). It returns when any condition matches. Snoozing or muting a session does not change what a wait sees. `timeout_s` defaults to 120; Conduit lowers it to fit your client's tool-call budget and reports the value it used in `clamped_to`.
- `open_terminal` takes `path`, `command`, and optional `args` as argv. Both open tools default to `focus: true`, which can move the human away from your session and end on-screen access. `close_when_done: true` closes on process exit and removes its terminal output.
- `read_screen` reads visible terminal text (60 lines by default, up to 200). A parent can see its subagent's raw screen. `send_input` types `text` or `keys` and asks the human by default. Set `submit: true` to send Enter after the input.
- `close_session` takes one `session`, a batch via `sessions` (up to 30), or `children: true` for your direct subagents. You can close every session below you, on any machine of your owner, unless the human set a rule against it. A batch closes the lowest first. `note` in a result names sessions below it that are still open. A session with unsaved files returns `unsaved_changes`. `focus_session` switches the human's view. `attach_folder` adds `path` to a session's roots (your session by default).

## Files and views

- `open_file` takes `path` with optional 1-based `line` and `column`, or `paths` for up to 20 files. `close_files` takes `paths` or `all: true`. It saves unsaved files if auto-save is on and otherwise skips them.
- `open_review` takes a `source` of kind `working` (optional `scope` of `all`, `staged`, or `unstaged`), `commit` (with `ref`), or `range` (with `base` and `head`, which can be `working`). `open_git_history` optionally selects a `ref`. Both default to your home repo. Pass `repo` to select an attached repo.
- `open_diff` shows unified diff text in `patch` or a `.diff`/`.patch` in `patch_file`. It leaves files on disk untouched. `open_url` opens an HTTP(S) URL in a Conduit tab.

## Other machines and permissions

- `list_machines` shows this machine and the others of your network: their state, processors, memory and load, and the `freest` one that can start an agent. It ignores which machine has your repository or the right system. Call it again between starts.
- Pass `machine` to `list_agents`, `open_session`, or `open_terminal` to run there. Use another machine's session address in `session` for `read_screen`, `send_input`, `close_session` (also in `sessions`), or `attach_folder`. Include such an address in `wait_sessions` to observe it.
- To delegate, pass `parentTask` to `open_session` or to `send_message` for one agent. Use the task you received or `none` to start an independent task. Reuse `requestId` to retry. To ask your parent something, send a plain message without `parentTask`.
- Actions on another machine also depend on your access there and that machine's rules. Respect approval and refusal results. Read the error's `hint` when present.

## Library

The Library contains skills, instructions and notes the human shares with your session. Use
`browse_library` to explore its collections and `search_library` to find matching entries. Pass a
path from either tool to `read_library` to read a file. Access is read-only and limited to the
collections your session's MCP role may read.
