import { describe, expect, it } from 'vitest';
import type { Priority, StoredMessage } from '../../../packages/workspace/conduit-mcp/types';
import type { SubmitOutcome } from '../sessions/pty-writer';
import type { GateVerdict } from './notice-gate';
import { composeNotice, composeUnreadBanner } from './notice-text';
import {
  type AttentionRaise,
  bannerCandidates,
  createNotifier,
  MIDTURN_DEBOUNCE_MS,
  type NotifierSession,
  QUEUED_NOTICE_STALE_MS,
} from './notifier';

const H = 'codex-2';
const S = 's2';

function harness(opts: { rearmAll?: boolean; queues?: boolean } = {}) {
  const msgs: StoredMessage[] = [];
  let t = Date.UTC(2026, 9, 25, 1, 0, 0);
  const session: NotifierSession = {
    sessionId: S,
    handle: H,
    busy: false,
    queues: opts.queues ?? false,
  };
  let gate: GateVerdict = { open: true };
  let outcome: SubmitOutcome = 'submitted';
  let submitDelay: Promise<void> | null = null;
  const submits: string[] = [];
  const raises: AttentionRaise[] = [];
  const marked: string[][] = [];
  let n = 0;

  const add = (
    priority: Priority,
    status: 'queued' | 'noticed' = 'queued',
    noticeCount = 0,
    sentMs = t,
  ) => {
    n += 1;
    const m: StoredMessage = {
      messageId: `m_${n}`,
      threadId: 't_1',
      from: 'claude-1',
      to: [H],
      subject: '',
      kind: 'inform',
      priority,
      sentAt: new Date(sentMs).toISOString(),
      body: 'secret peer text',
      attachments: [],
      recipients: { [H]: { status, noticeCount, updatedAt: '' } },
      expired: false,
    };
    msgs.push(m);
    return m;
  };
  const read = (m: StoredMessage) => {
    m.recipients[H] = { ...m.recipients[H], status: 'read' };
  };

  const notifier = createNotifier(
    {
      sessions: () => [session],
      pending: (h) =>
        msgs.filter((m) => {
          const s = m.recipients[h]?.status;
          return s === 'queued' || s === 'noticed';
        }),
      precheck: async () => gate,
      submit: async (_id, text, onFinal) => {
        submits.push(text);
        if (submitDelay) await submitDelay;
        await onFinal?.(outcome);
        return outcome;
      },
      markNoticed: async (h, ids) => {
        marked.push(ids);
        for (const m of msgs) {
          if (!ids.includes(m.messageId)) continue;
          const r = m.recipients[h];
          m.recipients[h] = {
            ...r,
            status: 'noticed',
            noticeCount: r.noticeCount + 1,
            updatedAt: new Date(t).toISOString(),
          };
        }
      },
      raise: (item) => raises.push(item),
      now: () => t,
    },
    { rearmAll: opts.rearmAll ?? false },
  );

  return {
    notifier,
    session,
    add,
    advance: (ms: number) => {
      t += ms;
    },
    read,
    submits,
    raises,
    marked,
    setGate: (g: GateVerdict) => {
      gate = g;
    },
    setOutcome: (o: SubmitOutcome) => {
      outcome = o;
    },
    holdSubmit: () => {
      let release = () => {};
      submitDelay = new Promise<void>((r) => {
        release = r;
      });
      return () => {
        submitDelay = null;
        release();
      };
    },
    /** A busy→idle cycle across two ticks. */
    cycle: async () => {
      session.busy = true;
      await notifier.tick();
      session.busy = false;
      await notifier.tick();
    },
  };
}

const CLOSED: GateVerdict = { open: false, reason: 'busy' };

describe('createNotifier', () => {
  it('two sends while closed → one notice when open', async () => {
    const h = harness();
    h.setGate(CLOSED);
    const a = h.add('normal');
    const b = h.add('normal');
    await h.notifier.tick();
    h.setGate({ open: true });
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toEqual([composeNotice(false)]);
    expect(h.marked).toEqual([[a.messageId, b.messageId]]);
  });

  it('precheck closed → no submit', async () => {
    const h = harness();
    h.setGate(CLOSED);
    h.add('normal');
    await h.notifier.tick();
    expect(h.submits).toEqual([]);
    expect(h.raises).toEqual([]);
  });

  it('gate-closed outcome (closed in the slot) → stays due, no raise', async () => {
    const h = harness();
    h.add('urgent');
    h.setOutcome('gate-closed');
    await h.notifier.tick();
    expect(h.marked).toEqual([]);
    expect(h.raises).toEqual([]);
    h.setOutcome('submitted');
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
    expect(h.marked).toHaveLength(1);
  });

  it('fyi alone never notices; fyi rides the next notice and is marked noticed', async () => {
    const h = harness();
    const f = h.add('fyi');
    await h.notifier.tick();
    expect(h.submits).toEqual([]);
    const m = h.add('normal');
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    expect(h.marked).toEqual([[f.messageId, m.messageId]]);
  });

  it('urgent while closed raises urgent-waiting once', async () => {
    const h = harness();
    h.setGate(CLOSED);
    const u = h.add('urgent');
    h.add('normal');
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.raises).toEqual([{ kind: 'urgent-waiting', handle: H, messageId: u.messageId }]);
  });

  it('urgent text when any pending urgent', async () => {
    const h = harness();
    h.add('fyi');
    h.add('urgent');
    await h.notifier.tick();
    expect(h.submits).toEqual([composeNotice(true)]);
    expect(h.submits[0]).not.toContain('secret');
  });

  it('withheld → unsent-notice, nothing marked', async () => {
    const h = harness();
    h.add('normal');
    h.setOutcome('withheld');
    await h.notifier.tick();
    expect(h.raises).toEqual([{ kind: 'unsent-notice', handle: H, urgent: false }]);
    expect(h.marked).toEqual([]);
  });

  it.each(['generation-changed', 'no-pty', 'write-failed'] as const)(
    '%s → stays due, nothing raised',
    async (o) => {
      const h = harness();
      h.add('normal');
      h.setOutcome(o);
      await h.notifier.tick();
      expect(h.marked).toEqual([]);
      expect(h.raises).toEqual([]);
      h.setOutcome('submitted');
      await h.notifier.tick();
      expect(h.marked).toHaveLength(1);
    },
  );

  it('a noticed message is not due again without a busy→idle cycle', async () => {
    const h = harness();
    h.add('normal');
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
  });

  it('busy→idle after notice, still unread → re-notice once', async () => {
    const h = harness();
    const m = h.add('normal');
    await h.notifier.tick();
    await h.cycle();
    expect(h.submits).toHaveLength(2);
    expect(m.recipients[H].noticeCount).toBe(2);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
  });

  it('a message read after its notice is not re-noticed', async () => {
    const h = harness();
    const m = h.add('normal');
    await h.notifier.tick();
    h.read(m);
    await h.cycle();
    expect(h.submits).toHaveLength(1);
  });

  it('a second cycle unread → unread-after-renotice once, never due again', async () => {
    const h = harness();
    const m = h.add('normal');
    await h.notifier.tick();
    await h.cycle();
    await h.cycle();
    await h.cycle();
    expect(h.submits).toHaveLength(2);
    expect(h.raises).toEqual([
      { kind: 'unread-after-renotice', handle: H, messageId: m.messageId },
    ]);
  });

  it('per-message state is dropped once the message leaves pending', async () => {
    const h = harness();
    h.setGate(CLOSED);
    const a = h.add('urgent');
    const b = h.add('normal', 'noticed', 1);
    await h.notifier.tick();
    await h.cycle();
    expect(h.notifier.trackedIds()).toBe(2);
    h.read(a);
    h.read(b);
    await h.notifier.tick();
    expect(h.notifier.trackedIds()).toBe(0);
  });

  it('drops tracked messages when their session is forgotten', async () => {
    const h = harness();
    h.setGate(CLOSED);
    h.add('urgent');
    await h.notifier.tick();
    expect(h.notifier.trackedIds()).toBe(1);
    h.notifier.forget(S);
    expect(h.notifier.trackedIds()).toBe(0);
  });

  it('rearmAll arms noticed pending', async () => {
    const plain = harness();
    plain.add('normal', 'noticed', 1);
    await plain.notifier.tick();
    expect(plain.submits).toEqual([]);

    const h = harness({ rearmAll: true });
    h.add('normal', 'noticed', 1);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
  });

  it('queue mode: a burst inside 1 s gives one notice', async () => {
    const h = harness({ queues: true });
    const a = h.add('normal');
    h.advance(500);
    const b = h.add('normal');
    await h.notifier.tick();
    expect(h.submits).toEqual([]);
    h.advance(500);
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toEqual([composeNotice(false)]);
    expect(h.marked).toEqual([[a.messageId, b.messageId]]);
  });

  it('queue mode: no second notice while a noticed message is unread', async () => {
    const h = harness({ queues: true });
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
  });

  it('queue mode: after read, a new message notices again', async () => {
    const h = harness({ queues: true });
    const a = h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    h.read(a);
    const b = h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
    expect(h.marked[1]).toEqual([b.messageId]);
  });

  it('the idle edge of the turn a notice was queued into does not re-arm', async () => {
    const h = harness({ queues: true });
    h.session.busy = true;
    const m = h.add('normal');
    await h.notifier.tick();
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    h.session.busy = false;
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    expect(m.recipients[H].noticeCount).toBe(1);
  });

  it('queue mode: urgent arriving while a normal notice is outstanding still gets its own notice', async () => {
    const h = harness({ queues: true });
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    const u = h.add('urgent');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    expect(h.submits).toEqual([composeNotice(false), composeNotice(true)]);
    expect(h.marked[1]).toContain(u.messageId);
  });

  it('queue mode: urgent held by a closed gate while a notice is outstanding raises urgent-waiting', async () => {
    const h = harness({ queues: true });
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    h.setGate(CLOSED);
    const u = h.add('urgent');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    expect(h.raises).toEqual([{ kind: 'urgent-waiting', handle: H, messageId: u.messageId }]);
  });

  it('queue mode: busy rising after the notice then idle re-arms and notices again', async () => {
    const h = harness({ queues: true });
    const m = h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    h.advance(1);
    h.session.busy = true;
    await h.notifier.tick();
    h.session.busy = false;
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
    expect(m.recipients[H].noticeCount).toBe(2);
  });

  it('queue mode: unread 5 min → re-notice once, then escalate', async () => {
    const h = harness({ queues: true });
    const m = h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    h.advance(QUEUED_NOTICE_STALE_MS - 1);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(1);
    h.advance(1);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
    expect(m.recipients[H].noticeCount).toBe(2);
    h.advance(QUEUED_NOTICE_STALE_MS);
    await h.notifier.tick();
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
    expect(h.raises).toEqual([
      { kind: 'unread-after-renotice', handle: H, messageId: m.messageId },
    ]);
  });

  it('hold mode unchanged: busy→idle re-notice', async () => {
    const h = harness({ queues: false });
    const m = h.add('normal');
    await h.notifier.tick();
    await h.cycle();
    expect(h.submits).toHaveLength(2);
    expect(m.recipients[H].noticeCount).toBe(2);
    h.advance(QUEUED_NOTICE_STALE_MS);
    await h.notifier.tick();
    expect(h.submits).toHaveLength(2);
  });

  it('no overlapping ticks per session', async () => {
    const h = harness();
    h.add('normal');
    const release = h.holdSubmit();
    const first = h.notifier.tick();
    await new Promise((r) => setTimeout(r, 0));
    const second = h.notifier.tick();
    await new Promise((r) => setTimeout(r, 0));
    release();
    await Promise.all([first, second]);
    expect(h.submits).toHaveLength(1);
  });
});

describe('in-band unread banner (CON-153)', () => {
  it('names counts and sender handles only, never message text', () => {
    const h = harness();
    const a = h.add('urgent');
    const b = h.add('normal');
    const text = composeUnreadBanner(bannerCandidates([a, b]));
    expect(text).toBe('[conduit] 2 unread messages (1 urgent) from claude-1. Call read_inbox.');
    expect(text).not.toContain('secret');
  });

  it('omits the urgent part at zero and uses the singular for one message', () => {
    const h = harness();
    const b = h.add('normal');
    expect(composeUnreadBanner(bannerCandidates([b]))).toBe(
      '[conduit] 1 unread message from claude-1. Call read_inbox.',
    );
  });

  it('lists at most five sender handles, then the rest as a count', () => {
    const h = harness();
    const ms = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((from) => ({ ...h.add('normal'), from }));
    expect(composeUnreadBanner(bannerCandidates(ms))).toBe(
      '[conduit] 7 unread messages from a, b, c, d, e and 2 more. Call read_inbox.',
    );
  });

  it('fyi is not announced; an unread message stays announced after a notice noticed it', () => {
    const h = harness();
    const f = h.add('fyi');
    const n = h.add('normal', 'noticed', 1);
    expect(bannerCandidates([f, n])).toEqual([n]);
    expect(composeUnreadBanner([])).toBeNull();
  });

  it('a banner does not stop the typed notice: an unread message is still typed when the gate opens', async () => {
    const h = harness();
    h.setGate(CLOSED);
    const a = h.add('normal');
    await h.notifier.tick();
    expect(composeUnreadBanner(bannerCandidates([a]))).not.toBeNull();
    h.setGate({ open: true });
    await h.notifier.tick();
    expect(h.submits).toEqual([composeNotice(false)]);
    expect(h.marked).toEqual([[a.messageId]]);
  });
});

describe('a dismissed unsent notice', () => {
  const unsent = (h: ReturnType<typeof harness>) =>
    h.raises.filter((r) => r.kind === 'unsent-notice').length;

  it('covers the messages its notice was about, not what came after', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('normal');
    await h.notifier.tick();
    h.add('urgent');
    h.notifier.dismissUnsent(S, H);
    await h.notifier.tick();
    expect(unsent(h)).toBe(2);
  });

  it('stays away for those messages, and returns for a later one', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('normal');
    await h.notifier.tick();
    h.notifier.dismissUnsent(S, H);
    await h.notifier.tick();
    expect(unsent(h)).toBe(1);
    h.add('normal');
    await h.notifier.tick();
    expect(unsent(h)).toBe(2);
  });

  it('does not cover a message that came while it stood', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('normal');
    await h.notifier.tick();
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    const before = unsent(h);
    h.notifier.dismissUnsent(S, H);
    await h.notifier.tick();
    expect(unsent(h)).toBe(before + 1);
  });

  it('never covers an urgent message', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('urgent');
    await h.notifier.tick();
    h.notifier.dismissUnsent(S, H);
    await h.notifier.tick();
    expect(unsent(h)).toBe(2);
  });
});

describe('a notice that was not sent, and what it covers', () => {
  const unsent = (h: ReturnType<typeof harness>) =>
    h.raises.filter((r) => r.kind === 'unsent-notice');

  it('says that it covers an urgent message', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('urgent');
    await h.notifier.tick();
    expect(unsent(h)).toMatchObject([{ urgent: true }]);
  });

  it('starts over once the item went away by typing', async () => {
    const h = harness();
    h.setOutcome('withheld');
    h.add('normal');
    await h.notifier.tick();
    h.notifier.noticeGone(H);
    h.add('normal');
    h.advance(MIDTURN_DEBOUNCE_MS);
    await h.notifier.tick();
    const before = unsent(h).length;
    h.notifier.dismissUnsent(S, H);
    await h.notifier.tick();
    // The second message is one the new item was raised about, so dismissing covers it.
    expect(unsent(h)).toHaveLength(before);
  });
});
