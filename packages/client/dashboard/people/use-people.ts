import type { Permission, Role } from '@conduit/protocol/network/access';
import type { Directory } from '@conduit/protocol/network/directory';
import { isBelow, type Person, peopleIn, roleIn } from '../../sharing/access';
import { type CloudValue, type Roles, useRoles } from '../../sharing/cloud-values';
import { useNetworkChoice } from '../../sharing/network-choice';
import { type Choice, useDirectory } from '../../shell/seams';

export interface PeopleNetwork {
  readonly directory: Directory;
  readonly network: Directory['networks'][number];
  readonly people: readonly Person[];
  readonly roles: readonly Role[];
  /** The reader's own. Undefined until the roles are here. */
  readonly mine: Role | undefined;
  may(permission: Permission): boolean;
  roleOf(person: Person): Role | undefined;
  /** Whether the reader may change this person's role or remove them. */
  manages(person: Person): boolean;
}

export function usePeopleNetwork(): {
  here: PeopleNetwork | null;
  loaded: CloudValue<Roles>;
  choice: Choice | undefined;
} {
  const directory = useDirectory();
  const { network, choice } = useNetworkChoice();
  const loaded = useRoles();
  if (!directory || !network) return { here: null, loaded, choice };
  const roles = loaded.value?.get(network.id) ?? [];
  const roleOf = (person: Person | undefined) =>
    roles.find(({ id }) => id === roleIn(person, network.id));
  const mine = roleOf(directory.people.find(({ id }) => id === directory.me));
  const may = (permission: Permission) => mine?.permissions.includes(permission) ?? false;
  return {
    loaded,
    choice,
    here: {
      directory,
      network,
      people: peopleIn(directory, network.id),
      roles,
      mine,
      may,
      roleOf,
      manages(person) {
        const role = roleOf(person);
        return (
          person.id !== directory.me &&
          may('people.manage') &&
          role !== undefined &&
          isBelow(role, mine)
        );
      },
    },
  };
}
