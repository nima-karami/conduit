import type { MachineFacts, MachineIcon } from '@conduit/protocol/network/machine-facts';
import { useCallback, useContext, useSyncExternalStore } from 'react';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';

const POLL_MS = 5000;
/** A machine starts to measure when it is asked, so the first answers may come without numbers. */
const SOON_MS = 700;
const SOON_TIMES = 2;
/** After this long without an answer a number says nothing about the machine any more. */
const KEEP_LOAD_MS = 20_000;

type Facts = ReadonlyMap<string, MachineFacts>;
const NONE: Facts = new Map();

/** Both come from one schema, so their keys are in one order. */
const same = (a: MachineFacts, b: MachineFacts) => JSON.stringify(a) === JSON.stringify(b);

/** One for each network store, so any number of screens share one poll. */
function createFacts(network: NetworkStore) {
  let facts = NONE;
  const listeners = new Set<() => void>();
  let watchers = 0;
  let wired = false;
  let person: string | null = null;
  /** The set of machines the last request was for. */
  let asked: string | null = null;
  let asking: AbortController | null = null;
  let next: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let answered = false;
  let soon = SOON_TIMES;
  /** An old Cloud refuses the route: don't ask again until a screen is opened or the connection changes. */
  let refused = false;
  /** The last request got no answer, which can pass. */
  let failed = false;
  let status = network.status();
  /** Moves with a change made here, which an answer already on its way doesn't have. */
  let revision = 0;

  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const online = (id: string) =>
    network
      .directory()
      ?.machines.some((one) => one.id === id && one.access !== 'locked' && one.online) ?? false;

  const pause = () => {
    clearTimeout(next);
    next = undefined;
  };

  const put = (to: Facts) => {
    const unchanged =
      to.size === facts.size &&
      [...to].every(([id, one]) => {
        const before = facts.get(id);
        return before !== undefined && same(before, one);
      });
    if (unchanged) return;
    facts = to;
    for (const listener of listeners) listener();
  };

  const expire = () =>
    put(new Map([...facts].map(([id, one]) => [id, one.load ? { ...one, load: null } : one])));

  const forget = () => {
    asking?.abort();
    asking = null;
    pause();
    clearTimeout(expiry);
    person = null;
    asked = null;
    answered = false;
    refused = false;
    failed = false;
    put(NONE);
  };

  const ask = (machines: string) => {
    pause();
    asked = machines;
    const abort = new AbortController();
    asking = abort;
    const sent = revision;
    void network.cloud.call('GET machines', { signal: abort.signal }).then((answer) => {
      // Signed out meanwhile: this belongs to nobody.
      if (asking !== abort) return;
      asking = null;
      if (sent !== revision) asked = null;
      else {
        // An old Cloud doesn't know the route. Anything else can pass.
        refused =
          !answer.ok && !answered && (answer.error === 'not_found' || answer.error === 'invalid');
        failed = !answer.ok && !refused;
        if (answer.ok) {
          answered = true;
          clearTimeout(expiry);
          expiry = setTimeout(expire, KEEP_LOAD_MS);
          put(new Map(answer.value.machines.map((one) => [one.id, one])));
          if (answer.value.machines.every(({ load, id }) => load || !online(id))) soon = 0;
        }
        if ((watchers || failed) && !refused && !hidden()) {
          next = setTimeout(
            () => {
              next = undefined;
              if (failed) asked = null;
              sync();
            },
            soon > 0 && !failed ? SOON_MS : POLL_MS,
          );
          if (!failed) soon--;
        }
      }
      sync();
    });
  };

  const sync = () => {
    if (network.status() !== status) {
      status = network.status();
      if (refused || failed) {
        pause();
        asked = null;
      }
      refused = false;
      failed = false;
    }
    if (status === 'signed-out') return forget();
    const directory = network.directory();
    if (!directory) return;
    if (person !== null && directory.me !== person) forget();
    if (!listeners.size || asking || refused || hidden()) return;
    // Only what the reader may open has facts.
    const machines = directory.machines
      .flatMap((machine) => (machine.access === 'locked' ? [] : [machine.id]))
      .sort()
      .join(' ');
    if (!machines) return;
    person = directory.me;
    if (machines !== asked || (watchers && next === undefined)) ask(machines);
  };

  const visibility = () => {
    if (hidden()) pause();
    else sync();
  };

  return {
    facts: () => facts,
    subscribe(listener: () => void, watch: boolean) {
      if (!wired) {
        wired = true;
        // Kept for good: a sign-out has to be seen also while no screen is open.
        network.subscribe(sync);
      }
      if (!listeners.size && typeof document !== 'undefined')
        document.addEventListener('visibilitychange', visibility);
      listeners.add(listener);
      if (watch) {
        if (!watchers++) soon = SOON_TIMES;
        refused = false;
      }
      sync();
      return () => {
        listeners.delete(listener);
        if (watch && --watchers === 0) pause();
        if (!listeners.size && typeof document !== 'undefined')
          document.removeEventListener('visibilitychange', visibility);
      };
    },
    async setIcon(machine: string, icon: MachineIcon) {
      const signedIn = person;
      const answer = await network.cloud.call('PUT machines/:id/icon', {
        params: { id: machine },
        body: { icon },
      });
      if (!answer.ok) return false;
      if (person !== signedIn) return true;
      revision++;
      const known = facts.get(machine);
      if (known) put(new Map(facts).set(machine, { ...known, icon }));
      else {
        asked = null;
        sync();
      }
      return true;
    },
  };
}

const stores = new WeakMap<NetworkStore, ReturnType<typeof createFacts>>();
function useFactsStore() {
  const network = useContext(NetworkStoreContext);
  if (!network) return null;
  let store = stores.get(network);
  if (!store) {
    store = createFacts(network);
    stores.set(network, store);
  }
  return store;
}

const never = () => () => {};
const none = () => NONE;

/** Null store when signed out. Loads once for each set of machines; polls only while something watches. */
export function useMachineFacts(watch: boolean): ReadonlyMap<string, MachineFacts> {
  const store = useFactsStore();
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener, watch) : never()),
    [store, watch],
  );
  return useSyncExternalStore(subscribe, store?.facts ?? none, none);
}

export function useSetMachineIcon(): (machine: string, icon: MachineIcon) => Promise<boolean> {
  const store = useFactsStore();
  return useCallback(
    (machine, icon) => store?.setIcon(machine, icon) ?? Promise.resolve(false),
    [store],
  );
}
