import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useDirectory } from '../shell/seams';
import type { DesktopAccount } from './desktop-sign-in';
import { SIGN_IN_STR as STR } from './sign-in-strings';

/** After a sign-in in this window, says that this computer is in the network now (NT0_06). */
export function useJoinedNews(
  account: Pick<DesktopAccount, 'status' | 'subscribe'>,
  say: (message: string) => void,
): void {
  const status = useSyncExternalStore(account.subscribe, account.status);
  const directory = useDirectory();
  const signingIn = useRef(false);
  const state = status?.state;
  const machine = status?.machine;
  useEffect(() => {
    if (state === 'waiting' || state === 'finishing') signingIn.current = true;
    else if (state !== 'signed-in') signingIn.current = false;
    if (state !== 'signed-in' || !signingIn.current) return;
    // The name comes with the directory, a moment after the sign-in.
    const here = directory?.machines.find(({ id }) => id === machine);
    if (!here) return;
    signingIn.current = false;
    say(STR.joined(here.name));
  }, [state, machine, directory, say]);
}
