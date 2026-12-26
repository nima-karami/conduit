import { folderKey } from '@conduit/workspace/folder-key';
import type { RepoDTO } from '@conduit/workspace/protocol';
import { sessionNameFromPath } from '@conduit/workspace/session-name';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Popover } from '../components/popover';
import { requestHost } from '../host-request';
import { IconClose, IconFolder, IconPlus } from '../icons';
import { useSlidingLight } from '../motion/sliding-fill';
import { moveMenuFocus } from '../overlays/menu-focus';
import type { Rect } from '../workbench/menu-position';
import { type FolderProbe, MAX_DIALOG_FOLDERS } from './new-session-state';
import { DIALOG_STR } from './new-session-strings';

const MAX_RECENT = 10;
/** A native dialog can sit open for as long as the user likes. */
const PICK_TIMEOUT_MS = 120_000;
const PROBE_ERROR = {
  'folder-unreadable': "Couldn't read folder",
  'branch-unreadable': "Couldn't read branch",
};

export interface NewSessionFoldersProps {
  folders: string[];
  probes: Record<string, FolderProbe>;
  repos: RepoDTO[];
  flashKey?: string;
  hint?: string;
  atCap: boolean;
  error?: string;
  /** Set for another machine: its folder browser takes the place of this computer's menu. */
  onBrowseMachine?: (picking: FolderPicking) => void;
  /** Takes the place of the only folder. */
  onReplace: (path: string) => void;
  onAdd: (path: string) => void;
  onRemove: (path: string) => void;
  onMakeHome: (path: string) => void;
}

/** Replace the only folder, or add one beside those there. */
export type FolderPicking = 'replace' | 'add';

type PendingFocus = { kind: 'added'; key: string } | { kind: 'removed'; index: number };

export function NewSessionFolders({
  folders,
  probes,
  repos,
  flashKey,
  hint,
  atCap,
  error,
  onBrowseMachine,
  onReplace,
  onAdd,
  onRemove,
  onMakeHome,
}: NewSessionFoldersProps) {
  const [menu, setMenu] = useState<{ at: Rect; picking: FolderPicking } | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  const keys = folders.map(folderKey);

  // Spec §10 "Focus": after an add, that row's first button; after ×, the next row or Add.
  useLayoutEffect(() => {
    const p = pendingFocus.current;
    if (!p) return;
    pendingFocus.current = null;
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('.ns-folder') ?? [])];
    if (p.kind === 'added') {
      // A refused add (overlap hint) leaves nothing new to focus.
      rows[keys.indexOf(p.key)]?.querySelector<HTMLElement>('button')?.focus();
      return;
    }
    (rows[p.index]?.querySelector<HTMLElement>('button') ?? addRef.current)?.focus();
  });

  const add = (path: string, picking: FolderPicking) => {
    if (picking === 'replace') {
      onReplace(path);
      browseRef.current?.focus();
      return;
    }
    pendingFocus.current = { kind: 'added', key: folderKey(path) };
    onAdd(path);
  };
  const triggerOf = (picking: FolderPicking) => (picking === 'replace' ? browseRef : addRef);

  const pick = (picking: FolderPicking) => {
    if (onBrowseMachine) {
      onBrowseMachine(picking);
      return;
    }
    if (menu?.picking === picking) {
      setMenu(null);
      return;
    }
    const el = triggerOf(picking).current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setMenu({ at: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, picking });
  };
  const close = (picking: FolderPicking) => {
    setMenu(null);
    triggerOf(picking).current?.focus();
  };
  const many = folders.length > 1;

  const recent = repos.filter((r) => !keys.includes(folderKey(r.path))).slice(0, MAX_RECENT);

  return (
    <div className="ns-folders-frame">
      <div className="ns__labelrow">
        <span className="ns__label">{DIALOG_STR.folder}</span>
        <button
          ref={addRef}
          type="button"
          className="iconbtn iconbtn--sm ns__quiet ns-folders__add"
          aria-label={DIALOG_STR.addFolder}
          title={atCap ? `Folder limit reached (${MAX_DIALOG_FOLDERS})` : DIALOG_STR.addFolder}
          aria-haspopup={onBrowseMachine ? undefined : 'menu'}
          aria-expanded={onBrowseMachine ? undefined : menu?.picking === 'add'}
          disabled={atCap}
          onClick={() => pick('add')}
        >
          <IconPlus size={13} />
        </button>
      </div>
      <div className="ns-folders__row">
        <ul
          ref={listRef}
          className={`ns-folders${many ? '' : ' ns-folders--one'}`}
          role="list"
          aria-label={DIALOG_STR.folder}
        >
          {folders.map((f, i) => {
            const key = keys[i];
            const probe = probes[key];
            const name = sessionNameFromPath(f);
            const home = i === 0;
            const missing = probe?.exists === false;
            const branch = probe?.exists ? probe.branch : undefined;
            return (
              <li
                key={key}
                role="listitem"
                className={`ns-folder${home ? ' ns-folder--home' : ''}${
                  key === flashKey ? ' ns-folder--flash' : ''
                }`}
                data-folder={f}
                data-exists={probe?.exists === undefined ? undefined : String(probe.exists)}
              >
                <span className="ns-folder__text">
                  <span className="ns-folder__name">{name}</span>
                  <span className="ns-folder__meta">
                    {/* .path-ltrunc truncates from the left; the LRM bookends keep a leading
                        `C:\` on its own side under the rtl direction. */}
                    <span className="ns-folder__path path-ltrunc" title={f}>
                      {`\u200e${f}\u200e`}
                    </span>
                    {branch && <span className="ns-folder__branch">{` · ${branch}`}</span>}
                  </span>
                </span>
                {missing && <span className="ns-folder__missing">Not found</span>}
                {probe?.error && (
                  <span className="ns-folder__probe-error">{PROBE_ERROR[probe.error]}</span>
                )}
                {home && <span className="ns-folder__home">Home</span>}
                {!home && !missing && (
                  <button
                    type="button"
                    className="btn btn--sm ns-folder__make"
                    aria-label={`Make ${name} home`}
                    onClick={() => onMakeHome(f)}
                  >
                    Make home
                  </button>
                )}
                {(!home || folders.length === 1) && (
                  <button
                    type="button"
                    className="iconbtn iconbtn--sm ns-folder__remove"
                    aria-label={`Remove ${name}`}
                    title={`Remove ${name}`}
                    onClick={() => {
                      pendingFocus.current = { kind: 'removed', index: i };
                      onRemove(f);
                    }}
                  >
                    <IconClose size={12} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {!many && (
          <button
            ref={browseRef}
            type="button"
            className="iconbtn ns-folders__browse"
            aria-label={DIALOG_STR.browse}
            title={DIALOG_STR.browse}
            aria-haspopup={onBrowseMachine ? undefined : 'menu'}
            aria-expanded={onBrowseMachine ? undefined : menu?.picking === 'replace'}
            onClick={() => pick('replace')}
          >
            <IconFolder size={16} />
          </button>
        )}
      </div>
      {error && (
        <div className="ns-folders__error" role="alert">
          {error}
        </div>
      )}
      {hint && (
        <div className="ns-folders__hint" role="status">
          {hint}
        </div>
      )}
      {menu && (
        <AddFolderMenu
          key={menu.picking}
          anchor={menu.at}
          triggerRef={triggerOf(menu.picking)}
          recent={recent}
          onClose={() => close(menu.picking)}
          onPick={(path) => {
            setMenu(null);
            add(path, menu.picking);
          }}
          onBrowse={async () => {
            const { picking } = menu;
            setMenu(null);
            const reply = await requestHost(
              (requestId) => ({ type: 'folder:pick', requestId }),
              ['folder:picked'],
              PICK_TIMEOUT_MS,
            );
            if (reply?.path) add(reply.path, picking);
            else triggerOf(picking).current?.focus();
          }}
        />
      )}
    </div>
  );
}

function AddFolderMenu({
  anchor,
  triggerRef,
  recent,
  onClose,
  onPick,
  onBrowse,
}: {
  anchor: Rect;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  recent: RepoDTO[];
  onClose: () => void;
  onPick: (path: string) => void;
  onBrowse: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSlidingLight(ref, '.ctxmenu__item');
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, []);
  return (
    <Popover
      ref={ref}
      anchor={anchor}
      align="end"
      width={280}
      role="menu"
      aria-label="Add folder"
      className="ctxmenu ns-addmenu"
      triggerRef={triggerRef}
      onClose={onClose}
      onKeyDown={moveMenuFocus}
    >
      <div className="ctxmenu__scroll">
        <div role="group" aria-label="Recent">
          <div className="ns-addmenu__head" aria-hidden>
            Recent
          </div>
          {recent.length === 0 ? (
            <div className="ns-addmenu__empty">No recent folders</div>
          ) : (
            recent.map((r) => (
              <button
                key={r.path}
                type="button"
                role="menuitem"
                className="ctxmenu__item ns-addmenu__item"
                title={r.path}
                onClick={() => onPick(r.path)}
              >
                <span className="ns-addmenu__folder">
                  <span className="ns-addmenu__name">{r.name}</span>
                  <span className="repo__path path-ltrunc">{`\u200e${r.path}\u200e`}</span>
                </span>
              </button>
            ))
          )}
        </div>
        <div className="ctxmenu__sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          className="ctxmenu__item ns-addmenu__browse"
          onClick={onBrowse}
        >
          <span className="ctxmenu__icon">
            <IconFolder size={13} />
          </span>
          Browse…
        </button>
      </div>
    </Popover>
  );
}
