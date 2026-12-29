import { afterEach, beforeEach, expect, it } from 'vitest';
import { listen, online, settle, until } from '../../test-support/network/peer-tests';
import { createTestCloud, type TestCloud } from '../../test-support/network/test-cloud';
import type { Channel } from './channel';

const BUSY_MS = 1500;
const CHANNELS = 24;

let cloud: TestCloud;
beforeEach(async () => {
  cloud = await createTestCloud();
});
afterEach(() => cloud.close());

/** The same seed makes the same choices, though not at the same moments. */
function choices(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  return { chance: (part: number) => next() < part, below: (n: number) => Math.floor(next() * n) };
}

/** One end of a channel. Each message has the channel's label, its number and a text of its own. */
function endOf(channel: Channel, wrong: string[], label = '') {
  const end = { channel, label, sent: 0, got: 0, waiting: 0, open: true };
  const message = (number: number, length: number) =>
    `${end.label}:${number}:${length}:`.padEnd(length, `é${number}-`);
  channel.onClose((error) => {
    end.open = false;
    // Here channels are only closed without one.
    if (error) wrong.push(`${channel.kind} ${end.label} ended: ${error}`);
  });
  return Object.assign(end, {
    say(length: number, first = false) {
      if (!end.open || !end.label) return;
      end.waiting += 1;
      const done = () => {
        end.waiting -= 1;
      };
      channel.send(message(end.sent++, length), first).then(done, done);
    },
    hear(body: string) {
      const [label, , length] = body.split(':', 3);
      // The first message tells the side that accepted the channel which one it is.
      end.label ||= label;
      if (body !== message(end.got, Number(length)))
        wrong.push(`${channel.kind} ${end.label}: ${body.slice(0, 20)} instead of ${end.got}`);
      end.got += 1;
    },
  });
}
type End = ReturnType<typeof endOf>;

it.each([1, 2])(
  'brings every message once, whole and in order over many channels at once (%i)',
  async (seed) => {
    const { chance, below } = choices(seed);
    const { id } = cloud.person('Ana');
    const laptop = await cloud.device(id, 'client');
    const engine = await cloud.device(id, 'engine');
    const client = cloud.connect(laptop);
    const host = cloud.connect(engine);
    const wrong: string[] = [];
    const near: End[] = [];
    const far: End[] = [];
    listen(host);
    host.accept((_, channel) => {
      const end = endOf(channel, wrong);
      far.push(end);
      channel.onMessage(async (body) => {
        end.hear(body);
        if (body.length < 50) end.say(300);
        if (chance(0.2)) await settle(below(30));
      });
    });
    await online(client, host);
    let names = 0;
    async function open() {
      const label = `c${names++}`;
      const terminal = names % 2 === 0;
      const kind = terminal ? 'terminal' : 'rpc';
      const channel = await client.open(engine.id, kind, terminal ? label : 'workbench');
      const end = endOf(channel, wrong, label);
      near.push(end);
      channel.onMessage((body) => end.hear(body));
      end.say(20);
      return end;
    }
    await Promise.all([open(), open(), open(), open()]);
    const opening: Promise<unknown>[] = [];
    // Terminals of busy agents print all the time.
    const printing = setInterval(() => {
      for (const end of far)
        if (end.channel.kind === 'terminal' && end.waiting < 30) end.say(200 + below(2000));
    }, 20);
    for (const stop = performance.now() + BUSY_MS; performance.now() < stop; ) {
      const live = [...near, ...far].filter((end) => end.open);
      const one = live[below(live.length)];
      const what = below(100);
      if (what < 50) one?.say(10 + below(30));
      else if (what < 65) one?.say(1000 + below(300_000), chance(0.5));
      else if (what < 75 && live.length < CHANNELS) opening.push(open(), open());
      else if (what < 82 && live.length > 8) one?.channel.close();
      // A shorter delay would let frames overtake those that still wait for the longer one.
      else if (what < 88 && !cloud.relayed.waiting) cloud.delayRelay(below(3) * 20);
      else if (what < 92) {
        const relay = cloud.stallRelay(chance(0.5) ? laptop.id : engine.id);
        await settle(below(100));
        relay.end();
      }
      await settle(below(20));
    }
    clearInterval(printing);
    await Promise.all(opening);
    const pairs = () =>
      near.flatMap((end) => {
        const other = far.find((one) => one.label === end.label);
        return end.open && other?.open ? [[end, other]] : [];
      });
    const settled = () =>
      pairs().every(([a, b]) => !a.waiting && !b.waiting && a.sent === b.got && b.sent === a.got);
    await until(settled, 20_000);
    expect(pairs().length).toBeGreaterThan(0);
    expect(wrong).toEqual([]);
  },
  40_000,
);
