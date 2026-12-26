import { expect, it } from 'vitest';
import { hasUpgradeNews } from './upgrade-notice';

const migration = {
  migratedFrom: 'v0.64' as const,
  acknowledged: false,
  offeredSessionIds: ['gone', 'resolved'],
};

it('has nothing to say once the agents it is about are gone or no longer limited', () => {
  expect(hasUpgradeNews(migration, { resolved: { name: 'A', onScreenOnly: false } })).toBe(false);
  expect(hasUpgradeNews(migration, { gone: { name: 'B', onScreenOnly: true } })).toBe(true);
});

it('tells of converted rules without any agent', () => {
  const summary = [
    {
      point: { kind: 'default' as const },
      fields: [],
      profileId: 'worker' as const,
      exceptions: 1,
      onScreenOnly: false,
    },
  ];
  expect(hasUpgradeNews({ ...migration, summary }, {})).toBe(true);
});
