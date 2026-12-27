import { useId, useRef } from 'react';
import { openExternal, post } from '../bridge';
import { ModalLayer } from '../components/modal-layer';
import { middleClickProps } from '../middle-click';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { CHROME_STR } from '../shell/chrome-strings';
import { ReleaseNotesMarkdown, releaseTagUrl } from './release-notes-markdown';
import { relaunchText } from './update-card';

export interface ReleaseNotesView {
  version: string;
  notes: string;
  currentVersion?: string;
}

export function WhatsNewDialog({
  release,
  ready,
  onClose,
  onShowAllNotes,
}: {
  release: ReleaseNotesView;
  ready: boolean;
  onClose(): void;
  /** Settings takes focus from here, so the dialog does not hand it back to its opener. */
  onShowAllNotes(): void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { restoreFocus } = useFocusTrap(dialogRef);
  const close = () => {
    onClose();
    requestAnimationFrame(restoreFocus);
  };
  return (
    <ModalLayer pops onDismiss={close}>
      <div
        ref={dialogRef}
        className="whats-new"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        data-whats-new
      >
        <div className="modal__head">
          <h2 id={titleId} className="whats-new__title modal__title">
            {CHROME_STR.update.title(release.version)}
          </h2>
          {release.currentVersion && (
            <p className="whats-new__current modal__sub">
              {CHROME_STR.update.current(release.currentVersion)}
            </p>
          )}
        </div>
        <div className="whats-new__body">
          <ReleaseNotesMarkdown markdown={release.notes} />
        </div>
        <div className="whats-new__footer modal__foot">
          <button type="button" className="whats-new__linkbtn" onClick={onShowAllNotes}>
            {CHROME_STR.update.allNotes}
          </button>
          <a
            href={releaseTagUrl(release.version)}
            {...middleClickProps(() => openExternal(releaseTagUrl(release.version)))}
            onClick={(e) => {
              e.preventDefault();
              openExternal(e.currentTarget.href);
            }}
          >
            {CHROME_STR.update.fullNotes}
          </a>
          <span className="whats-new__spacer" />
          <button type="button" className="btn" autoFocus onClick={close}>
            {CHROME_STR.update.later}
          </button>
          {ready && release.currentVersion && (
            <button
              type="button"
              className="btn btn--primary"
              title={relaunchText().title}
              onClick={() => post({ type: 'updateRelaunch' })}
            >
              {relaunchText().label}
            </button>
          )}
        </div>
      </div>
    </ModalLayer>
  );
}
