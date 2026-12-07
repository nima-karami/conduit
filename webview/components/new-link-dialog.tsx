import { Fragment, useId, useRef } from 'react';
import { useFocusTrap } from '../use-focus-trap';
import { ModalLayer } from './modal-layer';

const choices = [
  {
    title: 'My own computer',
    items: [
      {
        id: 'machine',
        title: 'Add a machine over SSH',
        details: 'See and drive its agents from here.',
      },
    ],
  },
  {
    title: 'Another person',
    items: [
      { id: 'invite', title: 'Invite someone', details: 'They see nothing until you give access.' },
      { id: 'join', title: 'I have an invite', details: 'Paste what they sent you.' },
    ],
  },
] as const;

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
          {choices.map((group) => (
            <Fragment key={group.title}>
              <h3>{group.title}</h3>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="btn"
                  autoFocus={item.id === 'machine'}
                  onClick={() => {
                    restoreFocus();
                    onChoose(item.id);
                  }}
                >
                  <strong>{item.title}</strong>
                  <span>{item.details}</span>
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
    </ModalLayer>
  );
}
