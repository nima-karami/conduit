import { useId, useRef, useState } from 'react';
import { ModalLayer } from '../../components/modal-layer';
import { SegmentedRadios } from '../../components/segmented-radios';
import { Spinner } from '../../components/spinner';
import { IconCheck, IconCopy } from '../../icons';
import { pushToast } from '../../overlays/toast-store';
import { useFocusTrap } from '../../overlays/use-focus-trap';
import { useDirectory } from '../../shell/seams';
import { isOpen } from './machine-list';
import { MACHINES_STR } from './machines-strings';
import '../../new-session/new-session.css';

type System = 'linux' | 'darwin' | 'win32';
const { add: ADD, systems: SYSTEMS } = MACHINES_STR;
const OPTIONS = (['linux', 'darwin', 'win32'] as const).map((id) => ({ id, label: SYSTEMS[id] }));

export const installCommand = (origin: string, system: System) =>
  system === 'win32' ? `irm ${origin}/install.ps1 | iex` : `curl -fsSL ${origin}/install | sh`;

/** One command to run on the other computer. It names the machine as soon as one joins. */
export function AddMachine({
  origin,
  onOpen,
  onClose,
}: {
  origin: string;
  onOpen(machine: string): void;
  onClose(): void;
}) {
  const [system, setSystem] = useState<System>('linux');
  const [copied, setCopied] = useState<string | null>(null);
  const directory = useDirectory();
  const mine = (directory?.machines ?? [])
    .filter(isOpen)
    .filter(({ owner }) => owner === directory?.me);
  const [before] = useState<ReadonlySet<string>>(() => new Set(mine.map(({ id }) => id)));
  const joined = mine.find(({ id }) => !before.has(id));
  const frame = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { restoreFocus } = useFocusTrap(frame);
  const close = () => {
    restoreFocus();
    onClose();
  };
  const command = installCommand(origin, system);
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setCopied(command),
      () => pushToast({ message: ADD.copyFailed, variant: 'error' }),
    );
  const isCopied = copied === command;
  return (
    <ModalLayer onDismiss={close}>
      <div
        ref={frame}
        className="modal ns add-machine"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="ns__head">
          <span id={titleId} className="modal__title">
            {ADD.title}
          </span>
        </div>
        <div className="ns__body">
          <SegmentedRadios
            label={ADD.system}
            value={system}
            options={OPTIONS}
            onChange={setSystem}
            className="add-machine__system"
          />
          <div className="add-machine__command">
            <code>{command}</code>
            <button
              type="button"
              className="iconbtn"
              title={isCopied ? ADD.copied : ADD.copy}
              aria-label={isCopied ? ADD.copied : ADD.copy}
              onClick={() => void copy()}
            >
              {isCopied ? <IconCheck size={15} /> : <IconCopy size={15} />}
            </button>
          </div>
        </div>
        <div className="modal__foot">
          <span className="add-machine__state" role="status">
            {joined ? <IconCheck size={15} /> : <Spinner />}
            <span>{joined?.name ?? ADD.waiting}</span>
          </span>
          <button type="button" className="btn" onClick={close}>
            {joined ? MACHINES_STR.close : ADD.cancel}
          </button>
          {joined && (
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                close();
                onOpen(joined.id);
              }}
            >
              {ADD.open}
            </button>
          )}
        </div>
      </div>
    </ModalLayer>
  );
}
