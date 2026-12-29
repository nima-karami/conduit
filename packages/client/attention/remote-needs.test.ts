import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { RemoteAgent } from '@conduit/workspace/network/agent-alerts';
import { describe, expect, it } from 'vitest';
import { withRemoteNeeds } from './remote-needs';

const machine = '00000000-0000-4000-8000-00000000000b';
const id = qualify(machine, 'one');
const agent: RemoteAgent = {
  key: id,
  machine,
  session: 'one',
  title: 'claude-1',
  machineName: 'Mac',
  needsYou: true,
  working: false,
  turns: 0,
  questions: 0,
  quietable: true,
};
const entry = (kind: 'session' | 'ask', sessionId: string) => ({
  key: `${kind}:${sessionId}`,
  kind,
  sessionId,
  threadId: null,
  reason: null,
  handle: null,
});

describe('the bell and agents on other machines', () => {
  it('adds one that needs me, by name and machine, also when nothing of it is open', () => {
    expect(withRemoteNeeds([], [agent], new Map())).toEqual([
      {
        ...entry('session', id),
        agentStatus: { name: 'claude-1 on Mac', text: 'Needs you' },
        questions: 0,
      },
    ]);
  });

  it('takes its own session from the directory alone, so an opened one counts once', () => {
    const local = entry('session', 'here');
    const rows = withRemoteNeeds(
      [local, entry('session', id), entry('ask', id)],
      [agent],
      new Map(),
    );
    expect(rows.map(({ key }) => key)).toEqual([local.key, `ask:${id}`, `session:${id}`]);
    expect(withRemoteNeeds([entry('session', id)], [], new Map())).toEqual([]);
  });

  it('keeps the row of a ring on another machine, unless that agent needs me', () => {
    const rang = { ...entry('session', id), news: true as const };
    expect(withRemoteNeeds([rang], [{ ...agent, needsYou: false }], new Map())).toEqual([rang]);
    expect(withRemoteNeeds([rang], [agent], new Map()).map((row) => row.news)).toEqual([undefined]);
  });

  it('leaves out an agent that works or is snoozed', () => {
    expect(withRemoteNeeds([], [{ ...agent, needsYou: false }], new Map())).toEqual([]);
    expect(withRemoteNeeds([], [agent], new Map([[id, Date.now() + 1000]]))).toEqual([]);
  });
});
