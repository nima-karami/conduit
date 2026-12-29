import { formatDuration } from '@conduit/workspace/timed-messages';
import { Shield } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { useEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import type { MenuEntry, MenuState } from '../components/context-menu';
import { hangOn } from '../components/menu-button';
import { IconClock, IconMore } from '../icons';
import { IconWorking } from '../loading/loading';
import { startTimerCountdown } from '../messages/timer-countdown';
import {
  cancelTimedMessage,
  describeArmed,
  getTimerSnapshot,
  nextArmedFor,
  sendTimedMessageNow,
  subscribeTimers,
} from '../messages/timer-store';

/** How long a fire keeps flashing on the bar before it goes back or goes away (§2). */
const LATE_FLASH_MS = 10_000;

type ScheduleMode = 'idle' | 'armed' | 'auto' | 'offer' | 'firing' | 'late';

export interface SplitBarParts {
  name: ReactNode;
  close: ReactNode;
}

export function SessionBar({
  sessionId,
  name,
  role,
  namingStatus,
  visible,
  autoResume,
  control,
  phone = false,
  split,
  onSessionMenu,
  onPermissions,
  onOpen,
  onScheduleMenu,
}: {
  sessionId: string;
  name: string;
  role?: string;
  namingStatus?: string;
  visible: boolean;
  autoResume?: { on: boolean; set: (on: boolean) => void };
  /** Who types to it, when that may be somebody else. */
  control?: ReactNode;
  phone?: boolean;
  /** The second half of a split has no tab, so its bar names the agent and closes it. */
  split?: SplitBarParts;
  onSessionMenu: (button: Element, keyboard: boolean) => void;
  onPermissions: (opener: HTMLButtonElement) => void;
  onOpen: () => void;
  onScheduleMenu: (menu: MenuState) => void;
}) {
  const snap = useSyncExternalStore(subscribeTimers, getTimerSnapshot, getTimerSnapshot);
  const [, tick] = useReducer((n: number) => n + 1, 0);

  const next = nextArmedFor(snap, sessionId);
  const offer = snap.offer?.sessionId === sessionId ? snap.offer : null;
  const fire = snap.fires.get(sessionId);
  // A completed one-shot is absent from the live list, but its schedule still gives the fire time.
  const fired = fire ? snap.schedules.find((s) => s.id === fire.id) : undefined;
  const now = Date.now();
  const flashUntil = fire && (fire.late || !fire.delivered) ? fire.at + LATE_FLASH_MS : null;

  // An otherwise idle session has no update that would clear the flash.
  useEffect(() => {
    if (flashUntil === null) return;
    const wait = flashUntil - Date.now();
    if (wait <= 0) return;
    const handle = setTimeout(tick, wait);
    return () => clearTimeout(handle);
  }, [flashUntil]);

  /**
   * Presentational only (§2 "The timer" — scope of the no-polling invariant): 1 s under an hour,
   * 1 min above it, and nothing at all while the window is hidden. It may drift, be throttled or
   * be skipped entirely without changing when anything is delivered.
   */
  const nextAt = next?.nextAt ?? null;
  useEffect(() => {
    if (nextAt === null) return;
    return startTimerCountdown(nextAt, visible, tick);
  }, [nextAt, visible]);

  const flashing = flashUntil !== null && now < flashUntil;

  // Transient states win over standing ones: what just happened is the news.
  const sending = snap.jobs.find(
    (job) => job.sessionId === sessionId && (job.state === 'checking' || job.state === 'sending'),
  );
  const firing = !!sending || (!!next && next.nextAt <= now && (!fire || fire.at < next.nextAt));
  const mode: ScheduleMode = firing
    ? 'firing'
    : flashing
      ? 'late'
      : offer
        ? 'offer'
        : next?.origin === 'limit'
          ? 'auto'
          : next
            ? 'armed'
            : 'idle';

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  const formatTime = (at: number) => timeFmt.format(new Date(at));

  const text = (() => {
    if (mode === 'firing') return 'Sending…';
    if (mode === 'late' && !fire?.delivered) return 'Message undelivered';
    if (mode === 'late' && fire) {
      return fire.scheduledAt === undefined
        ? 'Sent late'
        : `Sent ${formatDuration(fire.at - fire.scheduledAt)} late`;
    }
    if (mode === 'offer' && offer) return `Resume at ${formatTime(offer.resetAt)}?`;
    if (mode === 'auto' && next) return `Auto at ${formatTime(next.nextAt)}`;
    return next ? describeArmed(next, now) : '';
  })();

  const repeatsLeft =
    mode === 'armed' && next?.kind === 'interval' ? next.maxRepeats - next.firedCount : 0;
  const label = [
    mode === 'auto' ? 'Automatic timed message' : 'Timed message',
    mode === 'auto' && next ? `at ${formatTime(next.nextAt)}` : text,
    repeatsLeft > 1 ? `${repeatsLeft} sends left` : '',
  ]
    .filter(Boolean)
    .join(' — ');

  const scheduled =
    mode === 'offer'
      ? null
      : mode === 'late'
        ? fired
        : sending
          ? snap.schedules.find((s) => s.id === sending.id)
          : next;
  const openSchedule = (event: MouseEvent<HTMLButtonElement>) => {
    if (!scheduled) {
      onOpen();
      return;
    }
    const auto = scheduled.origin === 'limit';
    const job = snap.jobs.find((j) => j.id === scheduled.id);
    const scheduledAt = (mode === 'late' ? fire?.scheduledAt : job?.nextAt) ?? scheduled.nextAt;
    const at = formatTime(scheduledAt);
    const reset = job?.trigger.kind === 'limit-reset' ? job.trigger.resetAt : undefined;
    const firstLine = scheduled.message.split('\n', 1)[0];
    const description = auto
      ? `Continue at ${at}${
          reset !== undefined && reset < scheduledAt
            ? `, ${formatDuration(scheduledAt - reset)
                .replace(/m$/, ' min')
                .replace(/s$/, ' sec')} after the ${formatTime(reset)} reset`
            : ''
        }`
      : firstLine.length <= 72
        ? firstLine
        : undefined;
    const items: MenuEntry[] = [];
    if (scheduled.state === 'armed' && mode !== 'firing' && mode !== 'late') {
      items.push(
        { label: 'Send now', onClick: () => sendTimedMessageNow(scheduled.id) },
        {
          label: auto ? 'Cancel this resume' : 'Cancel this message',
          onClick: () => cancelTimedMessage(scheduled.id),
        },
      );
    }
    if (autoResume) {
      items.push({
        label: `Turn auto-resume ${autoResume.on ? 'off' : 'on'} for ${name}`,
        onClick: () => autoResume.set(!autoResume.on),
      });
    }
    items.push({ label: 'Timed messages…', separatorBefore: items.length > 0, onClick: onOpen });
    onScheduleMenu({
      ...hangOn(event.currentTarget),
      keyboard: event.detail === 0,
      heading: { title: auto ? 'Auto-resume' : `Message at ${at}`, description },
      items,
    });
  };

  // The notice leaves with its message, and the person was on it.
  const onNotice = useRef(false);
  const sessionMenu = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mode !== 'idle' || !onNotice.current) return;
    onNotice.current = false;
    sessionMenu.current?.focus();
  }, [mode]);

  const barClass = split ? 'session-bar termhost__bar' : 'session-bar';
  if (phone) return <div className="session-bar session-bar--phone">{control}</div>;

  return (
    <div className={barClass} role="group" aria-label={`Session controls for ${name}`}>
      {namingStatus && (
        <span role="status" className="sr-only">
          {namingStatus}
        </span>
      )}
      {split?.name}
      {role && (
        <button
          type="button"
          className="session-bar__role"
          aria-label={`Permissions for ${name}, ${role}`}
          title={`Permissions for ${name}, ${role}`}
          onClick={(event) => onPermissions(event.currentTarget)}
        >
          <Shield size={13} aria-hidden />
          {role}
        </button>
      )}
      {control}
      <span className="session-bar__gap" />
      {mode !== 'idle' && (
        <button
          type="button"
          className="session-bar__schedule"
          data-mode={mode}
          aria-busy={mode === 'firing' || undefined}
          title={label}
          aria-label={label}
          aria-haspopup={scheduled ? 'menu' : 'dialog'}
          onFocus={() => {
            onNotice.current = true;
          }}
          onBlur={() => {
            onNotice.current = false;
          }}
          onClick={openSchedule}
        >
          <span aria-hidden="true">
            {mode === 'firing' ? (
              <IconWorking size={12} />
            ) : mode === 'offer' ? (
              '!'
            ) : (
              <IconClock size={12} />
            )}
          </span>
          {text && <span>{text}</span>}
        </button>
      )}
      <button
        ref={sessionMenu}
        type="button"
        className="session-bar__session"
        aria-label={`Session menu for ${name}`}
        aria-description={namingStatus}
        title={`Session menu for ${name}`}
        aria-haspopup="menu"
        onClick={(event) => onSessionMenu(event.currentTarget, event.detail === 0)}
      >
        <IconMore size={14} aria-hidden />
      </button>
      {split?.close}
    </div>
  );
}
