export function Toggle({
  value,
  onChange,
  ariaLabel,
  labelledBy,
  describedBy,
  disabled,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  ariaLabel?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`toggle ${value ? 'toggle--on' : ''}`}
      role="switch"
      aria-checked={value}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!value)}
    >
      <span className="toggle__knob" />
    </button>
  );
}
