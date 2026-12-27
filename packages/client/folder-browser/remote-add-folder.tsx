import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import type { SessionOpReason } from '@conduit/workspace/protocol';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { foldersOn } from '../host/folders';
import { requestHost } from '../host-request';
import { FolderBrowser } from './folder-browser';
import { FOLDER_STR } from './folder-browser-strings';
import { useHiddenFolders, useMachineChoices } from './machine-choices';

const ADD_TIMEOUT_MS = 15_000;

function refusal(reason: SessionOpReason | undefined, folder: string, machine: string): string {
  if (reason === 'duplicate') return FOLDER_STR.add.duplicate(folder);
  if (reason === 'overlaps') return FOLDER_STR.add.overlaps(folder);
  if (reason === 'server-unavailable') return FOLDER_STR.failure.offline(machine);
  return FOLDER_STR.add.failed(folder);
}

/** Add folder for a session on another machine. `sessionId` and the added path carry the machine. */
export function RemoteAddFolder({
  sessionId,
  onAdded,
  onClose,
}: {
  sessionId: string;
  onAdded(path: string): void;
  onClose(): void;
}) {
  const machineId = split(sessionId).machine;
  const machine = useMachineChoices().find((one) => one.id === machineId);
  const calls = useMemo(() => foldersOn(machineId), [machineId]);
  const [hidden, setHidden] = useHiddenFolders();
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  /** The answer being waited for. Going back stops waiting. */
  const asked = useRef<symbol | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (chosen === null) dialogRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
    else confirmRef.current?.focus();
  }, [chosen]);

  // The machine refuses anyone else too; this only keeps them from choosing in vain.
  if (!machine?.mine) return null;

  const back = () => {
    asked.current = null;
    setAdding(false);
    setError(null);
    setChosen(null);
  };
  const add = async (path: string) => {
    if (asked.current) return;
    const mine = Symbol('add');
    asked.current = mine;
    setAdding(true);
    setError(null);
    const address = qualify(machineId, path);
    const reply = await requestHost(
      (requestId) => ({ type: 'session:addRoot', sessionId, path: address, requestId }),
      ['session:opResult'],
      ADD_TIMEOUT_MS,
    );
    if (asked.current !== mine) return;
    asked.current = null;
    setAdding(false);
    if (reply?.ok) onAdded(address);
    else {
      const folder = sessionNameFromPath(path);
      // Adding it again is safe: the machine then says it is already there.
      setError(
        reply ? refusal(reply.reason, folder, machine.name) : FOLDER_STR.add.unknown(folder),
      );
    }
  };

  return (
    <ModalLayer pops onDismiss={chosen === null ? onClose : back}>
      <div
        ref={dialogRef}
        className={`modal ${chosen === null ? 'fb-dialog' : 'fb-confirm'}`}
        role="dialog"
        aria-modal="true"
        aria-label={chosen === null ? FOLDER_STR.title : FOLDER_STR.add.title}
      >
        {/* Kept while the warning shows, so Back returns to the same folder and row. */}
        <div className="fb-stay" hidden={chosen !== null}>
          <FolderBrowser
            calls={calls}
            machine={machine}
            hidden={hidden}
            onHiddenChange={setHidden}
            onChoose={setChosen}
            onBack={onClose}
          />
        </div>
        {chosen !== null && (
          <>
            <h2 className="fb-confirm__title">{FOLDER_STR.add.title}</h2>
            <span className="fb-confirm__path">{chosen}</span>
            <p className="fb-confirm__text">{FOLDER_STR.add.everyone}</p>
            {error && (
              <p className="fb-confirm__error" role="alert">
                {error}
              </p>
            )}
            <div className="modal__foot">
              <button type="button" className="btn" onClick={back}>
                {FOLDER_STR.back}
              </button>
              <button
                ref={confirmRef}
                type="button"
                className="btn btn--primary"
                disabled={adding}
                onClick={() => void add(chosen)}
              >
                {FOLDER_STR.add.title}
              </button>
            </div>
          </>
        )}
      </div>
    </ModalLayer>
  );
}
