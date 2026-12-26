import { Download } from 'lucide-react';
import type { UpdateStatus } from '../release-notes/update-card';
import { CHROME_STR, clampPercent } from './chrome-strings';
import './update-icon.css';

/** Only while there is an update to wait for or to install. */
export function UpdateIcon({ status, open }: { status: UpdateStatus | null; open: () => void }) {
  if (status?.status !== 'downloading' && status?.status !== 'ready') return null;
  const percent = status.status === 'downloading' ? clampPercent(status.percent) : null;
  const label =
    percent === null ? CHROME_STR.update.statusReady : CHROME_STR.update.statusDownloading(percent);
  return (
    <button
      type="button"
      className="update-icon"
      data-update={status.status}
      title={label}
      aria-label={label}
      onClick={open}
    >
      <Download size={15} aria-hidden />
      {percent !== null && (
        <span className="topbar__badge" aria-hidden>
          {CHROME_STR.update.percent(percent)}
        </span>
      )}
    </button>
  );
}
