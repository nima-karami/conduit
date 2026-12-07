import { useId, useRef } from 'react';
import { useFocusTrap } from '../use-focus-trap';
import { ModalLayer } from './modal-layer';

export function NewLinkDialog({
  onClose,
  onChoose,
}: {
  onClose: () => void;
  onChoose: (choice: 'machine' | 'invite' | 'join') => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(ref);
  const id = useId();
  const close = () => {
    restoreFocus();
    onClose();
  };

  return (
    <ModalLayer onDismiss={close}>
      <div ref={ref} className="modal machine-dialog" role="dialog" aria-modal aria-labelledby={id}>
        <div className="modal__head">
          <span className="modal__title modal__title--compact" id={id}>
            New link
          </span>
        </div>
        <div className="modal__body new-link-dialog__choices">
          <p>Work with another computer, or with another person.</p>
          <h3>My own computer</h3>
          <button
            type="button"
            className="btn"
            autoFocus
            onClick={() => {
              restoreFocus();
              onChoose('machine');
            }}
          >
            <strong>Add a machine over SSH</strong>
            <span>See and drive its agents from here.</span>
          </button>
          <h3>Another person</h3>
          <button
            type="button"
            className="btn"
            onClick={() => {
              restoreFocus();
              onChoose('invite');
            }}
          >
            <strong>Invite someone</strong>
            <span>They see nothing until you give access.</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              restoreFocus();
              onChoose('join');
            }}
          >
            <strong>I have an invite</strong>
            <span>Paste what they sent you.</span>
          </button>
        </div>
      </div>
    </ModalLayer>
  );
}
