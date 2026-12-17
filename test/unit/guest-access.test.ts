import { expect, it } from 'vitest';
import { createGuestAccess } from '../../server/network/guest-access';
import { openLinkStore } from '../../server/network/link-store';
import type { GuestAccessLevel, GuestSessionLevel } from '../../src/contracts/network-state';
import { effectiveGuestLevel } from '../../src/network/guest-access';
import { guestLinkRecord } from '../helpers/guest-link-record';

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

it.each([
  ['Work', true, [{ linkId: 'link', name: 'Guest' }]],
  ['Home', true, []],
  ['Work', false, null],
])(
  'reports who gains access to %s when the guest file is known: %s',
  (spaceId, known, expected) => {
    const access = accessBeforeMonitor(known);
    expect(access.startGains(spaceId)).toEqual(expected);
  },
);

function accessBeforeMonitor(known: boolean) {
  const store = openLinkStore('/fixture/links.json', {
    io: {
      read: (file) => {
        if (file.endsWith('guest-links.json') && !known)
          throw Object.assign(new Error('unreadable'), { code: 'EACCES' });
        return null;
      },
      write: () => {},
      rename: () => {},
    },
    now: () => 0,
    log: { error: () => {} },
  });
  const guest = guestLinkRecord({
    name: 'Guest',
    linkId: 'link',
    spaceGrants: [{ spaceId: 'Work', tasks: false, createdAt: '' }],
  });
  return createGuestAccess({
    store,
    monitor: {
      sessions: () => [],
      spaceIds: () => ({ ids: new Set(), complete: true }),
      requests: () => [],
      youUnread: () => 0,
      ownerPresence: () => 'away',
      agents: () => [],
    },
    audit: { record: () => {} },
    now: () => 0,
    changed: () => {},
    after: () => () => {},
    log: { info: () => {}, error: () => {} },
    activeGuestLinks: () => [guest],
  });
}

it('refuses a fast move into a shared space until the new session is in the monitor', () => {
  expect(accessBeforeMonitor(true).projectMoveRefusal('new-session', 'Work', [])).toMatchObject({
    reason: 'links-unavailable',
  });
});
