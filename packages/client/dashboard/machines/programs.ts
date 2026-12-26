import { AGENT_CLIS } from '@conduit/workspace/conduit-mcp/install-types';
import type { OpenMachine } from './machine-list';

type Program = OpenMachine['agents'][number];
const known = new Set<string>(AGENT_CLIS);

/** A machine also reports its shells and custom agents, which nobody installs or signs in to. */
export const knownPrograms = (agents: readonly Program[]): Program[] =>
  agents.filter(({ cli }) => known.has(cli.replace(/^cli:/, '')));
