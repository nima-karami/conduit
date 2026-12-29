import type { ChannelFrame } from './channel';
import type { ChannelKind } from './channel-messages';
import type { NetworkErrorCode } from './result';

export type FrameUse = {
  kind: ChannelKind;
  first?: boolean;
  /** Of a close: whether what waits before it may still go. Asked when each frame leaves. */
  mayGo?: () => boolean;
};
/** Closed with one of these, a channel sends nothing more. With any other, such as a session that ended, it does. */
const ENDS_ACCESS: ReadonlySet<NetworkErrorCode> = new Set([
  'no_access',
  'remote_off',
  'signed_out',
  'stale',
]);

/** Frames of a higher class that may go in a row while one of a lower class waits. */
const URGENT_IN_A_ROW = 8;
const SMALL_IN_A_ROW = 3;
const FIRSTS_IN_A_ROW = 3;

type Line = {
  terminal: boolean;
  frames: { frame: ChannelFrame; first: boolean }[];
  firsts: number;
  /** Set once its close waits, which is the last of it. */
  mayGo?: () => boolean;
};

/**
 * What waits to be sent to one device, over all its channels. Within a channel the order stays. Confirmations and new
 * channels go first, as the other side waits for them, then terminals, then a channel with something a person just
 * asked for, then the others: each time one frame, the channels in turn. New channels go in the order of their
 * numbers, as the other side takes a lower number for one that is over.
 *
 * None of these may wait for ever, as confirmations and terminals can come without end. With n of its own kind waiting,
 * a confirmation or a new channel leaves within 3n frames, a terminal sends one of its frames within 5n, and any other
 * channel within 36n if none of these places is kept for what is small. What a new channel says counts from when that
 * channel has left.
 */
export function createTurns() {
  const confirmations: ChannelFrame[] = [];
  const opens: ChannelFrame[] = [];
  /** Whose turn it is comes first. */
  const lines = new Map<number, Line>();
  let size = 0;
  let urgents = 0;
  let smalls = 0;
  let firsts = 0;
  let openedLast = false;

  function small(): ChannelFrame | undefined {
    openedLast = !confirmations.length || !openedLast;
    return (openedLast ? opens.shift() : undefined) ?? confirmations.shift() ?? opens.shift();
  }
  /** The channel whose turn it is, or undefined when it is that of a confirmation or a new channel. */
  function choose(kept: boolean): [number, Line] | undefined {
    // The other side takes nothing on a channel that it doesn't know yet.
    const all = [...lines].filter(([ch]) => !opens.some((open) => open.ch === ch));
    const terminal = all.find(([, line]) => line.terminal);
    const others = all.filter(([, line]) => !line.terminal);
    const smallWaits = confirmations.length + opens.length > 0;
    if ((terminal || smallWaits) && (kept || !others.length || urgents < URGENT_IN_A_ROW)) {
      // Those behind a large frame on a slow line don't count, or the next large one would go before a key again.
      if (!kept) urgents = others.length ? urgents + 1 : 0;
      const goes = !smallWaits || smalls >= SMALL_IN_A_ROW;
      smalls = goes || !terminal ? 0 : smalls + 1;
      return goes ? terminal : undefined;
    }
    if (kept) return;
    urgents = 0;
    const first = others.find(([, line]) => line.firsts > 0);
    if (first && firsts < FIRSTS_IN_A_ROW) {
      firsts += 1;
      return first;
    }
    firsts = 0;
    return others[0];
  }

  return {
    get size() {
      return size;
    },
    /** Something small waits that others wait for: a confirmation, a new channel or what a terminal says. */
    get urgent() {
      return (
        confirmations.length + opens.length > 0 || [...lines.values()].some((line) => line.terminal)
      );
    },
    add(frame: ChannelFrame, { kind, first = false, mayGo = () => true }: FrameUse) {
      if (frame.t === 'ack') {
        // It covers all before it, so each channel has at most one that waits, in the place of its oldest.
        const waits = confirmations.findIndex((one) => one.ch === frame.ch);
        if (waits >= 0) confirmations[waits] = frame;
        else {
          size += 1;
          confirmations.push(frame);
        }
        return;
      }
      if (frame.t === 'open') {
        size += 1;
        const later = opens.findIndex((one) => one.ch > frame.ch);
        opens.splice(later < 0 ? opens.length : later, 0, frame);
        return;
      }
      const line = lines.get(frame.ch) ?? { terminal: kind === 'terminal', frames: [], firsts: 0 };
      if (frame.t === 'close') {
        // The other side may answer what it sent before it knew. That is about a channel that is over.
        if (line.mayGo) return;
        line.mayGo = frame.error && ENDS_ACCESS.has(frame.error) ? () => false : mayGo;
      }
      size += 1;
      line.frames.push({ frame, first });
      if (first) line.firsts += 1;
      lines.set(frame.ch, line);
    },
    /** The other side is done with this channel, so nobody there takes what waits. */
    drop(ch: number) {
      size -= lines.get(ch)?.frames.length ?? 0;
      lines.delete(ch);
    },
    /** `kept`: the place is only for what is `urgent`, so that a key needn't wait behind files. */
    next(kept = false): ChannelFrame | undefined {
      const chosen = choose(kept);
      if (!chosen) {
        const next = small();
        if (next) size -= 1;
        return next;
      }
      const [ch, line] = chosen;
      if (line.mayGo && !line.mayGo()) {
        size -= line.frames.length - 1;
        line.frames = line.frames.slice(-1);
        line.firsts = 0;
      }
      if (line.frames[0]?.frame.t === 'close') {
        // Or the other side would take what arrived for lost. No more come once a channel is closed.
        const taken = confirmations.findIndex((frame) => frame.ch === ch);
        if (taken >= 0) {
          size -= 1;
          return confirmations.splice(taken, 1)[0];
        }
      }
      const next = line.frames.shift();
      if (!next) return;
      size -= 1;
      if (next.first) line.firsts -= 1;
      // To the end: the others have their turn before it.
      lines.delete(ch);
      if (line.frames.length) lines.set(ch, line);
      return next.frame;
    },
  };
}
export type Turns = ReturnType<typeof createTurns>;
