import type { ChannelFrame } from './channel';
import type { ChannelKind } from './channel-messages';

export type FrameUse = { kind: ChannelKind; first?: boolean };

/** Frames of a higher class that may go in a row while one of a lower class waits. */
const TERMINALS_IN_A_ROW = 8;
const FIRSTS_IN_A_ROW = 3;

type Line = {
  terminal: boolean;
  frames: { frame: ChannelFrame; first: boolean }[];
  firsts: number;
};

/**
 * What waits to be sent to one device, over all its channels. Within a channel the order stays. Confirmations go
 * first, as the other side waits for them. Then new channels in the order of their numbers, as the other side takes
 * a lower number for one that is over. Then terminals, then a channel with something a person just asked for,
 * then the others: each time one frame, the channels in turn. With n channels waiting, each sends one of its frames
 * within 36n.
 */
export function createTurns() {
  const confirmations: ChannelFrame[] = [];
  const opens: ChannelFrame[] = [];
  /** Whose turn it is comes first. */
  const lines = new Map<number, Line>();
  let size = 0;
  let terminals = 0;
  let firsts = 0;

  function choose(): [number, Line] | undefined {
    const all = [...lines];
    const terminal = all.find(([, line]) => line.terminal);
    const others = all.filter(([, line]) => !line.terminal);
    if (terminal && (!others.length || terminals < TERMINALS_IN_A_ROW)) {
      terminals = others.length ? terminals + 1 : 0;
      return terminal;
    }
    terminals = 0;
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
    add(frame: ChannelFrame, { kind, first = false }: FrameUse) {
      size += 1;
      if (frame.t === 'ack') {
        confirmations.push(frame);
        return;
      }
      if (frame.t === 'open') {
        const later = opens.findIndex((one) => one.ch > frame.ch);
        opens.splice(later < 0 ? opens.length : later, 0, frame);
        return;
      }
      const line = lines.get(frame.ch) ?? { terminal: kind === 'terminal', frames: [], firsts: 0 };
      // Closed for a reason, such as access that ended: nothing more may leave. Its senders were told so.
      if (frame.t === 'close' && frame.error) {
        size -= line.frames.length;
        line.frames = [];
        line.firsts = 0;
      }
      line.frames.push({ frame, first });
      if (first) line.firsts += 1;
      lines.set(frame.ch, line);
    },
    next(): ChannelFrame | undefined {
      const small = confirmations.shift() ?? opens.shift();
      if (small) {
        size -= 1;
        return small;
      }
      const chosen = choose();
      const next = chosen?.[1].frames.shift();
      if (!chosen || !next) return;
      const [ch, line] = chosen;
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
