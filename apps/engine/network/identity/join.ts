import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type { JoinCode, JoinState } from '@conduit/protocol/network/identity';
import { reconnectDelay } from '@conduit/protocol/reconnect';

export function pollJoin(
  cloud: CloudCaller,
  code: JoinCode,
  signal: AbortSignal,
  finish: (result: Exclude<JoinState, { state: 'waiting' }>) => Promise<void>,
) {
  let retries = 0;
  let timer: ReturnType<typeof setTimeout>;
  const stop = () => clearTimeout(timer);
  signal.addEventListener('abort', stop, { once: true });
  function schedule(delay: number) {
    if (signal.aborted) return;
    timer = setTimeout(
      () => void poll(),
      Math.max(0, Math.min(delay, code.expiresAt - Date.now())),
    );
    timer.unref();
  }
  async function poll() {
    if (signal.aborted) return;
    if (Date.now() >= code.expiresAt) return complete({ state: 'expired' });
    const reply = await cloud.call('POST join/poll', { body: { secret: code.secret }, signal });
    if (signal.aborted) return;
    if (Date.now() >= code.expiresAt) return complete({ state: 'expired' });
    if (!reply.ok) {
      if (!['timeout', 'cloud_unreachable', 'limit'].includes(reply.error))
        return complete({ state: reply.error === 'expired' ? 'expired' : 'refused' });
      schedule(Math.max(code.pollMs, reconnectDelay(++retries), (reply.retryAt ?? 0) - Date.now()));
      return;
    }
    if (reply.value.state !== 'waiting') return complete(reply.value);
    retries = 0;
    schedule(code.pollMs);
  }
  function complete(state: Exclude<JoinState, { state: 'waiting' }>) {
    signal.removeEventListener('abort', stop);
    return finish(state);
  }
  schedule(code.pollMs);
}
