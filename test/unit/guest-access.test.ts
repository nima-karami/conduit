import { expect, it } from 'vitest';
import type { GuestAccessLevel, GuestSessionLevel } from '../../src/contracts/network-state';
import { effectiveGuestLevel } from '../../src/network/guest-access';

const cases: [GuestSessionLevel | undefined, boolean | undefined, GuestAccessLevel][] = [
  [undefined, undefined, 'none'],
  [undefined, false, 'message'],
  [undefined, true, 'tasks'],
  ['inherit', undefined, 'none'],
  ['inherit', true, 'tasks'],
  ['inherit', false, 'message'],
  ['none', true, 'none'],
  ['message', true, 'message'],
  ['tasks', false, 'tasks'],
  ['message', undefined, 'message'],
];

it.each(cases)('resolves session level %s with space tasks %s to %s', (level, tasks, expected) => {
  const row = level ? { sessionId: 'a', level, label: 'Alias' } : undefined;
  const space = tasks === undefined ? undefined : { spaceId: 'b', tasks, createdAt: '' };
  expect(effectiveGuestLevel(row, space)).toBe(expected);
});
