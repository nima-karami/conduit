# CON-100 · Agent CLI setup measurements

The Linux measurements used Claude Code 2.1.336, Codex CLI 0.171.0, Cursor Agent 2026.11.19-f005e9d, and OpenCode 2.2.7. The probes ran those installed binaries with fresh homes, synthetic hook scripts, a local stdio MCP server, and a loopback model API. Captured request bodies establish what each CLI sends to a provider. The endpoint supplied canned tool calls for the guide test and returned HTTP 400 to end the turns. No hosted model inference or owner credentials were used.

Run from the worktree with Python 3.11+ and `pexpect` available.

```sh
probe_root=/tmp/claude-1000/s/339747538049/scratchpad/con100
mkdir -p "$probe_root"
python3 docs/runs/2026-12-04-CON-100/probe.py "$probe_root"
```

The [probe](probe.py) prints the exact commands and full disposable paths. In excerpts below, `<home>` is the fresh home for that case.

## 1. Does SessionStart run before MCP initialize?

```text
+ claude -p --model sonnet --output-format stream-json --verbose --include-hook-events -- 'Reply OK.'
events: ['S0_USER_CONTEXT', 'initialize']
+ claude --model sonnet
events: ['S0_USER_CONTEXT', 'initialize']
+ codex --no-alt-screen
events: ['initialize', 'S0_CODEX_CONTEXT', 'S0_OTHER_CONTEXT']
+ codex exec --skip-git-repo-check --sandbox read-only --json --dangerously-bypass-hook-trust 'Reply OK.'
events: ['initialize', 'S0_CODEX_CONTEXT']
```

Claude read its global user MCP entry from `$CLAUDE_CONFIG_DIR/.claude.json` with that variable set. Codex read the equivalent entry from `$CODEX_HOME/config.toml`. Both the command hook and the MCP server appended to the same event log. In the PTY, Claude ran at startup after accepting the fixture API key. Codex initialized before the first turn’s trusted hook events after entering `Reply OK.` (trust setup in check 4).

**Verdict.** Interactive Claude and Claude print mode both confirm the D2 ordering assumption for this fixture. A Claude SessionStart hook can need the handle before MCP assigns it. Interactive Codex and Codex exec showed the opposite order for the same two events. The cases exercise initial startup on Linux with a local stdio server. Transport timing for Conduit's production endpoint was outside this probe.

## 2. Does Claude merge user hooks with launch settings?

```text
+ claude -p --model sonnet --output-format stream-json --verbose --include-hook-events --settings <home>/launch.json --plugin-dir <home>/plugin -- 'Reply OK.'
events: ['S0_USER_CONTEXT', 'S0_FLAG_CONTEXT', 'initialize']
```

The relative order of the two hooks varied across runs. Both hook responses reported `SessionStart:startup`, `exit_code: 0`, and `outcome: success`. The requests contained both markers. The SHA-256 digest and nanosecond mtime of `$CLAUDE_CONFIG_DIR/settings.json` matched before and after startup in the print-mode runs.

**Verdict.** D3's assumed merge is confirmed. Keep the launch marker so the global hook stays silent in opened sessions. The startup result supplies no evidence for the §3.3 assumption that Claude rewrites `settings.json`, and does not settle other running-session paths. The mtime guard still protects against concurrent edits.

## 3. Where does SessionStart output go?

The commands in checks 1 and 2 supplied this stdout shape, with a distinct marker for each hook.

```json
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"S0_USER_CONTEXT"}}
```

```text
API /v1/messages?beta=true ['S0_USER_CONTEXT']
API /v1/messages?beta=true ['S0_USER_CONTEXT', 'S0_FLAG_CONTEXT', 's0-plugin-skill']
API /v1/responses ['S0_CODEX_CONTEXT']
```

**Verdict.** The installed Claude and Codex clients both include `hookSpecificOutput.additionalContext` from SessionStart in their outbound model request. This settles the output envelope for §3.2. The Codex request used a hook that was allowed to run.

## 4. How does Codex key trust, and what happens when an entry moves?

```text
+ codex exec --skip-git-repo-check --sandbox read-only --json 'Reply OK.'
events: ['initialize']
+ codex --no-alt-screen
Hooks need review
2. Trust all and continue
```

The probe selected item 2 in a PTY for two disposable command hooks. The same exec command then ran after each edit to the list. The user `hooks.json` format was `{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"…"}]}]}}`. The TUI persisted trust in `config.toml` in `[hooks.state]`. The two keys ended in `hooks.json:session_start:0:0` and `hooks.json:session_start:0:1`. Each had a different `trusted_hash = "sha256:…"`.

| Case | Event log |
| --- | --- |
| Both entries trusted | `initialize, S0_OTHER_CONTEXT, S0_CODEX_CONTEXT` |
| First command edited in place | `initialize, S0_OTHER_CONTEXT` |
| First command deleted, second moves to index 0 | `initialize` |
| Original entries restored | `initialize, S0_CODEX_CONTEXT, S0_OTHER_CONTEXT` |

**Verdict.** D7's change and move assumptions are confirmed for two commands in one group. An untrusted hook was skipped in exec, and the TUI offered review before trust. The statement that Conduit cannot read trust state is overturned as a filesystem claim for this version. Trust state is readable in `config.toml`. This probe did not establish a stable programmatic contract for computing or interpreting the hashes. D7's always-show-the-note default avoids depending on that internal representation.

## 5. What shell and command form work on Windows, including a missing script?

The lane could not run a native Windows probe. The [remote runner](../../../tools/e2e-remote.mjs) pushes a temporary ref before dispatch, and the lane had explicit instructions against pushing. The [Windows workflow](../../../.github/workflows/e2e.yml) also has no provisioning step for these agent CLIs. An authorized Windows run would need pinned Claude and Codex binaries, isolated config and home directories, and a SessionStart probe that records its parent shell and tests paths with spaces with the launcher and script present, with the script absent, and with the launcher absent. The shell selection and exit/output contract remain **unmeasured on Windows**.

The POSIX fallback was exercised directly with the real Linux `/bin/sh`. Both fixture paths contained spaces.

```sh
/bin/sh -c 'if [ -x "<home>/stable launcher" ] && [ -f "<home>/hook script" ]; then "<home>/stable launcher" "<home>/hook script"; fi'
```

| Fixture | Exit status | Output |
| --- | --- | --- |
| Both present | 0 | `S0_POSIX_RAN` |
| Script missing | 0 | Empty |
| Launcher and script missing | 0 | Empty |

**Verdict.** This supports D11's POSIX guard. The Windows form is unresolved.

## 6. Which skill locations load?

```text
+ opencode debug paths config
<home>/.config/opencode
+ opencode run --standalone --format json 'Reply OK.'
API /v1/chat/completions ['s0-opencode-user', 's0-opencode-project']
+ cursor-agent --trust -p --output-format stream-json /s0-cursor-user
Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.
events: []
```

OpenCode advertised different skill names seeded at `$XDG_CONFIG_HOME/opencode/skills/s0-opencode-user/SKILL.md` and `<project>/.opencode/skills/s0-opencode-project/SKILL.md`. The location matches the [OpenCode skill discovery documentation](https://opencode.ai/docs/skills/).

Claude's combined command in check 2 advertised `s0-plugin-skill` from `<home>/plugin/skills/s0-plugin-skill/SKILL.md`, with a plugin manifest at `<home>/plugin/.claude-plugin/plugin.json`.

Cursor's isolated home had a user skill under `~/.cursor/skills/`, a different project skill under `.cursor/skills/`, and a disposable `sessionStart` hook under `~/.cursor/hooks.json`. The authentication error preempted any runtime measurement. The installed `cursor-agent --help` advertises `--plugin-dir`, and [Cursor's published agent guidance](https://cursor.com/blog/agent-best-practices) describes skills and hooks. The installed CLI's user-level skill directory and SessionStart support remain unmeasured.

**Verdict.** D7's OpenCode global skill location and Claude's D4 plugin skill discovery are confirmed. The Cursor rows are still assumptions for this CLI, so the spec's decision to omit those items can stand as a v1 scope choice.

## 7. Can the agent read the guide outside the project?

The fixture guide lived at `<home>/.config/conduit/guide.md`, outside `<home>/project`. The loopback endpoint sent a Claude `Read` call and a Codex `exec_command` call containing `cat <home>/.config/conduit/guide.md`. The CLI executed or rejected each call with its real permission handling.

```text
+ claude -p --model sonnet --output-format stream-json --verbose --permission-mode default -- 'Reply OK.'
"subtype":"permission_denied","tool_name":"Read","decision_reason_type":"workingDir","decision_reason":"Path is outside allowed working directories"

+ codex exec --skip-git-repo-check --sandbox read-only --json 'Reply OK.'
"exit_code":0,"status":"completed"
API /v1/responses ['S0_GUIDE_CONTENT']
```

**Verdict.** D13's direct-read assumption fails for Claude's default noninteractive permissions. Use the recorded read-only MCP fallback for Claude. Codex's read-only Linux sandbox allowed the same out-of-project path. The result covers the tested permission modes and fixture path.

## Repository verification

`npm run verify` passed formatting, type checking, build, unit tests (15,191 passed), tray checks, and Fallow. The dependency audit stopped the gate on unapproved advisories for `cross-spawn`, `dompurify`, and `tar`. This measurement commit changes only the report and probe. The separate secret scan and E2E sleep check passed. Semgrep was unavailable locally.
