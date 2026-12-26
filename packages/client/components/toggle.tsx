import { createContext, useContext } from 'react';

/** The id of the text that names the control it wraps, for a setting row whose control has none. */
export const ControlName = createContext<string | undefined>(undefined);
/** The id of the text that says more about the setting, where its row has any. */
export const ControlHint = createContext<string | undefined>(undefined);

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
  const row = useContext(ControlName);
  const hint = useContext(ControlHint);
  return (
    <button
      type="button"
      className={`toggle ${value ? 'toggle--on' : ''}`}
      role="switch"
      aria-checked={value}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy ?? (ariaLabel ? undefined : row)}
      aria-describedby={describedBy ?? hint}
      disabled={disabled}
      onClick={(e) => {
        // The knob thins on its way, which a switch that only appears must not.
        e.currentTarget.dataset.flipped = '';
        onChange(!value);
      }}
    >
      <span className="toggle__knob" />
    </button>
  );
}
