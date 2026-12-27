import type { Project } from '@conduit/workspace/types';
import { useEffect, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { IconCheck, IconChevronDown } from '../icons';
import { useSlidingLight } from '../motion/sliding-fill';
import { moveMenuFocus } from '../overlays/menu-focus';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import type { Rect } from '../workbench/menu-position';
import { DIALOG_STR } from './new-session-strings';

export interface NewSessionSpaceProps {
  projects: Project[];
  projectId: string | null;
  pendingName?: string;
  /** What the chosen one is called, while the list doesn't have it. */
  chosenName?: string;
  error?: string;
  onSet: (id: string | null) => void;
  onNew: (name: string) => void;
}

export function NewSessionSpace({
  projects,
  projectId,
  pendingName,
  chosenName,
  error,
  onSet,
  onNew,
}: NewSessionSpaceProps) {
  const [menu, setMenu] = useState<Rect | null>(null);
  const bodyRef = useRef<HTMLButtonElement>(null);
  const name =
    pendingName ??
    (projectId === null
      ? undefined
      : (projects.find((p) => p.id === projectId)?.name ?? chosenName ?? DIALOG_STR.unknownSpace));
  const toggle = () => {
    if (menu) {
      setMenu(null);
      return;
    }
    const el = bodyRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setMenu({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  };
  const close = () => {
    setMenu(null);
    bodyRef.current?.focus();
  };

  return (
    <div className="ns-space-field">
      <button
        ref={bodyRef}
        type="button"
        className={`selectfield ns-space${pendingName ? ' ns-space--pending' : ''}`}
        aria-label={`Space: ${name ?? 'No space'}`}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key !== 'Delete') return;
          e.preventDefault();
          onSet(null);
        }}
      >
        <span className="selectfield__value">{name ?? 'No space'}</span>
        <IconChevronDown size={13} className="selectfield__caret" />
      </button>
      {error && <span className="ns-space__error">{error}</span>}
      {menu && (
        <ProjectMenu
          anchor={menu}
          triggerRef={bodyRef}
          projects={projects}
          current={pendingName ? undefined : (projectId ?? null)}
          onClose={close}
          onSet={(id) => {
            close();
            onSet(id);
          }}
          onNew={(n) => {
            close();
            onNew(n);
          }}
        />
      )}
    </div>
  );
}

function ProjectMenu({
  anchor,
  triggerRef,
  projects,
  current,
  onClose,
  onSet,
  onNew,
}: {
  anchor: Rect;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  projects: Project[];
  /** undefined while a pending name is shown: nothing in the list is the pick yet. */
  current: string | null | undefined;
  onClose: () => void;
  onSet: (id: string | null) => void;
  onNew: (name: string) => void;
}) {
  const [naming, setNaming] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useSlidingLight(ref, '.ctxmenu__item');
  const newRef = useRef<HTMLButtonElement>(null);
  const reverted = useRef(false);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"], [role^="menuitem"]')?.focus();
  }, []);
  useEffect(() => {
    if (!naming && reverted.current) newRef.current?.focus();
  }, [naming]);
  const ordered = [...projects].sort((a, b) => a.order - b.order);

  return (
    <Popover
      ref={ref}
      anchor={anchor}
      align="start"
      width={anchor.right - anchor.left}
      // A menu may not hold a text box, so the name field sits beside the menu, not in it.
      className="ctxmenu ns-projects"
      triggerRef={triggerRef}
      onClose={onClose}
      onKeyDown={naming ? undefined : moveMenuFocus}
    >
      <div className="ctxmenu__scroll">
        <div role="menu" aria-label="Space" className="ns-projects__menu">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={current === null}
            className="ctxmenu__item"
            onClick={() => onSet(null)}
          >
            No space
            {current === null && <IconCheck size={14} className="ctxmenu__check" />}
          </button>
          {ordered.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitemradio"
              aria-checked={current === p.id}
              className="ctxmenu__item"
              onClick={() => onSet(p.id)}
            >
              {p.name}
              {current === p.id && <IconCheck size={14} className="ctxmenu__check" />}
            </button>
          ))}
          <div className="ctxmenu__sep" role="separator" />
          {!naming && (
            <button
              ref={newRef}
              type="button"
              role="menuitem"
              className="ctxmenu__item ns-projects__new"
              onClick={() => setNaming(true)}
            >
              <span>+ New space…</span>
            </button>
          )}
        </div>
        {naming && (
          <NewProjectInput
            onNew={onNew}
            onRevert={() => {
              reverted.current = true;
              setNaming(false);
            }}
          />
        )}
      </div>
    </Popover>
  );
}

/** Its own overlay entry, so Esc reverts to the `+ New space…` row (spec §2.2) instead of
 *  closing the whole menu. */
function NewProjectInput({
  onNew,
  onRevert,
}: {
  onNew: (name: string) => void;
  onRevert: () => void;
}) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useOverlayEntry('popover', onRevert);
  useEffect(() => inputRef.current?.focus(), []);
  return (
    <input
      ref={inputRef}
      className="ns-input ns-projects__input"
      aria-label="Space name"
      placeholder="Space name"
      maxLength={200}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onNew(draft);
        }
      }}
    />
  );
}
