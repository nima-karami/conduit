import type { Role } from '@conduit/protocol/network/access';
import { within } from '../../sharing/access';
import type { Leaving } from '../../sharing/leaving-effect';
import { NETWORK_STR, SHARING_STR } from '../../sharing/sharing-strings';
import { ROLES_STR, PEOPLE_STR as STR } from './people-strings';

type Allows = Pick<Role, 'permissions' | 'maxLevel'>;

/** What going from one role to another takes from someone, or from that many people. Empty when it only gives. */
export function roleLoss(
  who: string | number,
  held: Allows,
  next: Allows,
  /** Of the machines that leave, when it is one person and it has been counted. */
  effect: Leaving | null = null,
): readonly string[] {
  const lost = held.permissions.filter((one) => !next.permissions.includes(one));
  // Nobody is given it: it is the owner's, and goes with the network.
  const named = lost.flatMap((one) => (one === 'network.manage' ? [] : ROLES_STR.permission[one]));
  const machines = lost.includes('machines.bring')
    ? NETWORK_STR.machinesLeave(typeof who === 'string' ? who : 'they', effect)
    : '';
  return [
    ...(named.length > 0 ? [STR.loses(who, named)] : []),
    ...(within(held.maxLevel, next.maxLevel)
      ? []
      : [STR.losesLevel(who, SHARING_STR.level[next.maxLevel])]),
    ...(machines ? [machines] : []),
    ...(lost.includes('people.manage') ? [STR.losesInvites(who)] : []),
  ];
}
