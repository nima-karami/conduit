import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FindQuery, FindReply } from '@conduit/workspace/contracts/find';
import { build } from 'esbuild';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { connectAgent, soon, startEngine, workbench } from './network-engine';

/** Every level that shows an agent also reads its files, so the two are only told apart here. */
const withheld = vi.hoisted(() => ({ files: false }));
/** Every answer of a search, as the engine makes it. */
const made = vi.hoisted(() => [] as Promise<unknown>[]);

vi.mock('../../../apps/engine/workbench/find/find-part', async (load) => {
  const real = await load<typeof import('../../../apps/engine/workbench/find/find-part')>();
  return {
    createFindPart(deps: Parameters<typeof real.createFindPart>[0]) {
      const part = real.createFindPart(deps);
      const call: typeof part.call = (...args) => {
        const answer = part.call(...args);
        if (answer) made.push(answer);
        return answer;
      };
      return { ...part, call };
    },
  };
});

vi.mock('../../../apps/engine/network/access/access-check', async (load) => {
  const real = await load<typeof import('../../../apps/engine/network/access/access-check')>();
  return {
    createAccessCheck(source: Parameters<typeof real.createAccessCheck>[0]) {
      const check = real.createAccessCheck(source);
      const decide: typeof check.decide = (who, action, on) =>
        withheld.files && action === 'files.read'
          ? { ok: false, error: 'no_access' }
          : check.decide(who, action, on);
      return { ...check, decide };
    },
  };
});

beforeEach(() => {
  withheld.files = false;
});

const LINES = 190;
const REFUSED = { ok: false, error: 'no_access' };

async function shop(names: readonly string[]) {
  const engine = await startEngine({ listen: true });
  await build({
    entryPoints: ['apps/engine/workbench/find/terminal-lines-worker.ts'],
    outfile: join(engine.userData, 'server', 'terminal-lines-worker.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
  });
  const { machine } = await engine.join();
  const agents = new Map<string, string>();
  for (const name of names) {
    const home = join(engine.work, name);
    mkdirSync(home);
    execFileSync('git', ['init', '-q'], { cwd: home });
    // Long lines, so that two agents do not fit into one answer.
    const lines = Array.from({ length: LINES }, (_, i) => `needle ${name} ${'y'.repeat(220)} ${i}`);
    writeFileSync(join(home, `${name}-note.txt`), `${lines.join('\n')}\n`);
    const { result } = z
      .object({ result: z.object({ sessionId: z.string() }) })
      .parse(await engine.call('sessions.create', { agentId: 'cli:claude', home }));
    await engine.call('sessions.start', result);
    await connectAgent(engine, result.sessionId);
    agents.set(name, result.sessionId);
  }
  const session = (name: string) => {
    const id = agents.get(name);
    if (!id) throw Error(`No agent ${name}`);
    return id;
  };

  const guest = engine.cloud.person('Sam');
  const { network } = engine.owner;
  engine.cloud.addMember(network, guest.id);
  const share = (...shared: string[]) =>
    engine.cloud.setGrants(
      shared.map((name) => ({
        network,
        by: engine.owner.id,
        to: guest.id,
        agentsToo: false,
        level: 'view' as const,
        on: { kind: 'session' as const, machine, session: session(name) },
      })),
    );
  return { engine, machine, session, guest, share };
}

/** What the terminal printed is searched once the engine holds it. */
async function printed(s: Awaited<ReturnType<typeof shop>>, names: readonly string[]) {
  const owner = await s.engine.signIn();
  const own = await workbench(s.engine.cloud.connect(owner.client), s.machine);
  for (const name of names) {
    const lines = Array.from({ length: LINES }, (_, i) => `needle ${name} ${'z'.repeat(150)} ${i}`);
    s.engine.fake.print(s.session(name), `${lines.join('\r\n')}\r\n`);
    await vi.waitFor(async () => {
      const reply = await find(own, {
        do: 'start',
        id: 'ready',
        query: { kind: 'terminal', term: `needle ${name}`, session: s.session(name) },
      });
      expect(reply.hits.length).toBeGreaterThan(0);
    }, soon);
  }
  return own;
}

type Bench = Awaited<ReturnType<typeof workbench>>;

async function find(bench: Bench, request: object): Promise<FindReply> {
  const reply = await bench.ask('find', request);
  return z.object({ value: z.custom<FindReply>() }).parse(reply).value;
}

async function all(bench: Bench, query: FindQuery, id: string) {
  let reply = await find(bench, { do: 'start', id, query });
  const hits = [...reply.hits];
  let { skipped } = reply;
  while (!reply.end) {
    reply = await find(bench, { do: 'next', id });
    hits.push(...reply.hits);
    skipped = Math.max(skipped, reply.skipped);
  }
  return { end: reply.end, hits, skipped };
}

const QUERIES = [
  ['files', 'note'],
  ['text', 'needle'],
  ['terminal', 'needle'],
] as const;

async function guestOf(s: Awaited<ReturnType<typeof shop>>) {
  const invited = await s.engine.signIn(s.guest.id);
  return workbench(s.engine.cloud.connect(invited.client), s.machine);
}

it('gives a guest the lines and files of the one agent shared with them, and no count of others', async () => {
  const s = await shop(['mine', 'theirs']);
  await printed(s, ['mine', 'theirs']);
  s.share('mine');
  const guest = await guestOf(s);

  for (const [kind, term] of QUERIES) {
    const found = await vi.waitFor(async () => {
      const got = await all(guest, { kind, term }, `${kind}-all`);
      expect(got.hits.length).toBeGreaterThan(0);
      return got;
    }, soon);
    expect(new Set(found.hits.map((hit) => hit.session)), kind).toEqual(
      new Set([s.session('mine')]),
    );
    expect(JSON.stringify(found), kind).not.toContain('theirs');
    // One place of the other agent counted anywhere would show here or in the number of hits.
    expect(found, kind).toMatchObject({ end: 'all', skipped: 0 });
    expect(found.hits, kind).toHaveLength(kind === 'files' ? 1 : LINES);
    // Naming the other agent is no way in either.
    const named = await guest.ask('find', {
      do: 'start',
      id: `${kind}-named`,
      query: { kind, term, session: s.session('theirs') },
    });
    expect(JSON.stringify(named), kind).not.toContain('theirs');
    expect(named, kind).toMatchObject(REFUSED);
  }
}, 90_000);

it('gives no file name and no line of a file without files.read, only the terminal', async () => {
  const s = await shop(['mine']);
  await printed(s, ['mine']);
  s.share('mine');
  const guest = await guestOf(s);
  await vi.waitFor(async () => {
    expect((await all(guest, { kind: 'files', term: 'note' }, 'before')).hits).toHaveLength(1);
  }, soon);
  withheld.files = true;

  for (const [kind, term] of QUERIES.slice(0, 2))
    expect(await all(guest, { kind, term }, kind), kind).toEqual({
      end: 'all',
      hits: [],
      skipped: 0,
    });
  expect((await all(guest, { kind: 'terminal', term: 'needle' }, 'terminal')).hits).toHaveLength(
    LINES,
  );
}, 90_000);

it.each(QUERIES.slice(1))(
  'leaves an agent out of the next part once its access is gone: %s',
  async (kind, term) => {
    const s = await shop(['first', 'second']);
    await printed(s, ['first', 'second']);
    s.share('first', 'second');
    const guest = await guestOf(s);
    const both = await vi.waitFor(async () => {
      const got = await all(guest, { kind, term }, 'before');
      expect(got.hits).toHaveLength(2 * LINES);
      return got;
    }, soon);
    // The one whose hits come last, so that its share is still waiting after the first part.
    const last = both.hits.at(-1)?.session === s.session('first') ? 'first' : 'second';
    const kept = last === 'first' ? 'second' : 'first';

    const start = await find(guest, { do: 'start', id: 'cut', query: { kind, term } });
    expect(start.end).toBeUndefined();
    const already = start.hits.filter((hit) => hit.session === s.session(last)).length;
    expect(already).toBeLessThan(LINES);
    // The engine has heard that the first part arrived once it answers what was sent after that. A part still on its
    // way would end the channel instead, which the last test here shows.
    await find(guest, { do: 'stop', id: 'none' });
    s.share(kept);
    // A second window of the guest, so that asking does not end the search under test.
    const probe = await guestOf(s);
    await vi.waitFor(async () => {
      const reply = await probe.ask('find', {
        do: 'start',
        id: 'probe',
        query: { kind: 'terminal', term: 'needle', session: s.session(last) },
      });
      expect(reply).toMatchObject(REFUSED);
    }, soon);

    const rest: FindReply['hits'] = [];
    let reply = start;
    while (!reply.end) {
      reply = await find(guest, { do: 'next', id: 'cut' });
      rest.push(...reply.hits);
      expect(reply.skipped).toBe(0);
    }
    expect(rest.filter((hit) => hit.session === s.session(last))).toEqual([]);
    expect(start.hits.length + rest.length).toBe(LINES + already);
  },
  90_000,
);

/** Frames a channel sends before it waits to hear that they arrived. */
const FRAMES_UNHEARD = 8;

it('sends nothing of an agent whose access ends while the answer waits to leave', async () => {
  const s = await shop(['first', 'second']);
  await printed(s, ['first', 'second']);
  s.share('first', 'second');
  const invited = await s.engine.signIn(s.guest.id);
  const peer = s.engine.cloud.connect(invited.client);
  await vi.waitFor(() => expect(peer.state()).toBe('online'), soon);
  const channel = await vi.waitFor(() => peer.open(s.machine, 'rpc', 'workbench'), soon);
  const received: string[] = [];
  let take = () => {};
  // Takes no message until told to, so the engine stops sending after a few.
  const taken = new Promise<void>((resolve) => {
    take = resolve;
  });
  channel.onMessage((body) => {
    received.push(body);
    return taken;
  });
  const closed = vi.fn();
  channel.onClose(closed);
  const send = (request: object) =>
    channel.send(JSON.stringify({ id: randomUUID(), call: 'find', args: [request] }));
  for (let i = 0; i < FRAMES_UNHEARD; i++) await send({ do: 'stop', id: 'none' });
  made.length = 0;
  await send({ do: 'start', id: 's', query: { kind: 'terminal', term: 'needle' } });
  await vi.waitFor(() => expect(made).toHaveLength(1), soon);
  const answer = z.custom<FindReply>().parse(await made[0]);
  expect(answer.hits.length).toBeGreaterThan(0);
  const gone = answer.hits[0].session === s.session('first') ? 'first' : 'second';
  // Past the steps between the answer and the channel.
  await new Promise((resolve) => setImmediate(resolve));

  s.share(gone === 'first' ? 'second' : 'first');
  await vi.waitFor(() => expect(closed).toHaveBeenCalledWith('stale'), soon);
  take();
  await new Promise((resolve) => setImmediate(resolve));
  // What the engine pushed before the access ended is not an answer.
  const answers = received.filter((body) => !body.startsWith('{"message"')).join();
  expect(answers).not.toContain('needle');
  expect(answers).not.toContain(s.session(gone));
}, 90_000);

it('clears a terminal from the Search of who cleared it alone, also for who may only view', async () => {
  const s = await shop(['mine']);
  const own = await printed(s, ['mine']);
  s.share('mine');
  const guest = await guestOf(s);
  const query = { kind: 'terminal', term: 'needle mine' } as const;
  const found = async (bench: Bench, id: string) => (await all(bench, query, id)).hits.length;
  const cleared = { type: 'term:cleared', sessionId: s.session('mine') };

  await guest.post(cleared);
  // Answered after the post, so the post has been dealt with.
  await find(guest, { do: 'stop', id: 'none' });
  // The line the cursor is on stays, as in the pane.
  expect(await found(guest, 'guest')).toBe(0);
  expect(await found(own, 'still')).toBe(LINES);

  await own.post(cleared);
  await find(own, { do: 'stop', id: 'none' });
  expect(await found(own, 'gone')).toBe(0);
}, 90_000);
