import type { HostToWebview } from '@conduit/workspace/protocol';

type OpResult = Extract<HostToWebview, { type: 'session:opResult' }>;

/** The answer to a session change this window asked for. A refusal says everything the person has to confirm. */
export function sessionOpResult(
  requestId: number,
  r: Omit<OpResult, 'type' | 'requestId'>,
): OpResult {
  if (r.ok) return { type: 'session:opResult', requestId, ok: true };
  return {
    type: 'session:opResult',
    requestId,
    ok: false,
    reason: r.reason,
    ...(r.gains && { gains: r.gains }),
    ...(r.rules && { rules: r.rules }),
    ...(r.message && { message: r.message }),
    ...(r.busy && { busy: r.busy }),
  };
}
