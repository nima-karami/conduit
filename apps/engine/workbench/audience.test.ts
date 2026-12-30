import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { EMIT_RULES } from '@conduit/workspace/contracts/host-rules';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { beforeEach, expect, it, vi } from 'vitest';
import { testTempDir } from '../../../test/helpers/temp-roots';
import { createAudience, sendInOrder } from './audience';
import { made } from './outbox';
import { secretsOf } from './reach';

const ben: Principal = { person: 'ben', device: 'pixel', via: 'client' };
const own: Principal = { person: 'nima', device: 'phone', via: 'client' };
const agent: Principal = { person: 'nima', device: 'mac', via: 'agent', session: 's' };
let base: string;
const at = (...parts: string[]) => path.join(base, ...parts);
beforeEach(() => {
  base = realpathSync.native(testTempDir('conduit-audience-'));
  for (const dir of ['shared', 'private']) mkdirSync(at(dir));
  writeFileSync(at('private', 'b.ts'), '');
  symlinkSync(at('private'), at('shared', 'link'), 'junction');
});

function setup(who: Principal) {
  let shared = true;
  const access: Pick<AccessCheck, 'decide'> = {
    decide(asker, _action, on) {
      if (asker.person === 'nima') return { ok: true, files: 'owner' };
      const mine = on.kind === 'session' && on.session === 'shared' && shared;
      return mine ? { ok: true, files: 'filtered' } : { ok: false, error: 'no_access' };
    },
  };
  const roots = () => [...(shared ? [at('shared')] : []), ...(who === ben ? [] : [at('private')])];
  const { hears, still } = createAudience({
    access,
    machine: () => 'mac',
    who,
    roots,
    isSecret: secretsOf(at('p')),
  });
  return { hears, still, unshare: () => (shared = false) };
}

/** A message with every id and path its rule names, all of them about one session. */
function about(type: string, session: 'shared' | 'private'): HostToWebview {
  const { fields } = EMIT_RULES[type as HostToWebview['type']];
  const value: Record<string, unknown> = {
    session,
    space: 'space',
    path: at(session),
    relative: 'a',
    text: 'x',
    lookup: 'id',
    nested: {},
  };
  const named = Object.entries(fields).map(([field, kind]) => [field, value[kind]]);
  return { type, ...Object.fromEntries(named) } as HostToWebview;
}
const types = Object.entries(EMIT_RULES);
const heard = async (who: Principal, session: 'shared' | 'private') => {
  const { hears } = setup(who);
  const got: string[] = [];
  // A reply goes to the client that asked, and asking was checked.
  for (const [type, { to }] of types)
    if (to !== 'reply' && (await hears(about(type, session)))) got.push(type);
  return got;
};

it('a viewer of one session receives nothing about another', async () => {
  expect(await heard(ben, 'private')).toEqual([]);
});

/** Written by hand: a message that joins this list must be one a viewer may have. */
it('a viewer receives what is about their session', async () => {
  expect(await heard(ben, 'shared')).toEqual([
    'repoDelta',
    'term:size',
    'term:data',
    'term:attach-complete',
    'term:exit',
    'review:notes',
    'plan:doc',
    'plan:comments',
    'timer:fired',
    'mcp:ask',
    'mcp:askClosed',
    'mcp:codexPostureChanged',
    'fileChanged',
    'fsChanged',
    'lsp:status',
  ]);
});

it("sends the owner's messages to the owner's clients, never to an agent or another person", async () => {
  const owners = types.flatMap(([type, { to }]) => (to === 'owner' ? [type] : []));
  const got = async (who: Principal) =>
    (await heard(who, 'shared')).filter((type) => owners.includes(type));
  expect(await got(own)).toEqual(owners);
  expect(await got(agent)).toEqual([]);
  expect(await got(ben)).toEqual([]);
});

it('sends nobody elsewhere what belongs to the app itself, or a list not made for them', async () => {
  const kept = types.filter(([, { to }]) => ['shell', 'removed', 'filtered'].includes(to));
  for (const [type] of kept)
    expect(await setup(own).hears(about(type, 'shared')), type).toBe(false);
});

it('checks every path of a message, also where a link leads and whether it is a secret', async () => {
  const { hears, unshare } = setup(ben);
  const changed = (...folders: string[]): HostToWebview => ({
    type: 'fsChanged',
    root: at('shared'),
    folders,
  });
  expect(await hears(changed(at('shared', 'src')))).toBe(true);
  expect(await hears(changed(at('shared', 'src'), at('private')))).toBe(false);
  expect(await hears({ type: 'fileChanged', path: at('shared', 'link', 'b.ts') })).toBe(false);
  expect(await hears({ type: 'fileChanged', path: at('shared', '.env') })).toBe(false);
  expect(await hears({ type: 'fileChanged', path: at('shared', 'gone.ts') })).toBe(true);
  unshare();
  expect(await hears({ type: 'fileChanged', path: at('shared', 'gone.ts') })).toBe(false);
});

it('sends nothing it cannot tie to a session or a folder', async () => {
  const { hears } = setup(ben);
  expect(await hears({ type: 'mcp:askClosed', askId: 'a' } as HostToWebview)).toBe(false);
  expect(await hears({ type: 'fsChanged' } as unknown as HostToWebview)).toBe(false);
  expect(await hears({ type: 'fileChanged', path: 5 } as unknown as HostToWebview)).toBe(false);
  expect(await hears({ type: 'nope' } as unknown as HostToWebview)).toBe(false);
  expect(await hears({ type: 'constructor' } as unknown as HostToWebview)).toBe(false);
});

const text = (m: HostToWebview | null) => (m?.type === 'error' ? m.message : '');

it('keeps messages in order when the check of one is slow, and stops when the client leaves', async () => {
  const sent: string[] = [];
  let pass = () => {};
  const slow = new Promise<boolean>((resolve) => {
    pass = () => resolve(true);
  });
  const ended = new AbortController();
  const { emit, sent: allSent } = sendInOrder(
    {
      hears: (m) => (text(m) === 'slow' ? slow : Promise.resolve(true)),
      still: () => true,
    },
    async (m) => void sent.push(text(made(m))),
    ended.signal,
    vi.fn(),
  );
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  for (const message of ['slow', 'after']) emit({ type: 'error', message });
  await settled();
  expect(sent).toEqual([]);
  pass();
  await allSent();
  expect(sent).toEqual(['slow', 'after']);
  emit({ type: 'error', message: 'late' });
  ended.abort();
  await settled();
  expect(sent).toHaveLength(2);
});

it('loses only the one message whose check or sending fails', async () => {
  const sent: string[] = [];
  const lost: string[] = [];
  const queue = sendInOrder(
    {
      async hears(m) {
        if (text(m) === 'bad check') throw new Error('no');
        return true;
      },
      still: () => true,
    },
    async (m) => {
      if (text(made(m)) === 'bad send') throw new Error('no');
      sent.push(text(made(m)));
    },
    new AbortController().signal,
    (m) => lost.push(text(m)),
  );
  for (const message of ['a', 'bad check', 'b', 'bad send', 'c'])
    queue.emit({ type: 'error', message });
  await queue.sent();
  expect(sent).toEqual(['a', 'b', 'c']);
  expect(lost).toEqual(['bad check', 'bad send']);
});

it('counts all as sent only once the first has left too', async () => {
  const leave: (() => void)[] = [];
  const queue = sendInOrder(
    { hears: async () => true, still: () => true },
    () => new Promise((resolve) => leave.push(resolve)),
    new AbortController().signal,
    vi.fn(),
  );
  for (const message of ['a', 'b']) queue.emit({ type: 'error', message });
  let done = false;
  void queue.sent().then(() => {
    done = true;
  });
  await vi.waitFor(() => expect(leave).toHaveLength(2));
  leave[1]();
  await new Promise((resolve) => setImmediate(resolve));
  expect(done).toBe(false);
  leave[0]();
  await vi.waitFor(() => expect(done).toBe(true));
});

it('drops a message whose check takes too long, and sends the ones after it', async () => {
  vi.useFakeTimers();
  const sent: string[] = [];
  const lost: string[] = [];
  const queue = sendInOrder(
    {
      hears: (m) => (text(m).startsWith('stuck') ? new Promise(() => {}) : Promise.resolve(true)),
      still: () => true,
    },
    async (m) => void sent.push(text(made(m))),
    new AbortController().signal,
    (m) => lost.push(text(m)),
  );
  for (const message of ['a', 'stuck 1', 'b', 'stuck 2', 'c'])
    queue.emit({ type: 'error', message });
  await vi.advanceTimersByTimeAsync(4900);
  expect(sent).toEqual(['a']);
  // Only the two that are stuck still have a clock running.
  expect(vi.getTimerCount()).toBe(2);
  await vi.advanceTimersByTimeAsync(200);
  expect(sent).toEqual(['a', 'b', 'c']);
  expect(lost).toEqual(['stuck 1', 'stuck 2']);
  await queue.sent();
  vi.useRealTimers();
});

it('asks once more as a message leaves, because access can end while it waits', async () => {
  const mine = setup(ben);
  const session = about('repoDelta', 'shared');
  const file: HostToWebview = { type: 'fileChanged', path: at('shared', 'a.ts') };
  expect([mine.still(session), mine.still(file)]).toEqual([true, true]);
  mine.unshare();
  expect([mine.still(session), mine.still(file)]).toEqual([false, false]);
  const settings = about('config:changed', 'shared');
  expect([setup(own).still(settings), setup(ben).still(settings)]).toEqual([true, false]);
  expect(setup(ben).still({ type: 'fileChanged', path: at('shared', '.env') })).toBe(false);

  const left: unknown[] = [];
  const held: (() => void)[] = [];
  let may = true;
  const queue = sendInOrder(
    { hears: async () => true, still: () => may },
    (m) => new Promise((done) => held.push(() => done(void left.push(made(m))))),
    new AbortController().signal,
    vi.fn(),
  );
  queue.emit({ type: 'error', message: 'waits' });
  await vi.waitFor(() => expect(held).toHaveLength(1));
  may = false;
  held[0]();
  await queue.sent();
  expect(left).toEqual([null]);
});
