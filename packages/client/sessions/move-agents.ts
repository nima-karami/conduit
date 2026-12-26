import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { HostToWebview } from '@conduit/workspace/protocol';
import type { ConfirmState } from '../components/confirm-dialog';
import { requestHost } from '../host-request';
import { MOVE_STR } from './move-strings';

type When = 'now' | 'finished';
type Reply = Extract<HostToWebview, { type: 'session:opResult' }> | null;

export interface MoveContext {
  thisMachine: string | null;
  describe(id: string): {
    name?: string;
    parent?: string;
    machine?: string;
    offline?: boolean;
  };
  confirm(state: ConfirmState): void;
}
export interface MoveOutcome {
  moved: string[];
  /** They move when they have finished. */
  waiting: string[];
  /** What to tell the person about the others, or null. */
  failure: string | null;
}

const ANSWER_MS = 10_000;

/**
 * Puts agents under a parent, or under none. The machine of each agent decides about it, so one
 * selection can take several requests. See docs/specs/2026-12-26-cross-machine-subagents.md.
 */
export async function moveAgents(
  ids: readonly string[],
  parentId: string | null,
  context: MoveContext,
  when?: When,
): Promise<MoveOutcome> {
  const failed: string[] = [];
  let why = '';
  const fail = (of: readonly string[], reason: string) => {
    failed.push(...of);
    why ||= reason;
  };
  /** Returns those that wait for an answer. */
  async function send(of: readonly string[], choice?: When) {
    const groups = new Map<string | null, string[]>();
    for (const id of of) {
      const { machine } = split(id);
      groups.set(machine, [...(groups.get(machine) ?? []), id]);
    }
    const busy: string[] = [];
    await Promise.all(
      [...groups].map(async ([machine, sessionIds]) => {
        const about = context.describe(sessionIds[0]);
        const name = about.machine ?? '';
        if (about.offline) return fail(sessionIds, MOVE_STR.failed.offline(name));
        const parent = parentId === null ? null : split(parentId);
        const reply: Reply = await requestHost(
          (requestId) => ({
            type: 'session:reparent',
            sessionIds,
            // Another machine can't tell this one's bare id from its own.
            parentId:
              parent && qualify(parent.machine ?? (machine && context.thisMachine), parent.id),
            ...(choice && { when: choice }),
            requestId,
          }),
          ['session:opResult'],
          ANSWER_MS,
        );
        if (reply?.ok) return;
        if (reply?.reason === 'busy' && reply.busy) busy.push(...reply.busy);
        else fail(sessionIds, reasonOf(reply, parent !== null && parent.machine !== machine, name));
      }),
    );
    return busy;
  }

  const busy = await send(ids, when);
  const choice = busy.length > 0 ? await ask(busy, parentId, context) : null;
  if (choice) await send(busy, choice);
  const stay = new Set(choice === 'now' ? failed : [...busy, ...failed]);
  return {
    moved: ids.filter((id) => !stay.has(id)),
    waiting: choice === 'finished' ? busy.filter((id) => !failed.includes(id)) : [],
    failure:
      failed.length === 0
        ? null
        : ids.length === 1
          ? why
          : MOVE_STR.failed.some(failed.length, why),
  };
}

function reasonOf(reply: Reply, parentElsewhere: boolean, machine: string) {
  const { failed } = MOVE_STR;
  switch (reply?.reason) {
    case 'cycle':
      return failed.cycle;
    case 'parent_ended':
      return failed.parentEnded;
    case 'no_access':
      return failed.noAccess;
    case 'agent_ended':
      return failed.ended;
    case 'missing_session':
      // What a Conduit from before moves across machines says of a parent it can't find.
      return parentElsewhere && machine ? failed.update(machine) : failed.unknown;
    default:
      return failed.unknown;
  }
}

function ask(busy: readonly string[], parentId: string | null, context: MoveContext) {
  const nameOf = (id: string) => context.describe(id).name ?? MOVE_STR.anotherAgent;
  const parentOf = (id: string) => context.describe(id).parent ?? MOVE_STR.itsParent;
  const to = parentId === null ? null : nameOf(parentId);
  const one = busy.length === 1 ? busy[0] : null;
  return new Promise<When | null>((resolve) =>
    context.confirm({
      title: one ? MOVE_STR.title(nameOf(one), parentOf(one)) : MOVE_STR.titleMany(busy.length),
      message: one
        ? to === null
          ? MOVE_STR.remove(parentOf(one))
          : MOVE_STR.message(to)
        : to === null
          ? MOVE_STR.removeMany
          : MOVE_STR.messageMany(to),
      ...(one
        ? {}
        : { items: busy.map((id) => ({ id, text: MOVE_STR.worksFor(nameOf(id), parentOf(id)) })) }),
      confirmLabel: MOVE_STR.whenFinished,
      onConfirm: () => resolve('finished'),
      secondaryLabel: MOVE_STR.now,
      onSecondary: () => resolve('now'),
      onCancel: () => resolve(null),
    }),
  );
}
