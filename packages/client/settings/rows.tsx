import { createContext, useContext, useId, useRef, useState } from 'react';
import { ControlHint, ControlName } from '../components/toggle';
import { pushToast } from '../overlays/toast-store';
import './rows.css';

export const SettingLabel = createContext<(title: string) => React.ReactNode>((title) => title);

export function SettingTitle({ title }: { title: string }) {
  return <>{useContext(SettingLabel)(title)}</>;
}

export function Section({
  title,
  hint,
  status,
  detail,
  children,
  controlClassName,
  id,
}: {
  title: string;
  /** What the title can't say. A tooltip, and read out with the control; never a line. */
  hint?: string;
  /** What is going wrong or has changed, which is shown. */
  status?: React.ReactNode;
  detail?: React.ReactNode;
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
          <SettingTitle title={title} />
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
      {detail && <div className="set__detail">{detail}</div>}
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
 * A thing in a list: what it is, a dot when it needs the person, quiet detail, and one control.
 * `attention` is the dot's spoken text, so the state never rests on colour alone.
 */
export function ItemRow({
  icon,
  name,
  attention,
  detail,
  description,
  control,
  onOpen,
  open,
  dimmed,
}: {
  icon?: React.ReactNode;
  name: string;
  attention?: string;
  detail?: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  /** Opens the details in the side panel. */
  onOpen?(): void;
  open?: boolean;
  dimmed?: boolean;
}) {
  const what = (
    <>
      {icon && <span className="item-row__icon">{icon}</span>}
      <span className="item-row__label">
        <span className="item-row__title">
          <span className="item-row__name">
            <SettingTitle title={name} />
          </span>
          {attention && (
            <span className="item-row__dot" role="img" aria-label={attention} title={attention} />
          )}
        </span>
        {description && <span className="item-row__detail">{description}</span>}
      </span>
      {detail && <span className="item-row__detail">{detail}</span>}
    </>
  );
  return (
    <div
      className="item-row"
      data-setting={name}
      data-open={open || undefined}
      data-dimmed={dimmed || undefined}
    >
      {onOpen ? (
        <button type="button" className="item-row__what" aria-expanded={!!open} onClick={onOpen}>
          {what}
        </button>
      ) : (
        <div className="item-row__what">{what}</div>
      )}
      {control && <div className="item-row__control">{control}</div>}
    </div>
  );
}

/**
 * Every field in Settings saves alike: Enter or leaving it saves, Escape puts the old value back,
 * and only a failure says something. Spread the result on an input.
 */
export function useSavedField({
  value,
  save,
  failed,
  validate,
}: {
  value: string;
  /** False when it was refused or couldn't be saved. */
  save(next: string): boolean | Promise<boolean>;
  /** What the toast says then. */
  failed: string;
  validate?(next: string): boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  // Enter saves and then leaves the field, which would save a second time.
  const saving = useRef(false);
  const commit = async () => {
    if (saving.current || draft === null) return;
    const next = draft.trim();
    if (validate && !validate(next)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (next === value) {
      setDraft(null);
      return;
    }
    saving.current = true;
    let saved = false;
    try {
      saved = await save(next);
    } finally {
      saving.current = false;
      setDraft(null);
      if (!saved) pushToast({ message: failed, variant: 'error' });
    }
  };
  return {
    value: draft ?? value,
    'aria-invalid': invalid || undefined,
    // Overlay listeners see Escape before React can revert the draft.
    'data-field-escape': draft !== null || undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      setDraft(next);
      if (invalid && validate?.(next.trim())) setInvalid(false);
    },
    onBlur: () => void commit(),
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        void commit();
      } else if (event.key === 'Escape' && draft !== null) {
        // The same key leaves Settings when nothing is being edited.
        event.preventDefault();
        event.stopPropagation();
        setDraft(null);
        setInvalid(false);
      }
    },
  };
}
