import { DatabaseSync } from 'node:sqlite';
import type { Directory } from '@conduit/protocol/network/directory';
import { expect, it } from 'vitest';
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
  const consents = createAgreements({ db, owner, sees: () => false });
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
  const consents = createAgreements({ db, owner, sees: () => false });
  consents.heard({ spaces: [space('shop', 'sam', 'bea')], people: [] });
  consents.agree('opener', 'shop', ['sam', 'bea'], ['sam', 'bea']);
  consents.heard({ spaces: [space('shop', 'bea')], people: [] });
  consents.openedBeside('child', 'opener', 'shop');
  expect(consents.named('child', 'shop')).toEqual(['bea']);
  consents.heard({ spaces: [space('shop', 'sam', 'bea')], people: [] });
  expect(consents.gains('child', 'shop').map(({ id }) => id)).toEqual(['sam']);
});
