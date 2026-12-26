import { randomUUID } from 'node:crypto';
import type { SessionEntry } from '@conduit/protocol/network/directory';
import { expect, it } from 'vitest';
import { createFixture } from './network-fixture';

/** Alice's space "shop" with Bob in it, and what her laptop reports about its one session. */
async function shop() {
  const f = await createFixture();
  const { a, b, c, network } = f;
  await f.invite(b, 'Member');
  await f.invite(c, 'Member');
  const { id } = (await a.call('POST spaces', { name: 'shop', network })).value;
  const people = async (...who: { id: string }[]) =>
    expect((await a.call(`PUT spaces/${id}/people`, { people: who.map((one) => one.id) })).ok).toBe(
      true,
    );
  await people(b);
  async function report(
    space: string | null,
    agreed?: { id: string }[],
    remoteAccess = true,
    refused?: { id: string }[],
  ) {
    const session = {
      session: 's0',
      title: 'Agent',
      space,
      harness: 'codex',
      state: 'idle',
      openedBy: null,
      controller: null,
      ...(refused ? { refused: refused.map(({ id }) => id) } : {}),
      lastActivity: 1,
    };
    const answer = await a.engine('POST heartbeat', {
      report: randomUUID(),
      last: true,
      machine: { name: 'Laptop', form: 'lite', version: '1', remoteAccess, agents: [] },
      sessions: remoteAccess
        ? [session, ...(refused ? [{ ...session, session: 's1', refused: undefined }] : [])]
        : [],
      connections:
        remoteAccess && refused
          ? [
              {
                kind: 'leads',
                state: 'active',
                lastActivity: 1,
                from: { machine: a.machine, session: 's0' },
                to: { machine: a.machine, session: 's1' },
              },
            ]
          : [],
      ...(agreed
        ? {
            agreed: [
              { people: agreed.map((one) => one.id), sessions: refused ? ['s0', 's1'] : ['s0'] },
            ],
          }
        : {}),
    });
    expect(answer.ok).toBe(true);
  }
  const put = (body: { in: false } | { in: true; people: string[] }) =>
    a.call(`PUT spaces/${id}/sessions`, { machine: a.machine, session: 's0', ...body });
  const seenBy = async (who: typeof a): Promise<SessionEntry[]> =>
    (await who.call('GET directory')).value.sessions;
  return { ...f, id, people, report, put, seenBy };
}

it('leaves a reported session out of its space until everyone there was agreed to', async () => {
  const { a, b, c, id, people, report, seenBy } = await shop();
  await report(id);
  expect(await seenBy(b)).toEqual([]);
  // The owner still sees it, and that it isn't in the space for anyone.
  expect(await seenBy(a)).toMatchObject([{ session: 's0', space: null }]);
  expect((await seenBy(a))[0]).not.toHaveProperty('agreed');
  await people(b, c);
  await report(id, [b]);
  expect([await seenBy(b), await seenBy(c)]).toEqual([[], []]);
  await report(id, [b, c]);
  expect(await seenBy(b)).toMatchObject([{ session: 's0', space: id }]);
  expect(await seenBy(c)).toHaveLength(1);
});
it('keeps a refused session and its refusal list out of the directory', async () => {
  const { a, b, c, id, people, report, seenBy } = await shop();
  await people(b, c);
  await report(id, [b, c], true, [b]);
  expect(await seenBy(b)).toMatchObject([{ session: 's1' }]);
  expect((await b.call('GET directory')).value.connections).toEqual([]);
  for (const who of [a, c]) {
    const [session] = await seenBy(who);
    expect(session).toMatchObject({ session: 's0' });
    expect(session).not.toHaveProperty('refused');
    expect((await who.call('GET directory')).value.connections).toHaveLength(1);
  }
  await report(id, [b, c], true, []);
  expect(await seenBy(b)).toMatchObject([{ session: 's0', access: 'view' }, { session: 's1' }]);
  expect((await b.call('GET directory')).value.connections).toHaveLength(1);
});

it('asks nothing about people who left, nor about those invited after it was shared', async () => {
  const { b, c, id, people, report, seenBy } = await shop();
  await report(id, [b, c]);
  expect(await seenBy(b)).toHaveLength(1);
  await people(b, c);
  await report(id, [b]);
  expect(await seenBy(c)).toHaveLength(1);
});
it('a session waits for its space and joins it once whoever wasn’t agreed to has left', async () => {
  const { b, c, id, people, report, seenBy } = await shop();
  await people(b, c);
  await report(id, [b]);
  expect(await seenBy(b)).toEqual([]);
  await people(b);
  await report(id, [b]);
  expect(await seenBy(b)).toHaveLength(1);
});
it('a session taken out stays out when its machine still reports the space, also after remote access was off', async () => {
  const { a, b, id, put, report, seenBy } = await shop();
  await report(id, [b]);
  expect((await put({ in: false })).ok).toBe(true);
  await report(id, [b]);
  expect(await seenBy(b)).toEqual([]);
  await report(id, [b], false);
  await report(id, [b]);
  expect(await seenBy(b)).toEqual([]);
  // The machine heard of it, and the owner puts it back there.
  await report(null);
  await report(id, [b]);
  expect(await seenBy(b)).toHaveLength(1);
  expect((await seenBy(a))[0].space).toBe(id);
});
it('refuses a move once somebody joined whom the owner didn’t agree to', async () => {
  const { a, b, c, id, people, put, report, seenBy } = await shop();
  await report(null);
  await people(b, c);
  expect((await put({ in: true, people: [b.id] })).error).toBe('conflict');
  expect(await seenBy(b)).toEqual([]);
  expect((await put({ in: true, people: [b.id, c.id] })).ok).toBe(true);
  expect(await seenBy(b)).toHaveLength(1);
  // The machine hasn't heard of the move, and may not undo it.
  await report(null);
  expect((await seenBy(a))[0].space).toBe(id);
});
it('a move on the machine replaces one made in the Dashboard', async () => {
  const { a, b, id, network, report, put, seenBy } = await shop();
  const other = (await a.call('POST spaces', { name: 'other', network })).value.id;
  await report(null);
  await put({ in: true, people: [b.id] });
  await report(id, [b]);
  await report(other);
  expect((await seenBy(a))[0].space).toBe(other);
  expect(await seenBy(b)).toEqual([]);
});

it('remembers for its owner alone that a space was deleted', async () => {
  const f = await createFixture();
  const { a, b } = f;
  const { db } = f.ctx;
  const adopt = async (who: typeof a, name: string, was?: string) =>
    (await who.engine('POST spaces/adopt', { name, ...(was ? { was } : {}) })).value;
  const spaces = () => db.prepare('SELECT count(*) AS n FROM spaces').get()?.n;
  const { id } = await adopt(a, 'shop');
  expect((await a.call(`DELETE spaces/${id}`)).ok).toBe(true);

  expect(await adopt(a, 'shop', id)).toEqual({ gone: true });
  expect(await adopt(a, 'renamed since', id)).toEqual({ gone: true });
  expect(spaces()).toBe(0);
  // Another person gets what an id nobody ever had gets.
  expect(await adopt(b, 'shop', id)).toEqual({ id: expect.any(String) });
  expect(await adopt(b, 'other', randomUUID())).toEqual({ id: expect.any(String) });
  // A project made later has no mark.
  const later = await adopt(a, 'shop');
  expect(later.id).not.toBe(id);
  expect(await adopt(a, 'shop', randomUUID())).toEqual(later);

  expect((await a.call('DELETE account', {})).ok).toBe(true);
  expect(db.prepare('SELECT count(*) AS n FROM deleted_spaces').get()?.n).toBe(0);
});
