// Claude Code hook client → server, one line on the MCP endpoint socket. Distinguished from a C6
// shim hello by its `conduitHook` key, so the frozen C6 contract is untouched.
// Client: resources/conduit-mcp/conduit-hook.cjs. see docs/specs/archive/2026-11-13-scheduler-auto-resume.md §3

export type HookEvent =
  | 'SessionStart'
  | 'StopFailure'
  | 'UserPromptSubmit'
  | 'Stop'
  | 'Notification'
  | 'StatusLine'
  | 'PostToolUse'
  | 'PostToolUseFailure';

export interface HookPost {
  conduitHook: 1;
  token: string;
  event: HookEvent;
  payload: unknown;
}

/** The server answers one ack line and closes. */
export type HookAck = { conduitHook: 1; ok: boolean };

export const HOOK_POST_MAX_BYTES = 256 * 1024;

export type SessionContextCli = 'claude' | 'codex';
export type SessionContextSource = 'startup' | 'resume' | 'compact';

export interface SessionContextRequest {
  conduitHook: 2;
  token: string;
  event: 'session-context';
  cli: SessionContextCli;
  source: SessionContextSource;
  mode: 'launch' | 'global';
  conversationId: string;
  payload: unknown;
}

export type SessionContextReply =
  | { conduitHook: 2; context: string }
  | { conduitHook: 2; context: null; reason: 'unknown_token' | 'nested_cli' | 'version_mismatch' };

export const SESSION_CONTEXT_MAX_CHARS = 600;
