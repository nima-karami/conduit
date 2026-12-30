import type { Directory } from '@conduit/protocol/network/directory';
import { type ComponentProps, useMemo } from 'react';
import { callsOn, isDesktop } from '../bridge';
import { CHROME_STR } from '../shell/chrome-strings';
import { useDirectory, useNetworkStore } from '../shell/seams';
import { CommandPalette, type PaletteSearch } from './command-palette';
import type { SearchMachine } from './search-results';
import type { FindCall } from './use-find';

const find: FindCall = (machine, request) => callsOn(machine).find(request);

/** The machines a search can ask, this computer first. */
export function searchMachines(
  directory: Directory | null,
  thisMachine: string | null,
  desktop: boolean,
): SearchMachine[] {
  const listed: SearchMachine[] = (directory?.machines ?? []).flatMap((machine) => {
    if (machine.access === 'locked') return [];
    const here = machine.id === thisMachine;
    return [{ id: here ? null : machine.id, name: machine.name, online: here || machine.online }];
  });
  // Without an account there is no directory, and this computer is still searched.
  if (desktop && !listed.some((m) => m.id === null))
    listed.push({ id: null, name: CHROME_STR.machine, online: true });
  return listed.sort((a, b) => Number(b.id === null) - Number(a.id === null));
}

export function SearchBar({
  search,
  ...palette
}: Omit<ComponentProps<typeof CommandPalette>, 'search'> & {
  search: Omit<PaletteSearch, 'machines' | 'find'>;
}) {
  const directory = useDirectory();
  const { thisMachine } = useNetworkStore();
  const machines = useMemo(
    () => searchMachines(directory, thisMachine, isDesktop),
    [directory, thisMachine],
  );
  return <CommandPalette {...palette} search={{ ...search, machines, find }} />;
}
