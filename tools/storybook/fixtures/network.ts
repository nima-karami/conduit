import type { NetworkStore } from '../../../packages/client/shell/seams';
import type { Directory, Preferences } from '../../../packages/protocol/network/directory';

export const demoPeople: Directory['people'] = [
  { id: 'person-alex', name: 'Alex', roles: [], lastSeen: 0 },
  { id: 'person-sam', name: 'Sam', roles: [], lastSeen: 0 },
];

const demoDirectory: Directory = {
  revision: 1,
  me: 'person-alex',
  networks: [],
  machines: [],
  sessions: [],
  connections: [],
  spaces: [],
  people: demoPeople,
};

/** Signed in and online, with everything it is asked to remember kept in memory. */
export function demoNetworkStore(
  lastView: Preferences['lastView'] = 'dashboard',
  machines: Directory['machines'] = [],
  sessions: Directory['sessions'] = [],
): NetworkStore {
  const directory = { ...demoDirectory, machines, sessions };
  let preferences: Preferences = { lastView, showHiddenFolders: false, spaces: {} };
  const listeners = new Set<() => void>();
  const unreachable = async () => ({ ok: false, error: 'cloud_unreachable' }) as const;
  return {
    directory: () => directory,
    status: () => 'online',
    preferences: () => preferences,
    setPreferences(change) {
      preferences = { ...preferences, ...change };
      for (const listener of listeners) listener();
    },
    thisMachine: null,
    origin: 'https://conduit.example',
    retry() {},
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    cloud: { call: unreachable, library: unreachable },
  };
}

/** A Cloud that gives each route its one answer. A route without one has expired. */
export function answeringNetwork(answers: Record<string, unknown>): NetworkStore {
  const answer = async (route: string) =>
    answers[route] === undefined
      ? { ok: false, error: 'expired' }
      : { ok: true, value: answers[route] };
  const cloud = { call: answer, library: answer } as unknown as NetworkStore['cloud'];
  return { ...demoNetworkStore(), cloud };
}
