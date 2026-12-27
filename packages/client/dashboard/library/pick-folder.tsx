import { useEffect, useMemo, useRef } from 'react';
import { ModalLayer } from '../../components/modal-layer';
import { FolderBrowser } from '../../folder-browser/folder-browser';
import { FOLDER_STR } from '../../folder-browser/folder-browser-strings';
import { type MachineChoice, useHiddenFolders } from '../../folder-browser/machine-choices';
import { foldersOn } from '../../host/folders';
import { useFocusTrap } from '../../overlays/use-focus-trap';
import { ErrorMessage, useLibrary } from './common';

/** A folder on another machine. It stays open until that machine has taken the folder. */
export function PickFolder({
  machine,
  choose,
  close: leave,
}: {
  machine: MachineChoice;
  /** Returns what drops the answer when the person leaves first. */
  choose(root: string): () => void;
  close(): void;
}) {
  const { busy, error, dismiss, dialogs } = useLibrary();
  const abandon = useRef(() => {});
  const close = () => {
    abandon.current();
    leave();
  };
  const calls = useMemo(() => foldersOn(machine.id), [machine.id]);
  const [hidden, setHidden] = useHiddenFolders();
  const ref = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(ref);
  useEffect(() => {
    dialogs(1);
    return () => dialogs(-1);
  }, [dialogs]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
    return restoreFocus;
  }, [restoreFocus]);
  return (
    <ModalLayer pops onDismiss={close}>
      <div
        ref={ref}
        className="modal fb-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={FOLDER_STR.title}
      >
        <FolderBrowser
          calls={calls}
          machine={machine}
          hidden={hidden}
          onHiddenChange={setHidden}
          busy={busy}
          onChoose={(root) => {
            abandon.current = choose(root);
          }}
          onBack={close}
        />
        {error && <ErrorMessage message={error} close={dismiss} />}
      </div>
    </ModalLayer>
  );
}
