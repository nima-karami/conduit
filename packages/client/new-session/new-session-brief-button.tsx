import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { IconDoc } from '../icons';
import type { Rect } from '../workbench/menu-position';
import { BRIEF_STR } from './role-brief-strings';

/** The role brief and the launch command: seldom changed, so one icon holds both. */
export function NewSessionBriefButton({
  changed,
  children,
}: {
  /** The brief isn't the agent's own default. */
  changed: boolean;
  children: ReactNode;
}) {
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const open = anchor !== null;
  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);
  const close = () => {
    setAnchor(null);
    triggerRef.current?.focus();
  };
  const name = changed ? BRIEF_STR.changed : BRIEF_STR.label;
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`iconbtn iconbtn--sm ns__quiet ns-brief-button${changed ? ' ns-brief-button--changed' : ''}`}
        aria-label={name}
        title={name}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          if (open) return close();
          const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
          setAnchor({ left, right, top, bottom });
        }}
      >
        <IconDoc size={14} />
      </button>
      {anchor && (
        <Popover
          ref={panelRef}
          anchor={anchor}
          align="end"
          role="dialog"
          aria-label={BRIEF_STR.label}
          tabIndex={-1}
          className="ns-brief-panel"
          triggerRef={triggerRef}
          onClose={close}
        >
          <div className="ns-brief-panel__body">{children}</div>
        </Popover>
      )}
    </>
  );
}
