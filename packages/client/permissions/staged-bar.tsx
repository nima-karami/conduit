import { keepToastsAbove } from '../overlays/toast-side';

export function StagedBar({
  count,
  disabled,
  discardDisabled = disabled,
  onDiscard,
  onReview,
}: {
  count: number;
  disabled: boolean;
  discardDisabled?: boolean;
  onDiscard(): void;
  onReview(): void;
}) {
  return (
    <div className="permission-stage-bar" ref={keepToastsAbove}>
      <span role="status">{count === 1 ? '1 change' : `${count} changes`}</span>
      <button className="btn btn--sm" type="button" disabled={discardDisabled} onClick={onDiscard}>
        Discard
      </button>
      <button
        className="btn btn--sm btn--primary"
        type="button"
        disabled={disabled}
        onClick={onReview}
      >
        Review
      </button>
    </div>
  );
}
