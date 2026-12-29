import type { Principal } from '@conduit/protocol/network/access';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { ReparentResult, SessionManager } from '@conduit/workspace/session-manager';
import { parentOf, type SessionParent } from '@conduit/workspace/session-parent';

export interface ParentChange {
  session: string;
  from: SessionParent | null;
  to: SessionParent | null;
}
export interface ParentMoveDeps {
  sessions: SessionManager;
  /** This machine in the network, or null while signed out. */
  here(): string | null;
  /** It works, waits for an answer, or has an open task from its parent. */
  midTask(session: string): boolean;
  /** Known to have ended. An agent on a machine that is away has not. */
  hasEnded(agent: SessionParent): boolean;
  /** The parent of an agent on another machine, as far as this one knows. */
  parentElsewhere(agent: SessionParent): SessionParent | null;
  /** Its person's agents may reach the session. `by` asked from another device. */
  mayDirect(parent: SessionParent, session: string, by?: Principal): boolean;
  /** Asked by someone else than this machine's owner. Without `by` it was asked here. */
  byOther(by?: Principal): boolean;
  moved(change: ParentChange): void;
}

const same = (a: SessionParent | null, b: SessionParent | null) =>
  a?.machine === b?.machine && a?.session === b?.session;

/** Who directs an agent on this machine, and moving it. See docs/specs/2026-12-26-cross-machine-subagents.md. */
export function createParentMoves(d: ParentMoveDeps) {
  const { sessions } = d;
  /** An agent here has one name here, whether or not it came with the machine's id. */
  const localised = ({ machine, session }: SessionParent): SessionParent => ({
    machine: machine === d.here() ? null : machine,
    session,
  });
  const read = (parentId: string | null): SessionParent | null => {
    if (parentId === null) return null;
    const { machine, id } = split(parentId);
    return localised({ machine, session: id });
  };
  const written = (parent: SessionParent | null) =>
    parent && qualify(parent.machine, parent.session);
  const gone = (parent: SessionParent) =>
    parent.machine === null ? !sessions.get(parent.session) : d.hasEnded(parent);
  const current = (id: string): SessionParent | null => {
    const session = sessions.get(id);
    const parent = session ? parentOf(session) : null;
    return parent && localised(parent);
  };

  function loops(moving: ReadonlySet<string>, target: SessionParent | null) {
    const seen = new Set<string>();
    for (let at = target; at; ) {
      if (at.machine === null && moving.has(at.session)) return true;
      const key = `${at.machine} ${at.session}`;
      if (seen.has(key)) return false;
      seen.add(key);
      const up = at.machine === null ? current(at.session) : d.parentElsewhere(at);
      at = up && localised(up);
    }
    return false;
  }

  function apply(id: string, to: SessionParent | null, byOther: boolean) {
    const from = current(id);
    sessions.setPendingParent([id], undefined);
    if (same(from, to)) {
      // The owner agrees with what someone else chose.
      if (!byOther && sessions.get(id)?.parentByOther) sessions.setParent(id, written(to));
      return;
    }
    sessions.setParent(id, written(to), byOther);
    d.moved({ session: id, from, to });
  }
  /** Only work for a parent that is still there is worth waiting for. */
  function interrupts(id: string) {
    const from = current(id);
    return from !== null && !gone(from) && d.midTask(id);
  }

  return {
    move(
      ids: readonly string[],
      parentId: string | null,
      when?: 'now' | 'finished',
      by?: Principal,
    ): ReparentResult {
      const moving = new Set(ids);
      if (moving.size === 0 || moving.size !== ids.length)
        return { ok: false, reason: 'invalid_selection' };
      const to = read(parentId);
      if (ids.some((id) => !sessions.get(id))) return { ok: false, reason: 'agent_ended' };
      if (to && gone(to)) return { ok: false, reason: 'parent_ended' };
      if (loops(moving, to)) return { ok: false, reason: 'cycle' };
      if (to?.machine && !ids.every((id) => d.mayDirect(to, id, by)))
        return { ok: false, reason: 'no_access' };
      const byOther = d.byOther(by);
      const busy =
        when === 'now' ? [] : ids.filter((id) => !same(current(id), to) && interrupts(id));
      for (const id of ids) if (!busy.includes(id)) apply(id, to, byOther);
      if (busy.length === 0) return { ok: true };
      if (when === undefined) return { ok: false, reason: 'busy', busy };
      sessions.setPendingParent(busy, {
        parentId: written(to),
        ...(byOther ? { byOther } : {}),
      });
      return { ok: true };
    },
    cancel(ids: readonly string[]) {
      sessions.setPendingParent(ids, undefined);
    },
    /** Called whenever an agent, a task or the list of machines changed. */
    settle() {
      for (const { id, openedBy, pendingParent } of sessions.list()) {
        // 0.84.0 and older saved an opener on this machine as one on another.
        if (openedBy?.machineId !== undefined && openedBy.machineId === d.here())
          sessions.setLocalOpener(id, openedBy.handle);
        if (!pendingParent || pendingParent.ended) continue;
        const to = read(pendingParent.parentId);
        // A loop can have formed since: the parent it waits for was moved under it.
        if (to && (gone(to) || loops(new Set([id]), to)))
          sessions.setPendingParent([id], { ...pendingParent, ended: true });
        else if (!interrupts(id)) apply(id, to, pendingParent.byOther === true);
      }
    },
  };
}
