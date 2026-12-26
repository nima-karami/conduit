import type { HostToWebview } from '@conduit/workspace/protocol';
import { useRef } from 'react';
import { canReloadTabForUpdate, openExternal, post } from '../bridge';
import { IconClose, IconDownload, IconRefreshCw, IconWarning } from '../icons';
import { useSurface } from '../motion/surfaces';
import { CHROME_STR, clampPercent } from '../shell/chrome-strings';

export type UpdateStatus = Extract<HostToWebview, { type: 'updateStatus' }>;

export const RELEASES_URL = 'https://github.com/nima-karami/conduit/releases';

/** The web client can only load its new version again; Desktop restarts. */
export const relaunchText = (
  desktop: string = CHROME_STR.update.relaunch,
): { label: string; title?: string } =>
  canReloadTabForUpdate()
    ? { label: 'Reload tab', title: 'Reload this tab to use the latest web version' }
    : { label: desktop };

interface UpdateCardProps {
  status: UpdateStatus;
  dismissed: boolean;
  onDismiss: () => void;
  onWhatsNew: () => void;
  hidden?: boolean;
}

// A failure with a command already gets App's sticky toast, which shows that command (CON-48).
const installFailed = (status: UpdateStatus): boolean =>
  status.status === 'error' && status.installing === true && status.command === undefined;

/** Checking, up to date, unsupported and background errors stay Settings → About's business (spec §7 floating updates). */
export function updateCardVisible(status: UpdateStatus | null, dismissed: boolean): boolean {
  if (!status || dismissed) return false;
  return (
    status.status === 'available' ||
    status.status === 'downloading' ||
    status.status === 'ready' ||
    status.status === 'refused' ||
    installFailed(status)
  );
}

/**
 * The one persistent update item in the toast stack. Every state renders the same root element,
 * so a progress tick or the ready swap updates it in place instead of stacking a second card.
 */
export function UpdateCard({ status, dismissed, onDismiss, onWhatsNew, hidden }: UpdateCardProps) {
  const card = useRef<HTMLDivElement>(null);
  useSurface(card, { id: 'toast:update', layer: 'toast' });
  if (!updateCardVisible(status, dismissed)) return null;
  const s = status.status;
  const pct = clampPercent(status.percent);
  const failure =
    s === 'refused'
      ? CHROME_STR.update.refused(status.version)
      : s === 'error'
        ? // The host's message is a whole sentence that already names the failure.
          (status.message ?? CHROME_STR.update.installFailed(status.version))
        : null;

  return (
    <div ref={card} className="update-card" data-update-toast data-update-state={s} hidden={hidden}>
      <div className="update-card__body">
        {s === 'ready' ? (
          <IconRefreshCw size={14} />
        ) : failure ? (
          <IconWarning size={14} />
        ) : (
          <IconDownload size={14} />
        )}
        {/* The live text changes only with the lifecycle; the percent sits outside it so a
            download does not re-announce on every tick. */}
        <span
          className={`update-card__text${failure ? ' update-card__text--wrap' : ''}`}
          role="status"
          title={failure ?? undefined}
        >
          {failure ??
            (s === 'ready'
              ? CHROME_STR.update.ready(status.version)
              : CHROME_STR.update.updating(status.version))}
        </span>
        {s === 'downloading' && (
          <span className="update-card__percent">{CHROME_STR.update.percent(pct)}</span>
        )}
        <button
          type="button"
          className="update-card__dismiss"
          onClick={onDismiss}
          title={CHROME_STR.update.dismiss}
          aria-label={CHROME_STR.update.dismiss}
        >
          <IconClose size={12} />
        </button>
      </div>
      {s === 'downloading' && (
        <div
          className="update-card__progress"
          role="progressbar"
          aria-label={CHROME_STR.update.download}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div className="update-card__bar" style={{ width: `${pct}%` }} />
        </div>
      )}
      {failure && (
        <a
          className="update-card__notes update-card__link"
          href={RELEASES_URL}
          onClick={(e) => {
            e.preventDefault();
            if (!openExternal(RELEASES_URL))
              window.open(RELEASES_URL, '_blank', 'noopener,noreferrer');
          }}
        >
          {CHROME_STR.update.releasesPage}
        </a>
      )}
      {s === 'ready' && (
        <>
          {status.releaseNotes?.trim() && (
            <button type="button" className="update-card__notes" onClick={onWhatsNew}>
              {CHROME_STR.update.whatsNew}
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary update-card__action"
            title={relaunchText().title}
            onClick={() => post({ type: 'updateRelaunch' })}
          >
            {relaunchText().label}
          </button>
        </>
      )}
    </div>
  );
}
