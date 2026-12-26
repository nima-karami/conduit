import type { NetworkEvent } from '@conduit/protocol/network/directory';
import type { CallOutcome } from '@conduit/protocol/network/tasks';

/** One part of the engine. `services.ts` starts them, asks each in turn, and closes them in reverse. */
export interface EngineModule {
  /** Null when the method isn't this module's. */
  handle(method: string, params: unknown, connection: number): Promise<unknown> | null;
  connectionClosed(connection: number): void;
  start(): Promise<void>;
  close(): Promise<void>;
}

/** Facts about local sessions that the network, workbench and Library modules need. */
export interface SessionReader {
  /** Sessions with a live terminal. */
  running(): string[];
  /** Every session this machine still knows, ended ones too. */
  all(): string[];
  /** Real paths of the folders open in the session; empty when it is gone. */
  roots(session: string): string[];
  /** The Cloud's id of the session's space, or null when it has none or it isn't registered. */
  space(session: string): string | null;
  /** The agent role that decides which collections the session reads. */
  role(session: string): string;
}

/** What the engine knows about its own place in the network. The network module provides it. */
export interface NetworkView {
  /** Null while signed out. */
  self(): { device: string; person: string } | null;
  /** `null`: not known yet. Only a list that lacks a network means access to it is gone. */
  networks(): { id: string; name: string; owner: string }[] | null;
  /** `null` means the sign-in changed: read `self` and `networks` again. */
  onEvent(listener: (event: NetworkEvent | null) => void): () => void;
}

export const LIBRARY_TOOLS = [
  'browse_library',
  'search_library',
  'read_library',
  'submit_library_proposal',
  'record_friction',
  'read_friction',
] as const;
export type LibraryTool = (typeof LIBRARY_TOOLS)[number];
/** The Library module provides it; the MCP server calls it with arguments it has not checked. */
export interface LibraryTools {
  call(tool: LibraryTool, args: unknown, session: string): Promise<CallOutcome>;
}

export const AGENT_TOOLS = ['submit_worker_report', 'cancel_task'] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];
/** What an agent does with a task it has or gave. Its arguments are not checked yet. */
export interface AgentTools {
  call(tool: AgentTool, args: unknown, session: string): Promise<CallOutcome>;
}
