import type { Directory } from '@conduit/protocol/network/directory';
import { describe, expect, it } from 'vitest';
import { searchMachines } from './search-bar';

const machine = (id: string, name: string, online: boolean, access = 'owner') => ({
  id,
  name,
  online,
  access,
});
const directory = (...machines: ReturnType<typeof machine>[]) =>
  ({ machines }) as unknown as Directory;

describe('searchMachines', () => {
  it('puts this computer first, under no id, and leaves out a locked machine', () => {
    const listed = directory(
      machine('b', 'Build bench', false),
      machine('a', 'Laptop', false),
      machine('c', 'Theirs', true, 'locked'),
    );
    expect(searchMachines(listed, 'a', true)).toEqual([
      { id: null, name: 'Laptop', online: true },
      { id: 'b', name: 'Build bench', online: false },
    ]);
  });

  it('still has this computer on a Desktop without an account, and none in a browser', () => {
    expect(searchMachines(null, null, true)).toEqual([
      { id: null, name: 'This computer', online: true },
    ]);
    expect(searchMachines(null, null, false)).toEqual([]);
  });
});
