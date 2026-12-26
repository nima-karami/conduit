import { qualify } from '@conduit/workspace/contracts/machine-id';
import type { WebviewToHost } from '@conduit/workspace/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ConfirmState } from '../components/confirm-dialog';
import { moveAgents } from './move-agents';

type Move = Extract<WebviewToHost, { type: 'session:reparent' }>;
const h = vi.hoisted(() => ({
  posted: [] as unknown[],
  answer: (_: unknown) => ({}) as object | null,
}));
vi.mock('../host-request', () => ({
  requestHost: async (send: (id: number) => unknown) => {
    const message = send(1);
    h.posted.push(message);
    return h.answer(message);
  },
}));

const MAC = '22222222-2222-4222-8222-222222222222';
const LINUX = '11111111-1111-4111-8111-111111111111';
const onLinux = (id: string) => qualify(LINUX, id);
const answers = (answer: (m: Move) => object | null) => {
  h.answer = answer as typeof h.answer;
};
const context = (press: 'onConfirm' | 'onSecondary' | 'onCancel' = 'onCancel') => {
  const asked: ConfirmState[] = [];
  return {
    asked,
    thisMachine: MAC,
    describe: (id: string) => ({
      name: id.split(':').at(-1),
      parent: 'Old',
      machine: id.includes(LINUX) ? 'Awby' : undefined,
      offline: id.endsWith('away'),
    }),
    confirm: (state: ConfirmState) => {
      asked.push(state);
      state[press]?.();
    },
  };
};
beforeEach(() => {
  h.posted.length = 0;
  answers(() => ({ ok: true }));
});

it('asks each machine about its own agents and names a parent here in full', async () => {
  const result = await moveAgents(['a', onLinux('b')], 'lead', context());
  expect(h.posted).toEqual([
    { type: 'session:reparent', sessionIds: ['a'], parentId: 'lead', requestId: 1 },
    {
      type: 'session:reparent',
      sessionIds: [onLinux('b')],
      parentId: qualify(MAC, 'lead'),
      requestId: 1,
    },
  ]);
  expect(result).toEqual({ moved: ['a', onLinux('b')], waiting: [], failure: null });
});

const busyOnce = (m: Move) => (m.when ? { ok: true } : { ok: false, reason: 'busy', busy: ['a'] });

it('asks once about working agents, and moves them when they have finished by default', async () => {
  answers(busyOnce);
  const c = context('onConfirm');
  const result = await moveAgents(['a', 'b'], 'lead', c);
  expect(c.asked).toMatchObject([
    {
      title: 'a is working for Old',
      message: 'Move it to lead now, or when it finishes?',
      confirmLabel: 'Move when finished',
      secondaryLabel: 'Move now',
    },
  ]);
  expect(h.posted.at(-1)).toMatchObject({ sessionIds: ['a'], when: 'finished' });
  expect(result).toEqual({ moved: ['b'], waiting: ['a'], failure: null });
});

it('moves now, or not at all, as the person says', async () => {
  answers(busyOnce);
  expect(await moveAgents(['a'], null, context('onSecondary'))).toMatchObject({ moved: ['a'] });
  expect(h.posted.at(-1)).toMatchObject({ when: 'now', parentId: null });
  h.posted.length = 0;
  expect(await moveAgents(['a'], null, context('onCancel'))).toEqual({
    moved: [],
    waiting: [],
    failure: null,
  });
  expect(h.posted).toHaveLength(1);
});

it('lists the agents when several are working', async () => {
  answers((m) => (m.when ? { ok: true } : { ok: false, reason: 'busy', busy: m.sessionIds }));
  const c = context();
  await moveAgents(['a', onLinux('b')], 'lead', c);
  expect(c.asked).toHaveLength(1);
  expect(c.asked[0]).toMatchObject({
    title: '2 agents are still working',
    items: [
      { id: 'a', text: 'a, working for Old' },
      { id: onLinux('b'), text: 'b, working for Old' },
    ],
  });
});

it('says why an agent stayed, and moves the others', async () => {
  answers((m) =>
    m.sessionIds[0] === 'a' ? { ok: true } : { ok: false, reason: 'missing_session' },
  );
  expect(await moveAgents(['a', onLinux('b')], 'lead', context())).toEqual({
    moved: ['a'],
    waiting: [],
    failure: '1 agent didn’t move. Update Conduit on Awby to move its agents.',
  });
  expect(await moveAgents([onLinux('away')], null, context())).toMatchObject({
    moved: [],
    failure: 'Awby is offline.',
  });
});

it('says that the agent itself has ended, not that its Conduit is old', async () => {
  answers(() => ({ ok: false, reason: 'agent_ended' }));
  expect(await moveAgents([onLinux('b')], 'lead', context())).toMatchObject({
    failure: 'It has ended.',
  });
});
