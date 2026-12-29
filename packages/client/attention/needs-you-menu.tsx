import { ArrowDownUp } from 'lucide-react';
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { IconCheck, IconMore } from '../icons';
import { useSlidingLight } from '../motion/sliding-fill';
import { REQ_STR } from '../requests/request-strings';
import type {
  filterOptions,
  RequestFilters,
  ShowOnCards,
  SortKey,
} from '../requests/request-view-model';
import type { Rect } from '../workbench/menu-position';

export interface NeedsYouMenuProps {
  sort: SortKey;
  onSort(k: SortKey): void;
  filters: RequestFilters;
  onFilters(f: RequestFilters): void;
  options: ReturnType<typeof filterOptions>;
  show: ShowOnCards;
  onShow(s: ShowOnCards): void;
  onLegend(): void;
  mode?: 'sort' | 'options';
}

const SORTS: readonly SortKey[] = ['soonest', 'newest', 'oldest', 'session'];
const ITEM_SELECTOR = '[role="menuitemradio"],[role="menuitemcheckbox"],[role="menuitem"]';

const itemsOf = (menu: HTMLElement | null): HTMLElement[] =>
  menu
    ? Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)).filter(
        (el) => el.closest('[role="menu"]') === menu,
      )
    : [];

const toggled = <T,>(list: readonly T[], v: T): T[] =>
  list.includes(v) ? list.filter((x) => x !== v) : [...list, v];

const CHECK = <IconCheck size={14} className="ctxmenu__check" />;

interface FilterRow {
  key: string;
  label: string;
  count: number;
  items: Array<{ value: string; label: string; checked: boolean; onToggle(): void }>;
}

export function NeedsYouMenu(p: NeedsYouMenuProps): React.JSX.Element {
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const open = anchor !== null;
  const [beside, setBeside] = useState<{ key: string; anchor: Rect } | null>(null);
  const sub = beside?.key ?? null;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);

  const { filters, onFilters, options } = p;
  const rowsFor = <T extends string>(
    key: string,
    label: string,
    opts: ReadonlyArray<{ value: T; label: string }>,
    selected: readonly T[],
    apply: (next: T[]) => RequestFilters,
  ): FilterRow => ({
    key,
    label,
    count: selected.length,
    items: opts.map((o) => ({
      value: o.value,
      label: o.label,
      checked: selected.includes(o.value),
      onToggle: () => onFilters(apply(toggled(selected, o.value))),
    })),
  });
  const rows: FilterRow[] = [
    rowsFor(
      'session',
      REQ_STR.filterSection.session,
      options.sessions.map((s) => ({ value: s.id, label: s.label })),
      filters.sessions,
      (next) => ({ ...filters, sessions: next }),
    ),
    rowsFor(
      'leads',
      REQ_STR.filterSection.leads,
      options.leads.map((s) => ({ value: s.id, label: s.label })),
      filters.leads,
      (next) => ({ ...filters, leads: next }),
    ),
    rowsFor(
      'space',
      REQ_STR.filterSection.space,
      options.spaces.map((s) => ({ value: s.id, label: s.label })),
      filters.spaces,
      (next) => ({ ...filters, spaces: next }),
    ),
    rowsFor(
      'type',
      REQ_STR.filterSection.type,
      options.types.map((t) => ({ value: t, label: REQ_STR.typeWord[t] })),
      filters.types,
      (next) => ({ ...filters, types: next }),
    ),
    rowsFor(
      'machine',
      REQ_STR.filterSection.machine,
      options.machines.map((m) => ({ value: m.id, label: m.label })),
      filters.machines,
      (next) => ({ ...filters, machines: next }),
    ),
  ];

  useLayoutEffect(() => {
    if (open) itemsOf(menuRef.current)[0]?.focus();
  }, [open]);

  useLayoutEffect(() => {
    if (sub !== null) itemsOf(subRef.current)[0]?.focus();
  }, [sub]);
  useSlidingLight(menuRef, ITEM_SELECTOR, open);
  useSlidingLight(subRef, ITEM_SELECTOR, sub ?? false);

  const rowOf = (key: string) =>
    menuRef.current?.querySelector<HTMLElement>(`[role="menuitem"][data-dim="${key}"]`);
  const openSub = (key: string) => {
    const frame = menuRef.current?.getBoundingClientRect();
    const row = rowOf(key)?.getBoundingClientRect();
    if (!frame || !row) return;
    const { left, right } = frame;
    setBeside({ key, anchor: { left, right, top: row.top, bottom: row.bottom } });
  };
  const dismiss = () => {
    setAnchor(null);
    setBeside(null);
  };

  const close = () => {
    dismiss();
    triggerRef.current?.focus();
  };

  const backToRow = () => {
    const row = sub === null ? null : rowOf(sub);
    setBeside(null);
    row?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!(e.target instanceof HTMLElement)) return;
    const menu = e.target.closest<HTMLElement>('[role="menu"]');
    if (!menu) return;
    const items = itemsOf(menu);
    const at = items.indexOf(e.target);
    const inSub = menu === subRef.current;
    const handled = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    switch (e.key) {
      case 'ArrowDown':
        return handled(() => items[(at + 1) % items.length]?.focus());
      case 'ArrowUp':
        return handled(() => items[(at - 1 + items.length) % items.length]?.focus());
      case 'Home':
        return handled(() => items[0]?.focus());
      case 'End':
        return handled(() => items[items.length - 1]?.focus());
      case 'ArrowRight': {
        const dim = e.target.dataset.dim;
        if (!inSub && dim) handled(() => openSub(dim));
        return;
      }
      case 'ArrowLeft':
        if (inSub) handled(backToRow);
        return;
      case ' ':
      case 'Enter': {
        const dim = e.target.dataset.dim;
        if (e.target.getAttribute('aria-haspopup') === 'menu') {
          if (dim) handled(() => openSub(dim));
          return;
        }
        handled(() => e.target instanceof HTMLElement && e.target.click());
        return;
      }
      default:
        return;
    }
  };

  const shownRow = rows.find(({ key }) => key === sub);
  return (
    <div className="needs-menu" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="needs-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={p.mode === 'sort' ? REQ_STR.needsMenu.sortHeading : REQ_STR.needsMenu.trigger}
        onClick={() =>
          open ? close() : setAnchor(triggerRef.current?.getBoundingClientRect() ?? null)
        }
      >
        {p.mode === 'sort' ? (
          <ArrowDownUp size={15} aria-hidden />
        ) : (
          <IconMore size={15} aria-hidden />
        )}
      </button>
      {anchor && (
        <Popover
          ref={menuRef}
          insideRef={subRef}
          anchor={anchor}
          triggerRef={triggerRef}
          onClose={dismiss}
          onEscape={close}
          role="menu"
          aria-label={p.mode === 'sort' ? REQ_STR.needsMenu.sortHeading : REQ_STR.needsMenu.trigger}
          className="needs-menu__menu"
        >
          <div className="ctxmenu__scroll">
            {p.mode !== 'options' && (
              <>
                <div role="presentation" className="needs-menu__heading">
                  {REQ_STR.needsMenu.sortHeading}
                </div>
                {SORTS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="menuitemradio"
                    aria-checked={p.sort === k}
                    tabIndex={-1}
                    className="needs-menu__item"
                    onClick={() => {
                      p.onSort(k);
                      if (p.mode === 'sort') close();
                    }}
                  >
                    <span className="needs-menu__label">{REQ_STR.sort[k]}</span>
                    {k === 'soonest' && (
                      <span className="needs-menu__hint">{REQ_STR.needsMenu.defaultSort}</span>
                    )}
                    {p.sort === k && CHECK}
                  </button>
                ))}
                {p.mode !== 'sort' && <div role="separator" className="needs-menu__sep" />}
              </>
            )}
            {p.mode !== 'sort' && (
              <>
                <div role="presentation" className="needs-menu__heading">
                  {REQ_STR.needsMenu.filterHeading}
                </div>
                {rows.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={sub === row.key}
                    data-dim={row.key}
                    tabIndex={-1}
                    className="needs-menu__item"
                    onClick={() => openSub(row.key)}
                  >
                    <span className="needs-menu__label">{row.label}</span>
                    <span className="needs-menu__value">
                      {row.count === 0 ? REQ_STR.needsMenu.all : row.count}
                      <span aria-hidden="true"> ›</span>
                    </span>
                  </button>
                ))}
                <div role="separator" className="needs-menu__sep" />
                <div role="presentation" className="needs-menu__heading">
                  {REQ_STR.needsMenu.showHeading}
                </div>
                {(['space', 'age', 'machine'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={p.show[k]}
                    tabIndex={-1}
                    className="needs-menu__item"
                    onClick={() => p.onShow({ ...p.show, [k]: !p.show[k] })}
                  >
                    <span className="needs-menu__label">{REQ_STR.show[k]}</span>
                    {p.show[k] && CHECK}
                  </button>
                ))}
                <div role="separator" className="needs-menu__sep" />
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="needs-menu__item"
                  onClick={() => {
                    close();
                    p.onLegend();
                  }}
                >
                  <span className="needs-menu__label">{REQ_STR.legend}</span>
                </button>
              </>
            )}
          </div>
        </Popover>
      )}
      {beside && (
        <Popover
          key={beside.key}
          ref={subRef}
          insideRef={menuRef}
          triggerRef={triggerRef}
          anchor={beside.anchor}
          beside
          gap={0}
          onClose={dismiss}
          onEscape={backToRow}
          role="menu"
          aria-label={shownRow?.label}
          className="needs-menu__menu"
        >
          <div className="ctxmenu__scroll">
            {shownRow?.items.map((o) => (
              <button
                key={o.value}
                type="button"
                role="menuitemcheckbox"
                aria-checked={o.checked}
                tabIndex={-1}
                className="needs-menu__item"
                onClick={o.onToggle}
              >
                <span className="needs-menu__label">{o.label}</span>
                {o.checked && CHECK}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </div>
  );
}
