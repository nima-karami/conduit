import type { PersonEntry } from '@conduit/protocol/network/directory';
import { PersonMark } from '../../components/person-mark';
import { AskForAccess } from '../../sharing/ask-access';

/** Someone else's machine the reader can't use (NT4_15). */
export function LockedMachine({
  machine,
  owner,
}: {
  machine: string;
  owner: PersonEntry | undefined;
}) {
  return (
    <div className="machine-locked">
      {owner && (
        <>
          <PersonMark person={owner} decorative />
          <span>{owner.name}</span>
        </>
      )}
      <AskForAccess on={{ kind: 'machine', id: machine }} />
    </div>
  );
}
