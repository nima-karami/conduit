import { describe, expect, it, vi } from 'vitest';
import { AgentRegistry } from '../../../packages/workspace/agents/agent-registry';
import { qualify } from '../../../packages/workspace/contracts/machine-id';
import { SessionManager } from '../../../packages/workspace/sessions/session-manager';
import type { SessionParent } from '../../../packages/workspace/sessions/session-parent';
import type { AgentDefinition } from '../../../packages/workspace/types';
import { createParentMoves } from './parent-moves';

const HERE = '22222222-2222-4222-8222-222222222222';
const LINUX = '11111111-1111-4111-8111-111111111111';
const CLAUDE = {
  id: 'claude',
  label: 'Claude',
  command: 'claude',
  args: [],
  icon: 'i',
  color: 'c',
  cwdStrategy: 'workspaceFolder',
} as const satisfies AgentDefinition;
const far = { machine: LINUX, session: 'far' };
const farId = qualify(LINUX, 'far');

function setup() {
  let next = 0;
  const sessions = new SessionManager(new AgentRegistry([CLAUDE]), () => `s${++next}`);
  const add = (openedBy?: string) =>
    sessions.create('claude', '/w', {
      ...(openedBy ? { openedBy: { handle: openedBy, sessionId: openedBy } } : {}),
    }).id;
  const working = new Set<string>();
  const ended = new Set<string>();
  const above = new Map<string, SessionParent>();
  const closed = new Set<string>();
  const moved = vi.fn();
  const moves = createParentMoves({
    sessions,
    here: () => HERE,
    midTask: (id) => working.has(id),
    hasEnded: ({ session }) => ended.has(session),
    parentElsewhere: ({ session }) => above.get(session) ?? null,
    mayDirect: (_parent, session) => !closed.has(session),
    byOther: (by) => by?.person === 'other',
    moved,
  });
  const parent = (id: string) => sessions.get(id)?.treeParentId;
  return { sessions, add, closed, working, ended, above, moved, moves, parent };
}

it('moves an idle agent under one on another machine and tells once', () => {
  const { add, moves, moved, parent } = setup();
  const old = add();
  const id = add(old);
  expect(moves.move([id], farId)).toEqual({ ok: true });
  expect(parent(id)).toBe(farId);
  expect(moves.move([id], farId)).toEqual({ ok: true });
  expect(moved.mock.calls).toEqual([
    [{ session: id, from: { machine: null, session: old }, to: far }],
  ]);
});

it('stores a parent of this machine by its own id, however it was named', () => {
  const { add, moves, parent } = setup();
  const target = add();
  const id = add();
  moves.move([id], qualify(HERE, target));
  expect(parent(id)).toBe(target);
});

it('moves a working agent that has no parent without asking', () => {
  const { add, moves, working, parent } = setup();
  const id = add();
  working.add(id);
  expect(moves.move([id], farId)).toEqual({ ok: true });
  expect(parent(id)).toBe(farId);
});

it('asks about the agents that work for a parent, and moves the rest', () => {
  const { add, moves, working, parent } = setup();
  const old = add();
  const busy = add(old);
  const idle = add(old);
  working.add(busy);
  expect(moves.move([busy, idle], farId)).toEqual({ ok: false, reason: 'busy', busy: [busy] });
  expect(parent(busy)).toBeUndefined();
  expect(parent(idle)).toBe(farId);
  expect(moves.move([busy], farId, 'now')).toEqual({ ok: true });
  expect(parent(busy)).toBe(farId);
});

it('waits until the agent is finished, also after a restart', () => {
  const { sessions, add, moves, working, moved, parent } = setup();
  const id = add(add());
  working.add(id);
  expect(moves.move([id], farId, 'finished')).toEqual({ ok: true });
  expect(sessions.get(id)?.pendingParent).toEqual({ parentId: farId });
  moves.settle();
  expect(parent(id)).toBeUndefined();
  working.clear();
  moves.settle();
  moves.settle();
  expect(parent(id)).toBe(farId);
  expect(sessions.get(id)?.pendingParent).toBeUndefined();
  expect(moved).toHaveBeenCalledOnce();
});

it('keeps one waiting move: a later one replaces it, and it can be cancelled', () => {
  const { sessions, add, moves, working } = setup();
  const id = add(add());
  const other = add();
  working.add(id);
  moves.move([id], farId, 'finished');
  moves.move([id], other, 'finished');
  expect(sessions.get(id)?.pendingParent).toEqual({ parentId: other });
  moves.cancel([id]);
  expect(sessions.get(id)?.pendingParent).toBeUndefined();
});

it('drops a waiting move when the new parent ends, and says so', () => {
  const { sessions, add, moves, working, ended, moved, parent } = setup();
  const id = add(add());
  working.add(id);
  moves.move([id], farId, 'finished');
  ended.add('far');
  moves.settle();
  expect(sessions.get(id)?.pendingParent).toEqual({ parentId: farId, ended: true });
  working.clear();
  moves.settle();
  expect(parent(id)).toBeUndefined();
  expect(moved).not.toHaveBeenCalled();
});

it('applies a waiting move at once when the old parent is gone', () => {
  const { sessions, add, moves, working, parent } = setup();
  const old = add();
  const id = add(old);
  working.add(id);
  moves.move([id], farId, 'finished');
  sessions.remove(old);
  moves.settle();
  expect(parent(id)).toBe(farId);
});

it('refuses a loop that runs over another machine, and a parent that ended', () => {
  const { add, moves, above, ended, parent } = setup();
  const id = add();
  above.set('far', { machine: HERE, session: id });
  expect(moves.move([id], farId)).toEqual({ ok: false, reason: 'cycle' });
  above.clear();
  ended.add('far');
  expect(moves.move([id], farId)).toEqual({ ok: false, reason: 'parent_ended' });
  expect(parent(id)).toBeUndefined();
});

it('refuses a whole selection that holds the new parent’s own ancestor or an unknown agent', () => {
  const { sessions, add, moves, parent } = setup();
  const top = add();
  const target = add(add(top));
  const peer = add();
  expect(moves.move([top, peer], target)).toEqual({ ok: false, reason: 'cycle' });
  expect(moves.move([peer, 'missing'], target)).toEqual({ ok: false, reason: 'agent_ended' });
  expect(moves.move([peer, peer], target)).toEqual({ ok: false, reason: 'invalid_selection' });
  expect(parent(peer)).toBeUndefined();
  const opener = sessions.get(target)?.openedBy;
  moves.move([target], null);
  expect(sessions.get(target)).toMatchObject({ openedBy: opener, treeParentId: null });
});

it('refuses a parent whose person has no access to the agent', () => {
  const { add, closed, moves, parent } = setup();
  const id = add();
  closed.add(id);
  expect(moves.move([id], farId)).toEqual({ ok: false, reason: 'no_access' });
  expect(parent(id)).toBeUndefined();
});

it('makes an opener on this machine that was saved as a remote one local again', () => {
  const { sessions, add, moves, moved } = setup();
  const lead = add();
  const open = (machineId: string) =>
    sessions.create('claude', '/w', { openedBy: { handle: lead, machineId } }).id;
  const here = open(HERE);
  const there = open(LINUX);
  moves.settle();
  expect(sessions.get(here)?.openedBy).toEqual({ handle: lead, sessionId: lead });
  expect(sessions.get(there)?.openedBy).toEqual({ handle: lead, machineId: LINUX });
  expect(moved).not.toHaveBeenCalled();
});

describe('who chose the parent', () => {
  const other = { via: 'client', person: 'other', device: 'd' } as const;
  const marked = (s: ReturnType<typeof setup>, id: string) =>
    s.sessions.get(id)?.parentByOther ?? false;

  it('is remembered until the owner chooses', () => {
    const s = setup();
    const id = s.add();
    s.moves.move([id], farId, undefined, other);
    expect(marked(s, id)).toBe(true);
    s.moves.move([id], farId);
    expect(marked(s, id)).toBe(false);
    s.moves.move([id], null, undefined, other);
    expect(marked(s, id)).toBe(true);
    s.moves.move([id], farId);
    expect(marked(s, id)).toBe(false);
  });

  it('is remembered by a move that waits', () => {
    const s = setup();
    const old = s.add();
    const id = s.add(old);
    s.working.add(id);
    s.moves.move([id], farId, 'finished', other);
    expect(marked(s, id)).toBe(false);
    s.working.delete(id);
    s.moves.settle();
    expect([s.parent(id), marked(s, id)]).toEqual([farId, true]);
  });
});
