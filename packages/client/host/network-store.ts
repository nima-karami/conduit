import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { Directory, NetworkEvent, Preferences } from '@conduit/protocol/network/directory';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { finality } from '@conduit/protocol/network/result';
import { createLatest } from '@conduit/workspace/latest';
import type {
  PendingLibraryChange,
  pendingLibraryChanges,
} from '@conduit/workspace/network/pending-library-changes';
import type { NetworkStore } from '../shell/seams';
import { heardAccessRequest } from './access-request-events';

type Source = Pick<NetworkPeer, 'state' | 'onEvent' | 'onState'>;
type Cache = { load(): Preferences | null; save(prefs: Preferences): void; clear(): void };
const noLibraryApprovals: readonly PendingLibraryChange[] = [];
const SAVE_AGAIN_MS = 30_000;
export function createNetworkStore(
  cloud: CloudCaller,
  thisMachine: string | null = null,
  cache?: Cache,
  origin: string | null = null,
) {
  let directory: Directory | null = null;
  let preferences: Preferences | null = null;
  const choices = createLatest();
  let status: ReturnType<NetworkStore['status']> = 'signed-out';
  const listeners = new Set<() => void>();
  let controller: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let approvals: ReturnType<typeof pendingLibraryChanges> | undefined;
  let revision = 0;
  let again: (() => void) | undefined;
  /** What the person chose and the Cloud doesn't have yet. */
  let unsaved: Partial<Preferences> | null = null;
  let saving = false;
  let saveAgain: ReturnType<typeof setTimeout> | undefined;
  const notify = () => {
    for (const cb of listeners) cb();
  };
  function disconnect(clearCache = true) {
    controller?.abort();
    controller = undefined;
    again = undefined;
    clearTimeout(retry);
    directory = null;
    preferences = null;
    unsaved = null;
    clearTimeout(saveAgain);
    if (clearCache) cache?.clear();
    status = 'signed-out';
    notify();
  }
  async function connect(peer: Source) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    directory = null;
    preferences = cache?.load() ?? null;
    let fetched = false;
    let loadingApprovals = false;
    /** Who came and went while the directory was on its way, which it may be older than. */
    let heard: Extract<NetworkEvent, { t: 'presence' }>[] = [];
    const withPresence = (of: Directory, event: (typeof heard)[number]): Directory => ({
      ...of,
      machines: of.machines.map((m) =>
        m.id === event.machine && m.access !== 'locked' && m.lastSeen <= event.at
          ? { ...m, online: event.online, lastSeen: event.at }
          : m,
      ),
    });
    function loadApprovals() {
      if (loadingApprovals || !directory?.networks.length) return;
      loadingApprovals = true;
      void import('@conduit/workspace/network/pending-library-changes')
        .then(({ pendingLibraryChanges }) => {
          if (signal.aborted) return;
          const source = pendingLibraryChanges(store);
          approvals = source;
          const off = source.subscribe(notify);
          signal.addEventListener(
            'abort',
            () => {
              off();
              source.close();
              if (approvals === source) approvals = undefined;
            },
            { once: true },
          );
        })
        .catch(() => {
          loadingApprovals = false;
        });
    }
    status = 'loading';
    notify();
    async function refresh() {
      clearTimeout(retry);
      const request = ++revision;
      if (signal.aborted) return;
      if (peer.state() !== 'online') {
        // Each new try is `connecting` for a moment. Until one succeeds the Cloud is still away.
        const away = directory || status === 'offline' || peer.state() === 'offline';
        status = away ? 'offline' : 'loading';
        notify();
        return;
      }
      const turn = choices.ask();
      heard = [];
      const [result, prefs] = await Promise.all([
        cloud.call('GET directory', { signal }),
        fetched ? null : cloud.call('GET preferences', { signal }),
      ]);
      if (signal.aborted || revision !== request) return;
      // Whatever the answer says, only the connection's own event or the sign-in ends this.
      if (!result.ok || (prefs && !prefs.ok)) {
        status = 'offline';
        retry = setTimeout(refresh, 5000);
      } else {
        directory = heard.reduce(withPresence, result.value);
        if (prefs) {
          fetched = true;
          if (choices.accept('preferences', turn)) {
            preferences = prefs.value;
            cache?.save(preferences);
          }
        }
        status = 'online';
        loadApprovals();
        void save(signal);
      }
      notify();
    }
    again = () => void refresh();
    const offState = peer.onState(() => void refresh());
    const offEvent = peer.onEvent((event) => {
      if (event.t === 'requests' || event.t === 'request-answered') heardAccessRequest(event);
      if (event.t === 'signed-out') return disconnect();
      if (event.t === 'library') approvals?.notice(event.network);
      if (event.t === 'presence' && directory) {
        directory = withPresence(directory, event);
        notify();
      }
      if (event.t === 'presence') heard.push(event);
      if (event.t === 'access' || event.t === 'directory') void refresh();
    });
    signal.addEventListener(
      'abort',
      () => {
        offState();
        offEvent();
        clearTimeout(retry);
      },
      { once: true },
    );
    await refresh();
  }
  /** One made while this was on its way wins. */
  function keepUnsaved(change: Partial<Preferences>) {
    unsaved = { ...change, ...unsaved };
  }
  async function save(signal: AbortSignal) {
    if (saving) return;
    saving = true;
    try {
      while (unsaved && !signal.aborted) {
        const change: Partial<Preferences> = unsaved;
        unsaved = null;
        const result = await cloud.call('PATCH preferences', { body: change, signal });
        if (signal.aborted) return;
        if (result.ok) {
          choices.wrote('preferences');
          preferences = result.value;
          cache?.save(preferences);
        } else if (['passing', 'slow'].includes(finality(result.error, 'call'))) {
          keepUnsaved(change);
          clearTimeout(saveAgain);
          saveAgain = setTimeout(() => void save(signal), SAVE_AGAIN_MS);
          return notify();
        }
        notify();
      }
    } finally {
      saving = false;
    }
  }
  function setPreferences(change: Partial<Preferences>) {
    const signal = controller?.signal;
    if (!signal || !preferences) return;
    unsaved = { ...unsaved, ...change };
    void save(signal);
  }
  const store = {
    cloud,
    origin,
    thisMachine,
    directory: () => directory,
    status: () => status,
    preferences: () => preferences,
    libraryApprovals: () => approvals?.current().rows ?? noLibraryApprovals,
    setPreferences,
    connect,
    disconnect,
    retry: () => again?.(),
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  } satisfies NetworkStore & { connect(peer: Source): Promise<void>; disconnect(): void };
  return store;
}
