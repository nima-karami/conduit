import { setTimeout as wait } from 'node:timers/promises';
import { acknowledgeRemovalWarning, describe, type Engine, removalWarning } from './status';
export async function login(
  api: Engine,
  origin: string,
  write: (s: string) => void,
  sleep: (ms: number) => Promise<void> = wait,
) {
  const state = await api.state();
  if (state.removalWarning || (state.state === 'signed_out' && state.removalFailed)) {
    write(removalWarning);
    await acknowledgeRemovalWarning(api, state);
  }
  if (state.state === 'connected') {
    if (state.origin !== origin)
      throw Error('Already connected to another Cloud. Run conduit logout first.');
    write(describe(state));
    return;
  }
  const pending =
    state.state === 'waiting' && state.expiresAt > Date.now() ? state : await api.join(origin);
  if (new URL(pending.verifyUrl).origin !== origin) throw Error('Unexpected Connect origin.');
  write(describe({ state: 'waiting', ...pending }));
  while (Date.now() < pending.expiresAt) {
    await sleep(1000);
    const next = await api.state();
    if (next.state === 'waiting' && next.code === pending.code) continue;
    if (next.state !== 'connected') throw Error(describe(next));
    write(describe(next));
    return;
  }
  throw Error(describe({ state: 'expired' }));
}
