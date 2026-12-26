import type { Channel } from '@conduit/protocol/network/channel';
import { describe, expect, it } from 'vitest';
import { connectPeerPair } from './peer-pair';

function pair() {
  const made = connectPeerPair();
  const accepted: { person: string; channel: Channel; got: string[] }[] = [];
  made.b.peer.accept((from, channel) => {
    const entry = { person: from.person, channel, got: [] as string[] };
    accepted.push(entry);
    channel.onMessage((body) => {
      entry.got.push(body);
    });
  });
  const open = () => made.a.peer.open(made.b.peer.device, 'terminal', 'abc');
  return { ...made, accepted, open };
}
const closed = (channel: Channel) => new Promise((resolve) => channel.onClose(resolve));

describe('connectPeerPair', () => {
  it('carries messages both ways and names the caller', async () => {
    const { a, accepted, open } = pair();
    const out = await open();
    const back: string[] = [];
    out.onMessage((body) => {
      back.push(body);
    });
    await out.send('hello');
    await accepted[0].channel.send('hi');
    expect(accepted[0]).toMatchObject({ got: ['hello'], person: a.certificate.person });
    expect(back).toEqual(['hi']);
  });

  it('refuses what the real peer refuses', async () => {
    const { a, b, open, setPath } = pair();
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => 'open',
        (error) => error.code,
      );
    expect(await code(a.peer.open(crypto.randomUUID(), 'terminal', 'abc'))).toBe('no_access');
    expect(await code(a.peer.open(a.peer.device, 'terminal', 'abc'))).toBe('invalid');
    expect(await code(a.peer.open(b.peer.device, 'localhost', 'no-port'))).toBe('invalid');
    setPath(false);
    b.goOffline();
    // Without a path the answer never tells whether the machine is on.
    expect(await code(open())).toBe('no_access');
    setPath(true);
    expect(await code(open())).toBe('machine_offline');
    b.goOnline();
    expect(await code(open())).toBe('open');
    a.goOffline();
    expect(await code(open())).toBe('cloud_unreachable');
  });

  it('ends channels when either side goes, and sends nothing again', async () => {
    const { a, b, accepted, open } = pair();
    const out = await open();
    await out.send('one');
    const ends = [closed(out), closed(accepted[0].channel)];
    const lost = expect(out.send('two')).rejects.toMatchObject({ code: 'machine_offline' });
    b.goOffline();
    await lost;
    expect(await Promise.all(ends)).toEqual(['machine_offline', 'machine_offline']);
    b.goOnline();
    await (await open()).send('three');
    expect(accepted.map((entry) => entry.got)).toEqual([['one'], ['three']]);
    await a.peer.close();
    a.goOnline();
    expect(a.peer.state()).toBe('offline');
  });

  it('loses what is on its way when the connection goes', async () => {
    const { b, accepted, open } = pair();
    const out = await open();
    void out.send('typed').catch(() => {});
    b.goOffline();
    b.goOnline();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(accepted).toHaveLength(0);
    await (await open()).send('new');
    expect(accepted.map((entry) => entry.got)).toEqual([['new']]);
  });

  it('closes a channel nobody listens for', async () => {
    const { a, b } = connectPeerPair();
    const out = await b.peer.open(a.peer.device, 'rpc', 'agent');
    expect(await closed(out)).toBe('not_found');
  });
});
