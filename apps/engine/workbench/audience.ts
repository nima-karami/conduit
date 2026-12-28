import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { FieldKind } from '@conduit/workspace/contracts/client-host';
import { EMIT_RULES } from '@conduit/workspace/contracts/host-rules';
import { isInsideAnyRoot } from '@conduit/workspace/path-guard';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { z } from 'zod';
import type { Outgoing } from './outbox';
import { remoteReach } from './reach';

const texts = z.union([z.string().transform((one) => [one]), z.array(z.string())]);

/**
 * Whether a client on another device may get a message. Asked for each message, so it holds for every part
 * of the workbench. What can't be tied to a session or a folder isn't sent. A reply passes: accept.ts watches the access of
 * its request until it has left, see channel.ts.
 */
export function createAudience(d: {
  access: Pick<AccessCheck, 'decide'> | null;
  machine(): string | null;
  who: Principal;
  /** The folders of the sessions whose files this person may read. */
  roots(): readonly string[];
  isSecret(path: string): boolean;
}) {
  const { who } = d;

  function decide(session: string | null) {
    const machine = d.machine();
    if (!d.access || !machine) return null;
    const answer = session
      ? d.access.decide(who, 'view', { kind: 'session', machine, session })
      : d.access.decide(who, 'machine.settings', { kind: 'machine', id: machine });
    return answer.ok ? answer : null;
  }
  const isOwner = () => who.via === 'client' && decide(null)?.files === 'owner';

  async function mayKnow(kind: FieldKind, value: string): Promise<boolean> {
    if (kind === 'session') return decide(value) !== null;
    const files = isOwner() ? 'owner' : 'filtered';
    return remoteReach({ roots: d.roots, files, isSecret: d.isSecret }).opens(value);
  }

  /** The sessions and paths it names, or null when there are none to judge it by. */
  function subjects(message: HostToWebview): [FieldKind, string][] | null {
    const fields = Object.entries(EMIT_RULES[message.type].fields);
    const values = new Map<string, unknown>(Object.entries(message));
    const found: [FieldKind, string][] = [];
    for (const [field, kind] of fields) {
      if ((kind !== 'session' && kind !== 'path') || values.get(field) == null) continue;
      const named = texts.safeParse(values.get(field));
      if (!named.success) return null;
      for (const value of named.data) found.push([kind, value]);
    }
    return found.length > 0 ? found : null;
  }
  async function isAboutTheirs(message: HostToWebview): Promise<boolean> {
    const about = subjects(message);
    for (const [kind, value] of about ?? []) if (!(await mayKnow(kind, value))) return false;
    return about !== null;
  }
  /** The same without a look at the disk, where a link can lead elsewhere. */
  function isStillTheirs(message: HostToWebview): boolean {
    const near = d.roots();
    const secrets = isOwner();
    const may = ([kind, value]: [FieldKind, string]) =>
      kind === 'session'
        ? decide(value) !== null
        : isInsideAnyRoot(value, near) && (secrets || !d.isSecret(value));
    return subjects(message)?.every(may) ?? false;
  }

  async function hears(message: HostToWebview): Promise<boolean> {
    if (!Object.hasOwn(EMIT_RULES, message.type)) return false;
    switch (EMIT_RULES[message.type].to) {
      case 'reply':
        return true;
      case 'subject':
        return isAboutTheirs(message);
      case 'owner':
        return isOwner();
      // `filtered` has to be made for each client as it leaves, see `later`. Made for everyone, it goes to nobody.
      default:
        return false;
    }
  }
  return {
    hears,
    /** Once more as it leaves, for one that `hears` allowed: it can have waited long. */
    still(message: HostToWebview): boolean {
      switch (EMIT_RULES[message.type].to) {
        case 'subject':
          return isStillTheirs(message);
        case 'owner':
          return isOwner();
        default:
          return true;
      }
    },
  };
}
export type Audience = ReturnType<typeof createAudience>;

/** A folder on a network drive that is gone can take minutes to say so. */
const CHECK_MS = 5000;
function inTime(check: Promise<boolean>): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The check took too long')), CHECK_MS);
    check.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Sends what this client may have, in the order it was made: a slow check must not let a newer message pass. One that
 * takes too long loses its message, or it would hold up all others and the requests that wait for them. */
export function sendInOrder(
  { hears, still }: Audience,
  send: (message: Outgoing, about?: HostToWebview, moves?: () => boolean) => Promise<void>,
  ended: AbortSignal,
  /** One message was lost. The ones after it still go. */
  lost: (message: HostToWebview) => void,
) {
  let checked = Promise.resolve();
  let left = Promise.resolve();
  /** A later one can leave first, and access is watched until all have. */
  const leaves = (sending: Promise<void>, failed: () => void) => {
    const before = left;
    left = sending.catch(failed).then(() => before);
  };
  return {
    emit(message: HostToWebview): void {
      if (ended.aborted) return;
      const failed = () => lost(message);
      const verdict = inTime(hears(message));
      // Its turn can come later than its answer.
      verdict.catch(() => {});
      checked = checked
        .then(async () => {
          if ((await verdict) && !ended.aborted)
            leaves(
              send(() => (still(message) ? message : null), message),
              failed,
            );
        })
        .catch(failed);
    },
    /** For what is made for this client only when it leaves, so that nobody has to check it. */
    later(
      make: () => HostToWebview | null,
      failed: () => void,
      about?: HostToWebview,
      moves?: () => boolean,
    ): void {
      checked = checked.then(() => {
        if (!ended.aborted) leaves(send(make, about, moves), failed);
      });
    },
    /** Settles once everything made so far has left. */
    async sent(): Promise<void> {
      await checked;
      await left;
    },
  };
}
