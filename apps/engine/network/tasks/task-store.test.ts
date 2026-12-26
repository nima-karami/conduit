import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { createTaskStore } from './task-store';

function setup() {
  const db = new DatabaseSync(':memory:');
  onTestFinished(() => db.close());
  const sessions = Array.from({ length: 9 }, () => ({ machine: randomUUID(), session: 'same' }));
  return { db, sessions, store: createTaskStore(db) };
}
it('two agents lead each other on different tasks but not on the same chain', () => {
  const {
    store,
    sessions: [a, b, c],
    db,
  } = setup();
  const first = store.give(a, b);
  if (!first.ok) throw Error(first.error);
  expect(store.give(b, a)).toEqual({ ok: false, error: 'task_required' });
  expect(store.give(b, a, first.value.id)).toEqual({ ok: false, error: 'would_loop' });
  const reverse = store.give(b, a, 'none');
  if (!reverse.ok) throw Error(reverse.error);
  expect(store.active(a)).toHaveLength(2);
  expect(store.give(c, b, first.value.id)).toEqual({ ok: false, error: 'task_required' });
  expect(store.finish(first.value.id, a)).toEqual({ ok: false, error: 'no_access' });
  expect(store.cancel(reverse.value.id, a)).toEqual({ ok: false, error: 'no_access' });
  expect(store.finish(first.value.id, b).ok).toBe(true);
  const reopened = createTaskStore(db);
  expect(reopened.active(a)).toEqual([reverse.value]);
  expect(reopened.cancel(reverse.value.id, b).ok).toBe(true);
  expect(reopened.active(b)).toEqual([]);
});
it('refuses the ninth agent and never mutates the parent task', () => {
  const { store, sessions } = setup();
  let parent: string | undefined;
  for (let n = 1; n < 8; n++) {
    const result = store.give(sessions[n - 1], sessions[n], parent);
    if (!result.ok) throw Error(result.error);
    expect(result.value.chain).toEqual(sessions.slice(0, n + 1));
    parent = result.value.id;
  }
  expect(store.give(sessions[7], sessions[8], parent)).toEqual({
    ok: false,
    error: 'chain_too_long',
  });
  expect(store.give(sessions[7], sessions[0], parent)).toEqual({ ok: false, error: 'would_loop' });
  expect(store.active(sessions[8])).toEqual([]);
});
it('only accepts a remote task bound to its sender and recipient and never resurrects it', () => {
  const {
    store,
    sessions: [a, b, c],
  } = setup();
  const t = { id: randomUUID(), chain: [a, b], state: 'active' } as const;
  const incoming = { ...t, chain: [...t.chain] };
  expect(store.receive(incoming, c, b).ok).toBe(false);
  expect(store.receive(incoming, a, c).ok).toBe(false);
  expect(store.receive(incoming, a, b).ok).toBe(true);
  expect(store.receive(incoming, a, b).ok).toBe(true);
  expect(store.connected(a, b)).toBe(true);
  expect(store.connections()).toHaveLength(1);
  store.ended(b);
  expect(store.connected(a, b)).toBe(false);
  expect(store.receive(incoming, a, b).ok).toBe(false);
});

it('requires the exact live delegation prefix for every local ancestor', () => {
  const {
    store,
    sessions: [sam, shared, other],
  } = setup();
  const victim = { ...shared, session: 'victim' };
  const incoming = { id: randomUUID(), chain: [victim, sam, shared], state: 'active' as const };
  expect(store.receive(incoming, sam, shared)).toEqual({ ok: false, error: 'no_access' });
  expect(store.connected(sam, victim)).toBe(false);
  const parent = store.give(victim, sam);
  if (!parent.ok) throw Error(parent.error);
  expect(store.receive({ ...incoming, chain: [other, ...incoming.chain] }, sam, shared).ok).toBe(
    false,
  );
  expect(store.receive(incoming, sam, shared).ok).toBe(true);
  expect(store.connected(victim, shared)).toBe(false);
  store.ended(victim);
  expect(store.connected(sam, victim)).toBe(false);
  expect(store.receive({ ...incoming, id: randomUUID() }, sam, shared).ok).toBe(false);
  expect(store.finish(incoming.id, shared).ok).toBe(true);
});
it('claimed remote ancestors never confer access, even with a legacy index', () => {
  const {
    store,
    db,
    sessions: [a, b, c],
  } = setup();
  const t = { id: randomUUID(), chain: [a, b, c], state: 'active' as const };
  expect(store.receive(t, b, c).ok).toBe(true);
  db.prepare('INSERT OR IGNORE INTO engine_task_agents VALUES (?,?,?)').run(
    a.machine,
    a.session,
    t.id,
  );
  expect(store.connected(b, a)).toBe(false);
  expect(store.connected(a, c)).toBe(false);
  expect(store.active(a)).toEqual([]);
  store.ended(a);
  expect(store.finish(t.id, c).ok).toBe(true);
});
it('ending an ancestor leaves a delegated task reportable', () => {
  const {
    store,
    sessions: [a, b, c],
  } = setup();
  const first = store.give(a, b);
  if (!first.ok) throw Error(first.error);
  const second = store.give(b, c, first.value.id);
  if (!second.ok) throw Error(second.error);
  store.ended(a);
  expect(store.finish(second.value.id, c).ok).toBe(true);
});
it('bounds received tasks by sending machine without rejecting retries or other senders', () => {
  const {
    store,
    sessions: [a, b, c],
  } = setup();
  const first = { id: randomUUID(), chain: [a, b], state: 'active' as const };
  for (let i = 0; i < 200; i++)
    expect(store.receive(i ? { ...first, id: randomUUID() } : first, a, b).ok).toBe(true);
  expect(store.receive(first, a, b).ok).toBe(true);
  const next = { ...a, session: 'next' };
  const extra = { ...first, id: randomUUID(), chain: [next, b] };
  expect(store.receive(extra, next, b)).toEqual({ ok: false, error: 'limit' });
  expect(store.receive({ ...first, id: randomUUID(), chain: [c, b] }, c, b).ok).toBe(true);
  store.finish(first.id, b);
  expect(store.receive(extra, next, b).ok).toBe(true);
});
it('retains only the last thousand finished tasks per sender and expires them after thirty days', () => {
  const {
    store,
    db,
    sessions: [a, b, c],
  } = setup();
  for (let i = 0; i < 1002; i++) {
    const from = i === 0 ? c : a;
    const t = { id: randomUUID(), chain: [from, b], state: 'active' as const };
    store.receive(t, from, b);
    store.finish(t.id, b);
  }
  const count = () =>
    db.prepare("SELECT count(*) AS n FROM engine_tasks WHERE state='done'").get()?.n;
  expect(count()).toBe(1001);
  db.exec('UPDATE engine_tasks SET activity=activity-2592000001');
  createTaskStore(db);
  expect(count()).toBe(0);
});
it('retries the same live child after the parent has ended', () => {
  const {
    store,
    sessions: [v, sam],
  } = setup();
  const worker = { ...v, session: 'worker' };
  const child = { id: randomUUID(), chain: [v, sam, worker], state: 'active' as const };
  store.give(v, sam);
  expect(store.receive(child, sam, worker).ok).toBe(true);
  store.ended(v);
  expect(store.receive(child, sam, worker)).toEqual({ ok: true, value: child });
  expect(store.connected(v, sam)).toBe(false);
});
it('uses the last local delegation after an earlier ancestor ends', () => {
  const {
    store,
    sessions: [v, sam],
  } = setup();
  const w = { ...v, session: 'w' },
    worker = { ...v, session: 'worker' };
  const first = store.give(v, w);
  if (!first.ok) throw Error(first.error);
  const child = { id: randomUUID(), chain: [v, w, sam, worker], state: 'active' as const };
  // v -> w does not prove that w delegated to sam.
  expect(store.receive(child, sam, worker).ok).toBe(false);
  expect(store.give(w, sam, first.value.id).ok).toBe(true);
  store.ended(v);
  expect(store.receive(child, sam, worker).ok).toBe(true);
  expect(store.connected(v, worker)).toBe(false);
});
it('rejects an incoming prefix that ends one hop short of the claimed delegation', () => {
  const {
    store,
    sessions: [remote, w, sam],
  } = setup();
  const worker = { ...w, session: 'worker' };
  store.receive({ id: randomUUID(), chain: [remote, w], state: 'active' }, remote, w);
  expect(
    store.receive(
      { id: randomUUID(), chain: [remote, w, sam, worker], state: 'active' },
      sam,
      worker,
    ).ok,
  ).toBe(false);
});
it('rejects a replay even after trimming the original task details', () => {
  const {
    store,
    db,
    sessions: [a, b],
  } = setup();
  const first = { id: randomUUID(), chain: [a, b], state: 'active' as const };
  for (let i = 0; i <= 1000; i++) {
    const t = i === 0 ? first : { ...first, id: randomUUID() };
    store.receive(t, a, b);
    store.finish(t.id, b);
  }
  expect(db.prepare('SELECT id FROM engine_tasks WHERE id=?').get(first.id)).toBeUndefined();
  expect(store.receive(first, a, b).ok).toBe(false);
});
it('refuses what is below a delegation made here once it has ended, also when its worker is elsewhere', () => {
  const {
    store,
    sessions: [boss, elsewhere, other],
  } = setup();
  const lead = { ...boss, session: 'lead' };
  const here = { ...boss, session: 'worker' };
  const given = store.give(lead, elsewhere);
  if (!given.ok) throw Error(given.error);
  const below = () => ({
    id: randomUUID(),
    chain: [lead, elsewhere, other, here],
    state: 'active' as const,
  });
  expect(store.receive(below(), other, here).ok).toBe(true);
  store.ended(lead);
  expect(store.receive(below(), other, here)).toEqual({ ok: false, error: 'no_access' });
});
it('keeps the ids of ended tasks for thirty days, and at most ten thousand for each sender', () => {
  const {
    store,
    db,
    sessions: [a, b, c],
  } = setup();
  const add = db.prepare('INSERT INTO engine_ended_tasks(id,sender,activity) VALUES(?,?,?)');
  const count = (sender: string) =>
    db.prepare('SELECT count(*) AS n FROM engine_ended_tasks WHERE sender=?').get(sender)?.n;
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < 10_050; i++) add.run(`a${i}`, a.machine, now - 10_050 + i);
  add.run('old', c.machine, now - 31 * 86_400_000);
  add.run('recent', c.machine, now);
  db.exec('COMMIT');
  const task = { id: randomUUID(), chain: [a, b], state: 'active' as const };
  expect(store.receive(task, a, b).ok).toBe(true);
  store.finish(task.id, b);
  expect(count(a.machine)).toBe(10_000);
  expect(db.prepare("SELECT id FROM engine_ended_tasks WHERE id='a0'").get()).toBeUndefined();
  expect(count(c.machine)).toBe(1);
});
it('forgets old ids when a task arrives, not only when one ends', () => {
  const {
    store,
    db,
    sessions: [a, b],
  } = setup();
  db.prepare('INSERT INTO engine_ended_tasks(id,sender,activity) VALUES(?,?,?)').run(
    'old',
    a.machine,
    Date.now() - 31 * 86_400_000,
  );
  expect(store.receive({ id: randomUUID(), chain: [a, b], state: 'active' }, a, b).ok).toBe(true);
  expect(db.prepare('SELECT id FROM engine_ended_tasks').all()).toEqual([]);
});
