import type { PolicyTarget } from '@conduit/workspace/conduit-mcp/policy-types';
import type { AskSummary } from '@conduit/workspace/conduit-mcp/ui-types';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';

/** These name no session, folder or file when the engine found no target for them. */
const ALONE: ReadonlySet<string> = new Set([
  'list_agents',
  'list_machines',
  'open_url',
  'close_files',
  'open_review',
  'open_git_history',
  'open_diff',
]);
const NOT_SHARED = 'not shared with you';
const AGENT = 'another agent';
const FOLDER = `a folder ${NOT_SHARED}`;

/** The same request without names, paths and text. What it does and how much stays: someone has to answer it. */
function bare(s: AskSummary): AskSummary {
  switch (s.tool) {
    case 'open_session':
      return { tool: s.tool, path: FOLDER, agent: s.agent, focus: s.focus };
    case 'open_terminal':
      return { tool: s.tool, path: FOLDER, command: 'a command', focus: s.focus };
    case 'open_file':
      return { tool: s.tool, path: `a file ${NOT_SHARED}`, line: null };
    case 'close_session':
      return { tool: s.tool, target: 'target' in s ? AGENT : `${s.total} agents` };
    case 'focus_session':
    case 'read_screen':
      return { tool: s.tool, target: AGENT };
    case 'send_input':
      return {
        tool: s.tool,
        target: AGENT,
        label: NOT_SHARED,
        home: 'text hidden',
        text: '',
        keys: s.keys,
      };
    case 'attach_folder':
      return { tool: s.tool, path: FOLDER, target: AGENT };
    case 'open_review':
      return { tool: s.tool, what: FOLDER };
    case 'open_diff':
      return { tool: s.tool, title: `files ${NOT_SHARED}` };
    case 'open_git_history':
      return { tool: s.tool, ref: null };
    case 'open_url':
      return { tool: s.tool, url: 'a page' };
    case 'close_files':
    case 'list_agents':
    case 'list_machines':
      return s;
  }
}

/**
 * An agent's question for someone who may see that agent. It can be about another one, or a folder, that is not shared
 * with them. What the engine can't follow to something they may see is withheld.
 */
export function askFor(
  ask: PendingAsk,
  targets: readonly PolicyTarget[] | null,
  sees: { session(id: string): boolean; file(path: string): boolean },
): PendingAsk {
  const seen = targets?.every(
    ({ sessionId, path }) =>
      (sessionId !== null || path !== null) &&
      (sessionId === null || sees.session(sessionId)) &&
      (path === null || sees.file(path)),
  );
  // A lasting permission is for the machine's owner to give.
  const once = { ...ask, grantable: false };
  if (seen && (targets?.length || ALONE.has(ask.tool))) return once;
  return { ...once, summary: bare(ask.summary), args: {} };
}
