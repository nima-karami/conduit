import { split } from '@conduit/workspace/contracts/machine-id';
import type { PersistedDoc } from '@conduit/workspace/protocol';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { attachSession } from '../bridge';
import { browserTabs } from '../host/browser-tabs';
import { dismissToast, pushToast } from '../overlays/toast-store';
import { remoteTabName, remoteTabState } from './remote-tabs';
import type { NetworkStore } from './seams';

function useRestorations() {
  const [requests] = useState(() => new Map<string, AbortController>());
  useEffect(
    () => () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    },
    [requests],
  );
  return requests;
}

function restoreAgent(requests: Map<string, AbortController>, id: string) {
  if (requests.has(id)) return;
  const controller = new AbortController();
  requests.set(id, controller);
  void attachSession(id, 'restore', controller.signal);
}

function cancelRestore(requests: Map<string, AbortController>, id: string) {
  requests.get(id)?.abort();
  requests.delete(id);
}

function useWaitingNotice(name: string | null) {
  useEffect(() => {
    if (!name) return;
    const notice = pushToast({ message: `Waiting for ${name}`, variant: 'info', durationMs: 0 });
    return () => dismissToast(notice);
  }, [name]);
}

type BrowserMemory = ReturnType<typeof openMemory>;

/** What one person's window remembers, so that another sign-in starts from its own. */
function openMemory(person: string) {
  const store = browserTabs(person);
  const initial = store.load();
  return {
    store,
    initial,
    waiting: new Set(initial.agents),
    selection: initial.selected,
    lastShown: undefined as string | undefined,
    attached: [] as readonly string[],
  };
}

/** Without a person there is nothing to remember: Desktop, or a browser nobody has signed in. */
export function useBrowserTabMemory({
  person,
  network,
  agents,
  selected,
  picked,
  docs,
  onRestore,
  onSelect,
}: {
  person: string | null;
  network: NetworkStore;
  agents: readonly string[];
  selected?: string | undefined;
  picked?: string | undefined;
  docs: PersistedDoc[];
  onRestore(docs: PersistedDoc[], agents: readonly string[]): void;
  onSelect(id: string): void;
}) {
  const session = useRef<BrowserMemory | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const restoring = useRestorations();
  const [waitingForSelection, setWaitingForSelection] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!person) return;
    const memory = openMemory(person);
    session.current = memory;
    onRestore(memory.initial.docs, memory.initial.agents);
    setRestored(person);
    const stop = network.subscribe(() => {
      if (network.status() === 'signed-out') memory.store.clear();
    });
    return () => {
      stop();
      for (const id of restoring.keys()) cancelRestore(restoring, id);
      session.current = null;
      setRestored(null);
      setWaitingForSelection(null);
    };
  }, [person, network, onRestore, restoring]);

  useEffect(() => {
    if (!person) return;
    function sync() {
      const memory = session.current;
      if (!memory) return;
      const directory = network.directory();
      const status = network.status();
      if (status === 'signed-out') {
        for (const id of restoring.keys()) cancelRestore(restoring, id);
        return;
      }
      if (picked && memory.selection && picked !== memory.selection) {
        const id = memory.selection;
        const controller = restoring.get(id) ?? new AbortController();
        controller.abort();
        // The person made a different choice. The saved tabs still belong to this agent.
        restoring.set(id, controller);
        memory.selection = null;
      }
      for (const id of memory.attached) {
        if (!agents.includes(id) && remoteTabState(id, directory, status) === 'waiting') {
          memory.waiting.add(id);
          if (!selected && memory.lastShown === id) memory.selection = id;
        }
      }
      memory.attached = agents;
      if (selected) memory.lastShown = selected;
      for (const id of agents) {
        memory.waiting.delete(id);
        cancelRestore(restoring, id);
      }
      const chosen = memory.selection;
      const ordered = [...memory.waiting];
      if (chosen && memory.waiting.has(chosen))
        ordered.splice(0, ordered.length, chosen, ...ordered.filter((id) => id !== chosen));
      for (const id of ordered) {
        const phase = remoteTabState(id, directory, status);
        if (phase === 'gone') {
          memory.waiting.delete(id);
          cancelRestore(restoring, id);
          if (memory.selection === id) memory.selection = null;
        }
        if (phase === 'ready') restoreAgent(restoring, id);
      }
      if (memory.selection && agents.includes(memory.selection)) {
        onSelect(memory.selection);
        memory.selection = null;
      }
      const waitingMachine = memory.selection && split(memory.selection).machine;
      setWaitingForSelection(
        waitingMachine && remoteTabState(memory.selection ?? '', directory, status) === 'waiting'
          ? (remoteTabName(memory.selection ?? '', directory) ?? 'the machine')
          : null,
      );
      if (restored !== person) return;
      const all = new Set([
        ...memory.initial.agents.filter((id) => agents.includes(id) || memory.waiting.has(id)),
        ...agents,
        ...memory.waiting,
      ]);
      const live = [...all];
      memory.store.save({
        agents: live,
        selected: memory.selection ?? selected ?? null,
        docs: docs.filter(
          ({ sessionId }) =>
            all.has(sessionId) || remoteTabState(sessionId, directory, status) === 'waiting',
        ),
      });
    }
    sync();
    return network.subscribe(sync);
  }, [person, network, restored, agents, selected, picked, docs, onSelect, restoring]);

  useWaitingNotice(selected ? null : waitingForSelection);
}

/** `active` while this is Desktop and it holds tabs of another machine. */
export function useDesktopTabMemory(
  active: boolean,
  network: NetworkStore,
  agents: readonly string[],
  docs: PersistedDoc[],
) {
  const restoring = useRestorations();
  const kept = useRef<{ pending: Set<string>; attached: readonly string[] } | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => {
    if (!active) {
      for (const id of restoring.keys()) cancelRestore(restoring, id);
      kept.current = null;
      setWaiting(null);
      return;
    }
    kept.current ??= {
      pending: new Set(docs.map(({ sessionId }) => sessionId)),
      attached: agents,
    };
    const memory = kept.current;
    function sync() {
      const directory = network.directory();
      const status = network.status();
      let name: string | null = null;
      const owned = new Set(docs.map(({ sessionId }) => sessionId));
      for (const id of memory.attached)
        if (
          owned.has(id) &&
          !agents.includes(id) &&
          remoteTabState(id, directory, status) === 'waiting'
        )
          memory.pending.add(id);
      memory.attached = agents;
      for (const id of memory.pending)
        if (!owned.has(id) || agents.includes(id)) {
          memory.pending.delete(id);
          cancelRestore(restoring, id);
        }
      for (const id of memory.pending) {
        const { machine } = split(id);
        if (!machine) continue;
        const phase = remoteTabState(id, directory, status);
        if (phase === 'gone') {
          memory.pending.delete(id);
          cancelRestore(restoring, id);
        } else if (phase === 'ready') {
          restoreAgent(restoring, id);
        } else if (status !== 'signed-out') {
          name ??= remoteTabName(id, directory) ?? null;
        } else {
          cancelRestore(restoring, id);
        }
      }
      setWaiting(name);
    }
    sync();
    return network.subscribe(sync);
  }, [active, network, agents, docs, restoring]);
  useWaitingNotice(waiting);
}
