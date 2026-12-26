Redacted from real Codex Desktop 0.167.0-alpha rollout files (`session_meta`, `task_started`,
`token_count`, `task_complete`). `limit*.jsonl` are synthetic: the error shape comes from the
openai/codex source (`TurnCompleteEvent.error`, `CodexErrorInfo::UsageLimitExceeded`).
See the [CON-11 spike](../../../docs/runs/2026-11-13-con-11/spike.md).

`actions.jsonl` (CON-24): `event_msg`/`item_completed` items measured in local rollouts (2026-11-12) —
`CommandExecution`, `FileChange`, `McpToolCall` — with ids, paths and every output/content replaced by
`FIXTURE-*` markers, between a `task_started` and a `task_complete`.

`primary-meta.jsonl` and `guardian-meta.jsonl` exercise rollout selection in
`apps/engine/agents/codex-rollout.test.ts` and `apps/engine/domain/codex-rollout-watch.test.ts`. The primary
metadata lets the watcher bind to an interactive session. The guardian metadata identifies
a subagent rollout that the watcher ignores.
