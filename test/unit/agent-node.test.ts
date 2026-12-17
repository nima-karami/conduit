import { expect, expectTypeOf, it } from 'vitest';
import type { AgentNode } from '../../src/agent-node';
import { buildAgentTree } from '../../src/agent-tree';
import { serializeSessions } from '../../src/persistence';
import { defaultSidebarUi } from '../../src/sidebar-state';
import type { Session } from '../../src/types';

it('allows sessions as tree nodes and keeps tree nodes out of session code', () => {
  expectTypeOf<Session>().toMatchTypeOf<AgentNode>();
  expectTypeOf<AgentNode>().not.toMatchTypeOf<Session>();
});

it('keeps linked rows out of the persistent session file when the tree contains both', () => {
  const sessions: Session[] = [
    {
      id: 'local-session',
      agentId: 'shell',
      name: 'Local',
      home: '/local',
      roots: [],
      status: 'running',
      createdAt: 1,
      lastActiveAt: 1,
    },
  ];
  const remote: AgentNode = {
    id: 'remote:m-one:remote-session',
    name: 'Linked',
    home: '/linked',
    roots: [],
    status: 'running',
    createdAt: 2,
    lastActiveAt: 2,
    remote: { machineId: 'm-one', machineName: 'Awby', offline: false },
  };
  const nodes = [...sessions, remote];
  const tree = buildAgentTree({
    sessions: nodes,
    runtime: { seen: {}, stateSince: {} },
    ui: defaultSidebarUi(),
    matchingIds: new Set(nodes.map(({ id }) => id)),
    askSessionIds: new Set(),
  });
  expect(tree.visibleIds).toContain(remote.id);
  expect(serializeSessions(sessions)).toContain('local-session');
  expect(serializeSessions(sessions)).not.toMatch(/remote:|remote-session/);
  expectTypeOf<AgentNode[]>().not.toMatchTypeOf<Parameters<typeof serializeSessions>[0]>();
});
