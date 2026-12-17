import { describe, expect, it } from 'vitest';
import type { MonitorSession, MonitorSnapshot } from '../../src/contracts/link-protocol';
import type { MachineState, MachineView } from '../../src/contracts/machines';
import type { NetworkLinkView, NetworkState } from '../../src/contracts/network-state';
import { MACHINES_STR } from '../../webview/machines-strings';
import {
  localCommandSession,
  missingRemoteState,
  remoteAgentLabel,
  remoteCloseConfirmation,
  remoteMachineChoices,
  remoteNode,
  remoteSessionRows,
} from '../../webview/remote-sessions';

const LOCAL = 'm-00000001';
const B = 'm-0000000b';
const C = 'm-0000000c';

function monitorSession(id: string, o: Partial<MonitorSession> = {}): MonitorSession {
  return {
    sessionId: id,
    handle: `h-${id}`,
    label: id,
    agent: 'claude',
    presence: 'busy',
    messaging: 'connected',
    messageable: true,
    notices: 'typed',
    home: '/w',
    roots: [],
    attention: { attentionReason: null, completions: 0 },
    completions: 0,
    limit: null,
    status: 'running',
    ...o,
  };
}

function snapshot(sessions: MonitorSession[]): MonitorSnapshot {
  return { seq: 1, sessions, requests: [], youUnread: 0, ownerPresence: 'here', agents: [] };
}

function link(
  machineId: string,
  name: string,
  o: Partial<Extract<NetworkLinkView, { trust: 'own' }>> = {},
): NetworkLinkView {
  return {
    machineId,
    editToken: 'fixture',
    linkId: machineId,
    name,
    trust: 'own',
    transport: 'ssh',
    state: 'up',
    since: '2026-11-16T00:00:00Z',
    revokedBy: null,
    addresses: [],
    capabilities: { messaging: true, monitor: true, drive: false },
    peerCapabilities: null,
    unsupported: [],
    fingerprint: 'fp',
    lastActivity: null,
    snapshot: snapshot([monitorSession('s1')]),
    ...o,
  };
}

function machine(machineId: string, name: string, o: Partial<MachineView> = {}): MachineView {
  return {
    machine: name,
    machine_id: machineId,
    target: `${name}.example`,
    state: 'up',
    mode: 'full',
    os: 'linux',
    arch: 'x64',
    conduit_version: '1',
    agents: [],
    sessions: 1,
    last_seen: null,
    survives_logout: null,
    ...o,
  };
}

function state(links: NetworkLinkView[], machines: MachineView[] = []): NetworkState {
  return {
    machineId: LOCAL,
    selfName: 'this',
    listening: [],
    links,
    pairing: null,
    pendingInvite: null,
    machines,
  };
}

const lead = { id: 'lead-1', mcpHandle: 'claude-3' };

describe('remoteSessionRows', () => {
  it('nests under the local lead by mcpHandle when the opener machine is this one', () => {
    const s = monitorSession('r1', {
      openedBy: { handle: 'claude-3', machineId: LOCAL },
    });
    const rows = remoteSessionRows(
      state([link(B, 'bee', { snapshot: snapshot([s]) })], [machine(B, 'bee')]),
      [lead, { id: 'other', mcpHandle: 'claude-9' }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].parentId).toBe('lead-1');
    expect(rows[0].machineName).toBe('bee');
    expect(rows[0].id).toBe(`remote:${B}:r1`);
    expect(rows[0].key).toEqual({ machineId: B, sessionId: 'r1' });
  });

  it('resolves openers on the same machine, locally and on another machine', () => {
    const sam = monitorSession('sam');
    const local = monitorSession('local', {
      openedBy: { handle: lead.mcpHandle, machineId: LOCAL },
    });
    const same = monitorSession('same', {
      openedBy: { handle: sam.handle ?? '', machineId: null },
    });
    const other = monitorSession('other', { openedBy: { handle: sam.handle ?? '', machineId: C } });
    const unknown = monitorSession('unknown', { openedBy: { handle: 'unknown', machineId: C } });
    const rows = remoteSessionRows(
      state(
        [
          link(B, 'bee', { snapshot: snapshot([same, local, other, unknown, sam]) }),
          link(C, 'cee', { snapshot: snapshot([sam]) }),
        ],
        [machine(B, 'bee'), machine(C, 'cee')],
      ),
      [lead],
    );
    const parentOf = (id: string) =>
      rows.find((row) => row.key.machineId === B && row.key.sessionId === id)?.parentId;
    expect(parentOf('same')).toBe(`remote:${B}:sam`);
    expect(parentOf('local')).toBe(lead.id);
    expect(parentOf('other')).toBe(`remote:${C}:sam`);
    expect(parentOf('unknown')).toBeNull();
  });

  it('non-ssh links and null snapshots give no rows', () => {
    const rows = remoteSessionRows(
      state([link(B, 'tls-peer', { transport: 'tls' }), link(C, 'no-snap', { snapshot: null })]),
      [],
    );
    expect(rows).toEqual([]);
  });

  it('keeps exited sessions and orders by machine then label', () => {
    const rows = remoteSessionRows(
      state(
        [
          link(C, 'old-zeta-name', {
            state: 'down',
            snapshot: snapshot([monitorSession('b-label', { label: 'b' })]),
          }),
          link(B, 'alpha', {
            snapshot: snapshot([
              monitorSession('z', { label: 'zeta-task', status: 'exited' }),
              monitorSession('a', { label: 'alpha-task' }),
            ]),
          }),
        ],
        [machine(B, 'alpha'), machine(C, 'zeta', { state: 'down' })],
      ),
      [],
    );
    expect(rows.map((r) => r.session.label)).toEqual(['alpha-task', 'zeta-task', 'b']);
    expect(rows[1].session.status).toBe('exited');
    expect(rows[2].machineName).toBe('zeta');
    expect(rows[2].machineState).toBe('down');
  });
});

it('uses the remote agent catalog label and falls back to the session agent ID', () => {
  const catalog = [{ id: 'agent-config', label: 'Studio assistant' }];
  expect(remoteAgentLabel('agent-config', catalog)).toBe('Studio assistant');
  expect(remoteAgentLabel('unlisted-agent', catalog)).toBe('unlisted-agent');
  expect(remoteAgentLabel('agent-config')).toBe('agent-config');
});

it('a controller that dialed us gives no rows', () => {
  expect(remoteSessionRows(state([link(B, 'controller')]), [])).toEqual([]);
});

describe('remoteNode', () => {
  const row = remoteSessionRows(state([link(B, 'bee')], [machine(B, 'bee')]), [])[0];
  const states: Record<MachineState, boolean> = {
    up: false,
    degraded: false,
    connecting: true,
    down: true,
    disabled: true,
    incompatible: true,
    'identity-changed': true,
    revoked: true,
  };

  it('places a remote row by any shared id and leaves unknown spaces unassigned', () => {
    const spaces = [{ id: 'local-space', name: 'Work here', order: 0, sharedIds: ['a', 'b'] }];
    const remote = {
      ...row,
      session: { ...row.session, space: { sharedId: 'b', name: 'Old name' } },
    };
    expect(remoteNode(remote, spaces).projectId).toBe('local-space');
    remote.session.space.sharedId = 'unknown';
    expect(remoteNode(remote, spaces).projectId).toBeUndefined();
    expect(
      remoteNode({ ...row, session: { ...row.session, space: null } }, spaces).projectId,
    ).toBeUndefined();
  });

  it('falls back to finite times and no status text for an older machine', () => {
    const node = remoteNode(row, []);
    expect(node).toMatchObject({ createdAt: 0, lastActiveAt: 0 });
    expect(node.statusText).toBeUndefined();
  });

  it('marks every machine state but up and degraded offline', () => {
    for (const machineState of Object.keys(states) as MachineState[]) {
      expect(remoteNode({ ...row, machineState }, []).remote?.offline).toBe(states[machineState]);
    }
  });
});

it('the row label names the machine and announces Offline', () => {
  const row = { label: 'build', state: 'Working', machine: 'Awby' };
  expect(MACHINES_STR.remoteRowLabel({ ...row, offline: false })).toBe('build, Working, on Awby');
  expect(MACHINES_STR.remoteRowLabel({ ...row, offline: true })).toBe('build, Offline, on Awby');
});

it('maps remote activity, status text, parent and details to an agent node', () => {
  const statusText = { text: 'Waiting on approval' };
  const session = monitorSession('task', {
    label: 'Build',
    createdAt: 1234,
    roots: ['/root'],
    statusText,
    attention: { attentionReason: 'blocked', stuckReason: 'Waiting', completions: 2 },
    completions: 2,
    openedBy: { handle: lead.mcpHandle, machineId: LOCAL },
  });
  const [row] = remoteSessionRows(
    state([link(B, 'bee', { snapshot: snapshot([session]) })], [machine(B, 'bee')]),
    [lead],
  );
  expect(remoteNode(row, [])).toEqual({
    id: `remote:${B}:task`,
    name: 'Build',
    home: '/w',
    roots: ['/root'],
    status: 'running',
    createdAt: 1234,
    lastActiveAt: 1234,
    busy: true,
    attentionReason: 'blocked',
    stuckReason: 'Waiting',
    completions: 2,
    statusText,
    blockedStatusText: statusText,
    finishedMessage: statusText,
    treeParentId: lead.id,
    remote: { machineId: B, machineName: 'bee', offline: false },
  });
});

it('requires a current snapshot before reporting a missing session as ended', () => {
  expect(missingRemoteState({ machineId: B, sessionId: 's1' }, null, true)).toBe('server');
  expect(
    missingRemoteState({ machineId: B, sessionId: 's1' }, state([], [machine(B, 'bee')]), false),
  ).toBe('server');
  expect(
    missingRemoteState(
      { machineId: B, sessionId: 's1' },
      state([link(B, 'bee', { snapshot: null })], [machine(B, 'bee')]),
      true,
    ),
  ).toBe('offline');
  expect(
    missingRemoteState(
      { machineId: B, sessionId: 's1' },
      state(
        [link(B, 'bee', { state: 'down', snapshot: snapshot([]) })],
        [machine(B, 'bee', { state: 'down' })],
      ),
      true,
    ),
  ).toBe('offline');
  expect(
    missingRemoteState(
      { machineId: B, sessionId: 's1' },
      state([link(B, 'bee', { snapshot: snapshot([]) })], [machine(B, 'bee')]),
      true,
    ),
  ).toBe('ended');
  expect(missingRemoteState({ machineId: B, sessionId: 's1' }, state([]), true)).toBe('removed');
});

it('targets local commands only when the local pane is selected', () => {
  const local = { id: 'local' };
  expect(localCommandSession(local, null)).toBe(local);
  expect(localCommandSession(local, { machineId: B, sessionId: 's1' })).toBeNull();
});

it('uses the local close-confirmation rule and names the linked machine', () => {
  const [row] = remoteSessionRows(state([link(B, 'bee')], [machine(B, 'bee')]), []);
  expect(remoteCloseConfirmation(row, true, false)).toContain('s1” is running on bee');
  expect(remoteCloseConfirmation(row, false, false)).toBeNull();
  const shell = { ...row, session: { ...row.session, agent: 'shell:bash' } };
  expect(remoteCloseConfirmation(shell, true, false)).toBeNull();
  expect(remoteCloseConfirmation(shell, true, true)).toContain('bee');
});

it('excludes older and offline machines from available launch targets', () => {
  const links = [link(B, 'Bee', { protocolMinor: 13 }), link(C, 'Cee', { protocolMinor: 14 })];
  expect(
    remoteMachineChoices(state(links, [machine(B, 'Bee'), machine(C, 'Cee', { state: 'down' })])),
  ).toMatchObject([
    { id: B, unavailable: 'Update Conduit' },
    { id: C, unavailable: 'Offline' },
  ]);
  expect(remoteMachineChoices(state(links, [machine(C, 'Cee')]))[0]?.unavailable).toBeUndefined();
});
