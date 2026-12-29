import type { CSSProperties, FocusEvent, KeyboardEvent, ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { DROP, useSlidingFill } from '../motion/sliding-fill';
import './segmented.css';

export interface SegmentOption<T extends string = string> {
  id: T;
  /** The words shown. With `iconOnly` they are the accessible name and the tooltip instead. */
  label: string;
  icon?: ReactNode;
  iconOnly?: boolean;
  /** A colour shown before the label. */
  swatch?: string;
  count?: number;
  /** Accessible name, where the label alone says too little. */
  name?: string;
  tooltip?: string;
  disabled?: boolean;
  describedBy?: string;
  /** The tab's own id and its panel's, for `variant="tabs"`. */
  tabId?: string;
  controls?: string;
}

export interface SegmentedProps<T extends string> {
  /** Accessible name of the control. */
  label: string;
  /** The id of text on screen that already names it; used instead of `label`. */
  labelledBy?: string;
  /** Null, or a value no option has, selects nothing. */
  value: T | null;
  options: readonly SegmentOption<T>[];
  onChange: (next: T) => void;
  /** `radio` picks a setting or a filter, `tabs` switches the panel shown. */
  variant?: 'radio' | 'tabs';
  /** `picture` options are their `icon`, a picture that fills them, with the words on it. */
  size?: 'regular' | 'small' | 'picture';
  /** Takes the width of its container, shared equally between the options. */
  fullWidth?: boolean;
  disabled?: boolean;
  title?: string;
  /** False where every value walked through would be saved: arrows move focus, Space and Enter
      select (spec 2026-10-27-conduit-mcp-control-tools §9). */
  selectOnArrow?: boolean;
  /** For where the control sits. Its inside is not the caller's to style. */
  className?: string;
}

/** One of a few options shown side by side. */
export function Segmented<T extends string>({
  label,
  labelledBy,
  value,
  options,
  onChange,
  variant = 'radio',
  size = 'regular',
  fullWidth,
  disabled,
  title,
  selectOnArrow = true,
  className,
}: SegmentedProps<T>) {
  const group = useRef<HTMLDivElement>(null);
  const tabs = variant === 'tabs';
  useSlidingFill(group, '.segmented__option--on', DROP);
  // Manual activation only: the option holding focus owns the tab stop until focus leaves.
  const [focused, setFocused] = useState<T | null>(null);
  const open = options.filter((o) => !o.disabled);
  const current = selectOnArrow ? value : (focused ?? value);
  const tabStop = (open.find((o) => o.id === current) ?? open[0])?.id;

  // A row too narrow for its options scrolls; only the row, never the page around it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new value moves the chosen option
  useLayoutEffect(() => {
    const row = group.current;
    const chosen = row?.querySelector<HTMLElement>('.segmented__option--on');
    if (!row || !chosen) return;
    const before = chosen.offsetLeft - row.clientLeft;
    const after = before + chosen.offsetWidth - row.clientWidth;
    if (before < row.scrollLeft) row.scrollLeft = before;
    else if (after > row.scrollLeft) row.scrollLeft = after;
  }, [value]);

  const go = (id: T) => {
    if (!selectOnArrow) setFocused(id);
    else if (id !== value) onChange(id);
    group.current?.querySelector<HTMLButtonElement>(`[data-seg="${id}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || open.length === 0) return;
    const at = open.findIndex((o) => o.id === tabStop);
    const step = (delta: number) => open[(at + delta + open.length) % open.length].id;
    if (e.key === 'ArrowRight' || (!tabs && e.key === 'ArrowDown')) go(step(1));
    else if (e.key === 'ArrowLeft' || (!tabs && e.key === 'ArrowUp')) go(step(-1));
    else if (e.key === 'Home') go(open[0].id);
    else if (e.key === 'End') go(open[open.length - 1].id);
    else if (!selectOnArrow && (e.key === ' ' || e.key === 'Enter')) {
      // preventDefault below suppresses the button's own click, so this is the only activation.
      if (tabStop !== undefined && tabStop !== value) onChange(tabStop);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!group.current?.contains(e.relatedTarget as Node | null)) setFocused(null);
  };

  return (
    <div
      ref={group}
      role={tabs ? 'tablist' : 'radiogroup'}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-disabled={disabled ? 'true' : undefined}
      title={title}
      className={className ? `segmented ${className}` : 'segmented'}
      data-size={size}
      data-full-width={fullWidth || undefined}
      style={
        size === 'picture'
          ? ({ '--seg-picture-count': options.length } as CSSProperties)
          : undefined
      }
      onKeyDown={onKeyDown}
      onBlur={selectOnArrow ? undefined : onBlur}
    >
      {options.map((o) => {
        const counted = o.count === undefined ? o.label : `${o.label} (${o.count})`;
        return (
          <button
            key={o.id}
            type="button"
            role={tabs ? 'tab' : 'radio'}
            id={o.tabId}
            data-seg={o.id}
            aria-controls={o.controls}
            aria-describedby={o.describedBy}
            aria-checked={tabs ? undefined : o.id === value}
            aria-selected={tabs ? o.id === value : undefined}
            // Spelled out: `text-transform: uppercase` (--label-case) is folded by Chrome into a
            // name computed from the text.
            aria-label={o.name ?? counted}
            title={o.tooltip ?? (o.iconOnly ? o.label : undefined)}
            tabIndex={o.id === tabStop ? 0 : -1}
            disabled={disabled || o.disabled}
            className={
              o.id === value ? 'segmented__option segmented__option--on' : 'segmented__option'
            }
            onFocus={selectOnArrow ? undefined : () => setFocused(o.id)}
            onClick={() => onChange(o.id)}
          >
            {o.swatch && <span className="segmented__swatch" style={{ background: o.swatch }} />}
            {size === 'picture' && o.icon ? (
              <span className="segmented__picture">{o.icon}</span>
            ) : (
              o.icon
            )}
            {!o.iconOnly && <span className="segmented__label">{o.label}</span>}
            {o.count !== undefined && <span className="segmented__count">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
