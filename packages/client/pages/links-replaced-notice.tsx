import type {
  LinksReplaced,
  LinksReplacedCalls,
} from '@conduit/workspace/contracts/links-replaced';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { installCommand } from '../dashboard/machines/add-machine';
import { getOverlays, subscribeOverlays } from '../overlays/overlay-store';
import { InviteDialog } from '../sharing/invite-dialog';
import { useNetworkChoice } from '../sharing/network-choice';
import { useDirectory, useNetworkStore } from '../shell/seams';
import type { DesktopAccount } from '../sign-in/desktop-sign-in';
import { LinksReplacedDialog } from './links-replaced';

const SEEN = 'conduit.links-replaced.seen';
const wasSeen = () => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEEN) ?? 'false');
    return saved === true || (Array.isArray(saved) && saved.some((one) => typeof one === 'string'));
  } catch {
    return false;
  }
};
const noStatus = () => null;
const noSubscription = () => () => {};

/** Opens once on this computer, with one continuation for a sign-in started here. */
export function LinksReplacedNotice({
  calls,
  signIn,
  signingIn = false,
  account,
  closeRetiredTabs,
  permissionUpgradeReady,
}: {
  calls: LinksReplacedCalls;
  signIn?: () => void;
  /** The dialog that `signIn` opens is on screen. */
  signingIn?: boolean;
  account?: Pick<DesktopAccount, 'status' | 'subscribe'>;
  closeRetiredTabs?: () => void;
  permissionUpgradeReady: boolean;
}) {
  const store = useNetworkStore();
  const status = useSyncExternalStore(store.subscribe, store.status);
  const directory = useDirectory();
  const auth = useSyncExternalStore(
    account?.subscribe ?? noSubscription,
    account?.status ?? noStatus,
  );

  const { network } = useNetworkChoice();
  const others = useSyncExternalStore(subscribeOverlays, () => getOverlays().length > 0);
  const [notice, setNotice] = useState<LinksReplaced | null>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const [continuation, setContinuation] = useState(false);
  const [inviting, setInviting] = useState(false);

  const signedOut = status === 'signed-out';
  // Null while it isn't known yet who is here.
  const reader = signedOut ? 'signed-out' : (directory?.me ?? null);
  useEffect(() => {
    if (reader === null || wasSeen()) return;
    let current = true;
    void calls.get().then((answer) => {
      if (!current || !answer.ok) return;
      if (answer.value) closeRetiredTabs?.();
      setNotice(answer.value);
    });
    return () => {
      current = false;
    };
  }, [calls, reader, closeRetiredTabs]);

  // A failed attempt can be tried again while its dialog is open, and one that waits for the browser
  // outlives the dialog.
  const ongoing =
    signingIn ||
    (auth !== null && ['starting', 'waiting', 'finishing', 'signed-in'].includes(auth.state));
  useEffect(() => {
    if (continuation && !ongoing) setContinuation(false);
  }, [continuation, ongoing]);

  useEffect(() => {
    if (openedFor !== null && reader !== null && reader !== openedFor) {
      setOpenedFor(null);
      setInviting(false);
    }
    if (!notice || reader === null || !permissionUpgradeReady || others) return;
    const resume = continuation && auth?.state === 'signed-in' && !signedOut;
    if (!resume && wasSeen()) return;
    if (resume) setContinuation(false);
    localStorage.setItem(SEEN, 'true');
    setOpenedFor(reader);
  }, [
    notice,
    reader,
    openedFor,
    permissionUpgradeReady,
    others,
    continuation,
    auth?.state,
    signedOut,
  ]);

  if (!notice || reader === null || openedFor !== reader) return null;
  return (
    <>
      <LinksReplacedDialog
        notice={notice}
        command={(system) =>
          store.origin !== null && (system === 'linux' || system === 'darwin' || system === 'win32')
            ? installCommand(store.origin, system)
            : null
        }
        invite={signedOut ? undefined : () => setInviting(true)}
        signIn={
          signedOut && signIn
            ? () => {
                setOpenedFor(null);
                setContinuation(true);
                signIn();
              }
            : undefined
        }
        dismiss={async (id) => {
          const answer = await calls.dismiss(id);
          if (answer.ok) {
            setNotice(answer.value);
            if (answer.value === null) setOpenedFor(null);
          }
          return answer;
        }}
        onClose={() => setOpenedFor(null)}
      />
      {inviting && network && (
        <InviteDialog network={network.id} onClose={() => setInviting(false)} />
      )}
    </>
  );
}
