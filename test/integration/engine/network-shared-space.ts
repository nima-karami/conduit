import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { type Engine, sessionsOf, soon, startEngine } from './network-engine';

const made = z.object({ result: z.object({ sessionId: z.string() }) });

/** The owner's space "shop" with Bob in it, and an engine that has joined. Carol is only in the network. */
export async function sharedShop({ listen = false, before = async (_e: Engine) => {} } = {}) {
  const e = await startEngine({ listen });
  await before(e);
  const { cloud, owner } = e;
  const [bob, carol] = ['Bob', 'Carol'].map((name) => cloud.person(name));
  for (const one of [bob, carol]) cloud.addMember(owner.network, one.id);
  const space = randomUUID();
  cloud.setSpaces([
    {
      id: space,
      network: owner.network,
      name: 'shop',
      owner: owner.id,
      people: [bob.id],
      sessions: [],
    },
  ]);
  const joined = await e.join();
  const [me, asBob, asCarol] = await Promise.all([
    e.signIn(),
    e.signIn(bob.id),
    e.signIn(carol.id),
  ]);
  const projects = () => e.services().core.snapshot().stores.projects;
  const project = async () =>
    vi.waitFor(() => {
      const found = projects().find((p) => p.space === space);
      if (!found) throw Error('Not adopted yet');
      return found.id;
    }, soon);
  const viewOf = (id: string) => {
    const found = sessionsOf(e).find((s) => s.id === id);
    if (!found) throw Error('No such session');
    return found;
  };
  const seenBy = async (who: typeof me) =>
    (await who.directory()).sessions.map((s) => s.session).sort();
  return {
    e,
    cloud,
    owner,
    bob,
    carol,
    asBob,
    asCarol,
    me,
    space,
    machine: joined.machine,
    project,
    projects,
    viewOf,
    gain: (person: { id: string; name: string }) => ({ linkId: person.id, name: person.name }),
    async people(...who: { id: string }[]) {
      const people = who.map((one) => one.id);
      const answer = await me.api.call('PUT spaces/:id/people', {
        params: { id: space },
        body: { people },
      });
      expect(answer.ok).toBe(true);
    },
    async openHere(params: object = {}) {
      const answer = await e.call('sessions.create', {
        agentId: 'shell:sh',
        home: e.work,
        ...params,
      });
      return made.parse(answer).result.sessionId;
    },
    move: (sessionId: string, projectId: string | null, confirmedGains: string[] = []) =>
      e.call('sessions.mutate', {
        sessionId,
        mutation: { op: 'setProject', projectId, confirmedGains },
      }),
    sees: (who: typeof me, ...sessions: string[]) =>
      vi.waitFor(async () => expect(await seenBy(who)).toEqual(sessions.sort()), soon),
    seenBy,
    /** Every report made so far has arrived, and one more after it. */
    async reported() {
      const { lastSeen } = await mine();
      await vi.waitFor(async () => expect((await mine()).lastSeen).toBeGreaterThan(lastSeen), {
        timeout: 20_000,
        interval: 100,
      });
    },
  };
  async function mine() {
    const machine = (await me.directory()).machines.find((m) => m.id === joined.machine);
    if (!machine || machine.access === 'locked') throw Error('No machine');
    return machine;
  }
}
