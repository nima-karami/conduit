import type { Resource, Role } from '@conduit/protocol/network/access';
import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import type { Directory } from '@conduit/protocol/network/directory';
import { nameOf } from '../../sharing/access';
import { SHARING_STR } from '../../sharing/sharing-strings';
import { ACTIVITY_STR as STR } from './people-strings';

export type ActivityKind = keyof typeof STR.kinds;
const KIND: Record<ActivityEntry['what'], ActivityKind> = {
  invited: 'people',
  joined: 'people',
  declined: 'people',
  left: 'people',
  removed: 'people',
  'role-changed': 'people',
  'role-edited': 'people',
  'handed-over': 'people',
  shared: 'access',
  unshared: 'access',
  'control-given': 'access',
  'control-ended': 'access',
  'session-started': 'agents',
  'session-kept': 'agents',
  'session-stopped': 'agents',
  'machine-added': 'machines',
  'machine-removed': 'machines',
  'library-approved': 'library',
  'library-erased': 'library',
};
export const kindOf = (entry: ActivityEntry) => KIND[entry.what];

/** Who, and the rest of the sentence. What the reader can't see is named by its kind only. */
export function describe(
  entry: ActivityEntry,
  directory: Directory,
  roles: readonly Role[],
): { who: string; did: string } {
  const person = (id: string | null | undefined) =>
    directory.people.find((one) => one.id === id)?.name ?? STR.someone;
  const thing = (on: Resource | undefined) => {
    if (!on) return STR.agent;
    const plain = { session: STR.agent, machine: STR.machine, space: STR.space }[on.kind];
    return nameOf(directory, on)?.name ?? plain;
  };
  const role = roles.find(({ id }) => id === entry.role)?.name;
  const as = role ? ` as ${role}` : '';
  const other = person(entry.person);
  const on = thing(entry.on);
  const did: Record<ActivityEntry['what'], string> = {
    invited: `invited someone${as}`,
    joined: `joined${as}`,
    declined: 'declined an invite',
    left: 'left',
    removed: `removed ${other}`,
    'role-changed': role ? `made ${other} ${role}` : `changed ${other}’s role`,
    'role-edited': role ? `changed the role ${role}` : 'changed a role',
    shared:
      entry.level && entry.level !== 'view'
        ? `gave ${other} ${SHARING_STR.level[entry.level]} of ${on}`
        : `shared ${on} with ${other}`,
    unshared: `stopped sharing ${on} with ${other}`,
    'control-given': `took control of ${on}`,
    'control-ended': `gave up control of ${on}`,
    'session-started': `started ${on}`,
    'session-kept': `kept ${on}`,
    'session-stopped': `stopped ${on}`,
    'machine-added': `added ${on}`,
    'machine-removed': `removed ${on}`,
    'handed-over': `handed the network to ${other}`,
    'library-approved': 'approved a Library change',
    'library-erased': 'erased a file from the Library’s history',
  };
  return { who: person(entry.who), did: did[entry.what] };
}
