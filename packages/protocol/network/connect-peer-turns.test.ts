import { afterEach, beforeEach, expect, it, onTestFinished } from 'vitest';
import {
  closed,
  listen,
  online,
  settle,
  slowLine,
  until,
} from '../../test-support/network/peer-tests';
import {
  createTestCloud,
  type TestCloud,
  type TestDevice,
} from '../../test-support/network/test-cloud';
import type { Channel } from './channel';

let cloud: TestCloud;
let laptop: TestDevice;
let engine: TestDevice;
beforeEach(async () => {
  cloud = await createTestCloud();
  const { id } = cloud.person('Ana');
  laptop = await cloud.device(id, 'client');
  engine = await cloud.device(id, 'engine');
});
afterEach(() => cloud.close());

/** Two windows and two terminals that are open and have said hello. */
async function mixed() {
  const client = cloud.connect(laptop);
  const host = cloud.connect(engine);
  const order: string[] = [];
  const accepted = listen(host, async (body) => {
    if (body !== 'hello') order.push(body);
  });
  await online(client, host);
  const open = async (kind: 'rpc' | 'terminal', name: string) => {
    const channel = await client.open(engine.id, kind, name);
    await channel.send('hello');
    return channel;
  };
  const reopen = async () => ({
    a: await open('rpc', 'workbench'),
    b: await open('rpc', 'workbench'),
    loud: await open('terminal', 'loud'),
    quiet: await open('terminal', 'quiet'),
  });
  return { client, host, order, accepted, reopen, ...(await reopen()) };
}
const say = (channel: Channel, body: string, first?: boolean) =>
  channel.send(body, first).then(
    () => 'arrived',
    (error) => error.code,
  );
const numbers = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${name}${i}`);
const of = (order: string[], name: string) => order.filter((body) => body.startsWith(name));

it('sends what a person waits for before what only waited longer', async () => {
  const { a, b, loud, quiet, order } = await mixed();
  const relay = cloud.stallRelay(laptop.id);
  // Two places stay free for terminals.
  const under = numbers('under', 6).map((body, i) => say([a, b][i % 2], body));
  await until(() => relay.waiting() === 6);
  const rest = [
    ...numbers('a', 3).map((body) => say(a, body)),
    say(b, 'b0'),
    say(b, 'clicked', true),
    ...numbers('loud', 3).map((body) => say(loud, body)),
    say(quiet, 'quiet0'),
  ];
  relay.end();
  await Promise.all([...under, ...rest]);
  const after = order.filter((body) => !body.startsWith('under'));
  expect(after.slice(0, 4).sort()).toEqual(['loud0', 'loud1', 'loud2', 'quiet0']);
  expect(after.indexOf('quiet0')).toBeLessThan(2);
  expect(after.slice(4)).toEqual(['b0', 'clicked', 'a0', 'a1', 'a2']);
});

it('delivers what a channel sent before it closed, and leaves the others alone', async () => {
  const { a, b, order, accepted } = await mixed();
  const there = closed(accepted[0].channel);
  const relay = cloud.stallRelay(laptop.id);
  const sent = [
    ...numbers('b', 12).map((body) => say(b, body)),
    ...numbers('a', 4).map((body) => say(a, body)),
  ];
  await until(() => relay.waiting() === 6);
  a.close();
  relay.end();
  expect(await there).toBeNull();
  await Promise.all(sent);
  expect(of(order, 'a')).toEqual(numbers('a', 4));
  expect(of(order, 'b')).toEqual(numbers('b', 12));
});

it.each(['a refusal', 'a lost connection'])(
  'sends nothing of before again after %s, and works in order',
  async (what) => {
    const { client, host, a, b, loud, order, reopen } = await mixed();
    const relay = cloud.stallRelay(laptop.id);
    const old = [a, b, loud].flatMap((channel, i) =>
      numbers(`old${i}-`, 6).map((body) => say(channel, body, i === 1)),
    );
    await until(() => relay.waiting() >= 6);
    if (what === 'a refusal') cloud.goOffline(engine.id);
    else cloud.setAvailable(false);
    expect(new Set(await Promise.all(old))).toEqual(new Set(['machine_offline']));
    relay.end();
    cloud.goOnline(engine.id);
    cloud.setAvailable(true);
    await settle(50);
    await online(client, host);
    const next = await reopen();
    const heard = order.length;
    await Promise.all([
      ...numbers('a', 10).map((body) => say(next.a, body)),
      ...numbers('b', 10).map((body) => say(next.b, body, true)),
      ...numbers('loud', 10).map((body) => say(next.loud, body)),
    ]);
    const after = order.slice(heard);
    expect(after).toHaveLength(30);
    for (const name of ['a', 'b', 'loud']) expect(of(after, name)).toEqual(numbers(name, 10));
  },
);

it('lets terminals that never stop hold back neither their own windows nor another device', async () => {
  const { client, a, loud, quiet, order } = await mixed();
  const second = await cloud.device(laptop.person, 'engine');
  const host = cloud.connect(second);
  const there = listen(host);
  await online(host);
  const elsewhere = await client.open(second.id, 'rpc', 'workbench');
  const relay = cloud.stallRelay(laptop.id);
  let going = true;
  // More than there are places, whatever has just arrived.
  const endless = [loud, quiet].flatMap((channel) =>
    Array.from({ length: 12 }, async () => {
      while (going) if ((await say(channel, 'printed')) !== 'arrived') return;
    }),
  );
  await until(() => relay.waiting() === 8);
  const sent = [say(a, 'a'), say(elsewhere, 'b')];
  const left = { a: 0, b: 0 };
  for (let step = 1; step <= 60; step++) {
    relay.next();
    // Counted in frames: a busy computer may need long to send the one that takes the free place.
    await until(() => relay.waiting() === 8);
    if (order.includes('a')) left.a ||= step;
    if (there[0]?.got.includes('b')) left.b ||= step;
  }
  going = false;
  relay.end();
  await Promise.all([...endless, ...sent]);
  expect(left.a).toBeGreaterThan(0);
  expect(left.a).toBeLessThanOrEqual(24);
  expect(left.b).toBeGreaterThan(0);
  expect(left.b).toBeLessThanOrEqual(24);
});

it('lets a key, a new terminal and a file through while terminals print without end', async () => {
  const client = cloud.connect(laptop);
  const host = cloud.connect(engine);
  const got: string[] = [];
  let shown = 0;
  let printing = true;
  host.accept((_, channel) => {
    channel.onMessage((body) => {
      got.push(body);
    });
    if (!channel.name.startsWith('busy')) return;
    // As many as the channel takes, so this window has confirmations to send all the time.
    const print = () => {
      if (printing) void channel.send('printed').then(print, () => {});
    };
    for (let i = 0; i < 8; i++) print();
  });
  await online(client, host);
  const open = async (name: string, kind: 'terminal' | 'rpc' = 'terminal') => {
    const channel = await client.open(engine.id, kind, name);
    channel.onMessage(() => {
      shown++;
    });
    return channel;
  };
  const quiet = await open('quiet');
  const files = await open('workbench', 'rpc');
  await Promise.all([quiet.send('hello'), files.send('hello')]);
  cloud.delayRelay(50);
  for (let i = 0; i < 6; i++) await open(`busy${i}`);
  await until(() => shown > 200);
  const sent = [say(quiet, 'key'), say(files, 'file'), say(await open('new'), 'new')];
  await until(() => ['key', 'file', 'new'].every((body) => got.includes(body)), 3000);
  const before = shown;
  await until(() => shown > before + 100, 3000);
  printing = false;
  expect(await Promise.all(sent)).toEqual(['arrived', 'arrived', 'arrived']);
});

it('sends files and keys while a terminal prints more than a slow line carries', async () => {
  const line = await slowLine(cloud, 1500);
  onTestFinished(() => line.close());
  const host = cloud.connect(engine);
  const channels = new Map<string, Channel>();
  host.accept((_, channel) => {
    channel.onMessage(() => {});
    channels.set(channel.name, channel);
  });
  await online(host);
  const client = cloud.connect(laptop);
  await online(client);
  const got = { printed: 0, files: 0, keys: 0 };
  const open = async (name: string, kind: 'terminal' | 'rpc' = 'terminal') => {
    const channel = await client.open(engine.id, kind, name);
    channel.onMessage((body) => {
      got[body.startsWith('file') ? 'files' : body === 'key' ? 'keys' : 'printed']++;
    });
    await channel.send('hello');
    const there = channels.get(name);
    if (!there) throw new Error('Not accepted');
    return there;
  };
  const files = await open('workbench', 'rpc');
  const quiet = await open('quiet');
  cloud.delayRelay(10);
  let printing = true;
  const busy = await open('busy');
  const print = () => {
    if (printing) void busy.send('x'.repeat(60_000)).then(print, () => {});
  };
  for (let one = 0; one < 9; one++) print();
  await until(() => got.printed > 5);
  for (let i = 1; i <= 3; i++) {
    const before = got.printed;
    void say(files, 'file'.padEnd(60_000), true);
    void say(quiet, 'key');
    await until(() => got.files === i && got.keys === i, 3000);
    await until(() => got.printed > before, 3000);
  }
  printing = false;
});

it('sends files while small frames of terminals fill the places that files may use', async () => {
  const { a, b, loud } = await mixed();
  const relay = cloud.stallRelay(laptop.id);
  const keys = numbers('key', 6).map((body) => say(loud, body));
  await until(() => relay.waiting() === 6);
  // The relay takes nothing meanwhile, so these go only if the keys left them their places.
  const files = [say(a, 'file'), say(b, 'file')];
  await until(() => relay.waiting() === 8);
  relay.end();
  expect(await Promise.all([...keys, ...files])).toEqual(Array(8).fill('arrived'));
});

it('opens a window and a terminal on a busy link, and both work', async () => {
  const { client, a, order } = await mixed();
  const relay = cloud.stallRelay(laptop.id);
  const busy = numbers('busy', 8).map((body) => say(a, body));
  await until(() => relay.waiting() === 6);
  const window = await client.open(engine.id, 'rpc', 'workbench');
  const terminal = await client.open(engine.id, 'terminal', 'new');
  const sent = [say(window, 'window'), say(terminal, 'terminal')];
  relay.end();
  expect(await Promise.all([...busy, ...sent])).toEqual(Array(10).fill('arrived'));
  expect(order).toEqual(expect.arrayContaining(['window', 'terminal']));
});

it('sends the last message of a terminal and its close, though more came from the other side', async () => {
  const { loud, quiet, accepted, order } = await mixed();
  const there = accepted.find(({ channel }) => channel.name === 'quiet');
  const ended = there && closed(there.channel);
  const relay = cloud.stallRelay(laptop.id);
  // They take every place, so what follows waits here.
  const printed = numbers('loud', 8).map((body) => say(loud, body));
  await until(() => relay.waiting() === 8);
  void say(quiet, 'exit');
  quiet.close();
  void there?.channel.send('late').catch(() => {});
  await settle(100);
  relay.end();
  expect(await ended).toBeNull();
  await Promise.all(printed);
  expect(order).toContain('exit');
});

it('sends nothing more on a channel once the other side has closed it', async () => {
  const { a, accepted } = await mixed();
  const { channel } = accepted[0];
  const ended = closed(channel);
  const relay = cloud.stallRelay(engine.id);
  const sent = numbers('late', 8).map((body) => say(channel, body));
  await until(() => relay.waiting() === 6);
  a.close();
  await ended;
  for (let i = 0; i < 6; i++) relay.next();
  await settle(100);
  expect(relay.waiting()).toBe(0);
  relay.end();
  await Promise.all(sent);
});

it('keeps all its places when asking what may still be sent fails', async () => {
  const { accepted, order, reopen } = await mixed();
  let next = await reopen();
  // More often than there are places.
  for (let i = 0; i < 9; i++) {
    const channel = accepted.findLast((one) => one.channel.name === 'workbench')?.channel;
    if (!channel) throw new Error('Nothing was opened');
    const relay = cloud.stallRelay(engine.id);
    const sent = numbers('last', 8).map((body) => say(channel, body));
    await until(() => relay.waiting() === 6);
    let asked = false;
    channel.mayStillSend(() => {
      asked = true;
      throw new Error('the check failed');
    });
    channel.close();
    relay.end();
    await until(() => asked);
    await Promise.all(sent);
    next = await reopen();
  }
  expect(await say(next.a, 'works')).toBe('arrived');
  expect(order).toContain('works');
});
