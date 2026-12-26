import { IconCopy } from '../icons';

const COPY = 'Copy error code';

/** Chromium's network error codes that a person can act on. */
function words(code: number): string | null {
  if (code === -102) return 'Nothing is listening at that address.';
  if (code === -105) return 'No site has that name.';
  if (code === -106) return 'You’re offline.';
  if (code === -7 || code === -118) return 'It took too long to answer.';
  if (code === -312) return 'That port is blocked.';
  // The certificate block, -200 to -299.
  if (code <= -200 && code > -300) return 'Its certificate can’t be trusted.';
  return null;
}

/** Why a page didn't load. The raw code is for a bug report, so it is copied, not read. */
export function LoadFailure({ code, desc }: { code: number; desc: string }) {
  const why = words(code);
  return (
    <p className="webview__error-detail">
      {why}
      <button
        type="button"
        className="iconbtn iconbtn--sm"
        aria-label={COPY}
        title={COPY}
        onClick={() => void navigator.clipboard.writeText(`${desc} (${code})`)}
      >
        <IconCopy size={13} />
      </button>
    </p>
  );
}
