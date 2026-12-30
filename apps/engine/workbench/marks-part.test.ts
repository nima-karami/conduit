import type { Principal } from '@conduit/protocol/network/access';
import { describe, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createHost } from './host';
import { hostDeps } from './host-deps.fake';
import { createMarksPart, type MarkHandler } from './marks-part';

const person: Principal = { via: 'client', person: 'p', device: 'd' };
const agent: Principal = { via: 'agent', person: 'p', device: 'd', session: 's' };
const messages = [
  { type: 'mcp:markRead', messageIds: ['m'] },
  { type: 'mcp:markAllRead', requestId: 1, upTo: '2026-12-28T10:00:00.000Z' },
  { type: 'mcp:dismissItems', itemIds: ['i'] },
  { type: 'attention:seen', episodes: [] },
  { type: 'attention:quiet', target: { sessionId: 's' }, until: 'muted' },
];

const part = (who: Principal, owner = true) => {
  const mark = vi.fn<MarkHandler>(async (_m, reply) =>
    reply({ type: 'mcp:markAllReadResult', requestId: 1, ok: true, ids: ['m'] }),
  );
  const emit = vi.fn();
  return { mark, emit, made: createMarksPart(who, () => owner, mark, emit) };
};

describe.each(messages)('$type from another device', (message) => {
  it('reaches the engine from the owner', async () => {
    const { mark, made } = part(person);
    await made.post(message, undefined as never);
    expect(mark).toHaveBeenCalledWith(message, expect.any(Function));
  });

  it.each([
    ['an agent', agent, true],
    ['somebody who does not own the machine', person, false],
  ])('is refused from %s, who learns nothing', async (_, who, owner) => {
    const { mark, emit, made } = part(who, owner);
    await expect(made.post(message, undefined as never)).rejects.toThrow('Only the owner');
    expect(mark).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});

it('sends no reply once access is lost while marking', async () => {
  let owner = true;
  const emit = vi.fn();
  const mark: MarkHandler = async (_m, reply) => {
    owner = false;
    reply({ type: 'mcp:markAllReadResult', requestId: 1, ok: true, ids: ['m'] });
  };
  const made = createMarksPart(person, () => owner, mark, emit);
  await made.post(messages[1], undefined as never);
  expect(emit).not.toHaveBeenCalled();
});

it('leaves every other message to the other parts', () => {
  const { made } = part(person);
  expect(made.post({ type: 'mcp:compose' }, undefined as never)).toBeNull();
});

it.each([
  ['the owner', true],
  ['a guest', false],
])('through the host, takes a mark from %s: %s', async (_, owner) => {
  const marks = vi.fn<MarkHandler>(async () => {});
  const host = createHost({
    ...hostDeps(testTempDir('marks')),
    marks,
    machine: () => 'here',
    sessions: { all: () => [], roots: () => [], space: () => null },
    access: {
      decide: () => (owner ? { ok: true, files: 'owner' } : { ok: false, error: 'no_access' }),
      onChanged: () => () => {},
      apply: vi.fn(),
    },
  });
  const client = host.open(person, async () => {});
  const posted = client.post(messages[1]);
  if (owner) await posted;
  else await expect(posted).rejects.toThrow('Only the owner');
  expect(marks).toHaveBeenCalledTimes(owner ? 1 : 0);
});
