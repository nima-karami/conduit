import { expect, it, vi } from 'vitest';
import { inSpace } from './in-space';

const move = {
  sessionId: 's1',
  mutation: {
    op: 'setProject' as const,
    projectId: null,
    space: 'cloud-space',
    confirmedGains: ['sam'],
  },
};

it('moves into this machine’s project for the space', async () => {
  const projectOf = vi.fn(async () => 'p1');
  expect(await inSpace(move, projectOf)).toEqual({
    sessionId: 's1',
    mutation: { op: 'setProject', projectId: 'p1', confirmedGains: ['sam'] },
  });
  expect(projectOf).toHaveBeenCalledExactlyOnceWith('cloud-space');
});

it('moves nothing when the space can’t be had here', async () => {
  expect(await inSpace(move, async () => null)).toBeNull();
  expect(
    await inSpace(move, async () => {
      throw new Error('server-unavailable');
    }),
  ).toBeNull();
});
