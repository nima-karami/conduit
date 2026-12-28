import type { AgentKind } from '@conduit/workspace/sidebar-view';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Popover } from '../components/popover';
import { pressedAfresh } from '../components/pressed-afresh';
import { IconCheck, IconMore, SessionGlyph } from '../icons';
import { useSlidingLight } from '../motion/sliding-fill';
import { moveMenuFocus } from '../overlays/menu-focus';
import { SIDEBAR_STR } from '../sessions/sidebar-strings';
import type { ViewMenuModel, ViewMenuOption, ViewMenuSection } from '../sessions/sidebar-view-menu';
import type { Rect } from '../workbench/menu-position';
import { menuToggleIntent } from '../workbench/menu-toggle';
import { isMouseClick } from './dashboard-pointer-focus';

const FIRST_CHOICE = '[role="menuitemradio"], [role="menuitemcheckbox"]';
const FIRST_ROW = `.ctxmenu__item, ${FIRST_CHOICE}`;

const NO_ACTIONS: readonly ViewMenuAction[] = [];

/** Something done once: it closes the menu, unlike a choice. */
export interface ViewMenuAction {
  label: string;
  run(byMouse: boolean): void;
}

/** A header button (⋯ unless it has its own icon) and the menu it opens (sort / group / filter), in
 *  the context menu's own surface and row styling. Picks apply at once and the menu stays open. */
export function ViewMenu({
  label,
  model,
  icon = <IconMore size={15} />,
  customizedLabel = SIDEBAR_STR.viewMenu.customized,
  resetLabel = SIDEBAR_STR.viewMenu.reset,
  actions = NO_ACTIONS,
  buttonRef,
}: {
  label: string;
  model: ViewMenuModel;
  icon?: ReactNode;
  customizedLabel?: string;
  resetLabel?: string;
  /** Rows ahead of the choices. */
  actions?: readonly ViewMenuAction[];
  /** For whoever gives focus back to the button. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
}) {
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const ownRef = useRef<HTMLButtonElement>(null);
  const triggerRef = buttonRef ?? ownRef;
  const menuRef = useRef<HTMLDivElement>(null);
  useSlidingLight(menuRef, '.ctxmenu__item', anchor !== null);
  const wasOpenRef = useRef(false);
  const everOpenRef = useRef(false);
  // Read while the menu is still mounted: after it unmounts focus is already on <body>.
  const returnFocusRef = useRef(false);
  const open = anchor !== null;
  const customized = model.reset !== null;
  const hasChips = model.sections.some((s) => s.chips);

  useEffect(() => {
    if (open) {
      everOpenRef.current = true;
      menuRef.current?.querySelector<HTMLElement>(FIRST_ROW)?.focus();
      return;
    }
    if (everOpenRef.current && returnFocusRef.current) triggerRef.current?.focus();
    everOpenRef.current = false;
  }, [open, triggerRef]);

  // Only the keyboard hands focus back: after an outside click the click's own target owns it.
  const dismiss = useCallback((viaKeyboard: boolean) => {
    returnFocusRef.current = viaKeyboard && !!menuRef.current?.contains(document.activeElement);
    setAnchor(null);
  }, []);

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    // A keyboard click never saw the mousedown that records the open state.
    const wasOpen = e.detail === 0 ? open : wasOpenRef.current;
    if (menuToggleIntent(wasOpen) === 'close') {
      dismiss(false);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    setAnchor({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  };

  const reset = () => {
    model.reset?.();
    // The Reset button leaves with the customisation it clears; keep focus inside the menu.
    queueMicrotask(() => menuRef.current?.querySelector<HTMLElement>(FIRST_CHOICE)?.focus());
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="iconbtn iconbtn--sm viewmenu__trigger"
        title={label}
        aria-label={customized ? `${label}, ${customizedLabel}` : label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-on={customized || undefined}
        onMouseDown={(e) => {
          pressedAfresh(e.currentTarget);
          wasOpenRef.current = open;
        }}
        onClick={onClick}
      >
        {icon}
      </button>
      {anchor && (
        <Popover
          ref={menuRef}
          anchor={anchor}
          align="end"
          role="menu"
          aria-label={label}
          className={`ctxmenu viewmenu${hasChips ? ' viewmenu--chips' : ''}`}
          triggerRef={triggerRef}
          onClose={() => dismiss(false)}
          onEscape={() => dismiss(true)}
          onKeyDown={moveMenuFocus}
        >
          <div className="ctxmenu__scroll">
            {actions.map(({ label: name, run }) => (
              <button
                key={name}
                type="button"
                role="menuitem"
                className="ctxmenu__item viewmenu__option"
                onClick={(e) => {
                  dismiss(false);
                  run(isMouseClick(e));
                }}
              >
                <span className="ctxmenu__label">{name}</span>
              </button>
            ))}
            {model.sections.map((section, i) => (
              <Section
                key={section.id}
                section={section}
                resetLabel={resetLabel}
                onReset={i === 0 && model.reset ? reset : null}
              />
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

function Section({
  section,
  resetLabel,
  onReset,
}: {
  section: ViewMenuSection;
  resetLabel: string;
  onReset: (() => void) | null;
}) {
  const labelId = useId();
  return (
    <div className="viewmenu__section" role="group" aria-labelledby={labelId}>
      <div className="viewmenu__head">
        <span className="viewmenu__label" id={labelId}>
          {section.label}
        </span>
        {onReset && (
          <button type="button" role="menuitem" className="viewmenu__reset" onClick={onReset}>
            {resetLabel}
          </button>
        )}
      </div>
      {section.options.map((o) => (
        <Option key={o.id} option={o} kind={section.kind} />
      ))}
      {section.chips?.map((row) => (
        <div key={row.label} className="viewmenu__chips" role="group" aria-label={row.label}>
          {row.items.map((c) => (
            <button
              key={c.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={c.checked}
              className="viewmenu__chip"
              onClick={c.onSelect}
            >
              {c.glyph && <KindGlyph kind={c.glyph} />}
              {c.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

function Option({ option, kind }: { option: ViewMenuOption; kind: 'radio' | 'check' }) {
  return (
    <button
      type="button"
      role={kind === 'radio' ? 'menuitemradio' : 'menuitemcheckbox'}
      aria-checked={option.checked}
      className="ctxmenu__item viewmenu__option"
      onClick={option.onSelect}
    >
      <span className={`viewmenu__ind viewmenu__ind--${kind}`} aria-hidden>
        {kind === 'check' && option.checked && <IconCheck size={10} />}
      </span>
      <span className="ctxmenu__label">{option.label}</span>
      {option.hint !== undefined && <span className="ctxmenu__hint">{option.hint}</span>}
    </button>
  );
}

/** `other` has no mark of its own; the neutral robot stands for "any other agent". */
function KindGlyph({ kind }: { kind: AgentKind }) {
  return <SessionGlyph icon={kind === 'other' ? 'agent' : kind} size={14} />;
}
