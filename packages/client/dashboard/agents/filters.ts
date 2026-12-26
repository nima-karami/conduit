import type { Directory } from '@conduit/protocol/network/directory';
import { cliName } from '../../new-session/new-session-strings';
import { sessionMachine } from '../../sessions/session-machine';
import type { Choice, Filter } from '../../shell/seams';
import { pickedFilter } from '../picked-filter';
import { type AgentQuery, programOf, type SpaceView } from './agent-tree';
import { AGENTS_STR } from './agents-strings';
import type { SpaceItem } from './space-library';

type Option = { value: string; label: string };

function distinct(options: readonly Option[]): Option[] {
  return [...new Map(options.map((option) => [option.value, option])).values()];
}

const optionsOf = <T extends string>(labels: Record<T, string>) =>
  (Object.entries(labels) as [T, string][]).map(([value, label]) => ({ value, label }));

/**
 * Offers only what is there to choose between, and keeps whatever is picked so it can be cleared.
 * The order is never the agents' own: that changes while someone is choosing.
 */
export function agentFilter(
  directory: Directory,
  space: string | null,
  items: readonly SpaceItem[],
  query: AgentQuery,
  change: (query: AgentQuery) => void,
): Filter {
  const sessions = directory.sessions.filter((entry) => space === null || entry.space === space);
  const people = new Map(directory.people.map((person) => [person.id, person.name]));
  const networkOf = new Map(directory.spaces.map((entry) => [entry.id, entry.network]));
  const here = new Set(sessions.map(({ machine }) => machine));
  const used = directory.machines.filter(({ id }) => here.has(id));
  const known = new Set(used.map(({ id }) => id));
  const shared = sessions
    .filter(({ machine }) => !known.has(machine))
    .map((session) => ({
      value: session.machine,
      label: sessionMachine(undefined, session).name ?? '',
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
  const usedNetworks = new Set(sessions.map((entry) => entry.space && networkOf.get(entry.space)));
  const states = new Set<string>(sessions.map((entry) => entry.state));
  const kinds = new Set<string>(items.map((item) => item.kind));

  const groups = [
    {
      id: 'person',
      label: AGENTS_STR.person,
      options: used.map(({ owner }) => ({ value: owner, label: people.get(owner) ?? '' })),
    },
    {
      id: 'machine',
      label: AGENTS_STR.machine,
      options: [...used.map(({ id, name }) => ({ value: id, label: name })), ...shared],
    },
    {
      id: 'harness',
      label: AGENTS_STR.program,
      options: [...new Set(sessions.map((entry) => programOf(entry.harness)))]
        .sort()
        .map((value) => ({ value, label: cliName(value) })),
    },
    {
      id: 'network',
      label: AGENTS_STR.network,
      options: directory.networks
        .filter(({ id }) => usedNetworks.has(id))
        .map(({ id, name }) => ({ value: id, label: name })),
    },
    {
      id: 'state',
      label: AGENTS_STR.state,
      options: optionsOf(AGENTS_STR.states).filter(({ value }) => states.has(value)),
    },
    {
      id: 'library',
      label: AGENTS_STR.libraryType,
      options: optionsOf(AGENTS_STR.kinds).filter(({ value }) => kinds.has(value)),
    },
  ].map((group) => ({
    ...group,
    options: distinct(group.options.filter((option) => option.label !== '')),
  }));

  return pickedFilter(groups, query, change);
}

export function viewChoices(
  view: SpaceView,
  change: (view: SpaceView) => void,
): { sort: Choice; group: Choice } {
  return {
    sort: {
      value: view.sort,
      options: optionsOf(AGENTS_STR.sorts),
      pick: (sort) => change({ ...view, sort: sort as SpaceView['sort'] }),
    },
    group: {
      value: view.group,
      options: optionsOf(AGENTS_STR.groups),
      pick: (group) => change({ ...view, group: group as SpaceView['group'] }),
    },
  };
}
