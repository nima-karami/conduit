import type { PersonEntry } from '@conduit/protocol/network/directory';
import { Eye as IconEye } from 'lucide-react';
import { useId } from 'react';
import { PersonMark } from './person-mark';
import './space-viewers.css';

export interface Viewers {
  space: string;
  people: readonly Pick<PersonEntry, 'id' | 'name'>[];
}
const everyoneViews = (space: string) => `Everyone in ${space} can view this`;

/** Said before an agent goes into a shared space, wherever that happens. The people are behind it, on hover or focus. */
export function SpaceViewers({ space, people }: Viewers) {
  const names = useId();
  return (
    <div className="space-viewers">
      <IconEye size={14} aria-hidden />
      <button type="button" className="space-viewers__line" aria-describedby={names}>
        {everyoneViews(space)}
      </button>
      <span id={names} role="tooltip" className="space-viewers__people">
        {people.map((person) => (
          <span key={person.id} className="space-viewers__person">
            <PersonMark person={person} decorative />
            <bdi>{person.name}</bdi>
          </span>
        ))}
      </span>
    </div>
  );
}
