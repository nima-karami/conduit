import type { AttentionEntry } from '@conduit/workspace/attention';
import { VolumeX } from 'lucide-react';
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { IconCheck, IconMore } from '../icons';
import { mute, snooze, unmute } from './mark-state';
import { markRead, offersFor } from './marks';
import './attention-row.css';

interface Props {
  entry: AttentionEntry;
  icon: ReactNode;
  name: string;
  detail: string;
  place?: string | undefined;
  time?: ReactNode;
  label: string;
  muted?: boolean | undefined;
  offline?: boolean | undefined;
  history?: boolean | undefined;
  listItem?: boolean | undefined;
  unread?: boolean | undefined;
  active?: boolean | undefined;
  openRef?: Ref<HTMLButtonElement>;
  expanded?: boolean;
  onFocus?(): void;
  onOpen(): void;
  onRead?: (() => void) | undefined;
}

export function AttentionRow({
  entry,
  icon,
  name,
  detail,
  place,
  time,
  label,
  muted,
  offline,
  history,
  listItem,
  unread,
  active,
  openRef,
  expanded,
  onFocus,
  onOpen,
  onRead,
}: Props) {
  const [opening, setOpening] = useState<Omit<MenuState, 'items'> | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const menuFrame = useRef<HTMLElement | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const offers = offersFor(entry);
  const canRead = (onRead !== undefined || offers.markRead) && !history;
  const target = entry.sessionId
    ? { sessionId: entry.sessionId }
    : entry.threadId
      ? { threadId: entry.threadId }
      : null;
  const read = onRead ?? (() => void markRead(entry));
  const openMenu = (x: number, y: number, keyboard = false) => setOpening({ x, y, keyboard });
  const menu: MenuState | null = opening && {
    ...opening,
    opening,
    items: [
      { label: 'Open', onClick: onOpen },
      ...(canRead ? [{ label: 'Mark read', onClick: read }] : []),
      ...(target && offers.snooze && !history
        ? [{ label: 'Snooze 10 minutes', onClick: () => snooze(target) }]
        : []),
      ...(target && offers.mute
        ? [{ label: muted ? 'Unmute' : 'Mute', onClick: () => (muted ? unmute : mute)(target) }]
        : []),
    ],
  };
  useLayoutEffect(() => {
    const element = row.current;
    const panel = element?.closest('.needs-pane, .mcpmsg');
    return () => {
      if (
        !element ||
        !panel ||
        (!element.contains(document.activeElement) &&
          !menuFrame.current?.contains(document.activeElement))
      )
        return;
      const rows = [...panel.querySelectorAll('.attention-row')];
      const next = rows[rows.indexOf(element) + 1];
      const chrome = panel.closest('#right-pane') ?? panel;
      queueMicrotask(() => {
        if (element.isConnected || document.activeElement !== document.body) return;
        const target =
          (next?.isConnected
            ? next.querySelector<HTMLButtonElement>('.attention-row__open')
            : null) ?? chrome.querySelector<HTMLButtonElement>('[role="toolbar"] button');
        target?.focus();
      });
    };
  }, []);
  return (
    <div
      ref={row}
      role={listItem ? 'listitem' : undefined}
      className="attention-row"
      data-active={active || undefined}
      data-news={entry.news && !history ? true : undefined}
      data-unread={unread || undefined}
      data-dimmed={offline || history || undefined}
      onFocusCapture={(e) => {
        menuFrame.current = e.target.closest('[role="menu"]');
      }}
      onContextMenu={(e) => {
        if (expanded !== undefined) return;
        e.preventDefault();
        openMenu(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !e.defaultPrevented) {
          const rect = menuButton.current?.getBoundingClientRect();
          if (rect) {
            e.preventDefault();
            openMenu(rect.left, rect.bottom, true);
          }
          return;
        }
        if (
          e.defaultPrevented ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          !(e.target instanceof HTMLElement) ||
          e.target.closest('[role="menu"]')
        )
          return;
        if (e.key === 'e' && canRead) {
          e.preventDefault();
          read();
        } else if (e.key === 'o') {
          e.preventDefault();
          onOpen();
        } else if (['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) {
          const panel = row.current?.closest('.needs-pane, .mcpmsg');
          const buttons = [
            ...(panel?.querySelectorAll<HTMLButtonElement>('.attention-row__open') ?? []),
          ];
          const i = buttons.findIndex((button) => row.current?.contains(button));
          const next = buttons[i + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)];
          e.preventDefault();
          next?.focus();
        }
      }}
    >
      <button
        ref={openRef}
        type="button"
        className="attention-row__open"
        data-attention-kind={entry.kind}
        aria-label={label}
        aria-expanded={expanded}
        onClick={onOpen}
        onFocus={onFocus}
      >
        <span className="attention-row__icon">{icon}</span>
        <span className="attention-row__text">
          <span className="attention-row__heading">
            <span className="attention-row__name">
              {name}
              {muted && <VolumeX size={13} aria-label="Muted" />}
            </span>
            {place && <span className="attention-row__place">{place}</span>}
          </span>
          <span className="attention-row__detail">{detail}</span>
        </span>
      </button>
      <span className="attention-row__time">{time}</span>
      {expanded === undefined && (
        <span className="attention-row__actions">
          {canRead && (
            <button
              className="iconbtn attention-row__mark"
              type="button"
              aria-label="Mark read"
              onClick={read}
            >
              <IconCheck size={14} />
            </button>
          )}
          <button
            ref={menuButton}
            className="iconbtn"
            type="button"
            aria-label="Row actions"
            aria-haspopup="menu"
            aria-expanded={menu !== null}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              openMenu(rect.left, rect.bottom, e.detail === 0);
            }}
          >
            <IconMore size={14} />
          </button>
        </span>
      )}
      {menu && <ContextMenu menu={menu} triggerRef={menuButton} onClose={() => setOpening(null)} />}
    </div>
  );
}
