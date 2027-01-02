import { recoveryDelay } from '@conduit/protocol/reconnect';

const RETRIES = 5;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
  });
}

/** Directory presence can return before the remote route opens. Only retry reads. */
export async function readWithRecovery<T extends { ok: boolean; error?: string }>(
  read: () => Promise<T>,
  {
    signal,
    wanted,
    waiting,
  }: {
    signal?: AbortSignal;
    wanted?: () => boolean;
    waiting?: () => void;
  } = {},
): Promise<T> {
  const active = () => !signal?.aborted && (wanted?.() ?? true);
  let reply = await read();
  for (let attempt = 0; attempt < RETRIES && active(); attempt += 1) {
    if (reply.ok || (reply.error !== 'peer_unreachable' && reply.error !== 'machine_offline'))
      break;
    waiting?.();
    await pause(recoveryDelay(attempt), signal);
    if (!active()) break;
    reply = await read();
  }
  return reply;
}
