// @vitest-environment jsdom
import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { PersistedDoc } from '@conduit/workspace/protocol';
import { act, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createFakeNetwork, demoDirectory, MACHINES } from '../dashboard/network.fake';
import { browserTabs } from '../host/browser-tabs';
import { useBrowserTabMemory } from './browser-tab-memory';

const attach = vi.hoisted(() =>
  vi.fn((_id: string, _reason: string, _signal: AbortSignal) => new Promise<boolean>(() => {})),
);
vi.mock('../bridge', async (original) => ({
  ...(await original<typeof import('../bridge')>()),
  attachSession: attach,
}));

it('cancels the pending restore if the person picks another agent and keeps the saved tabs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const network = createFakeNetwork();
  const session = qualify(MACHINES.laptop, 'checkout');
  const docs = [
    { kind: 'file' as const, path: qualify(MACHINES.laptop, '/notes'), sessionId: session },
  ];
  const stored = browserTabs(demoDirectory.me);
  stored.load();
  stored.save({ agents: [session], selected: session, docs });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onRestore = vi.fn();
  const onSelect = vi.fn();
  function Memory({ picked }: { picked?: string | undefined }) {
    useBrowserTabMemory({
      person: demoDirectory.me,
      network: network.store,
      agents: [],
      picked,
      docs,
      onRestore,
      onSelect,
    });
    return null;
  }
  const draw = (picked?: string) => act(async () => root.render(<Memory picked={picked} />));
  try {
    await draw();
    const signal = attach.mock.lastCall?.[2];
    expect(signal?.aborted).toBe(false);
    await draw(qualify(MACHINES.laptop, 'other'));
    expect(signal?.aborted).toBe(true);
    expect(attach).toHaveBeenCalledExactlyOnceWith(session, 'restore', signal);
    expect(stored.load()).toEqual({ agents: [session], selected: null, docs });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

/** A window as the app drives the hook: it holds what was restored, and nothing signed out. */
function signIns() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const network = createFakeNetwork();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onRestore = vi.fn();
  function Window({ person }: { person: string | null }) {
    const [docs, setDocs] = useState<PersistedDoc[]>([]);
    const restore = useCallback((restored: PersistedDoc[], agents: readonly string[]) => {
      onRestore(restored, agents);
      setDocs(restored);
    }, []);
    useEffect(() => {
      if (!person) setDocs([]);
    }, [person]);
    useBrowserTabMemory({
      person,
      network: network.store,
      agents: [],
      docs,
      onRestore: restore,
      onSelect: ignore,
    });
    return null;
  }
  return {
    onRestore,
    draw: (person: string | null) => act(async () => root.render(<Window person={person} />)),
    async close() {
      await act(async () => root.unmount());
      host.remove();
      sessionStorage.clear();
      localStorage.clear();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
}

const ignore = () => {};

function remembered(person: string, name: string) {
  const session = qualify(MACHINES.laptop, name);
  const state = {
    agents: [session],
    selected: null,
    docs: [
      { kind: 'file' as const, path: qualify(MACHINES.laptop, `/${name}`), sessionId: session },
    ],
  };
  const store = browserTabs(person);
  store.load();
  store.save(state);
  return { store, state };
}

/** Every write to the tab store under a key, in order. */
function savesFor(person: string) {
  const write = vi.spyOn(Storage.prototype, 'setItem');
  return () => write.mock.calls.filter(([key]) => key.includes(person)).map(([, value]) => value);
}

it('saves nothing for someone who signs in again until their tabs are back', async () => {
  const window = signIns();
  const mine = remembered(demoDirectory.me, 'checkout');
  try {
    await window.draw(demoDirectory.me);
    await window.draw(null);
    const saves = savesFor(demoDirectory.me);
    await window.draw(demoDirectory.me);
    for (const saved of saves()) expect(saved).toContain('/checkout');
    expect(window.onRestore).toHaveBeenLastCalledWith(mine.state.docs, mine.state.agents);
    expect(mine.store.load()).toEqual(mine.state);
  } finally {
    await window.close();
  }
});

it('keeps one person’s tabs out of the next person’s', async () => {
  const window = signIns();
  const mine = remembered('person-a', 'checkout');
  const theirs = remembered('person-b', 'cleanup');
  try {
    await window.draw('person-a');
    const saves = savesFor('person-b');
    // The window still holds A's tabs in the pass that signs B in.
    await window.draw('person-b');
    for (const saved of saves()) expect(saved).not.toContain('checkout');
    expect(window.onRestore).toHaveBeenLastCalledWith(theirs.state.docs, theirs.state.agents);
    expect(theirs.store.load()).toEqual(theirs.state);
    expect(mine.store.load()).toEqual(mine.state);
  } finally {
    await window.close();
  }
});
