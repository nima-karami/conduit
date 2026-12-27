import { split } from '@conduit/workspace/contracts/machine-id';
import { NATIVE_LAUNCH_REFUSAL_MESSAGES } from '@conduit/workspace/contracts/native-launch';
import { presentRoots } from '@conduit/workspace/session-folders';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import type { Session } from '@conduit/workspace/types';
import { useMemo, useState } from 'react';
import {
  asHomeFailedToast,
  asHomeLabel,
  asHomeSegments,
  CANT_START_TITLE,
  LOCATE_LABEL,
  MISSING_HOME_TITLE,
  nativePath,
  notFoundSegments,
  RELAUNCH_LABEL,
  resumeRefusalMessage,
} from '../agent-setup/agent-scope-copy';
import { post } from '../bridge';
import { getDirtySnapshot } from '../editor/dirty-store';
import { createFolderActions } from '../files/folder-actions';
import { useMachineChoices } from '../folder-browser/machine-choices';
import { RemoteAddFolder } from '../folder-browser/remote-add-folder';
import { requestHost } from '../host-request';
import { pushToast } from '../overlays/toast-store';
import { sessionSections } from '../sessions/session-sections';
import { SERVICE_UNAVAILABLE_COPY } from '../shell/server-unavailable';

const SET_HOME_TIMEOUT_MS = 10_000;

/** The 12d centre state for a non-running session whose home is gone (mf-live-edits §2.6).
 *  A fragment: CenterPane owns the `.session-stale` wrapper and its Waiting line. No autofocus — it
 *  must never take focus from the terminal (spec §9). */
export function MissingHomeState({ session, onFixed }: { session: Session; onFixed: () => void }) {
  const [pending, setPending] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const elsewhere = split(session.id).machine;
  const machines = useMachineChoices();
  // Only a machine's owner may widen what others reach there (Network core §8).
  const mayChange = elsewhere === null || machines.some(({ id, mine }) => id === elsewhere && mine);
  const id = session.id;
  // Locate is mf-files' one renderer helper (locked L11): its picker, replace and toasts.
  const actions = useMemo(
    () =>
      createFolderActions({
        sessionId: id,
        request: requestHost,
        post,
        toast: pushToast,
        dirtyPaths: getDirtySnapshot,
        mayAdd: false,
      }),
    [id],
  );
  const home = sessionSections(session).find((f) => f.kind === 'home');
  const candidate = presentRoots(session)[0];
  const candidateName = candidate === undefined ? '' : sessionNameFromPath(candidate);

  const run = async (op: () => Promise<boolean>) => {
    setPending(true);
    const fixed = await op().finally(() => setPending(false));
    if (fixed) onFixed();
  };

  const locate = () =>
    run(async () => (home ? (await actions.locate(home)).kind === 'located' : false));

  const makeHome = (path: string, folder: string) =>
    run(async () => {
      const r = await requestHost(
        (requestId) => ({ type: 'session:setHome', sessionId: id, path, requestId }),
        ['session:opResult'],
        SET_HOME_TIMEOUT_MS,
      );
      if (r?.ok) return true;
      pushToast({
        message:
          r?.reason === 'server-unavailable' ? SERVICE_UNAVAILABLE_COPY : asHomeFailedToast(folder),
        variant: 'error',
      });
      return false;
    });

  return (
    <>
      <h2 className="session-stale__title">{MISSING_HOME_TITLE}</h2>
      <p className="session-stale__path" dir="ltr">
        {nativePath(session.home)}
      </p>
      <div className="session-stale__actions">
        {mayChange && (
          <button
            type="button"
            className="btn btn--primary"
            disabled={pending}
            onClick={() => (elsewhere ? setChoosing(true) : void locate())}
          >
            {LOCATE_LABEL}
          </button>
        )}
        {mayChange && candidate !== undefined && (
          <button
            type="button"
            className="btn session-stale__usehome"
            disabled={pending}
            title={nativePath(candidate)}
            aria-label={asHomeLabel(candidateName)}
            onClick={() => void makeHome(candidate, candidateName)}
          >
            {asHomeSegments(candidateName).map((seg) =>
              seg.kind === 'name' ? (
                <span key="name" className="session-stale__usehome-name">
                  {seg.text}
                </span>
              ) : (
                seg.text
              ),
            )}
          </button>
        )}
      </div>
      {choosing && (
        <RemoteAddFolder
          sessionId={id}
          replacing={session.home}
          onAdded={() => {
            setChoosing(false);
            onFixed();
          }}
          onClose={() => setChoosing(false)}
        />
      )}
    </>
  );
}

/** The centre state for a session whose last start was refused because its command isn't on
 *  PATH (review B1). Relaunch is the retry; the same fragment contract as MissingHomeState. */
export function StartRefusedState({
  session,
  onRelaunch,
  relaunchRef,
}: {
  session: Session;
  onRelaunch: (id: string) => void;
  relaunchRef: ((el: HTMLButtonElement | null) => void) | null;
}) {
  const refusal = session.startRefusal;
  if (!refusal) return null;
  if (refusal.reason === 'conversation-resume') {
    const resolve = (action: 'retry' | 'start-new') =>
      post({
        type: 'session:resolveConversationResume',
        sessionId: session.id,
        refusalId: refusal.refusalId,
        action,
      });
    return (
      <>
        <h2 className="session-stale__title">Could not resume conversation</h2>
        <p role="status" className="session-stale__detail">
          {resumeRefusalMessage[refusal.problem]}
        </p>
        <div className="session-stale__actions">
          <button
            type="button"
            className="btn btn--primary"
            ref={relaunchRef}
            onClick={() => resolve('retry')}
          >
            Retry
          </button>
          <button type="button" className="btn" onClick={() => resolve('start-new')}>
            Start new conversation
          </button>
        </div>
      </>
    );
  }
  return (
    <>
      <h2 className="session-stale__title">{CANT_START_TITLE}</h2>
      <p className="session-stale__detail">
        {refusal.reason === 'native_permissions'
          ? NATIVE_LAUNCH_REFUSAL_MESSAGES[refusal.problem]
          : notFoundSegments(refusal.command).map((seg) =>
              seg.kind === 'name' ? (
                <span key="name" className="session-stale__cmd" dir="ltr">
                  {seg.text}
                </span>
              ) : (
                seg.text
              ),
            )}
      </p>
      <button
        ref={relaunchRef}
        type="button"
        className="btn btn--primary"
        onClick={() => onRelaunch(session.id)}
      >
        {RELAUNCH_LABEL}
      </button>
    </>
  );
}
