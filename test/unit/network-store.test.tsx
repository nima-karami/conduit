// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NetworkState } from '../../src/contracts/network-state';
import type { HostToWebview, WebviewToHost } from '../../src/protocol';

const h = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(m: HostToWebview) => void>(),
}));

vi.mock('../../webview/bridge', () => ({
  post: (m: WebviewToHost) => h.posted.push(m),
  subscribe: (cb: (m: HostToWebview) => void) => {
    h.listeners.add(cb);
    return () => h.listeners.delete(cb);
  },
}));

import { useNetworkState } from '../../webview/network-store';

function Probe({ into }: { into: (s: NetworkState | null) => void }) {
  into(useNetworkState());
  return null;
}

const roots: Root[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await act(async () => r.unmount());
  document.body.innerHTML = '';
});
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('network-store', () => {
  it('posts network:get once and delivers network:state to every subscriber', async () => {
    const a: (NetworkState | null)[] = [];
    const b: (NetworkState | null)[] = [];
    for (const sink of [a, b]) {
      const r = createRoot(document.body.appendChild(document.createElement('div')));
      roots.push(r);
      await act(async () => r.render(createElement(Probe, { into: (s) => sink.push(s) })));
    }
    expect(h.posted.filter((p) => p.type === 'network:get')).toHaveLength(1);
    expect(a.at(-1)).toBeNull();

    const state: NetworkState = {
      machineId: 'm-00000001',
      selfName: 'this',
      listening: [],
      links: [],
      pairing: null,
      pendingInvite: null,
      machines: [],
    };
    await act(async () => {
      for (const l of [...h.listeners]) l({ type: 'network:state', state });
    });
    expect(a.at(-1)).toBe(state);
    expect(b.at(-1)).toBe(state);
  });
});

it('keeps the remote pane discoverable while its controller reconnects and awaits the first snapshot', async () => {
  const observed: Array<NetworkState | null> = [];
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  roots.push(root);
  await act(async () =>
    root.render(createElement(Probe, { into: (state) => observed.push(state) })),
  );
  const caps = { messaging: true, monitor: true, drive: true };
  const link: NetworkState['links'][number] = {
    trust: 'own',
    machineId: 'm-00000002',
    editToken: 'token',
    name: 'Studio',
    linkId: 'link',
    transport: 'ssh',
    state: 'up',
    since: '',
    revokedBy: null,
    addresses: [],
    capabilities: caps,
    peerCapabilities: caps,
    unsupported: [],
    fingerprint: 'k',
    lastActivity: null,
    snapshot: {
      seq: 1,
      requests: [],
      agents: [],
      youUnread: 0,
      ownerPresence: 'here',
      sessions: [
        {
          sessionId: 'worker',
          label: 'Worker',
          agent: 'claude',
          handle: null,
          presence: 'idle',
          messaging: 'unavailable',
          messageable: false,
          notices: 'pull',
          home: '/work',
          roots: [],
          attention: { attentionReason: null, completions: 0 },
          completions: 0,
          limit: null,
          status: 'running',
        },
      ],
    },
  };
  const publish = async (
    links: NetworkState['links'],
    machineState: NetworkState['machines'][number]['state'] = 'up',
  ) =>
    act(async () => {
      const state: NetworkState = {
        machineId: 'm-00000001',
        selfName: 'Laptop',
        listening: [],
        links,
        pairing: null,
        pendingInvite: null,
        machines: [
          {
            machine: link.name,
            machine_id: link.machineId,
            target: 'studio',
            state: machineState,
            mode: null,
            os: null,
            arch: null,
            conduit_version: null,
            agents: [],
            sessions: 0,
            last_seen: null,
            survives_logout: null,
          },
        ],
      };
      for (const listener of h.listeners) listener({ type: 'network:state', state });
    });
  await publish([link]);
  await publish([{ ...link, state: 'connecting', snapshot: null, peerCapabilities: null }]);
  expect(observed.at(-1)?.links[0]).toMatchObject({
    state: 'connecting',
    snapshot: { sessions: [{ sessionId: 'worker' }] },
  });
  expect(observed.at(-1)?.machines[0]?.state).toBe('down');
  await publish([{ ...link, snapshot: null }], 'disabled');
  expect(observed.at(-1)?.links[0]?.state).toBe('down');
  expect(observed.at(-1)?.machines[0]?.state).toBe('disabled');
  await publish([
    {
      ...link,
      snapshot: {
        seq: 1,
        requests: [],
        agents: [],
        youUnread: 0,
        ownerPresence: 'here',
        sessions: [],
      },
    },
  ]);
  expect(observed.at(-1)?.links[0]?.snapshot?.sessions).toEqual([]);
  expect(observed.at(-1)?.machines[0]?.state).toBe('up');

  await publish([link]);
  await publish([{ ...link, peerCapabilities: { ...caps, monitor: false }, snapshot: null }]);
  expect(observed.at(-1)?.links[0]?.snapshot).toBeNull();
  await publish([link]);
  await publish([{ ...link, state: 'revoked', snapshot: null }]);
  expect(observed.at(-1)?.links[0]?.snapshot).toBeNull();
  await publish([link]);
  await publish([{ ...link, linkId: 'replacement', snapshot: null }]);
  expect(observed.at(-1)?.links[0]?.snapshot).toBeNull();
  await publish([link]);
  await publish([]);
  expect(observed.at(-1)?.links).toEqual([]);
});
