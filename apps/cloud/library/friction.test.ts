import { randomUUID as uuid } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { createFriction } from './friction';
import { createStore, sql } from './versions';

const person = uuid(),
  network = uuid(),
  device = uuid(),
  id = uuid();
const entry = { id, what: 'testing', project: 'Example', causes: 'cause', session: 'abc' };
const cleanup: DatabaseSync[] = [];
afterEach(() => {
  for (const db of cleanup.splice(0)) db.close();
});
function fixture() {
  const db = new DatabaseSync(':memory:');
  cleanup.push(db);
  db.exec(sql);
  const store = createStore({ db }, network);
  let n = 0;
  const friction = createFriction(
    store,
    () => ++n,
    () => true,
  );
  const actor = { kind: 'agent' as const, machine: device, session: 'abc', person };
  return { store, friction, actor };
}
it('keeps immutable evidence in time order without changing versions or settings', () => {
  const { store, friction, actor } = fixture();
  friction.add(entry, actor);
  friction.add(entry, actor);
  const next = { ...entry, id: uuid(), what: 'more' };
  friction.add(next, actor);
  expect(friction.list().entries).toEqual([
    expect.objectContaining({ id: next.id, at: 2 }),
    expect.objectContaining({ id, by: actor, handled: false, at: 1 }),
  ]);
  expect(() => friction.add({ ...entry, what: 'changed' }, actor)).toThrow();
  expect(store.current()).toBeNull();
  expect(store.list('applied')).toEqual([]);
});
it('links an entry when handled, without changing its text', () => {
  const { friction, actor } = fixture();
  friction.add(entry, actor);
  const change = uuid();
  friction.mark(id, { handled: true, change });
  expect(friction.list().entries).toMatchObject([{ id, handled: true, change, what: entry.what }]);
  friction.mark(id, { handled: false });
  expect(friction.list().entries[0].change).toBeUndefined();
});
it('refuses secrets, pages at 100 and sheds the oldest handled entry at capacity', () => {
  const { actor, friction, store } = fixture();
  expect(() => friction.add({ ...entry, what: `ghp_${'a'.repeat(36)}` }, actor)).toThrow();
  friction.add(entry, actor);
  for (let i = 1; i < 1000; i++) friction.add({ ...entry, id: uuid() }, actor);
  expect(friction.list().entries).toHaveLength(100);
  expect(friction.list(friction.list().entries[99].id).entries[0].at).toBe(900);
  expect(() => friction.add({ ...entry, id: uuid() }, actor)).toThrow();
  friction.mark(id, { handled: true });
  friction.add({ ...entry, id: uuid() }, actor);
  expect(store.get('friction', id)).toBeUndefined();
  expect(store.list('friction')).toHaveLength(1000);
});
