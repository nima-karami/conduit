import { IconChevron, IconDoc, IconSplit } from '../icons';

interface DiffControlsBarProps {
  sideBySide: boolean;
  /** Absent where only one layout fits. */
  onToggleSideBySide?: (() => void) | undefined;
  onPrevChange: () => void;
  onNextChange: () => void;
  hasChanges: boolean;
}

export function DiffControlsBar({
  sideBySide,
  onToggleSideBySide,
  onPrevChange,
  onNextChange,
  hasChanges,
}: DiffControlsBarProps) {
  return (
    <div className="diff-controls">
      {onToggleSideBySide && (
        <button
          className="iconbtn"
          title={sideBySide ? 'Switch to inline view' : 'Switch to side-by-side view'}
          onClick={onToggleSideBySide}
          aria-label={sideBySide ? 'Inline view' : 'Side-by-side view'}
        >
          {sideBySide ? <IconDoc /> : <IconSplit />}
        </button>
      )}
      <button
        className="iconbtn"
        title="Previous change"
        onClick={onPrevChange}
        disabled={!hasChanges}
        aria-label="Previous change"
      >
        <IconChevron className="rot-prev" />
      </button>
      <button
        className="iconbtn"
        title="Next change"
        onClick={onNextChange}
        disabled={!hasChanges}
        aria-label="Next change"
      >
        <IconChevron />
      </button>
    </div>
  );
}
