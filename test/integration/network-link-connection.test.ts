import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import type tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Identity, signProof, verifyProof } from '../../server/network/identity';
import {
  type ConnectionOptions,
  type HelloProof,
  type LinkConnection,
  openConnection,
} from '../../server/network/link-connection';
import { dial, type Listener, listenLinks } from '../../server/network/listener';
import {
  HELLO_PROOF_MIN_MINOR,
  type HelloFrame,
  LINK_FRAME_MAX_BYTES,
  LINK_PROTOCOL,
  type LinkFrame,
  parseLinkFrame,
} from '../../src/contracts/link-protocol';
import { encodeFrame, FrameDecoder } from '../../src/network/frame-codec';
import { deriveMachineId } from '../../src/network/identity-file';
import { rawEd25519, selfSignedCert } from '../../src/network/self-signed-cert';

const quiet = { debug: () => undefined, warn: () => undefined };
const open: Listener[] = [];
const conns: LinkConnection[] = [];
afterEach(async () => {
  for (const c of conns.splice(0)) c.close('test-end');
  for (const l of open.splice(0)) await l.close();
});

function server() {
  const k = generateKeyPairSync('ed25519');
  const raw = rawEd25519(k.publicKey);
  const machineId = deriveMachineId(raw);
  return {
    raw,
    machineId,
    cert: selfSignedCert(k, machineId),
    key: k.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

function hello(machineId: string, major = 1): HelloFrame {
  return {
    t: 'hello',
    protocol: { major, minor: 0 },
    machineId,
    serverKey: 'AAAA',
    ownerKey: null,
    selfName: machineId,
    features: ['messaging', 'monitor'],
    capabilities: { messaging: true, monitor: true, drive: false },
  };
}

/** A pinned TLS pair: resolves with the accepted socket on A and the dialed socket on B. */
async function socketPair(): Promise<{ a: tls.TLSSocket; b: tls.TLSSocket }> {
  const A = server();
  const B = server();
  let accepted: (s: tls.TLSSocket) => void = () => undefined;
  const gotA = new Promise<tls.TLSSocket>((r) => {
    accepted = r;
  });
  const l = await listenLinks({
    hosts: ['127.0.0.1'],
    port: 0,
    cert: A.cert,
    key: A.key,
    trustedCerts: () => [B.cert],
    knows: (k) => k.equals(B.raw),
    onLink: (sock) => accepted(sock),
    log: quiet,
  });
  open.push(l);
  const { sock: b } = await dial({
    address: l.addresses()[0] ?? '',
    cert: B.cert,
    key: B.key,
    peerCert: A.cert,
    peerMachineId: A.machineId,
    expectKeyRaw: A.raw,
    timeoutMs: 5000,
  });
  return { a: await gotA, b };
}

type Opts = ConnectionOptions & { frames: LinkFrame[]; closes: string[] };

function base(h: HelloFrame, frames: LinkFrame[], closes: string[]): Opts {
  return { hello: h, now: () => Date.now(), log: quiet, frames, closes };
}

/** Opens and starts delivery at once, as the link manager does once it adopts a connection. */
async function openStarted(sock: tls.TLSSocket, o: Opts) {
  const { frames, closes, ...opts } = o;
  const c = await openConnection(sock, opts);
  if (!('error' in c))
    c.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => frames.push(f),
      onClose: (w) => closes.push(w),
    });
  return c;
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('link connection', () => {
  it('hands an ackable malformed message envelope to the authenticated link handler', async () => {
    const { a, b } = await socketPair();
    const [ca, cb] = await Promise.all([
      openConnection(a, base(hello('m-aaaaaaaa'), [], [])),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    const refused: unknown[] = [];
    ca.start({
      onFrame: () => undefined,
      onClose: () => undefined,
      onMalformedMessage: (envelope) => refused.push(envelope),
    });
    const json = Buffer.from(
      JSON.stringify({
        t: 'msg',
        message: { messageId: 'm_abcdefghijklmnop', to: ['agent-2'], attachments: false },
      }),
    );
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(json.length);
    b.write(Buffer.concat([prefix, json]));
    await until(() => refused.length > 0, 500);
    expect(refused).toEqual([{ messageId: 'm_abcdefghijklmnop', to: ['agent-2'] }]);
  });

  it('accounts for guest control traffic at the socket write boundary', async () => {
    const { a, b } = await socketPair();
    const sent: number[] = [];
    const opts = base(hello('m-aaaaaaaa'), [], []);
    const [ca, cb] = await Promise.all([
      openStarted(a, { ...opts, onSent: (bytes) => sent.push(bytes) }),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    const messageId = 'm_abcdefghijklmnop';
    const frames: LinkFrame[] = [
      { t: 'guest.directory', sessions: [] },
      { t: 'ack', messageId, recipients: [{ handle: 'you', status: 'delivered', reason: null }] },
      { t: 'receipt', messageId, handle: 'you', status: 'read' },
      { t: 'ping' },
    ];
    for (const frame of frames) ca.send(frame);
    expect(sent).toEqual([opts.hello, ...frames].map((frame) => encodeFrame(frame).length));
  });

  it.each(['prefix only', 'complete hello'] as const)(
    'rejects a one-MiB guest hello with too_large (%s)',
    async (form) => {
      const { a, b } = await socketPair();
      b.on('error', () => undefined);
      const errors: unknown[] = [];
      const opened = openConnection(a, {
        ...base(hello('m-aaaaaaaa'), [], []),
        guest: true,
        admitBytes: () => false,
        log: { ...quiet, warn: (_msg, data) => errors.push(data?.error) },
      });
      const preface = Buffer.alloc(4);
      preface.writeUInt32BE(1024 ** 2);
      b.write(
        form === 'prefix only'
          ? preface
          : encodeFrame({ ...hello('m-bbbbbbbb'), selfName: 'x'.repeat(1024 ** 2) }),
      );
      try {
        await until(() => errors.length > 0, 750);
        expect(errors).toEqual(['too_large']);
        expect(await opened).toEqual({ error: 'closed' });
      } finally {
        b.destroy();
      }
    },
  );

  it('only charges the application frame when it shares a chunk with the hello', async () => {
    const { a, b } = await socketPair();
    const charged: number[] = [];
    const reasons: string[] = [];
    const opened = openStarted(a, {
      ...base(hello('m-aaaaaaaa'), [], reasons),
      guest: true,
      admitBytes: (size) => {
        charged.push(size);
        return false;
      },
    });
    const application = encodeFrame({
      t: 'msg',
      message: {
        from: 'you',
        to: ['you'],
        body: 'a'.repeat(128 * 1024),
        messageId: 'm_abcdefghijklmnop',
        threadId: 't_abcdefghijklmnop',
        kind: 'inform',
        priority: 'normal',
        subject: '',
        sentAt: '2026-01-01T00:00:00Z',
        attachments: [],
      },
    });
    b.write(Buffer.concat([encodeFrame(hello('m-bbbbbbbb')), application]));
    const conn = await opened;
    if ('error' in conn) throw new Error(conn.error);
    conns.push(conn);
    await until(() => reasons.length > 0);
    expect(charged).toEqual([application.length]);
    expect(reasons).toEqual(['rate_limited']);
  });

  it('closes an authenticated connection when the next frame exceeds its budget', async () => {
    const { a, b } = await socketPair();
    let admit = true;
    const reasons: string[] = [];
    const [ca, cb] = await Promise.all([
      openStarted(a, { ...base(hello('m-aaaaaaaa'), [], reasons), admitBytes: () => admit }),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    admit = false;
    cb.send({ t: 'view.close', viewId: 'over-budget' });
    await until(() => reasons.length > 0, 500);
    expect(reasons).toEqual(['rate_limited']);
  });

  it('exchanges hellos, then delivers frames both ways', async () => {
    const { a, b } = await socketPair();
    const fa: LinkFrame[] = [];
    const fb: LinkFrame[] = [];
    const [ca, cb] = await Promise.all([
      openStarted(a, base(hello('m-aaaaaaaa'), fa, [])),
      openStarted(b, base(hello('m-bbbbbbbb'), fb, [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    expect(ca.peerHello.machineId).toBe('m-bbbbbbbb');
    expect(cb.peerHello.machineId).toBe('m-aaaaaaaa');
    expect(ca.send({ t: 'view.close', viewId: 'v1' })).toBe(true);
    cb.send({ t: 'revoked' });
    await until(() => fa.length === 1 && fb.length === 1);
    expect(fb).toEqual([{ t: 'view.close', viewId: 'v1' }]);
    expect(fa).toEqual([{ t: 'revoked' }]);
  });

  it('frames that arrive before start are queued and delivered on start, in order', async () => {
    const { a, b } = await socketPair();
    const fa: LinkFrame[] = [];
    const [ca, cb] = await Promise.all([
      openConnection(a, { hello: hello('m-aaaaaaaa'), now: () => Date.now(), log: quiet }),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    cb.send({ t: 'revoked' });
    cb.send({ t: 'view.close', viewId: 'v2' });
    // Give the frames time to land while nobody is listening yet.
    await new Promise((r) => setTimeout(r, 100));
    ca.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => fa.push(f),
      onClose: () => undefined,
    });
    expect(fa).toEqual([{ t: 'revoked' }, { t: 'view.close', viewId: 'v2' }]);
  });

  it('a different protocol major is incompatible on both sides', async () => {
    const { a, b } = await socketPair();
    const [ca, cb] = await Promise.all([
      openStarted(a, base(hello('m-aaaaaaaa', 1), [], [])),
      openStarted(b, base(hello('m-bbbbbbbb', 2), [], [])),
    ]);
    expect('error' in ca && ca.error).toBe('incompatible');
    expect('error' in cb && cb.error).toBe('incompatible');
  });

  it('a first frame that is not a hello is bad-hello', async () => {
    const { a, b } = await socketPair();
    const pending = openStarted(a, base(hello('m-aaaaaaaa'), [], []));
    const { encodeFrame } = await import('../../src/network/frame-codec');
    b.write(encodeFrame({ t: 'ping' }));
    b.resume();
    const r = await pending;
    expect('error' in r && r.error).toBe('bad-hello');
  });

  it('pings answer each other, and silence past the down limit closes the link', async () => {
    const { a, b } = await socketPair();
    let now = 0;
    const tickA: Array<() => void> = [];
    const closes: string[] = [];
    const [ca, cb] = await Promise.all([
      openStarted(a, {
        ...base(hello('m-aaaaaaaa'), [], closes),
        now: () => now,
        every: (fn) => {
          tickA.push(fn);
          return () => undefined;
        },
      }),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(cb);
    now = 5_000;
    for (const t of tickA) t();
    // B answers the ping with a pong, which refreshes A's last-frame time.
    await until(() => ca.silentMs() < 5_000);
    now += 25_000;
    for (const t of tickA) t();
    expect(closes).toEqual(['silence']);
  });

  // An ssh link's stream is a plain Duplex, not a TLS socket: the same hello must run over it.
  it('openConnection runs a full hello over a PassThrough duplex pair', async () => {
    const ab = new PassThrough();
    const ba = new PassThrough();
    const sideA = bridge(ba, ab);
    const sideB = bridge(ab, ba);
    const fa: LinkFrame[] = [];
    const fb: LinkFrame[] = [];
    const [ca, cb] = await Promise.all([
      openConnection(sideA, { hello: hello('m-aaaaaaaa'), now: () => Date.now(), log: quiet }),
      openConnection(sideB, { hello: hello('m-bbbbbbbb'), now: () => Date.now(), log: quiet }),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    expect(ca.peerHello.machineId).toBe('m-bbbbbbbb');
    expect(cb.peerHello.machineId).toBe('m-aaaaaaaa');
    ca.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => fa.push(f),
      onClose: () => undefined,
    });
    cb.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => fb.push(f),
      onClose: () => undefined,
    });
    expect(ca.send({ t: 'view.close', viewId: 'v3' })).toBe(true);
    cb.send({ t: 'revoked' });
    await until(() => fa.length === 1 && fb.length === 1);
    expect(fb).toEqual([{ t: 'view.close', viewId: 'v3' }]);
    expect(fa).toEqual([{ t: 'revoked' }]);
  });

  it('a socket closed by the peer reports closed once', async () => {
    const { a, b } = await socketPair();
    const closes: string[] = [];
    const [ca, cb] = await Promise.all([
      openStarted(a, base(hello('m-aaaaaaaa'), [], closes)),
      openStarted(b, base(hello('m-bbbbbbbb'), [], [])),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    cb.close('shutdown');
    await until(() => closes.length > 0);
    expect(closes).toEqual(['closed']);
  });
});

/** A Duplex that reads `readable` and writes `writable`: one end of a two-way in-memory pipe. */
function bridge(readable: PassThrough, writable: PassThrough): Duplex {
  const d = new Duplex({
    read() {
      readable.resume();
    },
    write(chunk: Buffer, _enc, cb) {
      writable.write(chunk, cb);
    },
    final(cb) {
      writable.end(cb);
    },
    destroy(err, cb) {
      readable.destroy();
      writable.destroy();
      cb(err);
    },
  });
  readable.on('data', (chunk: Buffer) => {
    if (!d.push(chunk)) readable.pause();
  });
  readable.on('end', () => d.push(null));
  return d;
}

/** The socket surface the connection uses; writableLength is the test's to set. */
class FakeSocket extends EventEmitter {
  writableLength = 0;
  written = 0;
  destroyed = false;
  write(chunk: Buffer): boolean {
    this.written += chunk.length;
    return true;
  }
  end(): void {}
  destroy(): void {
    this.destroyed = true;
  }
  resume(): void {}
}

it.each(['close', 'oversized prefix', 'malformed JSON'] as const)(
  'clears the hello timer on early %s',
  async (kind) => {
    vi.useFakeTimers();
    try {
      const sock = new FakeSocket();
      const pending = openConnection(sock as unknown as tls.TLSSocket, {
        hello: hello('m-aaaaaaaa'),
        guest: true,
        now: () => 0,
        log: quiet,
      });
      expect(vi.getTimerCount()).toBe(1);
      if (kind === 'close') sock.emit('close');
      else if (kind === 'oversized prefix') {
        const prefix = Buffer.alloc(4);
        prefix.writeUInt32BE(1024 ** 2);
        sock.emit('data', prefix);
      } else sock.emit('data', Buffer.from([0, 0, 0, 1, 0x7b]));
      expect(await pending).toEqual({ error: 'closed' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

describe('send buffer limits', () => {
  async function fakeLink() {
    const sock = new FakeSocket();
    const pending = openConnection(sock as unknown as tls.TLSSocket, {
      hello: hello('m-aaaaaaaa'),
      now: () => 0,
      log: quiet,
      every: () => () => undefined,
    });
    sock.emit('data', encodeFrame(hello('m-bbbbbbbb')));
    const c = await pending;
    if ('error' in c) throw new Error('connection failed');
    const frames: LinkFrame[] = [];
    const closes: string[] = [];
    c.start({
      onMalformedMessage: () => undefined,
      onFrame: (f) => frames.push(f),
      onClose: (w) => closes.push(w),
    });
    return { sock, c, closes };
  }

  // CON-27 R2b: a peer that never reads must not grow our buffer without bound.
  it('closes the connection and drops the frame once the buffer would pass the hard cap', async () => {
    const { sock, c, closes } = await fakeLink();
    const before = sock.written;
    sock.writableLength = 16 * 1024 * 1024 - 10;
    expect(c.send({ t: 'view.close', viewId: 'v1' })).toBe(false);
    expect(sock.written).toBe(before);
    expect(sock.destroyed).toBe(true);
    expect(closes).toEqual(['overflow']);
  });

  it('past the soft cap but under the hard one, send returns false and the link stays up', async () => {
    const { sock, c, closes } = await fakeLink();
    sock.writableLength = 5 * 1024 * 1024;
    expect(c.send({ t: 'view.close', viewId: 'v1' })).toBe(false);
    expect(sock.destroyed).toBe(false);
    expect(closes).toEqual([]);
  });
});

/** A node with a real Ed25519 server key; its machine id is the hash of that key. */
function keyed(): Identity {
  const k = generateKeyPairSync('ed25519');
  const raw = rawEd25519(k.publicKey);
  return {
    machineId: deriveMachineId(raw),
    serverPublicKey: k.publicKey,
    serverPrivateKey: k.privateKey,
    ownerKey: null,
    serverKeyRaw: raw,
  };
}

const freshNonce = (): string => randomBytes(32).toString('base64');

/** A hello as an ssh node sends it: the minor that carries a nonce, and the key it names. */
function sshHello(id: Identity, nonce: string = freshNonce()): HelloFrame {
  return {
    ...hello(id.machineId),
    protocol: { major: 1, minor: LINK_PROTOCOL.minor },
    serverKey: id.serverKeyRaw.toString('base64'),
    nonce,
  };
}

/** The proof a real node runs: its signature over the peer's nonce, checked against its own. */
function proofOf(id: Identity, ownNonce: string): HelloProof {
  return {
    sign: (peerNonce, peerMachineId) => signProof(id, peerNonce, peerMachineId),
    verify: (peer, sig) => verifyProof(peer.serverKey, sig, ownNonce, peer.machineId, id.machineId),
  };
}

/**
 * Our side is a real connection; the far side is a hand-written peer that sends exactly the frames
 * a test names, so each malformed handshake can be built on purpose.
 */
function handPeer() {
  const toOurs = new PassThrough();
  const fromOurs = new PassThrough();
  const far = {
    send: (frame: LinkFrame) => {
      toOurs.write(encodeFrame(frame));
    },
  };
  return { stream: bridge(toOurs, fromOurs), far };
}

/** Two stream ends, each reading what the other writes: the ssh stream between two nodes. */
function sshDuplexPair() {
  const ab = new PassThrough();
  const ba = new PassThrough();
  return { sideA: bridge(ba, ab), sideB: bridge(ab, ba) };
}

const refusedWith = (r: LinkConnection | { error: string }): string =>
  'error' in r ? r.error : 'up';

describe('ssh proof of possession (plan F1)', () => {
  it('two real ssh nodes prove their keys to each other and come up', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const nb = freshNonce();
    const { sideA, sideB } = sshDuplexPair();
    const [ca, cb] = await Promise.all([
      openConnection(sideA, {
        hello: sshHello(A, na),
        now: () => Date.now(),
        log: quiet,
        proof: proofOf(A, na),
      }),
      openConnection(sideB, {
        hello: sshHello(B, nb),
        now: () => Date.now(),
        log: quiet,
        proof: proofOf(B, nb),
      }),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    expect(ca.peerHello.machineId).toBe(B.machineId);
    expect(cb.peerHello.machineId).toBe(A.machineId);
  });

  it('a proof signed by another key is bad-proof, and the peer is named in the refusal', async () => {
    const A = keyed();
    const B = keyed();
    const impostor = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    far.send(sshHello(B));
    far.send({ t: 'hello.proof', sig: signProof(impostor, na, A.machineId) });
    const r = await pending;
    expect('error' in r && r.error).toBe('bad-proof');
    expect('error' in r ? r.peerHello?.machineId : null).toBe(B.machineId);
  });

  it('a proof over an older nonce is a replay, and is bad-proof', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    far.send(sshHello(B));
    far.send({ t: 'hello.proof', sig: signProof(B, freshNonce(), A.machineId) });
    expect(refusedWith(await pending)).toBe('bad-proof');
  });

  it('a proof that binds other machine ids is bad-proof', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    far.send(sshHello(B));
    far.send({ t: 'hello.proof', sig: signProof(B, na, 'm-00000000') });
    expect(refusedWith(await pending)).toBe('bad-proof');
  });

  it('a peer that never sends its proof is bad-proof when the hello timeout passes', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
      helloTimeoutMs: 50,
    });
    far.send(sshHello(B));
    expect(refusedWith(await pending)).toBe('bad-proof');
  });

  it('a hello with no nonce is bad-proof, not accepted on its key alone', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    const { nonce: _nonce, ...withoutNonce } = sshHello(B);
    far.send(withoutNonce);
    expect(refusedWith(await pending)).toBe('bad-proof');
  });

  it('a peer below the proof minor is incompatible, whatever it sends', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    const { nonce: _nonce, ...withoutNonce } = sshHello(B);
    far.send({ ...withoutNonce, protocol: { major: 1, minor: HELLO_PROOF_MIN_MINOR - 1 } });
    const r = await pending;
    expect('error' in r && r.error).toBe('incompatible');
    expect('error' in r ? r.peerHello?.machineId : null).toBe(B.machineId);
  });

  it('a frame that arrives before the proof is a protocol error', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: proofOf(A, na),
    });
    far.send(sshHello(B));
    far.send({ t: 'ping' });
    expect(refusedWith(await pending)).toBe('bad-proof');
  });

  it('a proof sent on a link that never asked for one closes it as bad-proof', async () => {
    const A = keyed();
    const B = keyed();
    const closes: string[] = [];
    const { stream, far } = handPeer();
    const pending = openConnection(stream, {
      hello: hello(A.machineId),
      now: () => Date.now(),
      log: quiet,
    });
    far.send(hello(B.machineId));
    far.send({ t: 'hello.proof', sig: signProof(B, freshNonce(), A.machineId) });
    const c = await pending;
    if ('error' in c) throw new Error('connection failed');
    conns.push(c);
    c.start({
      onMalformedMessage: () => undefined,
      onFrame: () => undefined,
      onClose: (why) => closes.push(why),
    });
    await until(() => closes.length > 0);
    expect(closes).toEqual(['bad-proof']);
  });

  it('a link with no proof option still comes up when both hellos carry nonces', async () => {
    const A = keyed();
    const B = keyed();
    const { sideA, sideB } = sshDuplexPair();
    const [ca, cb] = await Promise.all([
      openConnection(sideA, { hello: sshHello(A), now: () => Date.now(), log: quiet }),
      openConnection(sideB, { hello: sshHello(B), now: () => Date.now(), log: quiet }),
    ]);
    if ('error' in ca || 'error' in cb) throw new Error('connection failed');
    conns.push(ca, cb);
    expect(ca.peerHello.machineId).toBe(B.machineId);
  });
});

/**
 * A far end that records every frame we write to it. `ended` settles once we have closed our side,
 * so a test can read `sent` knowing nothing more will arrive.
 */
function spyPeer() {
  const toOurs = new PassThrough();
  const fromOurs = new PassThrough();
  const sent: LinkFrame[] = [];
  const decoder = new FrameDecoder(LINK_FRAME_MAX_BYTES);
  fromOurs.on('data', (chunk: Buffer) => {
    for (const raw of decoder.push(chunk).frames) {
      const f = parseLinkFrame(raw);
      if (f !== null) sent.push(f);
    }
  });
  const ended = new Promise<void>((resolve) => fromOurs.on('end', () => resolve()));
  return {
    stream: bridge(toOurs, fromOurs),
    far: { send: (frame: LinkFrame) => toOurs.write(encodeFrame(frame)) },
    sent,
    ended,
  };
}

describe('ssh pre-sign identity check (review M1)', () => {
  it('a refused identity is closed before any hello.proof is written, and nothing is signed', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const signed: string[] = [];
    const spy = spyPeer();
    const proof: HelloProof<{ reason: string }> = {
      beforeProof: () => ({ reason: 'identity-changed' }),
      sign: (peerNonce, peerMachineId) => {
        signed.push(peerNonce);
        return signProof(A, peerNonce, peerMachineId);
      },
      verify: () => true,
    };
    const pending = openConnection(spy.stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof,
    });
    spy.far.send(sshHello(B));
    const r = await pending;
    if (!('error' in r) || r.error !== 'refused') throw new Error('expected a pre-sign refusal');
    expect(r.refusal).toEqual({ reason: 'identity-changed' });
    expect(r.peerHello.machineId).toBe(B.machineId);
    await spy.ended;
    expect(signed).toEqual([]);
    expect(spy.sent.some((f) => f.t === 'hello.proof')).toBe(false);
  });

  it('the check sees the peer hello before the proof is signed, and an allowed peer still proves', async () => {
    const A = keyed();
    const B = keyed();
    const na = freshNonce();
    const order: string[] = [];
    const spy = spyPeer();
    const pending = openConnection(spy.stream, {
      hello: sshHello(A, na),
      now: () => Date.now(),
      log: quiet,
      proof: {
        beforeProof: (peer) => {
          order.push(`check:${peer.machineId}`);
          return null;
        },
        sign: (peerNonce, peerMachineId) => {
          order.push('sign');
          return signProof(A, peerNonce, peerMachineId);
        },
        verify: () => true,
      },
    });
    spy.far.send(sshHello(B));
    spy.far.send({ t: 'hello.proof', sig: signProof(B, na, A.machineId) });
    const r = await pending;
    if ('error' in r) throw new Error('connection failed');
    conns.push(r);
    expect(order).toEqual([`check:${B.machineId}`, 'sign']);
    expect(spy.sent.some((f) => f.t === 'hello.proof')).toBe(true);
  });
});
