import type { PersonEntry } from '@conduit/protocol/network/directory';
import './person-mark.css';

const HUES = 4;

/** The same color for a person everywhere, whatever they are called. */
function hueOf(id: string): number {
  let sum = 0;
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) >>> 0;
  return sum % HUES;
}

/** A person in a list or a bar. The name is the tooltip, unless it is printed beside the mark. */
export function PersonMark({
  person,
  decorative = false,
}: {
  person: Pick<PersonEntry, 'id' | 'name'>;
  decorative?: boolean;
}) {
  const [initial = ''] = person.name.trim();
  return (
    <span
      className="person-mark"
      data-hue={hueOf(person.id)}
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': person.name, title: person.name })}
    >
      {initial.toLocaleUpperCase()}
    </span>
  );
}
