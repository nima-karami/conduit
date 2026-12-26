import type { HostToWebview } from '@conduit/workspace/protocol';
import { isServerDown } from './engine/server-calls';
import { ServerCallError } from './engine/server-client';

type OpAnswer = Omit<Extract<HostToWebview, { type: 'session:opResult' }>, 'type' | 'requestId'>;

export async function answerOp(
  work: Promise<OpAnswer>,
  reply: (answer: OpAnswer) => void,
  failed: (error: unknown) => void,
) {
  let answer: OpAnswer;
  try {
    answer = await work;
  } catch (error) {
    failed(error);
    // It may have been carried out: whoever asked looks at the session instead of hearing "refused".
    if (error instanceof ServerCallError && error.sent) return;
    answer = isServerDown(error) ? { ok: false, reason: 'server-unavailable' } : { ok: false };
  }
  reply(answer);
}
