import type { Level } from '@conduit/protocol/network/access';
import { type KeyboardEvent, useId, useRef } from 'react';
import { SHARING_STR } from './sharing-strings';

/** The levels as cards. One that can't be given stays, disabled, with the reason under the row. */
export function LevelField({
  label,
  levels,
  value,
  onChange,
  reason,
}: {
  label: string;
  levels: readonly Level[];
  value: Level;
  onChange(level: Level): void;
  /** Why a level can't be given, or null when it can. */
  reason(level: Level): string | null;
}) {
  const group = useRef<HTMLDivElement>(null);
  const reasonId = useId();
  const why = levels.map(reason).find((one) => one !== null);
  const open = levels.filter((one) => reason(one) === null);
  const stop = open.includes(value) ? value : open[0];
  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = open[(open.indexOf(value) + step + open.length) % open.length];
    if (!next) return;
    onChange(next);
    group.current?.querySelector<HTMLElement>(`[data-level="${next}"]`)?.focus();
  }
  return (
    <>
      <div
        ref={group}
        className="sharing__levels"
        role="radiogroup"
        aria-label={label}
        onKeyDown={onKeyDown}
      >
        {levels.map((one) => {
          const refused = reason(one);
          return (
            <button
              key={one}
              type="button"
              role="radio"
              className="sharing__level"
              data-level={one}
              aria-checked={one === value}
              aria-describedby={refused ? reasonId : undefined}
              title={refused ?? undefined}
              tabIndex={one === stop ? 0 : -1}
              disabled={refused !== null}
              onClick={() => onChange(one)}
            >
              <span className="sharing__dot" aria-hidden />
              {SHARING_STR.level[one]}
            </button>
          );
        })}
      </div>
      {why && (
        <p id={reasonId} className="sharing__why">
          {why}
        </p>
      )}
    </>
  );
}
