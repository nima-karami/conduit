import { IconChevron, IconPlus, IconRefresh, IconTrash } from '../icons';
import type { MarksSnapshot } from './review-marks-store';
import type { NotesSnapshot } from './review-notes-store';
import './review-save-failures.css';

interface Props {
  notes: NotesSnapshot['failures'];
  marks: MarksSnapshot['failures'];
  onRetryNote(id: number): void;
  onDiscardNote(id: number): void;
  onRetryMark(id: number): void;
  onDiscardMark(id: number): void;
}

const noteReason: Record<NotesSnapshot['failures'][number]['status'], string> = {
  changed: 'Note changed elsewhere.',
  failed: 'Note couldn’t be saved.',
  gone: 'Note was deleted.',
  refused: 'Note access changed.',
};

function SaveFailureRow({
  text,
  path,
  reason,
  detail,
  keepAsNew = false,
  retry,
  discard,
}: {
  text?: string;
  path?: string;
  reason: string;
  detail?: string;
  keepAsNew?: boolean;
  retry(): void;
  discard(): void;
}) {
  const retryLabel = keepAsNew ? 'Keep as new note' : 'Retry';
  return (
    <li className="review-save-failures__row">
      <div className="review-save-failures__content">
        {text && (
          <div className="rnote__body" title={path}>
            {text}
          </div>
        )}
        <span className="review-save-failures__reason" role="status" title={detail}>
          {reason}
        </span>
      </div>
      <div className="review-save-failures__actions">
        <button
          type="button"
          className="iconbtn iconbtn--sm"
          aria-label={retryLabel}
          title={retryLabel}
          onClick={retry}
        >
          {keepAsNew ? <IconPlus size={14} /> : <IconRefresh size={14} />}
        </button>
        <button
          type="button"
          className="iconbtn iconbtn--sm"
          aria-label="Discard"
          title="Discard"
          onClick={discard}
        >
          <IconTrash size={14} />
        </button>
      </div>
    </li>
  );
}

export function ReviewSaveFailures({
  notes,
  marks,
  onRetryNote,
  onDiscardNote,
  onRetryMark,
  onDiscardMark,
}: Props) {
  if (!notes.length && !marks.length) return null;
  return (
    <details className="review-save-failures" open>
      <summary>
        <IconChevron size={14} />
        <span>Unsaved review changes</span>
      </summary>
      <ul className="review-save-failures__list">
        {notes.map(({ id, change: { patch }, status, message }) => {
          const text =
            patch.op === 'edit' ? patch.body : patch.op === 'add' ? patch.note.body : undefined;
          return (
            <SaveFailureRow
              key={id}
              text={text}
              reason={noteReason[status]}
              detail={message}
              keepAsNew={status === 'gone'}
              retry={() => onRetryNote(id)}
              discard={() => onDiscardNote(id)}
            />
          );
        })}
        {marks.map(({ id, change: { mark }, status, message }) => (
          <SaveFailureRow
            key={id}
            text={mark.path.split('/').at(-1)}
            path={mark.path}
            reason={status === 'refused' ? 'Mark access changed.' : 'Mark couldn’t be saved.'}
            detail={message}
            retry={() => onRetryMark(id)}
            discard={() => onDiscardMark(id)}
          />
        ))}
      </ul>
    </details>
  );
}
