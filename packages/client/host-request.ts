import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';
import { post, subscribe } from './bridge';

let seq = 0;

/** Posts a request and resolves its matching reply, or null after the deadline. */
export function requestHost<T extends HostToWebview['type']>(
  send: (requestId: number) => WebviewToHost,
  types: readonly T[],
  timeoutMs: number,
) {
  return request(send, types, timeoutMs);
}

/** When the host owns the deadline, cancel the reply listener with its requester. */
export function requestHostUntilAbort<T extends HostToWebview['type']>(
  send: (requestId: number) => WebviewToHost,
  types: readonly T[],
  signal: AbortSignal,
) {
  return request(send, types, signal);
}

function request<T extends HostToWebview['type']>(
  send: (requestId: number) => WebviewToHost,
  types: readonly T[],
  deadline: number | AbortSignal,
): Promise<Extract<HostToWebview, { type: T }> | null> {
  const signal = typeof deadline === 'number' ? undefined : deadline;
  if (signal?.aborted) return Promise.resolve(null);
  const requestId = ++seq;
  return new Promise((resolve) => {
    const settle = (v: Extract<HostToWebview, { type: T }> | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      unsubscribe();
      resolve(v);
    };
    const cancel = () => settle(null);
    const unsubscribe = subscribe((m) => {
      if (
        (types as readonly string[]).includes(m.type) &&
        'requestId' in m &&
        m.requestId === requestId
      ) {
        settle(m as Extract<HostToWebview, { type: T }>);
      }
    });
    const timer = typeof deadline === 'number' ? setTimeout(cancel, deadline) : undefined;
    signal?.addEventListener('abort', cancel, { once: true });
    post(send(requestId));
  });
}
