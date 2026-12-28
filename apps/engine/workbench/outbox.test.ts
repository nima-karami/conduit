import type { HostToWebview } from '@conduit/workspace/protocol';
import { expect, it, vi } from 'vitest';
import { PART_CHARS } from './message-parts';
import { createOutbox, type Part } from './outbox';

const small = (path: string): HostToWebview => ({ type: 'fileChanged', path });
const large = (message: string): HostToWebview => ({ type: 'error', message });
const text = 'é"x'.repeat(PART_CHARS);

/** A pipe that lets events go only when told to. */
function pipe() {
  const sent: (HostToWebview | Part)[] = [];
  const held: ((ok: boolean) => void)[] = [];
  const take = (event: HostToWebview | Part) => {
    sent.push(event);
    return new Promise<boolean>((resolve) => held.push(resolve));
  };
  const flush = async (ok = true) => {
    while (held.length) {
      for (const done of held.splice(0)) done(ok);
      await new Promise((r) => setImmediate(r));
    }
  };
  return { sent, held, flush, port: { whole: vi.fn(take), part: vi.fn(take) } };
}
const settled = () => new Promise((r) => setImmediate(r));
const joined = (parts: (HostToWebview | Part)[]) =>
  JSON.parse(parts.map((p) => ('body' in p ? p.body : '')).join(''));

it('sends a small message whole', async () => {
  const p = pipe();
  createOutbox(p.port).send(small('/a'));
  await p.flush();
  expect(p.sent).toEqual([small('/a')]);
});

it('sends a large one in parts that join back, the last one marked', async () => {
  const p = pipe();
  createOutbox(p.port).send(large(text));
  await p.flush();
  const parts = p.sent as Part[];
  expect(parts.length).toBeGreaterThan(3);
  expect(joined(parts)).toEqual(large(text));
  expect(parts.map((x) => x.more)).toEqual(parts.map((_, i) => i < parts.length - 1));
  expect(new Set(parts.map((x) => x.id)).size).toBe(1);
});

it('keeps messages in order: an older large file never lands on a newer small one', async () => {
  const p = pipe();
  const box = createOutbox(p.port);
  box.send(large(text));
  box.send(small('/b'));
  box.send(large(text));
  await p.flush();
  const at = p.sent.findIndex((e) => 'type' in e);
  expect(joined(p.sent.slice(0, at))).toEqual(large(text));
  expect(joined(p.sent.slice(at + 1))).toEqual(large(text));
});

it('waits for each part to leave', async () => {
  const p = pipe();
  createOutbox(p.port).send(large(text));
  await settled();
  expect(p.sent).toHaveLength(1);
  p.held.shift()?.(true);
  await settled();
  expect(p.sent).toHaveLength(2);
  await p.flush();
  expect(joined(p.sent)).toEqual(large(text));
});

it.each(['the connection goes', 'the window closes'])('sends no more once %s', async (why) => {
  const p = pipe();
  const box = createOutbox(p.port);
  box.send(large(text));
  box.send(small('/b'));
  await settled();
  if (why === 'the window closes') box.close();
  await p.flush(why === 'the window closes');
  box.send(small('/c'));
  await p.flush();
  expect(p.sent).toHaveLength(1);
});

it('goes on after a message that could not be sent, and tells who sent it', async () => {
  const sent: HostToWebview[] = [];
  const outbox = createOutbox({
    whole: async (message) => {
      if (message.type === 'fileChanged' && message.path === '/bad') throw new Error('no');
      sent.push(message);
      return true;
    },
  });
  const ways = await Promise.allSettled(['/a', '/bad', '/b'].map((p) => outbox.send(small(p))));
  expect(ways.map((way) => way.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  expect(sent).toEqual([small('/a'), small('/b')]);
});

it('has several under way when there is room, makes each only then, and tells of them in order', async () => {
  const p = pipe();
  let free = () => {};
  const room = vi.fn(async () => {});
  const box = createOutbox({ whole: p.port.whole, room });
  const left: string[] = [];
  const send = (path: string) => box.send(small(path)).then(() => left.push(path));
  void send('/a');
  void send('/b');
  await settled();
  expect(p.sent).toEqual([small('/a'), small('/b')]);
  // Nothing has left while one before it has not.
  void box.send(() => null).then(() => left.push('none'));
  p.held[1](true);
  await settled();
  expect(left).toEqual([]);
  room.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        free = resolve;
      }),
  );
  const make = vi.fn(() => small('/c'));
  void box.send(make);
  await settled();
  expect(make).not.toHaveBeenCalled();
  p.held[0](true);
  await settled();
  expect(left).toEqual(['/a', '/b', 'none']);
  free();
  await settled();
  expect(p.sent.at(-1)).toEqual(small('/c'));
});
