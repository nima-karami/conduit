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

  it('refuses the old generation when the startup write itself fails', () => {
    const h = guestAccessFixture();
    h.local[0] = session('worker', 'other');
    h.failWrites(true);
    const boot = h.start();
    boot.access.reconcile();
    expect(boot.access.generation(boot.guest(), 'worker')).toBeUndefined();
    expect(boot.access.share(boot.guest(), 'worker')).toBeUndefined();
    h.failWrites(false);
    h.runRetry();
    expect(boot.access.generation(boot.guest(), 'worker')).toBe(1);
  });

  it('does not retry a pending write on routine changes', () => {
    const h = guestAccessFixture();
    h.local.push(session('second', 'shared'));
    h.access.reconcile();
    h.local[0] = session('worker', 'other');
    h.failWrites(true);
    const before = h.writeCount();
    h.access.reconcile();
    expect(h.writeCount()).toBe(before + 1);
    h.local[1] = session('second', 'other');
    h.access.reconcile();
    h.access.reconcile();
    expect(h.writeCount()).toBe(before + 1);
    expect(h.access.generation(h.guest(), 'second')).toBeUndefined();
    expect(h.access.generation(h.guest(), 'worker')).toBeUndefined();
    h.failWrites(false);
    h.runRetry();
    expect(h.writeCount()).toBe(before + 2);
    expect(h.access.generation(h.guest(), 'worker')).toBe(1);
    expect(h.access.generation(h.guest(), 'second')).toBe(1);
  });

  it('lets the owner turn off a session during a pending retry once writes recover', () => {
    const h = guestAccessFixture();
    h.local.push(session('moved', 'shared'));
    h.access.reconcile();
    h.local[1] = session('moved', 'other');
    h.failWrites(true);
    h.access.reconcile();
    h.failWrites(false);

    h.access.setSessionLevel(h.guest(), 'worker', 'none');
    expect(h.access.share(h.guest(), 'worker')).toBeUndefined();
    expect(h.guest().guestShareGeneration).toMatchObject({ moved: 1, worker: 1 });
  });

  it('does not block another guest edit while one link is pending', () => {
    const h = guestAccessFixture();
    const other = guestLinkRecord({ linkId: 'other-link', machineId: 'm-11223344' });
    h.store.put(other);
    h.local[0] = session('worker', 'other');
    h.failWrites(true);
    h.access.reconcile();
    h.failWrites(false);
    h.access.setSessionLevel(other, 'worker', 'message');
    expect(h.store.get(other.machineId)).toMatchObject({
      shares: [{ sessionId: 'worker', level: 'message' }],
    });
  });

  it('returns success without writing when an empty space already has No access', () => {
    const h = guestAccessFixture();
    const before = h.writeCount();
    h.access.setSpaceLevel(h.guest(), 'other', 'none', false);
    h.access.setSpaceLevel(h.guest(), 'shared', 'tasks', false);
    expect(h.writeCount()).toBe(before);
  });

  it('clears individually granted rows when a partially shared space is set to No access', () => {
    const h = guestAccessFixture();
    h.local.push(session('direct', 'other'));
    h.access.setSessionLevel(h.guest(), 'direct', 'message');
    h.access.setSpaceLevel(h.guest(), 'other', 'none', false);
    expect(h.guest().shares).toEqual([]);
    expect(h.access.generation(h.guest(), 'direct')).toBe(1);
  });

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
      const byLinkId = h.access.views([
        { link: first, shareable: true },
        { link: second, shareable: true },
      ]);
      const blocks = byLinkId.get(first.linkId)?.guestAttachmentsBlockedAtHome;
      expect(blocks).toEqual({ worker: false });
      expect(byLinkId.get(second.linkId)?.guestAttachmentsBlockedAtHome).toBe(blocks);
      expect(path.mock.calls.filter(([value]) => value === homedir())).toHaveLength(1);
    } finally {
      path.mockRestore();
    }
  });

  it('opens a file with 1024 rows and refuses a write that would exceed that bound', () => {
    const h = guestAccessFixture();
    const rows = Array.from({ length: 1022 }, (_, i) => ({
      sessionId: `label-${i}`,
      level: 'inherit' as const,
      label: 'Pinned',
    }));
    h.local.push(
      ...rows.map(({ sessionId }) => session(sessionId, null)),
      session('last', null),
      session('overflow', null),
    );
    h.store.put({ ...h.guest(), shares: rows });
    h.access.setLabel(h.guest(), 'last', 'Last');
    h.access.setLabel(h.guest(), 'worker', 'Workers');
    expect(h.start().guest().shares).toHaveLength(1024);
    expect(() => h.access.setLabel(h.guest(), 'overflow', 'Overflow')).toThrow('1024');
    expect(h.start().guest().shares).toHaveLength(1024);
  });
});
