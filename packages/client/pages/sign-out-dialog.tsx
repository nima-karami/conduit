import type { NetworkResult } from '@conduit/protocol/network/result';
import { useEffect, useRef, useState } from 'react';
import { callsOn, desktopAccount } from '../bridge';
import { browserTabs } from '../host/browser-tabs';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { AccountDialog } from './account-dialog';
import { ACCOUNT_STR as STR } from './account-strings';
import './account.css';

export function SignOutDialog({
  computer,
  libraryLost = false,
  signOut,
  onClose,
}: {
  /** The computer Desktop runs on. Null in a browser. */
  computer: string | null;
  /** Library changes made on this computer haven't reached the Cloud, and signing out deletes its copy. */
  libraryLost?: boolean;
  signOut(removeComputer: boolean): Promise<NetworkResult<unknown>>;
  onClose(): void;
}) {
  const [remove, setRemove] = useState(false);
  return (
    <AccountDialog
      question={{
        title: STR.signOutTitle,
        body: (libraryLost || computer) && (
          <>
            {libraryLost && <p>{STR.libraryLost}</p>}
            {computer && (
              <label className="account__check">
                <input
                  type="checkbox"
                  checked={remove}
                  onChange={(e) => setRemove(e.target.checked)}
                />
                {STR.alsoRemove(computer)}
              </label>
            )}
          </>
        ),
        confirm: { label: STR.signOut, run: () => signOut(remove) },
      }}
      onClose={onClose}
    />
  );
}

/** Whether this computer holds Library changes the Cloud doesn't have, in any network. */
function useUnsentLibrary(): boolean {
  const { thisMachine } = useNetworkStore();
  const directory = useDirectory();
  const networks = directory?.networks.map(({ id }) => id).join(' ') ?? '';
  const [unsent, setUnsent] = useState(false);
  useEffect(() => {
    if (!thisMachine || !networks) return;
    let live = true;
    const { status } = callsOn(null).library;
    for (const network of networks.split(' '))
      status({ network }).then(
        (local) => live && local.unsent > 0 && setUnsent(true),
        // Without an answer there is nothing true to warn of, and signing out must not wait for it.
        () => {},
      );
    return () => {
      live = false;
    };
  }, [thisMachine, networks]);
  return unsent;
}

/** Signs out the client this runs in. */
export function SignOutHere({ onClose }: { onClose(signedOut: boolean): void }) {
  const signedOut = useRef(false);
  const network = useNetworkStore();
  const directory = useDirectory();
  const libraryLost = useUnsentLibrary();
  const computer = directory?.machines.find(({ id }) => id === network.thisMachine)?.name ?? null;
  async function leaveBrowser() {
    const done = await network.cloud.call('POST auth/sign-out');
    if (done.ok) {
      if (directory) browserTabs(directory.me).clear();
      location.assign('/');
    }
    return done;
  }
  async function signOut(removeComputer: boolean) {
    const done = await (desktopAccount?.signOut(removeComputer) ?? leaveBrowser());
    signedOut.current = done.ok;
    return done;
  }
  return (
    <SignOutDialog
      computer={computer}
      libraryLost={libraryLost}
      signOut={signOut}
      onClose={() => onClose(signedOut.current)}
    />
  );
}
