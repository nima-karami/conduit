import * as z from '@conduit/protocol/zod-mini';
import { type ChannelKind, channelKind, channelName } from './channel-messages';
import type { NetworkErrorCode } from './result';
import { networkErrorCode } from './result';
import type { FrameUse } from './turns';

/** Of the serialized frame, so escaping can't push one over the relay's payload cap. */
export const CHANNEL_CHUNK_BYTES = 256 * 1024;
/** Unacknowledged data frames for each channel. */
export const CHANNEL_WINDOW = 8;
export const CHANNEL_MESSAGE_CHARS = 64 * 1024 * 1024;
const MiB = 1024 * 1024;
export const engineInputBytes = {
  rpc: 2 * MiB,
  events: 65536,
  preview: 65536,
  terminal: MiB,
  localhost: MiB,
};
// Only the transport's fixed RPC header can opt into the large file budget.
// A string nested in args cannot grant a bigger parse.
export const fileRequestHeader =
  /^\{"id":"[a-fA-F0-9-]{36}","call":"(?:writeFile|upload|pasteFiles)","args":\[/;
export const fileRequestBytes = 16 * MiB;
/** Received from one device and not yet handled, over all its connections. */
export const CHANNELS_UNFINISHED_CHARS = 128 * 1024 * 1024;
/** An empty frame takes memory too. */
const FRAME_COST = 64;
export const CHANNELS_MAX = 256;
/** Allowed either way between the clocks of two devices. */
export const CLOCK_SKEW_MS = 120_000;

const ch = z.int().check(z.positive());
const seq = z.int().check(z.positive());
export const channelFrame = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('open'),
    ch,
    kind: channelKind,
    name: z.string().check(z.maxLength(140)),
    protocol: z.literal(1),
  }),
  z.strictObject({ t: z.literal('data'), ch, seq, more: z.boolean(), body: z.string() }),
  z.strictObject({ t: z.literal('ack'), ch, seq }),
  z.strictObject({ t: z.literal('close'), ch, error: z.nullable(networkErrorCode) }),
]);
export type ChannelFrame = z.infer<typeof channelFrame>;

export class ChannelClosed extends Error {
  constructor(readonly code: NetworkErrorCode | null) {
    super(`Channel closed: ${code ?? 'done'}`);
  }
}

export interface Channel {
  readonly kind: ChannelKind;
  readonly name: string;
  /** The opener's connection epoch, the same on both sides. */
  readonly connectionId: string;
  /**
   * Settles when the other side has handled the message. Rejects with ChannelClosed. `first`: a person waits for it,
   * so the channel goes before others of its device. Within the channel the order stays.
   */
  send(body: string, first?: boolean): Promise<void>;
  /** One listener. The next message waits until it settles, which is what slows a fast sender down. */
  onMessage(listener: (body: string, tooLarge?: true) => void | Promise<void>): void;
  onClose(listener: (error: NetworkErrorCode | null) => void): void;
  close(error?: NetworkErrorCode): void;
}
/** One the other side opened, which gets only what it may have. */
export interface AcceptedChannel extends Channel {
  /** Asked after it closed, for each frame that still waits here: whether that may go to the other side. */
  mayStillSend(check: () => boolean): void;
}

const encoder = new TextEncoder();
/** Matches only half a character: with `u`, a whole pair is one code point. */
const halfCharacter = /\p{Surrogate}/u;
function* chunks(body: string): Generator<string> {
  const room = CHANNEL_CHUNK_BYTES - 256;
  let at = 0;
  do {
    let size = Math.min(room, body.length - at);
    for (;;) {
      const bytes = encoder.encode(JSON.stringify(body.slice(at, at + size))).length;
      if (bytes <= room) break;
      size = Math.max(1, Math.floor((size * room) / bytes) - 1);
    }
    // Half a character is not valid in any encoding, so the reader would refuse the whole frame.
    if (at + size < body.length && /[\ud800-\udbff]/.test(body[at + size - 1]))
      size = size > 1 ? size - 1 : 2;
    yield body.slice(at, at + size);
    at += size;
  } while (at < body.length);
}

type Outgoing = { frame: ChannelFrame & { t: 'data' }; first: boolean; done?: () => void };

class Lane implements AcceptedChannel {
  readonly #queue: Outgoing[] = [];
  readonly #flight: Outgoing[] = [];
  readonly #waiting = new Set<(error: ChannelClosed) => void>();
  readonly #closing: ((error: NetworkErrorCode | null) => void)[] = [];
  #sent = 0;
  #received = 0;
  #acknowledged = 0;
  #partial: string[] = [];
  #chars = 0;
  #bytes = 0;
  #prefix = '';
  /** What the message being received takes, and what all unfinished ones take. */
  #cost = 0;
  #held = 0;
  #tooLarge = false;
  #ready: { tooLarge: boolean; body: string; seq: number; cost: number }[] = [];
  #listener?: (body: string, tooLarge?: true) => void | Promise<void>;
  #busy = false;
  #closed: { error: NetworkErrorCode | null } | null = null;
  #mayStillSend = () => true;

  constructor(
    readonly id: number,
    readonly kind: ChannelKind,
    readonly name: string,
    private readonly post: (frame: ChannelFrame, use: FrameUse) => void,
    private readonly forget: () => void,
    /** Takes room shared with the other channels, or gives it back. False: the connection is refused. */
    private readonly hold: (cost: number) => boolean,
    private readonly refuse: () => void,
    readonly connectionId: string,
    private readonly acceptFrom?: 'client' | 'engine',
  ) {}

  send(body: string, first = false): Promise<void> {
    if (this.#closed) return Promise.reject(new ChannelClosed(this.#closed.error));
    if (body.length > CHANNEL_MESSAGE_CHARS) return Promise.reject(new ChannelClosed('limit'));
    if (halfCharacter.test(body)) return Promise.reject(new ChannelClosed('invalid'));
    return new Promise((resolve, reject) => {
      this.#waiting.add(reject);
      const parts = [...chunks(body)];
      parts.forEach((part, i) => {
        const more = i < parts.length - 1;
        this.#queue.push({
          frame: { t: 'data', ch: this.id, seq: ++this.#sent, more, body: part },
          first,
          done: more
            ? undefined
            : () => {
                this.#waiting.delete(reject);
                resolve();
              },
        });
      });
      this.#pump();
    });
  }

  #pump() {
    while (!this.#closed && this.#flight.length < CHANNEL_WINDOW) {
      const next = this.#queue.shift();
      if (!next) return;
      this.#flight.push(next);
      this.post(next.frame, { kind: this.kind, first: next.first });
    }
  }

  acknowledged(seq: number) {
    const last = this.#flight.at(-1)?.frame.seq ?? 0;
    if (seq > last) return this.close('invalid');
    while (this.#flight.length && this.#flight[0].frame.seq <= seq) this.#flight.shift()?.done?.();
    this.#pump();
  }

  received(frame: ChannelFrame & { t: 'data' }) {
    if (this.#closed) return;
    if (frame.seq !== this.#received + 1) return this.close('invalid');
    // Only a sender that ignores the window gets past it, so this isn't one slow channel.
    if (frame.seq - this.#acknowledged > CHANNEL_WINDOW) return this.refuse();
    this.#received = frame.seq;
    if (!this.#tooLarge) {
      const workbench =
        this.acceptFrom === 'client' && this.kind === 'rpc' && this.name === 'workbench';
      const size = this.acceptFrom ? encoder.encode(frame.body).length : frame.body.length;
      this.#chars += frame.body.length;
      this.#bytes += size;
      if (workbench && this.#prefix.length < 128)
        this.#prefix += frame.body.slice(0, 128 - this.#prefix.length);
      const limit =
        workbench && fileRequestHeader.test(this.#prefix)
          ? fileRequestBytes
          : engineInputBytes[this.kind];
      let cost = size + FRAME_COST;
      if (this.#chars > CHANNEL_MESSAGE_CHARS || (this.acceptFrom && this.#bytes > limit)) {
        if (!workbench) return this.close('limit');
        // Keep just the call id or post type. Later parts still need acknowledgements.
        this.#tooLarge = true;
        this.#partial = [this.#prefix];
        cost = encoder.encode(this.#prefix).length + FRAME_COST - this.#cost;
      } else this.#partial.push(frame.body);
      this.#cost += cost;
      this.#held += cost;
      if (!this.hold(cost)) return;
    }
    if (frame.more) {
      // An ack covers every frame before it, so it waits for the messages before this one.
      if (!this.#busy && !this.#ready.length) this.#acknowledge(frame.seq);
      return;
    }
    this.#ready.push({
      tooLarge: this.#tooLarge,
      body: this.#partial.join(''),
      seq: frame.seq,
      cost: this.#cost,
    });
    this.#partial = [];
    this.#tooLarge = false;
    this.#chars = 0;
    this.#bytes = 0;
    this.#prefix = '';
    this.#cost = 0;
    void this.#deliver();
  }

  #acknowledge(seq: number) {
    this.#acknowledged = seq;
    this.post({ t: 'ack', ch: this.id, seq }, this);
  }

  async #deliver() {
    if (this.#busy || !this.#listener) return;
    this.#busy = true;
    try {
      for (let next = this.#ready.shift(); next; next = this.#ready.shift()) {
        if (next.tooLarge) await this.#listener(next.body, true);
        else await this.#listener(next.body);
        if (this.#closed) return;
        this.#held -= next.cost;
        this.hold(-next.cost);
        // With nothing else waiting, this also covers the parts of the next message that came meanwhile.
        this.#acknowledge(this.#ready.length ? next.seq : this.#received);
      }
    } catch {
      // The other side learns of a listener's failure as a closed channel; it never sees the reason.
      this.close('invalid');
    } finally {
      this.#busy = false;
    }
  }

  onMessage(listener: (body: string, tooLarge?: true) => void | Promise<void>) {
    this.#listener = listener;
    void this.#deliver();
  }

  onClose(listener: (error: NetworkErrorCode | null) => void) {
    if (this.#closed) listener(this.#closed.error);
    else this.#closing.push(listener);
  }

  mayStillSend(check: () => boolean) {
    this.#mayStillSend = check;
  }

  close(error?: NetworkErrorCode) {
    if (this.#closed) return;
    const mayGo = () => this.#mayStillSend();
    this.post({ t: 'close', ch: this.id, error: error ?? null }, { kind: this.kind, mayGo });
    this.end(error ?? null);
  }

  end(error: NetworkErrorCode | null) {
    if (this.#closed) return;
    this.#closed = { error };
    this.#queue.length = 0;
    this.#flight.length = 0;
    this.#ready = [];
    this.#partial = [];
    this.forget();
    this.hold(-this.#held);
    this.#held = 0;
    for (const reject of this.#waiting) reject(new ChannelClosed(error));
    this.#waiting.clear();
    for (const listener of this.#closing) listener(error);
  }
}

export interface Channels {
  open(kind: ChannelKind, name: string): Channel;
  receive(frame: unknown): void;
  /**
   * The connection is gone. Nothing unacknowledged is sent again on the next one. Returns the highest channel
   * number heard of, which the other side needs for `restarted` if the two find each other again.
   */
  lost(): number;
  /** The other side called `lost`. Ends what it ended, and keeps channels opened since. */
  restarted(highest: number): void;
  /** Something was lost on a connection that still works: ends every channel and tells the other side. */
  reset(error: NetworkErrorCode): void;
}

/**
 * Channels between two devices for one connection. `first` is true on exactly one side (the lower device id),
 * so the two never pick the same number.
 */
export function createChannels(options: {
  first: boolean;
  post: (frame: ChannelFrame, use: FrameUse) => void;
  accept: (channel: AcceptedChannel) => void;
  /** The other side closed it: what still waits to be sent on it has no reader. */
  closedThere?: (ch: number) => void;
  /** Only the engine applies request limits. Replies can carry larger snapshots. */
  acceptFrom?: 'client' | 'engine';
  budget?: { used: number };
  /** This side's connection epoch and the other's. */
  epochs?: { mine: string; theirs: string };
}): Channels {
  const lanes = new Map<number, Lane>();
  let next = options.first ? 1 : 2;
  let highest = 0;
  const budget = options.budget ?? { used: 0 };
  let refused = false;
  /** Nothing more is taken from this connection. Those of other devices have their own room. */
  const refuseAll = () => {
    refused = true;
    for (const lane of [...lanes.values()]) lane.close('limit');
  };
  const hold = (cost: number) => {
    budget.used += cost;
    if (budget.used > CHANNELS_UNFINISHED_CHARS && !refused) refuseAll();
    return !refused;
  };
  const add = (
    id: number,
    kind: ChannelKind,
    name: string,
    opener: string,
    from?: 'client' | 'engine',
  ) => {
    const lane = new Lane(
      id,
      kind,
      name,
      options.post,
      () => lanes.delete(id),
      hold,
      refuseAll,
      opener,
      from,
    );
    lanes.set(id, lane);
    return lane;
  };
  return {
    open(kind, name) {
      if (refused || lanes.size >= CHANNELS_MAX) throw new ChannelClosed('limit');
      channelName[kind].parse(name);
      const id = next;
      next += 2;
      options.post({ t: 'open', ch: id, kind, name, protocol: 1 }, { kind });
      return add(id, kind, name, options.epochs?.mine ?? '');
    },
    receive(input) {
      const parsed = channelFrame.safeParse(input);
      if (!parsed.success) return;
      const frame = parsed.data;
      if (frame.t === 'open') {
        const theirs = (frame.ch % 2 === 1) !== options.first;
        const refuse = (error: NetworkErrorCode) =>
          options.post({ t: 'close', ch: frame.ch, error }, frame);
        if (!theirs || frame.ch <= highest) return;
        highest = frame.ch;
        // Both sides can fill the last places at once, but neither may open more than the limit alone.
        const opened = [...lanes.keys()].filter((ch) => ch % 2 === frame.ch % 2).length;
        if (opened >= CHANNELS_MAX) refuseAll();
        if (refused || lanes.size >= CHANNELS_MAX) return refuse('limit');
        if (!channelName[frame.kind].safeParse(frame.name).success) return refuse('invalid');
        const opener = options.epochs?.theirs ?? '';
        options.accept(add(frame.ch, frame.kind, frame.name, opener, options.acceptFrom));
        return;
      }
      if (frame.t === 'close') options.closedThere?.(frame.ch);
      const lane = lanes.get(frame.ch);
      if (!lane) {
        // Its `open` was lost, or it ended here. Without an answer the sender would wait forever.
        if (frame.t === 'data' && !refused)
          options.post({ t: 'close', ch: frame.ch, error: 'machine_offline' }, { kind: 'rpc' });
        return;
      }
      if (frame.t === 'data') lane.received(frame);
      else if (frame.t === 'ack') lane.acknowledged(frame.seq);
      else lane.end(frame.error);
    },
    lost() {
      for (const lane of [...lanes.values()]) lane.end('machine_offline');
      return highest;
    },
    restarted(theirHighest) {
      for (const [ch, lane] of [...lanes]) {
        const ours = (ch % 2 === 1) === options.first;
        if (!ours || ch <= theirHighest) lane.end('machine_offline');
      }
    },
    reset(error) {
      for (const lane of [...lanes.values()]) lane.close(error);
    },
  };
}
