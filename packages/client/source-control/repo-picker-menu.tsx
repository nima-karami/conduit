/**
 * Repo picker dropdown (multi-repo awareness). Lists the session's repos (name, tag, sub-path),
 * optionally led by an "Auto" row that unpins and followed by a footer action. Reuses the app's
 * `Popover` and its `.ctxmenu` styling, with ↑/↓ + Enter. The host validates the chosen root — the renderer never
 * spawns git.
 */

import type { RepoTag } from '@conduit/workspace/repo-scan';
import { useEffect, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { IconCheck } from '../icons';
import { HIGHLIGHT, useSlidingFill } from '../motion/sliding-fill';
import { useHoverGate } from '../overlays/hover-gate';

const TAG_LABEL: Record<RepoTag, string> = {
  home: 'Home',
  nested: 'Nested',
  attached: 'Attached',
};

export const repoTagLabel = (tag: RepoTag): string => TAG_LABEL[tag];

export function RepoTagPill({ tag }: { tag: RepoTag }) {
  return <span className={`repo-head__tag repo-head__tag--${tag}`}>{TAG_LABEL[tag]}</span>;
}

export interface RepoMenuRow {
  root: string;
  name: string;
  tag: RepoTag;
  sub?: string;
  checked: boolean;
}

type Entry =
  | { kind: 'auto'; label: string; checked: boolean }
  | { kind: 'repo'; row: RepoMenuRow }
  | { kind: 'footer'; label: string; onPick: () => void };

export function RepoPickerMenu({
  rows,
  auto,
  footer,
  triggerRef,
  ariaLabel,
  onPick,
  onClose,
}: {
  rows: RepoMenuRow[];
  /** Absent → no Auto row. */
  auto?: { label: string; checked: boolean };
  /** Rendered after a separator. */
  footer?: { label: string; onPick: () => void };
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  ariaLabel: string;
  /** `null` = the Auto row. */
  onPick: (root: string | null) => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [anchor] = useState(() => triggerRef.current?.getBoundingClientRect() ?? new DOMRect());
  const list = useRef<HTMLDivElement>(null);
  useSlidingFill(list, '.ctxmenu__item--active', HIGHLIGHT);
  const entries: Entry[] = [
    ...(auto ? [{ kind: 'auto' as const, ...auto }] : []),
    ...rows.map((row) => ({ kind: 'repo' as const, row })),
    ...(footer ? [{ kind: 'footer' as const, ...footer }] : []),
  ];
  const [activeIndex, setActiveIndex] = useState(() => {
    const i = entries.findIndex((e) =>
      e.kind === 'auto' ? e.checked : e.kind === 'repo' && e.row.checked,
    );
    return i >= 0 ? i : 0;
  });

  // A repo scan can re-list the rows under a pointer that has not moved: that restarts the gate.
  const hover = useHoverGate(JSON.stringify(rows.map((r) => r.root)));

  // Focus the menu on open so the roving ↑/↓/Enter keyboard nav works without a click.
  useEffect(() => {
    menuRef.current?.focus();
  }, []);

  const pickEntry = (e: Entry) => {
    if (e.kind === 'auto') onPick(null);
    else if (e.kind === 'repo') onPick(e.row.root);
    else e.onPick();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, entries.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = entries[activeIndex];
      if (entry) pickEntry(entry);
    }
  };

  const itemClass = (i: number) =>
    `ctxmenu__item repo-picker-menu__row${activeIndex === i ? ' ctxmenu__item--active' : ''}`;
  const check = (on: boolean) => on && <IconCheck size={14} className="ctxmenu__check" />;

  return (
    <Popover
      ref={menuRef}
      anchor={anchor}
      align="start"
      triggerRef={triggerRef}
      onClose={onClose}
      className="ctxmenu repo-picker-menu"
      role="menu"
      aria-label={ariaLabel}
      data-pointer={hover.pointer}
      onKeyDown={onKeyDown}
      tabIndex={-1}
    >
      <div ref={list} className="ctxmenu__scroll">
        {entries.flatMap((e, i) => {
          if (e.kind === 'footer')
            return [
              <div key="footer-sep" className="ctxmenu__sep" />,
              <button
                key="footer"
                type="button"
                role="menuitem"
                className={itemClass(i)}
                onPointerMove={(ev) => {
                  if (hover.moved(ev)) setActiveIndex(i);
                }}
                onClick={() => pickEntry(e)}
              >
                <span className="repo-picker-menu__name">{e.label}</span>
              </button>,
            ];
          const checked = e.kind === 'auto' ? e.checked : e.row.checked;
          return [
            <button
              key={e.kind === 'auto' ? 'auto' : e.row.root}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              className={itemClass(i)}
              onPointerMove={(ev) => {
                if (hover.moved(ev)) setActiveIndex(i);
              }}
              onClick={() => pickEntry(e)}
            >
              {e.kind === 'auto' ? (
                <span className="repo-picker-menu__name">{e.label}</span>
              ) : (
                <span className="repo-picker-menu__text">
                  <span className="repo-picker-menu__line">
                    <span className="repo-picker-menu__name" dir="ltr" title={e.row.root}>
                      {e.row.name}
                    </span>
                    <RepoTagPill tag={e.row.tag} />
                  </span>
                  {e.row.sub && (
                    <span className="repo-picker-menu__sub" dir="ltr">
                      {e.row.sub}
                    </span>
                  )}
                </span>
              )}
              {check(checked)}
            </button>,
          ];
        })}
      </div>
    </Popover>
  );
}
