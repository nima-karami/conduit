import { AGENT_CLIS } from '@conduit/workspace/conduit-mcp/install-types';
import type { OpenMachine } from './machine-list';

export type Program = OpenMachine['agents'][number];
const known = new Set<string>(AGENT_CLIS);
const bare = (cli: string) => cli.replace(/^cli:/, '');

/** A machine also reports its shells and custom agents, which nobody installs or signs in to. */
export const knownPrograms = (agents: readonly Program[]): Program[] =>
  agents.filter(({ cli }) => known.has(bare(cli)));

const ORDER: readonly string[] = AGENT_CLIS;

/** The ones it has, in the same order on every machine. */
export const installedPrograms = (agents: readonly Program[]): Program[] =>
  knownPrograms(agents)
    .filter(({ state }) => state !== 'not_installed')
    .sort((a, b) => ORDER.indexOf(bare(a.cli)) - ORDER.indexOf(bare(b.cli)));
