import { qualify } from '@conduit/workspace/contracts/machine-id';
import { describe, expect, it } from 'vitest';
import type { SessionStatus } from '../../workspace/types';
import { keepActiveSession, pickAutoSwitch } from './auto-switch';

const s = (id: string, createdAt: number, status: SessionStatus = 'running') => ({
  id,
  status,
  createdAt,
});

describe('pickAutoSwitch', () => {
  it('a machine snapshot cannot replace the agent chosen in this tab', () => {
    const machine = '624c3b8c-5f8f-4a91-a6eb-e0b678233347';
    const first = s(qualify(machine, 'first'), 1);
    const second = s(qualify(machine, 'second'), 2);
    // Both arrive together when this tab first opens the older agent.
    expect(pickAutoSwitch([first, second], new Set()) ?? first.id).toBe(first.id);
    // Later arrivals on the same machine also have no say in this tab's focus.
    expect(pickAutoSwitch([second], new Set())).toBeUndefined();
    expect(pickAutoSwitch([s('local', 1), second], new Set())).toBe('local');
  });

  it('newest running added session wins', () => {
    expect(pickAutoSwitch([s('a', 1), s('b', 3), s('c', 2)], new Set())).toBe('b');
  });

  it('suppressed id is skipped, next newest wins', () => {
    expect(pickAutoSwitch([s('a', 1), s('b', 3), s('c', 2)], new Set(['b']))).toBe('c');
  });

  it('only suppressed → undefined', () => {
    expect(pickAutoSwitch([s('a', 1)], new Set(['a']))).toBeUndefined();
  });

  it('non-running ignored', () => {
    expect(pickAutoSwitch([s('a', 5, 'stale'), s('b', 1)], new Set())).toBe('b');
    expect(pickAutoSwitch([s('a', 5, 'exited')], new Set())).toBeUndefined();
  });
});

describe('the first active session when the app is idle', () => {
  const remote = qualify('00000000-0000-4000-8000-000000000000', 'remote');
  it('keeps a directory snapshot from opening another computer’s terminal', () => {
    expect(keepActiveSession([{ id: remote }], undefined)).toBeUndefined();
    expect(keepActiveSession([{ id: remote }, { id: 'local' }], undefined)).toBe('local');
  });
  it('keeps an explicitly opened remote agent selected', () => {
    expect(keepActiveSession([{ id: remote }, { id: 'local' }], remote)).toBe(remote);
  });
  it('goes back to a local agent when the selected remote agent disappears', () => {
    const remaining = qualify('00000000-0000-4000-8000-000000000000', 'different');
    expect(keepActiveSession([{ id: remaining }, { id: 'local' }], remote)).toBe('local');
  });
});
