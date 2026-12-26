import type { Principal } from '@conduit/protocol/network/access';
import {
  type PersonMessageCommand,
  personMessageCommand,
} from '@conduit/protocol/network/message-attachments';
import { sessionId } from '@conduit/protocol/network/result';
import type { CallOutcome } from '@conduit/protocol/network/tasks';
import type { HostToWebview } from '@conduit/workspace/protocol';
import * as z from 'zod';
import { refuse } from '../network/tasks/calls';
import { type ClientPart, parsed, typeOf } from './part';

type Client = Extract<Principal, { via: 'client' }>;
export type PersonMessageHandler = (
  who: Client,
  session: string,
  command: PersonMessageCommand,
) => Promise<CallOutcome>;

const postMessage = z.strictObject({
  type: z.literal('mcp:personMessage'),
  requestId: z.uuid(),
  sessionId,
  command: personMessageCommand,
});

export function createPersonMessagePart(
  who: Principal | 'local',
  receive: PersonMessageHandler | undefined,
  emit: (message: HostToWebview) => void,
): ClientPart {
  let closed = false;
  async function post(raw: unknown) {
    const { requestId, sessionId: target, command } = parsed(postMessage, raw);
    const result =
      receive && who !== 'local' && who.via === 'client'
        ? await receive(who, target, command)
        : refuse('no_access');
    if (!closed) emit({ type: 'mcp:personMessageResult', requestId, result });
  }
  return {
    post: (raw) => (typeOf(raw) === 'mcp:personMessage' ? post(raw) : null),
    call: () => null,
    close() {
      closed = true;
    },
  };
}
