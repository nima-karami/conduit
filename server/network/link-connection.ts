import type { Duplex } from 'node:stream';
import {
  GUEST_HANDSHAKE_MAX_BYTES,
  HELLO_PROOF_MIN_MINOR,
  type HelloFrame,
  LINK_DOWN_MS,
  LINK_FRAME_MAX_BYTES,
  LINK_PING_MS,
  type LinkFrame,
  parseLinkFrame,
} from '../../src/contracts/link-protocol';
import { encodeFrame, FrameDecoder } from '../../src/network/frame-codec';
import { ackableMessageEnvelope, type MessageEnvelope } from '../../src/network/inbound-ids';
import type { NetLog } from './listener';

// One authenticated link connection: the stream arrives already pinned (listener.ts for TLS, the
// ssh child's stdio for ssh), so this only frames, says hello, keeps the link alive and hands frames
// up. Plan decision 7. It takes a plain Duplex so the transport underneath is not its concern.

const SEND_BUFFER_MAX = 4 * 1024 * 1024;
/** Past this the peer is not reading at all; we close rather than buffer without bound (CON-27 R2b). */
const SEND_BUFFER_HARD_MAX = 16 * 1024 * 1024;
const HELLO_TIMEOUT_MS = 10_000;
const END_GRACE_MS = 2_000;
const EMPTY = Buffer.alloc(0);

interface ConnectionHandlers {
  onFrame(frame: LinkFrame): void;
  onClose(why: string): void;
  onMalformedMessage(message: MessageEnvelope): void;
  onMalformedSpaceSync?(): void;
}

type ReceivedFrame =
  | LinkFrame
  | { t: 'malformed-message'; envelope: MessageEnvelope }
  | { t: 'malformed-space-sync' };

export interface LinkConnection {
  /**
   * False once the socket holds more than 4 MiB unsent: the caller sheds load (pane relay). Past
   * 16 MiB the connection closes with reason 'overflow' and the frame is dropped.
   */
  send(frame: LinkFrame): boolean;
  bufferedBytes(): number;
  waitWritable(): Promise<void> | undefined;
  /** Milliseconds since the peer last sent anything; the manager shows `degraded` from it. */
  silentMs(): number;
  close(reason: string): void;
  /**
   * Begins delivery. Frames and a close that arrived before this are queued and handed over now,
   * so a frame sent right behind the hello (a revoked notice, say) can't slip past an owner that
   * was still deciding what to do with the connection.
   */
  start(handlers: ConnectionHandlers): void;
  readonly peerHello: HelloFrame;
}

export interface ConnectionOptions<R = never> {
  hello: HelloFrame;
  now(): number;
  admitBytes?(size: number): boolean;
  guest?: boolean;
  onSent?(size: number): void;
  log: NetLog;
  pingMs?: number;
  downMs?: number;
  helloTimeoutMs?: number;
  /** Repeats fn every ms; returns its cancel. Injected by tests to drive time. */
  every?: (fn: () => void, ms: number) => () => void;
  /** Set for an ssh link: the handshake is not complete until the peer proves its key. */
  proof?: HelloProof<R>;
}

const realEvery = (fn: () => void, ms: number): (() => void) => {
  const handle = setInterval(fn, ms);
  return () => clearInterval(handle);
};

export type ConnectionError = 'incompatible' | 'bad-hello' | 'bad-proof' | 'timeout' | 'closed';

/**
 * A handshake that did not come up. `refused` is the pre-sign check's verdict: the peer's hello was
 * read, and nothing was signed for it. The caller maps the verdict to its own result.
 */
export type Refused<R> =
  | { error: ConnectionError; peerHello?: HelloFrame }
  | { error: 'refused'; peerHello: HelloFrame; refusal: R };

/**
 * An ssh link's proof of possession (plan F1). The peer's hello names a server key, and only a
 * signature from that key shows the peer holds it. TLS proves the same in its handshake, so only
 * ssh links set this.
 */
export interface HelloProof<R = never> {
  /**
   * Runs on the peer's hello before we sign anything for it. A verdict closes the link with
   * `refused`, so a peer that claims an identity we would refuse never gets a signature over our
   * nonce: a signature is an answer to any hello that names a key, not only to the owner's own.
   */
  beforeProof?(peer: HelloFrame): R | null;
  /** Our signature over the peer's nonce, bound to both machine ids. */
  sign(peerNonce: string, peerMachineId: string): string;
  /** Whether `sig` is the peer's signature over our own nonce, for the key its hello named. */
  verify(peer: HelloFrame, sig: string): boolean;
}

export function openConnection<R = never>(
  sock: Duplex,
  opts: ConnectionOptions<R>,
): Promise<LinkConnection | Refused<R>> {
  const every = opts.every ?? realEvery;
  const pingMs = opts.pingMs ?? LINK_PING_MS;
  const downMs = opts.downMs ?? LINK_DOWN_MS;
  let lastFrameAt = opts.now();
  let closed = false;
  let cancelTicker: (() => void) | null = null;
  let peerHello: HelloFrame | null = null;
  // An ssh link sits here between the peer's hello and its proof: nothing but the proof may arrive.
  let awaitingProof = false;
  let handlers: ConnectionHandlers | null = null;
  const handshaking = () => peerHello === null || awaitingProof;
  const decoder = new FrameDecoder(
    LINK_FRAME_MAX_BYTES,
    (size) => handshaking() || (opts.admitBytes?.(size) ?? true),
  );
  const queued: ReceivedFrame[] = [];
  let closedWhy: string | null = null;
  const deliver = (frame: ReceivedFrame): void => {
    if (!handlers) queued.push(frame);
    else if (frame.t === 'malformed-message') handlers.onMalformedMessage(frame.envelope);
    else if (frame.t === 'malformed-space-sync') handlers.onMalformedSpaceSync?.();
    else handlers.onFrame(frame);
  };

  return new Promise((resolve) => {
    let settled = false;
    const settle = (v: LinkConnection | Refused<R>) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    /** graceful: our own close, which lets frames already written (bye, revoked) reach the peer. */
    const finish = (why: string, graceful = false): void => {
      if (closed) return;
      closed = true;
      clearTimeout(helloTimer);
      cancelTicker?.();
      if (graceful) {
        sock.end();
        // A peer that never reads must not hold the socket open forever.
        setTimeout(() => sock.destroy(), END_GRACE_MS).unref();
      } else sock.destroy();
      if (peerHello === null) settle({ error: why === 'timeout' ? 'timeout' : 'closed' });
      else if (awaitingProof)
        settle({ error: why === 'timeout' ? 'bad-proof' : 'closed', peerHello });
      else if (handlers) handlers.onClose(why);
      else closedWhy = why;
    };
    /** A refusal before the link is up: the caller learns why, then the socket goes. */
    const refuse = (result: Refused<R>, why: string, graceful: boolean): void => {
      awaitingProof = false;
      settle(result);
      finish(why, graceful);
    };
    const goLive = (hello: HelloFrame): void => {
      clearTimeout(helloTimer);
      cancelTicker = every(() => {
        if (opts.now() - lastFrameAt >= downMs) finish('silence');
        else write({ t: 'ping' });
      }, pingMs);
      settle(connection(hello));
    };
    const write = (frame: LinkFrame): boolean => {
      if (closed) return false;
      const bytes = encodeFrame(frame);
      if (sock.writableLength + bytes.length > SEND_BUFFER_HARD_MAX) {
        // The frame is dropped, not queued: the peer has stopped reading, so the link is no use.
        finish('overflow');
        return false;
      }
      sock.write(bytes);
      opts.onSent?.(bytes.length);
      return sock.writableLength <= SEND_BUFFER_MAX;
    };
    const helloTimer = setTimeout(() => finish('timeout'), opts.helloTimeoutMs ?? HELLO_TIMEOUT_MS);

    const connection = (hello: HelloFrame): LinkConnection => ({
      send: write,
      bufferedBytes: () => sock.writableLength,
      waitWritable: () => {
        if (closed || !sock.writableNeedDrain) return undefined;
        return new Promise<void>((resolve) => {
          const done = () => {
            sock.off('drain', done);
            sock.off('close', done);
            resolve();
          };
          sock.once('drain', done);
          sock.once('close', done);
        });
      },
      silentMs: () => opts.now() - lastFrameAt,
      close: (reason) => finish(reason, true),
      start: (h) => {
        if (handlers) return;
        handlers = h;
        for (const f of queued.splice(0)) deliver(f);
        if (closedWhy !== null) h.onClose(closedWhy);
      },
      peerHello: hello,
    });

    const onHello = (frame: LinkFrame | null): void => {
      if (frame?.t !== 'hello') {
        refuse({ error: 'bad-hello' }, 'bad-hello', false);
        return;
      }
      if (frame.protocol.major !== opts.hello.protocol.major) {
        write({ t: 'bye', reason: 'incompatible' });
        refuse({ error: 'incompatible', peerHello: frame }, 'incompatible', true);
        return;
      }
      if (opts.proof === undefined) {
        peerHello = frame;
        goLive(frame);
        return;
      }
      // Below the proof minor the peer has no proof to send, so it is incompatible, not forged.
      if (frame.protocol.minor < HELLO_PROOF_MIN_MINOR) {
        write({ t: 'bye', reason: 'incompatible' });
        refuse({ error: 'incompatible', peerHello: frame }, 'incompatible', true);
        return;
      }
      if (frame.nonce === undefined) {
        refuse({ error: 'bad-proof', peerHello: frame }, 'bad-proof', true);
        return;
      }
      peerHello = frame;
      // Checked before the signature: a refused identity must not get one (review M1).
      const refusal = opts.proof.beforeProof?.(frame) ?? null;
      if (refusal !== null) {
        refuse({ error: 'refused', peerHello: frame, refusal }, 'refused', true);
        return;
      }
      // Our proof goes out first, so the peer can check ours while we check its.
      awaitingProof = true;
      write({ t: 'hello.proof', sig: opts.proof.sign(frame.nonce, frame.machineId) });
    };

    const onProof = (frame: LinkFrame | null, hello: HelloFrame): void => {
      if (frame?.t !== 'hello.proof' || opts.proof === undefined) {
        // Anything before the proof is a protocol error: the peer has not shown it holds its key.
        refuse({ error: 'bad-proof', peerHello: hello }, 'bad-proof', true);
        return;
      }
      if (!opts.proof.verify(hello, frame.sig)) {
        opts.log.warn('link: ssh proof refused', { peer: hello.machineId });
        refuse({ error: 'bad-proof', peerHello: hello }, 'bad-proof', true);
        return;
      }
      awaitingProof = false;
      goLive(hello);
    };

    const receive = (raw: unknown) => {
      const frame = parseLinkFrame(raw, opts.guest);
      if (peerHello === null) {
        onHello(frame);
        return;
      }
      if (awaitingProof) {
        onProof(frame, peerHello);
        return;
      }
      if (frame?.t === 'hello.proof') {
        // Only an ssh handshake asks for a proof; a TLS peer that sends one is out of protocol.
        opts.log.warn('link: unexpected hello.proof', { peer: peerHello.machineId });
        finish('bad-proof');
        return;
      }
      if (frame === null) {
        if (raw && typeof raw === 'object' && 't' in raw && raw.t === 'space.sync') {
          deliver({ t: 'malformed-space-sync' });
          return;
        }
        if (
          raw &&
          typeof raw === 'object' &&
          't' in raw &&
          raw.t === 'msg' &&
          'message' in raw &&
          ackableMessageEnvelope(raw.message)
        ) {
          const { messageId, to } = raw.message;
          deliver({ t: 'malformed-message', envelope: { messageId, to } });
          return;
        }
        // A frame this version doesn't know: a newer minor peer may send one; skipping keeps
        // the link up, and the features exchanged in hello stop it relying on the reply.
        opts.log.debug('link: unknown frame ignored', {});
        return;
      }
      if (frame.t === 'ping') write({ t: 'pong' });
      else if (frame.t !== 'pong') deliver(frame);
    };

    sock.on('data', (chunk: Buffer) => {
      lastFrameAt = opts.now();
      let input = chunk;
      while (!closed) {
        const handshake = handshaking();
        // A hello and the first application frame can share a socket chunk.
        const { frames, error } = decoder.push(
          input,
          handshake
            ? { frames: 1, bytes: opts.guest ? GUEST_HANDSHAKE_MAX_BYTES : undefined }
            : undefined,
        );
        for (const raw of frames) {
          if (closed) return;
          receive(raw);
        }
        if (error === 'rate_limited') {
          write({ t: 'bye', reason: 'rate_limited' });
          finish(error, true);
        } else if (error !== null) {
          opts.log.warn('link: framing error', { error });
          finish(error);
        }
        if (!handshake || frames.length === 0) return;
        input = EMPTY;
      }
    });
    sock.on('close', () => finish('closed'));
    sock.on('error', (err) => {
      opts.log.debug('link: socket error', { message: err.message });
      finish('error');
    });
    write(opts.hello);
    sock.resume();
  });
}
