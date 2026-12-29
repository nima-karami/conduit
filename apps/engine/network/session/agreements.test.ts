import { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it, vi } from 'vitest';
import { createAgreements } from './agreements';

const owner = 'owner';
const space = (id: string, ...people: string[]): Directory['spaces'][number] => ({
  id,
  name: id,
  network: 'home',
  owner,
  people: [owner, ...people],
});

it('forgets explicit consent when a session leaves its space', () => {
  using db = new DatabaseSync(':memory:');
  const consents = createAgreements({ db, owner, sees: () => false, unsaved: vi.fn() });
  consents.heard({ spaces: [space('shop', 'sam'), space('studio', 'sam')], people: [] });
  consents.agree('agent', 'shop', ['sam'], ['sam']);
  expect(consents.named('agent', 'shop')).toEqual(['sam']);
  consents.agree('agent', 'studio', ['sam']);
  consents.agree('agent', 'shop', ['sam']);
  expect(consents.named('agent', 'shop')).toEqual([]);
  consents.agree('agent', 'shop', ['sam'], ['sam']);
  consents.forget('agent');
  expect(consents.named('agent', 'shop')).toEqual([]);
});

it('inherits consent only for people who are still in the space at launch', () => {
  using db = new DatabaseSync(':memory:');
  const consents = createAgreements({ db, owner, sees: () => false, unsaved: vi.fn() });
  consents.heard({ spaces: [space('shop', 'sam', 'bea')], people: [] });
  consents.agree('opener', 'shop', ['sam', 'bea'], ['sam', 'bea']);
  consents.heard({ spaces: [space('shop', 'bea')], people: [] });
  consents.openedBeside('child', 'opener', 'shop');
  expect(consents.named('child', 'shop')).toEqual(['bea']);
  consents.heard({ spaces: [space('shop', 'sam', 'bea')], people: [] });
  expect(consents.gains('child', 'shop').map(({ id }) => id)).toEqual(['sam']);
});

it('says that who is in a space could not be saved, and saves it when it hears it again', () => {
  using db = new DatabaseSync(':memory:');
  const unsaved = vi.fn();
  const consents = createAgreements({ db, owner, sees: () => false, unsaved });
  const list = { spaces: [space('shop', 'sam')], people: [] };
  db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON engine_space_people BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  consents.heard(list);
  consents.heard({ spaces: [], people: [] });
  consents.heard(list);
  expect(unsaved).toHaveBeenCalledOnce();
  db.exec('DROP TRIGGER full');
  consents.heard(list);
  expect(unsaved).toHaveBeenCalledOnce();
  expect(db.prepare('SELECT space FROM engine_space_people').all()).toEqual([{ space: 'shop' }]);
  db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON engine_space_people BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  consents.heard({ spaces: [space('shop', 'bea')], people: [] });
  expect(unsaved).toHaveBeenCalledTimes(2);
});
