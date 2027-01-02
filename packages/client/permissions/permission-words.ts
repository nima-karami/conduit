import type { Decision, ToolRule } from '@conduit/workspace/conduit-mcp/policy-types';
import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { ROLES_STR, TOOLS_STR } from './permissions-strings';

export const toolWords = (tool: ToolName): string => MCP_STR.ask.wants[tool];

export const decisionWords = (decision: Decision): string => ROLES_STR.decision[decision];

/** A rule as a person reads it, one word or phrase for each field that is set. */
export function ruleWords({ decision, when, reach, move }: Partial<ToolRule>): string {
  return [
    decision && decisionWords(decision),
    when && TOOLS_STR.when[when],
    reach && TOOLS_STR.reach[reach],
    move && TOOLS_STR.move[move],
  ]
    .filter(Boolean)
    .join(' · ');
}

export function activityTime(at: string): string {
  const date = new Date(at);
  const today = new Date();
  if (date.toDateString() === today.toDateString())
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  today.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString()
    ? 'Yesterday'
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
