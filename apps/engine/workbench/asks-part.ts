import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { PolicyTarget } from '@conduit/workspace/conduit-mcp/policy-types';
import type { AskAnswer } from '@conduit/workspace/conduit-mcp/ui-types';
import type { PendingAsk } from '@conduit/workspace/contracts/server-protocol';
import { isInsideAnyRealRoot } from '@conduit/workspace/path-guard';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import { askFor } from './ask-for';
import type { AskNews } from './asks';
import { type ClientPart, parsed, typeOf } from './part';

const askAnswer = z.strictObject({
  type: z.literal('mcp:askAnswer'),
  askId: z.string(),
  answer: z.enum(['approve', 'deny', 'always']) satisfies z.ZodType<AskAnswer>,
});

export interface AsksDeps {
  /** False when another answer was first, or the agent waits no longer. */
  answerAsk(askId: string, answer: AskAnswer, who: Principal): Promise<boolean>;
  /** What the request acts on. Null when nothing waits under that id. */
  askTargets(askId: string): readonly PolicyTarget[] | null;
}

/** What agents ask, for a person on another device, and their answers. Desktop's windows have both from the engine itself. */
export function createAsksPart(
  d: AsksDeps & {
    who: Principal;
    access: Pick<AccessCheck, 'decide'> | null;
    machine(): string | null;
    roots(): readonly string[];
    isSecret(path: string): boolean;
    pending(): readonly PendingAsk[];
    emit(message: HostToWebview): void;
    /** For what is made as it leaves: access can be taken away while it waits. */
    later(make: () => HostToWebview | null): void;
  },
) {
  /** What this client has on its screen, in the words it was given. */
  const told = new Map<string, string>();
  let waiting = false;

  function files(action: 'view' | 'answer', session: string): 'owner' | 'filtered' | null {
    const machine = d.machine();
    if (!d.access || !machine) return null;
    const answer = d.access.decide(d.who, action, { kind: 'session', machine, session });
    return answer.ok ? answer.files : null;
  }
  const sees = {
    session: (id: string) => files('view', id) !== null,
    file: (path: string) => isInsideAnyRealRoot(path, d.roots()) && !d.isSecret(path),
  };
  /** Null for who may not answer it: to them it is of no use, and it can hold what an agent types. */
  function theirs(ask: PendingAsk): PendingAsk | null {
    const may = files('answer', ask.callerSessionId);
    if (!may) return null;
    return may === 'owner' ? ask : askFor(ask, d.askTargets(ask.askId), sees);
  }

  function list(anyway: (some: boolean) => boolean = () => false): HostToWebview | null {
    const mine = d.pending().flatMap((ask) => theirs(ask) ?? []);
    const same =
      mine.length === told.size && mine.every((ask) => told.get(ask.askId) === JSON.stringify(ask));
    if (same && !anyway(mine.length > 0)) return null;
    told.clear();
    for (const ask of mine) told.set(ask.askId, JSON.stringify(ask));
    return { type: 'mcp:asksSnapshot', asks: mine };
  }

  async function answer(message: unknown) {
    const { askId, answer } = parsed(askAnswer, message);
    const waits = d.pending().find((ask) => ask.askId === askId);
    if (answer === 'always' && waits?.grantable && !theirs(waits)?.grantable) {
      d.emit({
        type: 'error',
        message: 'You can allow this only once, because it is about something not shared with you.',
      });
      // Their card closed with the answer.
      return tell({ type: 'mcp:ask', ...waits });
    }
    if (!waits || !(await d.answerAsk(askId, answer, d.who)))
      d.emit({
        type: 'error',
        message: 'Your answer came too late: this request was already answered or has ended.',
      });
  }
  function tell(news: AskNews) {
    d.later(() => {
      if (news.type === 'mcp:askClosed') return told.delete(news.askId) ? news : null;
      const { type, ...ask } = news;
      const mine = theirs(ask);
      if (!mine) return null;
      told.set(mine.askId, JSON.stringify(mine));
      return { type, ...mine };
    });
  }
  const part: ClientPart = {
    post: (message) => (typeOf(message) === 'mcp:askAnswer' ? answer(message) : null),
    call: () => null,
    close() {},
  };
  return {
    part,
    tell,
    /** For a client that has lost what it had. Who sees nothing here isn't told that there is nothing. */
    again(seesNothing: () => boolean) {
      d.later(() => list((some) => some || !seesNothing()));
    },
    /** What they may see can have changed: access, sessions or their folders. */
    changed() {
      if (waiting || (!told.size && !d.pending().length)) return;
      waiting = true;
      d.later(() => {
        waiting = false;
        return list();
      });
    },
  };
}
export type AsksPart = ReturnType<typeof createAsksPart>;
