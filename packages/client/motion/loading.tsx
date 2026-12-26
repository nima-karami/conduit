import { type ReactNode, useState } from 'react';
import { motionAllowed } from './allowed';
import './loading.css';

/** Uneven, as text is, and the same every time. */
const WIDTHS = [58, 41, 66, 49, 35, 61, 44, 53];

/** Plain bars where rows are about to be. */
export function Bones({ rows = 6, onSeen }: { rows?: number; onSeen?: () => void }) {
  return (
    <div
      className="bones"
      aria-hidden="true"
      onAnimationStart={({ target, currentTarget }) => {
        if (target === currentTarget) onSeen?.();
      }}
    >
      {Array.from({ length: rows }, (_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a bar is only its place in the list
        <div className="bones__row" key={row}>
          <i className="bones__mark" />
          <i className="bones__line" style={{ width: `${WIDTHS[row % WIDTHS.length]}%` }} />
        </div>
      ))}
    </div>
  );
}

type Phase = 'waiting' | 'uncovering' | 'ready';

/** Bars until the content is there, which is then uncovered over them from the top. */
export function Loading({
  ready,
  rows,
  children,
}: {
  ready: boolean;
  rows?: number;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>(ready ? 'ready' : 'waiting');
  /** What loads at once shows no bars, so there is nothing to uncover it from. */
  const [seen, setSeen] = useState(false);
  if (ready && phase === 'waiting') setPhase(seen && motionAllowed() ? 'uncovering' : 'ready');
  if (!ready && phase !== 'waiting') {
    setPhase('waiting');
    setSeen(false);
  }
  return (
    <div className="loading" data-phase={phase} aria-busy={ready ? undefined : true}>
      {phase !== 'ready' && <Bones rows={rows} onSeen={() => setSeen(true)} />}
      {ready && (
        <div
          className="loading__content"
          onAnimationEnd={({ target, currentTarget }) => {
            if (target === currentTarget) setPhase('ready');
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
