import type {
  LocalNetworkState,
  SignOutRemainder,
} from '@conduit/workspace/contracts/local-network';
export const removalWarning =
  'This computer may stay listed in your network. You can remove it in Machines.';
export interface Engine {
  state(): Promise<LocalNetworkState>;
  join(
    origin: string,
  ): Promise<
    Pick<Extract<LocalNetworkState, { state: 'waiting' }>, 'code' | 'verifyUrl' | 'expiresAt'>
  >;
  leave(): Promise<void> | Promise<readonly SignOutRemainder[] | undefined>;
  acknowledgeRemovalWarning?(id: string): Promise<void>;
}
export async function acknowledgeRemovalWarning(api: Engine, state: LocalNetworkState) {
  if (state.removalWarning)
    // The warning shows again next time.
    await api.acknowledgeRemovalWarning?.(state.removalWarning).catch(() => {});
}
export function describe(state: LocalNetworkState) {
  switch (state.state) {
    case 'connected':
      return `Connected to ${state.origin} as ${state.machine}.`;
    case 'signed_out':
      if (state.removalFailed) return `Signed out. ${removalWarning}`;
      if (state.removalPending)
        return 'Signed out. Removal of this computer from your network is pending.';
      return 'Signed out. Run conduit login to connect.';
    case 'waiting':
      return `Open ${state.verifyUrl} and confirm code ${state.code}.`;
    case 'owned':
      return `This machine belongs to ${state.owner}. Ask them to remove it before connecting.`;
    case 'expired':
      return 'The code expired. Run conduit login for another code.';
    case 'refused':
      if (state.reason === 'removal_storage')
        return 'Networking is disabled. Cannot read removals.sqlite.';
      if (state.reason === 'identity_storage') return "Conduit can't read the sign-in right now.";
      return 'Connection refused. Run conduit login to try again.';
  }
}
export function signOutRemainder(remaining: readonly SignOutRemainder[]) {
  const names = remaining.map((item) => (item === 'keys' ? 'sign-in keys' : item));
  return `Conduit couldn't remove ${names.join(', ')}.`;
}
export async function status(api: Engine, write: (s: string) => void) {
  const state = await api.state();
  write(describe(state));
  if (state.state !== 'signed_out' && state.removalWarning) write(removalWarning);
  await acknowledgeRemovalWarning(api, state);
}
