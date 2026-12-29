import { describe, expect, it } from 'vitest';
import { accessSnapshot, grant, permission, roleDraft } from './access';
import {
  CHANNEL_CHUNK_BYTES,
  CHANNEL_WINDOW,
  CHANNELS_MAX,
  CHANNELS_UNFINISHED_CHARS,
  type Channel,
  ChannelClosed,
  type ChannelFrame,
  createChannels,
} from './channel';
import { channelName, terminalUp } from './channel-messages';
import { cloudRoutes, heartbeat } from './cloud-api';
import { directory, machineEntry, preferences, sessionEntry } from './directory';
import { joinCode } from './identity';
import { libraryRoutes } from './library';
import { machineFacts } from './machine-facts';
import { SNAPSHOT_CHARS } from './result';
import { agentCall, agentToolArgs, task } from './tasks';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

it('role drafts admit every published permission except the owner-only permission', () => {
  const draft = { name: 'Review', maxLevel: 'view' };
  for (const value of permission.options) {
    expect(roleDraft.safeParse({ ...draft, permissions: [value] }).success).toBe(
      value !== 'network.manage',
    );
  }
});

function pair() {
  const frames: ChannelFrame[] = [];
  const answers: ChannelFrame[] = [];
  const accepted: Channel[] = [];
  let holdAcks = false;
  const held: (() => void)[] = [];
  const wire = (frame: ChannelFrame) => JSON.parse(JSON.stringify(frame));
  const a = createChannels({
    first: true,
    post: (f) => {
      frames.push(f);
      queueMicrotask(() => b.receive(wire(f)));
    },
    accept: (c) => accepted.push(c),
  });
  const b = createChannels({
    first: false,
    post: (f) => {
      answers.push(f);
      const go = () => queueMicrotask(() => a.receive(wire(f)));
      if (holdAcks && f.t === 'ack') held.push(go);
      else go();
    },
    accept: (c) => accepted.push(c),
  });
  return {
    a,
    b,
    frames,
    answers,
    accepted,
    hold: () => {
      holdAcks = true;
    },
    release: () => {
      holdAcks = false;
      for (const go of held.splice(0)) go();
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('channels', () => {
  it('carries 3 MB in order with no frame over the limit', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    const got: string[] = [];
    p.accepted[0].onMessage((body) => {
      got.push(body);
    });
    const big = '"\\\u0000é😀'.repeat(400_000);
    await Promise.all([out.send(big), out.send('after')]);
    expect(got[0] === big).toBe(true);
    expect(got[1]).toBe('after');
    for (const frame of p.frames)
      expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThanOrEqual(
        CHANNEL_CHUNK_BYTES,
      );
  });

  it('never cuts a character in two', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    const got: string[] = [];
    p.accepted[0].onMessage((body) => {
      got.push(body);
    });
    // Two characters in front put an emoji on every cut that goes by position alone.
    const texts = ['', 'a', 'aa'].map((start) => start + '😀'.repeat(150_000));
    await Promise.all(texts.map((text) => out.send(text)));
    expect(got.map((text, i) => text === texts[i])).toEqual([true, true, true]);
    for (const frame of p.frames)
      if (frame.t === 'data') expect(frame.body).not.toMatch(/\p{Surrogate}/u);
  });

  it('refuses text the other side could never read, and stays open', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    p.accepted[0].onMessage(() => {});
    await expect(out.send('half \ud83d')).rejects.toMatchObject({ code: 'invalid' });
    await out.send('whole 😀');
  });

  it('keeps at most one window in flight', async () => {
    const p = pair();
    p.hold();
    const out = p.a.open('terminal', 'abc');
    await settle();
    p.accepted[0].onMessage(() => {});
    const sent = Promise.all(Array.from({ length: 20 }, (_, i) => out.send(String(i))));
    await settle();
    expect(p.frames.filter((f) => f.t === 'data')).toHaveLength(CHANNEL_WINDOW);
    p.release();
    await sent;
    expect(p.frames.filter((f) => f.t === 'data')).toHaveLength(20);
  });

  it('waits for a slow listener before it takes the next message', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    let finish: () => void = () => {};
    const seen: string[] = [];
    p.accepted[0].onMessage((body) => {
      seen.push(body);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const first = out.send('one');
    const second = out.send('two');
    await settle();
    expect(seen).toEqual(['one']);
    finish();
    await first;
    await settle();
    expect(seen).toEqual(['one', 'two']);
    finish();
    await second;
  });

  it('a long message doesn’t confirm the one before it', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    let finish: () => void = () => {};
    p.accepted[0].onMessage(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    let confirmed = false;
    const first = out.send('one').then(() => {
      confirmed = true;
    });
    const second = out.send('x'.repeat(3 * CHANNEL_CHUNK_BYTES));
    await settle();
    expect(confirmed).toBe(false);
    finish();
    await first;
    await settle();
    finish();
    await second;
  });

  it('long messages behind a slow listener wait at the sender', async () => {
    const p = pair();
    const out = p.a.open('terminal', 'abc');
    await settle();
    p.accepted[0].onMessage(() => new Promise(() => {}));
    for (let i = 0; i < 5; i++) void out.send('x'.repeat(12 * CHANNEL_CHUNK_BYTES)).catch(() => {});
    await settle();
    // The first message whole, and one window of what follows it.
    expect(p.frames.filter((f) => f.t === 'data').length).toBeLessThanOrEqual(13 + CHANNEL_WINDOW);
  });

  describe('against a device that ignores the rules', () => {
    const part = 'x'.repeat(10_000_000);
    function victim() {
      const posted: ChannelFrame[] = [];
      const accepted: Channel[] = [];
      const channels = createChannels({
        first: false,
        post: (frame) => posted.push(frame),
        accept: (channel) => {
          accepted.push(channel);
          channel.onMessage(() => {});
        },
      });
      const sent = new Map<number, number>();
      const open = (ch: number) =>
        channels.receive({ t: 'open', ch, kind: 'terminal', name: 'abc', protocol: 1 });
      const data = (ch: number, body = part, more = true) => {
        const seq = (sent.get(ch) ?? 0) + 1;
        sent.set(ch, seq);
        channels.receive({ t: 'data', ch, seq, more, body });
      };
      const limited = () =>
        posted.flatMap((f) => (f.t === 'close' && f.error === 'limit' ? [f.ch] : []));
      return { channels, accepted, open, data, limited };
    }

    it('refuses its connection over 128 MB unfinished in all, and no other', async () => {
      const [bad, good] = [victim(), victim()];
      for (const ch of [1, 3, 5]) bad.open(ch);
      good.open(1);
      for (let i = 0; i < 6; i++) for (const ch of [1, 3]) bad.data(ch);
      expect(bad.limited()).toEqual([]);
      bad.data(5);
      bad.data(5);
      expect(bad.limited()).toEqual([1, 3, 5]);
      bad.open(7);
      expect(bad.limited()).toEqual([1, 3, 5, 7]);
      expect(bad.accepted).toHaveLength(3);
      expect(() => bad.channels.open('terminal', 'abc')).toThrow('limit');
      good.data(1);
      expect(good.limited()).toEqual([]);
    });

    it('counts a message only until it is handled or its channel ends', async () => {
      const v = victim();
      v.open(1);
      for (let i = 0; i < 20; i++) {
        for (let j = 0; j < 3; j++) v.data(1, part, j < 2);
        await settle();
      }
      for (let ch = 3; ch < 40; ch += 2) {
        v.open(ch);
        v.data(ch);
        v.channels.receive({ t: 'close', ch, error: null });
      }
      expect(v.limited()).toEqual([]);
    });

    it('counts empty frames too', () => {
      const v = victim();
      for (const ch of [1, 3, 5]) v.open(ch);
      for (let i = 0; i < 6; i++) for (const ch of [1, 3]) v.data(ch);
      v.data(5, 'x'.repeat(CHANNELS_UNFINISHED_CHARS - 12 * part.length - 100_000));
      expect(v.limited()).toEqual([]);
      for (let i = 0; i < 2000; i++) v.data(1, '');
      expect(v.limited()).toEqual([1, 3, 5]);
    });

    it('refuses its connection when it sends past the window', () => {
      const v = victim();
      v.accepted.length = 0;
      v.open(1);
      v.accepted[0].onMessage(() => new Promise(() => {}));
      for (let i = 0; i < CHANNEL_WINDOW; i++) v.data(1, 'x', false);
      expect(v.limited()).toEqual([]);
      v.data(1, 'x', false);
      expect(v.limited()).toEqual([1]);
    });

    it('refuses its connection when it opens more channels than it may', () => {
      const v = victim();
      for (let i = 0; i < CHANNELS_MAX; i++) v.open(2 * i + 1);
      expect(v.limited()).toEqual([]);
      v.open(2 * CHANNELS_MAX + 1);
      expect(v.limited()).toHaveLength(CHANNELS_MAX + 1);
    });

    it('refuses only the new channel when both sides fill the room together', () => {
      const v = victim();
      v.channels.open('terminal', 'ours');
      for (let i = 0; i < CHANNELS_MAX - 1; i++) v.open(2 * i + 1);
      v.open(2 * CHANNELS_MAX - 1);
      expect(v.limited()).toEqual([2 * CHANNELS_MAX - 1]);
    });
  });

  it('rejects unfinished sends when the connection is lost and sends nothing again', async () => {
    const p = pair();
    p.hold();
    const out = p.a.open('terminal', 'abc');
    await settle();
    p.accepted[0].onMessage(() => {});
    const lost = expect(out.send('typed')).rejects.toBeInstanceOf(ChannelClosed);
    await settle();
    const before = p.frames.length;
    p.a.lost();
    await lost;
    await expect(out.send('later')).rejects.toMatchObject({ code: 'machine_offline' });
    expect(p.frames).toHaveLength(before);
  });

  it('answers data for a channel it doesn’t have, and only that', async () => {
    const p = pair();
    p.b.receive({ t: 'data', ch: 7, seq: 1, more: false, body: 'x' });
    p.b.receive({ t: 'ack', ch: 9, seq: 1 });
    p.b.receive({ t: 'close', ch: 11, error: null });
    await settle();
    expect(p.answers).toEqual([{ t: 'close', ch: 7, error: 'machine_offline' }]);
  });

  it('after a restart ends what the other side ended, and keeps what is newer', async () => {
    const p = pair();
    const [old, theirs] = [p.a.open('terminal', 'old'), p.b.open('terminal', 'theirs')];
    await settle();
    const over: string[] = [];
    const highest = p.b.lost();
    const fresh = p.a.open('terminal', 'fresh');
    for (const channel of [old, fresh, ...p.accepted])
      channel.onClose((error) => over.push(`${channel.name} ${error}`));
    over.length = 0;
    p.a.restarted(highest);
    expect(over.sort()).toEqual(['old machine_offline', 'theirs machine_offline']);
    await settle();
    p.accepted.at(-1)?.onMessage(() => {});
    await fresh.send('hello');
    expect(theirs.name).toBe('theirs');
  });

  it('lets both sides open at once without sharing a number', async () => {
    const p = pair();
    p.a.open('terminal', 'a');
    p.b.open('terminal', 'b');
    await settle();
    expect(p.accepted.map((c) => c.name).sort()).toEqual(['a', 'b']);
  });

  it('refuses a bad name, a skipped frame and a frame it does not know', async () => {
    const p = pair();
    expect(() => p.a.open('localhost', 'no-port')).toThrow();
    const out = p.a.open('terminal', 'abc');
    const closed = new Promise((resolve) => out.onClose(resolve));
    await settle();
    p.b.receive({ t: 'data', ch: 1, seq: 5, more: false, body: 'x' });
    expect(await closed).toBe('invalid');
    p.b.receive({ t: 'data', ch: 1, seq: 1, more: false, body: 'x', extra: 1 });
    p.b.receive({ t: 'open', ch: 9, kind: 'shell', name: 'x', protocol: 1 });
    await settle();
    expect(p.accepted).toHaveLength(1);
  });
});

describe('contracts', () => {
  const session = { kind: 'session', machine: id(1), session: 'mfx1' } as const;
  const base = { id: id(2), network: id(3), to: id(4), agentsToo: false, by: id(5), at: 1 };

  it('gives a space View only, and starting agents only on a machine', () => {
    const space = { kind: 'space', id: id(6) } as const;
    expect(grant.safeParse({ ...base, on: space, level: 'view' }).success).toBe(true);
    expect(grant.safeParse({ ...base, on: space, level: 'control' }).success).toBe(false);
    expect(grant.safeParse({ ...base, on: session, level: 'control' }).success).toBe(true);
    expect(grant.safeParse({ ...base, on: session, level: 'control-start' }).success).toBe(false);
  });

  it('refuses a field nobody declared', () => {
    const snapshot = {
      iss: 'https://cloud.test',
      engine: id(1),
      owner: id(2),
      revision: 1,
      grants: [],
      spaces: [],
      ownDevices: [],
      revokedDevices: [],
      issuedAt: 1,
    };
    expect(accessSnapshot.safeParse(snapshot).success).toBe(true);
    expect(accessSnapshot.safeParse({ ...snapshot, admin: true }).success).toBe(false);
    expect(
      agentToolArgs.submit_worker_report.safeParse({
        task: id(1),
        text: 'done',
        requestId: id(2),
        chain: [],
      }).success,
    ).toBe(false);
  });

  it('has room for the largest snapshot it allows', () => {
    const grants = Array.from({ length: 5000 }, () => ({
      ...base,
      on: { ...session, session: 'x'.repeat(32) },
      level: 'control',
    }));
    const chars = Math.ceil((JSON.stringify(grants).length * 4) / 3);
    expect(chars).toBeLessThan(SNAPSHOT_CHARS);
  });

  it('refuses a chain that repeats a session or is longer than eight', () => {
    const at = (n: number) => ({ machine: id(1), session: `s${n}` });
    const make = (chain: unknown[]) =>
      task.safeParse({ id: id(9), chain, state: 'active' }).success;
    expect(make([at(1), at(2)])).toBe(true);
    expect(make([at(1), at(2), at(1)])).toBe(false);
    expect(make(Array.from({ length: 9 }, (_, i) => at(i)))).toBe(false);
  });

  it('keeps engines away from people, access and accounts', () => {
    const allowed = Object.entries(cloudRoutes)
      .filter(([, route]) => route.by === 'engine' || route.by === 'device')
      .map(([path]) => path)
      .sort();
    expect(allowed).toEqual([
      'DELETE engine',
      'GET directory',
      'GET machines',
      'GET mail',
      'GET mail/after/:id',
      'GET mail/returned',
      'GET peers/:id',
      'POST engine-activity',
      'POST engine-load',
      'POST heartbeat',
      'POST mail',
      'POST mail/ack',
      'POST mail/batch',
      'POST spaces/adopt',
      'PUT engine-capacity',
    ]);
  });

  it('has a body and a result on every route', () => {
    for (const route of [...Object.values(cloudRoutes), ...Object.values(libraryRoutes)]) {
      expect(route.body).toBeDefined();
      expect(route.result).toBeDefined();
    }
  });

  it('accepts codes a person can read aloud and nothing else', () => {
    const code = (value: string) => joinCode.shape.code.safeParse(value).success;
    expect(code('KDRT-7PWN')).toBe(true);
    expect(code('KDR0-7PWN')).toBe(false);
    expect(code('kdrt-7pwn')).toBe(false);
  });

  it('bounds terminal sizes and localhost names', () => {
    expect(terminalUp.safeParse({ t: 'resize', cols: 0, rows: 10 }).success).toBe(false);
    expect(channelName.localhost.safeParse('mfx1/5173').success).toBe(true);
    expect(channelName.localhost.safeParse('mfx1/../etc').success).toBe(false);
  });

  it('bounds the text of a call by its size as sent, below what the channel takes', () => {
    const from = { machine: id(1), session: 'a' };
    const call = (text: string) => ({
      id: id(2),
      task: null,
      from,
      body: { tool: 'send_message', to: from, text },
    });
    const fits = (text: string) => agentCall.safeParse(call(text)).success;
    expect(fits('a'.repeat(1_000_000))).toBe(true);
    for (const letter of ['\u4e2d', '\u0001']) {
      expect(fits(letter.repeat(200_000))).toBe(true);
      expect(fits(letter.repeat(1_000_000))).toBe(false);
    }
  });
});

describe('unfinished input to an engine', () => {
  const mib = 1024 * 1024;
  function receive(budget = { used: 0 }) {
    const posted: ChannelFrame[] = [];
    const channels = createChannels({
      first: false,
      accept: () => {},
      post: (frame) => posted.push(frame),
      acceptFrom: 'client',
      budget,
    });
    function open(ch: number, kind: Channel['kind'], name: string) {
      channels.receive({ t: 'open', protocol: 1, ch, kind, name });
      let seq = 0;
      return (body: string, more = true) =>
        channels.receive({ t: 'data', ch, body, seq: ++seq, more });
    }
    const limited = () => posted.filter((f) => f.t === 'close' && f.error === 'limit');
    return { open, limited, channels };
  }
  it.each([
    ['terminal', 'abc', mib],
    ['preview', 'a'.repeat(16), 65536],
    ['events', id(3), 65536],
    ['localhost', 'abc/80', mib],
    ['rpc', 'agent', 2 * mib],
  ] as const)('counts UTF-8 bytes before the last part on %s %s', (kind, name, limit) => {
    const budget = { used: 0 };
    const side = receive(budget);
    const send = side.open(1, kind, name);
    send('é'.repeat(limit / 2));
    expect(side.limited()).toHaveLength(0);
    send('x');
    expect(side.limited()).toHaveLength(1);
  });
  it('reserves extra space only for the workbench file header and resets it per message', () => {
    const budget = { used: 0 };
    const side = receive(budget);
    const send = side.open(1, 'rpc', 'workbench');
    const prefix = JSON.stringify({ id: id(1), call: 'upload', args: [] }).slice(0, -2);
    send(prefix.slice(0, 10));
    send(prefix.slice(10));
    send('x'.repeat(3 * mib));
    expect(budget.used).toBeGreaterThan(3 * mib);
    send('', false);
    const previous = budget.used;
    expect(side.limited()).toHaveLength(0);
    send('x'.repeat(2 * mib + 1));
    expect(budget.used - previous).toBe(128 + 64);
    send('x'.repeat(mib));
    expect(budget.used - previous).toBe(128 + 64);
    expect(side.limited()).toHaveLength(0);
  });
  it('charges all connections of a device together and releases a departed connection', () => {
    const budget = { used: 0 };
    const first = receive(budget),
      second = receive(budget);
    const body = 'x'.repeat(mib);
    for (let i = 0; i < 64; i++) first.open(2 * i + 1, 'terminal', 'abc')(body);
    for (let i = 0; i < 63; i++) second.open(2 * i + 1, 'terminal', 'abc')(body);
    expect(second.limited()).toHaveLength(0);
    second.open(127, 'terminal', 'abc')(body);
    expect(second.limited()).toHaveLength(64);
    expect(first.limited()).toHaveLength(0);
    first.channels.lost();
    expect(budget.used).toBe(0);
  });
});

it('bounds the counts of waiting questions a report and the directory carry', () => {
  for (const shape of [
    machineEntry.shape.asks,
    sessionEntry.shape.asks,
    heartbeat.shape.machine.shape.asks,
  ]) {
    expect(shape.safeParse(1000).success).toBe(true);
    expect(shape.safeParse(undefined).success).toBe(true);
    for (const wrong of [-1, 1.5, 1001, 'three'])
      expect(shape.safeParse(wrong).success).toBe(false);
  }
});

// Released clients, engines and Clouds read these strictly: one more key and they refuse the whole value, so a machine
// shows as offline or a client loses its directory. Send what is new on a route or an event of its own.
it('keeps the keys that 0.83.1 reads', () => {
  const keys = (schema: { shape: object }) => Object.keys(schema.shape).sort().join(' ');
  expect(keys(machineEntry)).toBe(
    'access agents asks form id lastSeen name online owner remoteAccess system version',
  );
  expect(keys(directory)).toBe(
    'connections machines me networks omittedSessions people revision sessions spaces',
  );
  expect(keys(preferences)).toBe('lastView showHiddenFolders spaces');
  expect(keys(heartbeat)).toBe('agreed connections last machine report sessions');
  expect(keys(heartbeat.shape.machine)).toBe('agents asks form name remoteAccess version');
  expect(keys(cloudRoutes['POST heartbeat'].result)).toBe('snapshot');
});

it('reads facts from a newer Cloud: an unknown field and an unknown icon', () => {
  const facts = { id: id(1), added: null, icon: 'teapot', capacity: null, load: null, disks: 2 };
  expect(machineFacts.parse(facts)).toEqual({
    id: id(1),
    added: null,
    icon: null,
    capacity: null,
    load: null,
  });
});
