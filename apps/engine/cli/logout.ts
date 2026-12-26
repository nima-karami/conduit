import { acknowledgeRemovalWarning, type Engine, removalWarning, signOutRemainder } from './status';
export async function logout(api: Engine, write: (s: string) => void) {
  const remaining = await api.leave();
  const state = await api.state();
  if (state.state === 'signed_out' && state.removalFailed) {
    write(`Signed out. ${removalWarning} Local sessions are still running.`);
    await acknowledgeRemovalWarning(api, state);
    if (remaining?.length) write(signOutRemainder(remaining));
    return;
  }
  write(
    state.state === 'signed_out' && state.removalPending
      ? 'Signed out. This computer will be removed from your network when Conduit reconnects. Local sessions are still running.'
      : 'Signed out. Local sessions are still running.',
  );
  if (remaining?.length) write(signOutRemainder(remaining));
}
