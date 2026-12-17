import { expect, userEvent, waitFor, within } from 'storybook/test';
import { OWN_DEFAULT_CAPABILITIES } from '../../src/contracts/link-protocol';
import type { NetworkState } from '../../src/contracts/network-state';
import type { defaultSidebarUi } from '../../src/sidebar-state';
import type { StoryHandlers, StoryHostSpec } from '../host/story-host';
import { connected, demoHome, type StateMessage, stateMessage } from './base';

export const demoMachine = {
  machine: 'Build bench',
  machine_id: 'build-bench',
  target: 'bench.example.invalid',
  state: 'up',
  mode: 'full',
  os: 'linux',
  arch: 'x64',
  conduit_version: '0.1.0',
  agents: ['claude'],
  sessions: 1,
  last_seen: '2026-01-15T09:59:00Z',
  survives_logout: true,
} satisfies NetworkState['machines'][number];

export const demoNetwork: NetworkState = {
  machineId: 'demo',
  selfName: 'Demo machine',
  listening: [],
  pairing: null,
  pendingInvite: null,
  machines: [demoMachine],
  links: [
    {
      machineId: demoMachine.machine_id,
      name: demoMachine.machine,
      editToken: 'bench-revision',
      linkId: 'bench-link',
      trust: 'own',
      transport: 'ssh',
      state: 'up',
      since: '2026-01-15T09:00:00Z',
      revokedBy: null,
      addresses: [],
      capabilities: OWN_DEFAULT_CAPABILITIES,
      peerCapabilities: OWN_DEFAULT_CAPABILITIES,
      unsupported: [],
      fingerprint: 'demo-bench-fingerprint',
      lastActivity: '2026-01-15T09:59:00Z',
      snapshot: {
        seq: 1,
        requests: [],
        youUnread: 0,
        ownerPresence: 'here',
        agents: [{ id: 'claude', label: 'Claude Code' }],
        sessions: [
          {
            sessionId: 'bench-build',
            handle: 'claude-2',
            label: 'Check Linux packaging',
            agent: 'claude',
            presence: 'busy',
            messaging: 'connected',
            messageable: true,
            notices: 'typed',
            home: '/demo/build',
            roots: [],
            attention: { attentionReason: null, completions: 0 },
            completions: 0,
            limit: null,
            status: 'running',
          },
        ],
      },
    },
  ],
};

export function sideHost({
  state,
  network,
  sidebarUi,
  on,
}: {
  state?: (base: StateMessage) => StateMessage;
  network?: NetworkState;
  sidebarUi?: ReturnType<typeof defaultSidebarUi>;
  on?: StoryHandlers;
} = {}): StoryHostSpec {
  const networkHandlers: StoryHandlers = network
    ? {
        'network:get'(_, emit) {
          emit({ type: 'network:state', state: network });
        },
      }
    : {};
  return {
    on: {
      ready(_, emit) {
        const base = stateMessage();
        emit(state ? state(base) : base);
        if (sidebarUi) emit({ type: 'window:sidebarInit', sidebarUi });
        emit(connected());
      },
      ...networkHandlers,
      ...on,
    },
  };
}

/** `loaded` is a row of the panel: its search button toggles, so a click during hydration can be undone by a re-render. */
export function filterSidebar(button: string, label: string, loaded: string) {
  return async (page: HTMLElement) => {
    const ui = within(page);
    await waitFor(() => expect(page.querySelector(loaded)).not.toBeNull());
    const toggle = await ui.findByRole('button', { name: button });
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'true'));
    await userEvent.type(await ui.findByRole('textbox', { name: label }), 'zz-no-matches');
  };
}

export function newSessionHost(outcome: 'ready' | 'missing' | 'refused') {
  return sideHost({
    network: demoNetwork,
    on: {
      'launchers:rescan'() {},
      'brief:agentPreview'({ requestId }, emit) {
        emit({ type: 'brief:agentPreviewed', requestId, supported: false, has: false });
      },
      'folder:probe'({ paths, requestId }, emit) {
        emit({
          type: 'folder:probeResult',
          requestId,
          results: paths.map((path) => ({ path, exists: outcome !== 'missing' })),
        });
      },
      'launch:preview'({ requestId }, emit) {
        emit({
          type: 'launch:previewResult',
          requestId,
          skippedAddDirRoots: [],
          ...(outcome === 'missing'
            ? { error: 'home-missing' }
            : { cwd: demoHome, command: 'claude', args: [], display: 'claude' }),
        });
      },
      openRepo({ requestId }, emit) {
        if (requestId === undefined) throw new Error('Expected a launch request ID');
        emit({ type: 'openRepo:result', requestId, droppedRoots: [], error: 'server-unavailable' });
      },
    },
  });
}
