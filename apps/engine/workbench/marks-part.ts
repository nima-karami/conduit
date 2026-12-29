import type { Principal } from '@conduit/protocol/network/access';
import { isMarkType, type MarkMessage } from '@conduit/workspace/contracts/attention';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { RpcFault } from '../transport/pipe';
import { type ClientPart, typeOf } from './part';

export type MarkHandler = (
  message: MarkMessage,
  reply: (message: HostToWebview) => void,
) => Promise<void>;

/**
 * The owner's marks, dismissals and quieting from another device. This computer's windows send theirs
 * with the other `mcp:` messages.
 */
export function createMarksPart(
  who: Principal | 'local',
  owner: () => boolean,
  mark: MarkHandler | undefined,
  emit: (message: HostToWebview) => void,
): ClientPart {
  let closed = false;
  async function post(message: MarkMessage) {
    // Asked again here: a person only, never an agent, and only of their own machine.
    if (who === 'local' || who.via !== 'client' || !owner() || !mark)
      throw new RpcFault('refused', 'Only the owner marks and quiets');
    await mark(message, (reply) => {
      if (!closed && owner()) emit(reply);
    });
  }
  return {
    // The handler parses it: one rule for every sender.
    post: (raw) => (isMarkType(typeOf(raw)) ? post(raw as MarkMessage) : null),
    call: () => null,
    close() {
      closed = true;
    },
  };
}
