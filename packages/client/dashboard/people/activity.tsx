import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import { EmptyState } from '../../components/empty-state';
import { PersonMark } from '../../components/person-mark';
import { lastUsed } from '../../pages/account-strings';
import { describe } from './activity-text';
import { ACTIVITY_STR, PEOPLE_STR } from './people-strings';
import type { PeopleNetwork } from './use-people';

export function ActivityPage({
  here,
  entries,
  filtering,
  onClear,
}: {
  here: PeopleNetwork;
  entries: readonly ActivityEntry[];
  filtering: boolean;
  onClear(): void;
}) {
  if (entries.length === 0)
    return (
      <EmptyState
        variant="pane"
        title={filtering ? PEOPLE_STR.noMatch : ACTIVITY_STR.none}
        action={
          filtering && (
            <button type="button" className="btn btn--sm" onClick={onClear}>
              {PEOPLE_STR.clear}
            </button>
          )
        }
      />
    );
  return (
    <ul className="activity">
      {entries.map((entry) => {
        const { who, did } = describe(entry, here.directory, here.roles);
        return (
          <li key={entry.id}>
            <PersonMark person={{ id: entry.who ?? '', name: who }} decorative />
            <span className="activity__what">
              <b>{who}</b> {did}
            </span>
            <time
              dateTime={new Date(entry.at).toISOString()}
              title={new Date(entry.at).toLocaleString()}
            >
              {lastUsed(entry.at) ?? 'Now'}
            </time>
          </li>
        );
      })}
    </ul>
  );
}
