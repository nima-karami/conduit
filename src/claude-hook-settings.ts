import * as path from 'node:path';
import type { StatusLineSetting } from './claude-user-status-line';

// see docs/plans/2026-11-14-policy-permissions-machinery.plan.md T4.1b (the gap check counts the same tools)
export const POST_TOOL_USE_MATCHER = '^(?:Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__.*)$';

// see docs/plans/2026-11-13-scheduler-auto-resume.plan.md "Settled decisions"
export interface StatusLineWrap {
  /** The user's effective status line at launch; its display keys are copied. */
  user: StatusLineSetting | null;
  /** Windows only: the Git Bash the wrapper runs the user's command with (never `bash` on PATH). */
  gitBash?: string;
}

/** `statusLine: null` = leave the status line alone (see blockers D6: no Git Bash on Windows). */
export function claudeHookSettings(i: {
  execPath: string;
  hookClient: string;
  hookLauncher?: string;
  statusLine: StatusLineWrap | null;
}): Record<string, unknown> {
  const base = `ELECTRON_RUN_AS_NODE=1 ${quotePosixArg(i.execPath)} ${quotePosixArg(i.hookClient)}`;
  const hook = (event: string) => ({
    type: 'command',
    command: `${base} hook ${event}`,
    timeout: 5,
  });
  const hooks = {
    hooks: {
      SessionStart: [
        {
          hooks: [
            {
              ...hook('SessionStart'),
              command:
                i.hookLauncher === undefined
                  ? `${base} session-context claude launch`
                  : sessionStartCommand(i.hookLauncher, 'claude', 'launch'),
            },
          ],
        },
      ],
      StopFailure: [{ matcher: 'rate_limit', hooks: [hook('StopFailure')] }],
      UserPromptSubmit: [{ hooks: [hook('UserPromptSubmit')] }],
      Stop: [{ hooks: [hook('Stop')] }],
      Notification: [
        {
          matcher: 'quota_auto_resume_fired|quota_auto_resume_stale|quota_auto_resume_disabled',
          hooks: [hook('Notification')],
        },
      ],
      PostToolUse: [
        { matcher: POST_TOOL_USE_MATCHER, hooks: [{ ...hook('PostToolUse'), async: true }] },
      ],
      PostToolUseFailure: [
        {
          matcher: POST_TOOL_USE_MATCHER,
          hooks: [{ ...hook('PostToolUseFailure'), async: true }],
        },
      ],
    },
  };
  if (i.statusLine === null) return hooks;
  const bash =
    i.statusLine.gitBash === undefined
      ? ''
      : ` CONDUIT_GIT_BASH=${quotePosixArg(i.statusLine.gitBash)}`;
  return {
    ...hooks,
    statusLine: {
      type: 'command',
      command: `ELECTRON_RUN_AS_NODE=1${bash} ${quotePosixArg(i.execPath)} ${quotePosixArg(i.hookClient)} statusline`,
      ...copiedDisplaySettings(i.statusLine.user),
    },
  };
}

function copiedDisplaySettings(
  u: StatusLineSetting | null,
): Partial<Pick<StatusLineSetting, 'padding' | 'refreshInterval' | 'hideVimModeIndicator'>> {
  const out: Partial<
    Pick<StatusLineSetting, 'padding' | 'refreshInterval' | 'hideVimModeIndicator'>
  > = {};
  if (u?.padding !== undefined) out.padding = u.padding;
  if (u?.refreshInterval !== undefined) out.refreshInterval = u.refreshInterval;
  if (u?.hideVimModeIndicator !== undefined) out.hideVimModeIndicator = u.hideVimModeIndicator;
  return out;
}

export const quotePosixArg = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function sessionStartCommand(
  launcher: string,
  cli: 'claude' | 'codex',
  origin: 'global' | 'launch' = 'global',
): string {
  const file = quotePosixArg(launcher);
  return `if [ -f ${file} ]; then /bin/sh ${file} session-context ${cli} ${origin}; fi`;
}

/**
 * Whether this launch wraps the status line. Windows needs a resolved Git Bash for the user's
 * command; without one the wrapper is not injected at all (blockers D6), never `bash` on PATH.
 */
export function statusLineWrapFor(i: {
  platform: string;
  env: Readonly<Record<string, string | undefined>>;
  gitBash: () => string | undefined;
  user: StatusLineSetting | null;
}): { wrap: StatusLineWrap | null; skipped?: string } {
  if (i.platform !== 'win32') return { wrap: { user: i.user } };
  const bash = i.env.CLAUDE_CODE_GIT_BASH_PATH || i.gitBash();
  if (!bash)
    return { wrap: null, skipped: 'no Git Bash found; status line left as the user set it' };
  return { wrap: { user: i.user, gitBash: bash } };
}

/** Where a launch's --settings file lives; the domain matches it to know the hooks are Conduit's. */
export function claudeSettingsFileOf(conduitMcpDir: string, sessionId: string): string {
  return path.join(conduitMcpDir, 'launch', `${sessionId}.settings.json`);
}
