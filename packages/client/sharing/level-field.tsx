import type { Level } from '@conduit/protocol/network/access';
import { useId } from 'react';
import { Segmented } from '../components/segmented';
import { SHARING_STR } from './sharing-strings';

/** One that can't be given stays, disabled, with the reason under the row. */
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
  const reasonId = useId();
  const why = levels.map(reason).find((one) => one !== null);
  return (
    <>
      <Segmented
        fullWidth
        label={label}
        value={value}
        options={levels.map((one) => {
          const refused = reason(one);
          return {
            id: one,
            label: SHARING_STR.level[one],
            disabled: refused !== null,
            tooltip: refused ?? undefined,
            describedBy: refused ? reasonId : undefined,
          };
        })}
        onChange={onChange}
      />
      {why && (
        <p id={reasonId} className="sharing__why">
          {why}
        </p>
      )}
    </>
  );
}
