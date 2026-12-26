import { PROJECT_DELETE_ERRORS } from '@conduit/workspace/project-delete-errors';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { ServerCallError } from './engine/server-client';

export function projectDeleteFailure(
  error: unknown,
): Omit<Extract<HostToWebview, { type: 'session:opResult' }>, 'type' | 'requestId'> {
  if (
    error instanceof ServerCallError &&
    (error.kind === 'disconnected' || error.kind === 'timeout')
  ) {
    return { ok: false, reason: 'server-unavailable' };
  }
  const knownMessage =
    error instanceof ServerCallError && error.kind === 'unavailable'
      ? Object.values(PROJECT_DELETE_ERRORS).find((message) => message === error.message)
      : undefined;
  return {
    ok: false,
    reason: 'delete-failed',
    message: knownMessage ?? "Couldn't delete the space.",
  };
}
