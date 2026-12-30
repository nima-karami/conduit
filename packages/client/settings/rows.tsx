import { useEffect, useId, useState } from 'react';
import { ControlHint, ControlName } from '../components/toggle';

export function Section({
  title,
  hint,
  status,
  children,
  controlClassName,
  id,
}: {
  title: string;
  /** What the title can't say. A tooltip, and read out with the control; never a line. */
  hint?: string;
  /** What is going wrong or has changed, which is shown. */
  status?: React.ReactNode;
  id?: string;
  children: React.ReactNode;
  controlClassName?: string;
}) {
  const ownId = useId();
  const titleId = id ?? ownId;
  return (
    <section className="set" data-setting={title} tabIndex={-1}>
      <div className="set__label">
        <span id={titleId} className="set__title" title={hint}>
          {title}
        </span>
        {hint && (
          <span id={`${titleId}-hint`} className="sr-only">
            {hint}
          </span>
        )}
        {status && (
          <span id={`${titleId}-status`} className="set__desc">
            {status}
          </span>
        )}
      </div>
      <div className={`set__control${controlClassName ? ` ${controlClassName}` : ''}`}>
        <ControlName.Provider value={titleId}>
          <ControlHint.Provider value={hint ? `${titleId}-hint` : undefined}>
            {children}
          </ControlHint.Provider>
        </ControlName.Provider>
      </div>
    </section>
  );
}

/** A heading + a bordered block of related controls within a settings tab. */
export function SetGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="setgroup" data-setting={title} tabIndex={-1}>
      <h3 className="setgroup__title">{title}</h3>
      <div className="setgroup__body">{children}</div>
    </section>
  );
}

/**
 * Four settings are seeded from the theme (both fonts, the code surface, the icon pack) and
 * follow it until the user picks one. Nothing on screen said so, which made the stickiness
 * look like a bug the first time a theme switch left a font alone. This is that state, and
 * the way back: "Reset to theme" hands the axis back to the theme in one click.
 */
export function PinNote({ pinned, onFollow }: { pinned: boolean; onFollow: () => void }) {
  if (!pinned) return null;
  return (
    <button type="button" className="setpin setpin--btn" onClick={onFollow}>
      Reset to theme
    </button>
  );
}

/** A button that requires a second click to confirm a destructive action. */
export function ConfirmButton({
  label,
  onConfirm,
  danger,
  disabled,
}: {
  label: string;
  onConfirm: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      className={`btn ${armed ? (danger ? 'btn--danger' : 'btn--primary') : ''}`}
      disabled={disabled}
      onClick={() => {
        if (armed) {
          onConfirm();
          setArmed(false);
        } else setArmed(true);
      }}
    >
      {armed ? 'Click again to confirm' : label}
    </button>
  );
}
