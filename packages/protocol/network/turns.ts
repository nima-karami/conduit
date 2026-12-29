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

/** So much a terminal may say at once and still be small. Seven of these before a key are little, also on a slow line. */
const SMALL_CHARS = 2048;
/** Small frames that may go in a row while a terminal waits that prints much. */
const SMALL_IN_A_ROW = 8;
/** What may go while a file waits: about as much as one of its frames, and at most eight frames. */
const PASSED_CHARS = 64 * 1024;
const PASSED_FRAMES = 8;
/** Frames of what a person just asked for that may go in a row while another file waits. */
const FIRSTS_IN_A_ROW = 3;

type Line = {
  terminal: boolean;
  frames: { frame: ChannelFrame; first: boolean }[];
  firsts: number;
  /** Set once its close waits, which is the last of it. */
  mayGo?: () => boolean;
};

/** `large`: it takes the line for a while, so it waits until the line is free. */
export type Turn = { frame: ChannelFrame; large: boolean };

const isSmall = ({ terminal, frames: [head] }: Line) =>
  terminal && (head.frame.t !== 'data' || head.frame.body.length <= SMALL_CHARS);

/**
 * What waits to be sent to one device, over all its channels. Within a channel the order stays, and channels of one
 * class take turns, one frame each. New channels go in the order of their numbers, as the other side takes a lower
 * number for one that is over.
 *
 * What is small goes first, also while a large frame fills the line: confirmations and new channels, as the other side
 * waits for them, and what a terminal says in few words, such as a key. All else is large: a terminal that prints much,
 * and every other channel, where the ones with something a person just asked for go first.
 *
 * Each of these can come without end, so none may hold back another for ever. With n of its own kind waiting, one goes
 * within so many places: a confirmation or a new channel 7n, a small frame of a terminal 5n. A large one goes only in a
 * place that isn't `kept`, of which there is one whenever no large one is on its way. Of those, a terminal needs 11n. A
 * channel with something asked for needs 12n and any other 36n, where n counts all channels that aren't terminals. What
 * a new channel says counts from when that channel has left.
 */
export function createTurns() {
  const confirmations: ChannelFrame[] = [];
  const opens: ChannelFrame[] = [];
  /** Whose turn it is comes first. */
  const lines = new Map<number, Line>();
  let size = 0;
  let smalls = 0;
  let newsLast = false;
  let passed = 0;
  let firsts = 0;
  let openedLast = false;

  function confirmationOrOpen(): ChannelFrame | undefined {
    openedLast = !confirmations.length || !openedLast;
    return (openedLast ? opens.shift() : undefined) ?? confirmations.shift() ?? opens.shift();
  }
  /** The channel whose turn it is, or undefined when it is that of a confirmation or a new channel, or of nobody. */
  function choose(kept: boolean): [number, Line] | undefined {
    // The other side takes nothing on a channel that it doesn't know yet.
    const all = [...lines].filter(([ch]) => !opens.some((open) => open.ch === ch));
    const small = all.find(([, line]) => isSmall(line));
    const printing = all.find(([, line]) => line.terminal && !isSmall(line));
    const files = all.filter(([, line]) => !line.terminal);
    const newsWaits = confirmations.length + opens.length > 0;
    // Those behind a large frame on a slow line don't count, or the next large one would go before a key again.
    const pass = (length: number) => {
      if (kept) return;
      passed = files.length ? passed + Math.max(length, PASSED_CHARS / PASSED_FRAMES) : 0;
    };
    if (kept || !files.length || passed < PASSED_CHARS) {
      if ((small || newsWaits) && (kept || !printing || smalls < SMALL_IN_A_ROW)) {
        if (!kept) smalls = printing ? smalls + 1 : 0;
        pass(0);
        newsLast = newsWaits && (!small || !newsLast);
        return newsLast ? undefined : small;
      }
      if (kept) return;
      if (printing) {
        smalls = 0;
        const [{ frame }] = printing[1].frames;
        pass(frame.t === 'data' ? frame.body.length : 0);
        return printing;
      }
    }
    passed = 0;
    const first = files.find(([, line]) => line.firsts > 0);
    if (first && firsts < FIRSTS_IN_A_ROW) {
      firsts += 1;
      return first;
    }
    firsts = 0;
    return files[0];
  }

  return {
    get size() {
      return size;
    },
    /** Something small waits. */
    get urgent() {
      return confirmations.length + opens.length > 0 || [...lines.values()].some(isSmall);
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
    /** `kept`: the place is only for what is small, so nothing may go although something waits. */
    next(kept: boolean): Turn | undefined {
      const chosen = choose(kept);
      if (!chosen) {
        // Nobody's turn: a kept place, and all that waits is large.
        const frame = confirmationOrOpen();
        if (!frame) return;
        size -= 1;
        return { frame, large: false };
      }
      const [ch, line] = chosen;
      const large = !isSmall(line);
      if (line.mayGo && !line.mayGo()) {
        size -= line.frames.length - 1;
        line.frames = line.frames.slice(-1);
        line.firsts = 0;
      }
      if (line.frames[0].frame.t === 'close') {
        // Or the other side would take what arrived for lost. No more come once a channel is closed.
        const taken = confirmations.findIndex((frame) => frame.ch === ch);
        if (taken >= 0) {
          size -= 1;
          return { frame: confirmations.splice(taken, 1)[0], large: false };
        }
      }
      const next = line.frames.shift();
      if (!next) return;
      size -= 1;
      if (next.first) line.firsts -= 1;
      // To the end: the others have their turn before it.
      lines.delete(ch);
      if (line.frames.length) lines.set(ch, line);
      return { frame: next.frame, large };
    },
  };
}
export type Turns = ReturnType<typeof createTurns>;
