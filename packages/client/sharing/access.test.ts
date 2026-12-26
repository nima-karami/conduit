import type { Permission } from '@conduit/protocol/network/access';
import { expect, it } from 'vitest';
import { MACHINES, PEOPLE, SPACES } from '../dashboard/network.fake';
import { HOME, peopleDirectory } from '../dashboard/people/people.fake';
import { isBelow, resourceKey, shareables } from './access';

const role = (permissions: Permission[], maxLevel: 'view' | 'control-start' = 'control-start') => ({
  id: 'mine',
  name: 'Mine',
  builtIn: false,
  revision: 1,
  permissions,
  maxLevel,
});

it('a role is below mine only when every permission in it is my own', () => {
  const mine = role(['people.manage', 'machines.bring', 'people.see-all']);
  expect(isBelow(role(['machines.bring']), mine)).toBe(true);
  expect(isBelow(role(['library.approve']), mine)).toBe(false);
  expect(isBelow(role(mine.permissions), mine)).toBe(false);
  expect(isBelow(role([]), role(['people.manage'], 'view'))).toBe(false);
  expect(isBelow(role([]), undefined)).toBe(false);
});

it('offers only my own machines and spaces, and only spaces of that network', () => {
  const [space] = peopleDirectory.spaces;
  const directory = {
    ...peopleDirectory,
    spaces: [
      { ...space, id: SPACES.shop, owner: PEOPLE.alex, network: HOME },
      { ...space, id: 'sams', owner: PEOPLE.sam, network: HOME },
      { ...space, id: 'elsewhere', owner: PEOPLE.alex, network: 'other' },
    ],
  };
  const offered = shareables(directory, HOME).map(({ on }) => resourceKey(on));
  expect(offered.filter((key) => key.startsWith('space'))).toEqual([`space ${SPACES.shop}`]);
  const machines = directory.machines.filter(({ id }) => offered.includes(`machine ${id}`));
  expect(machines.map(({ owner }) => owner)).toEqual(machines.map(() => PEOPLE.alex));
  expect(offered).toContain(`machine ${MACHINES.laptop}`);
  expect(offered).not.toContain(`machine ${MACHINES.sams}`);
});
