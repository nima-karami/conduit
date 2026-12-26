import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import type { PersonMessageCommand } from '@conduit/protocol/network/message-attachments';
import type { CallOutcome } from '@conduit/protocol/network/tasks';
import type { createAttachmentStore } from './attachment-store';
import { ATTACHMENT_PARTS_PENDING, type Delivery, namedId, refuse } from './calls';

// Agent session IDs cannot contain a colon. The stored source distinguishes client grants.
export const PERSON_MESSAGE_SOURCE = 'client:workbench';
type Client = Extract<Principal, { via: 'client' }>;

interface Deps {
  owner: string;
  machine: string;
  access: Pick<AccessCheck, 'decide'>;
  store: ReturnType<typeof createAttachmentStore>;
  exists(session: string): Promise<boolean>;
  personName(person: string): Promise<string | undefined>;
  deliver(delivery: Delivery): Promise<null | ReturnType<typeof refuse>['error']>;
  closed(): boolean;
}

export function createPersonMessages(d: Deps) {
  return async (
    who: Client,
    target: string,
    command: PersonMessageCommand,
  ): Promise<CallOutcome> => {
    const mayDeliver = () =>
      !d.closed() &&
      d.access.decide(who, 'message', {
        kind: 'session',
        machine: d.machine,
        session: target,
      }).ok;
    const message = command.op === 'part' ? command.part.message : command.message;
    const expiresAt =
      command.op === 'part'
        ? command.part.expiresAt
        : command.op === 'discard'
          ? command.expiresAt
          : command.attachments?.expiresAt;
    const ref =
      expiresAt === undefined
        ? null
        : {
            sender: who.device,
            person: who.person,
            from: PERSON_MESSAGE_SOURCE,
            recipient: target,
            message,
            expiresAt,
          };
    if (!mayDeliver()) {
      if (ref && !d.closed()) d.store.discard(ref);
      return refuse('no_access');
    }
    if (command.op === 'discard') {
      if (ref) d.store.discard(ref);
      return { ok: true, value: {} };
    }
    const exists = await d.exists(target);
    const allowed = mayDeliver();
    if (!allowed || !exists) {
      if (ref && !d.closed()) d.store.discard(ref);
      return refuse(allowed ? 'session_ended' : 'no_access');
    }
    if (command.op === 'part' && ref) {
      const { file, index, data, totalBytes } = command.part;
      const result = await d.store.append(
        ref,
        { file, index, bytes: Buffer.from(data, 'base64'), totalBytes },
        mayDeliver,
      );
      return result === 'stored'
        ? { ok: true, value: {} }
        : refuse(result === 'refused' ? 'invalid' : result);
    }
    if (command.op !== 'send') return refuse('invalid');
    const owner = who.person === d.owner;
    const name = owner ? 'you' : await d.personName(who.person);
    if (!name) return refuse('stale');
    if (!mayDeliver()) {
      if (ref && !d.closed()) d.store.discard(ref);
      return refuse('no_access');
    }
    const assembled =
      ref && command.attachments ? d.store.assemble(ref, command.attachments.files) : null;
    if (assembled?.status === 'refused') return refuse('invalid');
    if (assembled?.status === 'disk_full' || assembled?.status === 'daily_limit')
      return refuse(assembled.status);
    if (assembled?.status === 'waiting')
      return { ...refuse('stale'), message: ATTACHMENT_PARTS_PENDING };
    if (assembled?.status === 'delivered') return { ok: true, value: {} };
    if (ref && assembled?.status === 'ready') {
      const reserved = await d.store.reserveDelivery(ref, assembled.files, mayDeliver);
      if (reserved !== 'stored') return refuse(reserved === 'refused' ? 'invalid' : reserved);
    }
    const result = await d.deliver({
      id: namedId(`${message} from client to ${target}`),
      from: { machine: who.device, session: 'person' },
      to: target,
      kind: 'message',
      text: command.text,
      author: {
        owner,
        name,
        subject: command.subject,
        kind: command.kind,
        priority: command.priority,
      },
      attachments: assembled?.status === 'ready' ? assembled.files : undefined,
      mayDeliver,
    });
    if (ref && !d.closed()) {
      if (!result) d.store.finish(ref);
      else if (result !== 'limit' && result !== 'stale') d.store.discard(ref);
      else d.store.releaseDelivery(ref);
    }
    return result ? refuse(result) : { ok: true, value: {} };
  };
}
