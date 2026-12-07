import { homedir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import * as pathGuard from '../../src/path-guard';
import {
  guestAccessFixture,
  monitoredGuestSession as session,
} from '../helpers/guest-access-fixture';
import { guestLinkRecord } from '../helpers/guest-link-record';

describe('reviewed guest access', () => {
  it.each(['move', 'delete'] as const)(
    'invalidates the old causal generation after failed %s persistence and restart',
    (change) => {
      const h = guestAccessFixture();
      const oldGeneration = h.access.generation(h.guest(), 'worker');
      h.failWrites(true);
      if (change === 'move') h.local[0] = session('worker', 'other');
      else {
        h.local[0] = session('worker', null);
        h.spaces(new Set(['other']));
      }
      h.access.reconcile();
      expect(h.logError).toHaveBeenCalled();
      expect(h.access.generation(h.guest(), 'worker')).toBeUndefined();
      h.failWrites(false);
      const boot = h.start();
      boot.access.reconcile();
      expect(boot.access.generation(boot.guest(), 'worker')).toBe(1);
      expect(boot.access.generation(boot.guest(), 'worker')).not.toBe(oldGeneration);
      expect(boot.access.share(boot.guest(), 'worker')).toBeUndefined();
      expect(h.start().guest().guestShareGeneration.worker).toBe(1);
    },
  );

  it('retains grants when space inventory is unknown and prunes known deletions', () => {
    const h = guestAccessFixture();
    h.spaces(null);
    h.access.reconcile();
    expect(h.guest().spaceGrants.map(({ spaceId }) => spaceId)).toEqual(['shared']);
    h.access.reconcile('shared');
    expect(h.guest().spaceGrants).toEqual([]);
    expect(h.access.generation(h.guest(), 'worker')).toBe(1);
  });

  it('drops outside-space rows and preserves overrides used as labels', () => {
    const h = guestAccessFixture();
    h.local.push(session('outside', null));
    h.access.setSessionLevel(h.guest(), 'outside', 'tasks');
    h.access.setSessionLevel(h.guest(), 'outside', 'none');
    expect(h.guest().shares).toEqual([]);
    h.access.setLabel(h.guest(), 'outside', 'Pinned');
    h.access.setSessionLevel(h.guest(), 'outside', 'none');
    expect(h.guest().shares).toEqual([{ sessionId: 'outside', level: 'inherit', label: 'Pinned' }]);
  });

  it('accepts exclusions and lower access at the cap', () => {
    const h = guestAccessFixture();
    for (let index = 0; index < 64; index++) {
      const id = `s${index}`;
      h.local.push(session(id, null));
      h.access.setSessionLevel(h.guest(), id, 'tasks');
    }
    h.local.push(session('in-space', 'shared'));
    h.access.setSessionLevel(h.guest(), 'in-space', 'message');
    h.access.setSessionLevel(h.guest(), 'worker', 'none');
    h.access.setSessionLevel(h.guest(), 's0', 'none');
    expect(h.access.share(h.guest(), 'worker')).toBeUndefined();
    expect(h.access.share(h.guest(), 'in-space')).toEqual({ tasks: false });
    expect(h.guest().shares.some(({ sessionId }) => sessionId === 's0')).toBe(false);
  });

  it('resolves the user home once for every link in a state view', () => {
    const h = guestAccessFixture();
    const path = vi.spyOn(pathGuard, 'realPathLeaf');
    try {
      const first = h.guest();
      const second = guestLinkRecord({ linkId: 'second' });
      const { byLinkId } = h.access.views([first, second]);
      const blocks = byLinkId.get(first.linkId)?.guestAttachmentsBlockedAtHome;
      expect(blocks).toEqual({ worker: false });
      expect(byLinkId.get(second.linkId)?.guestAttachmentsBlockedAtHome).toBe(blocks);
      expect(path.mock.calls.filter(([value]) => value === homedir())).toHaveLength(1);
    } finally {
      path.mockRestore();
    }
  });

  it('names only guests newly gaining access from the destination space', () => {
    const h = guestAccessFixture();
    h.local.push(session('outside', null), session('direct', null), session('excluded', 'shared'));
    h.access.setSessionLevel(h.guest(), 'direct', 'message');
    h.access.setSessionLevel(h.guest(), 'excluded', 'none');
    expect(h.access.views([h.guest()]).moveAccessGains).toEqual({ outside: { shared: ['Sam'] } });
  });
});
