import type { SessionEntry } from '@conduit/protocol/network/directory';
import type { AgentState } from '@conduit/workspace/sidebar-state';
import type { MarkState } from './pose';

/** A machine that cannot be reached says nothing true about its agent, so offline wins. */
export function markState(state: AgentState, offline = false): MarkState {
  if (offline) return 'offline';
  if (state === 'blocked') return 'needs_you';
  return state === 'stopped' ? 'ended' : state;
}

/** The same for the directory's words: an agent starting or checking is at work. */
export function directoryMarkState(state: SessionEntry['state'], offline = false): MarkState {
  if (offline) return 'offline';
  return state === 'starting' || state === 'checking' ? 'working' : state;
}
