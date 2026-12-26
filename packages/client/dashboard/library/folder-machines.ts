import { useEffect, useMemo, useRef, useState } from 'react';
import { callsOn } from '../../bridge';
import { type MachineChoice, useMachineChoices } from '../../folder-browser/machine-choices';
import type { LibraryMachine, LocalStatus } from './machine';

/** A machine of this person whose folders can be in the Library. */
export interface FolderMachine {
  id: string;
  calls: LibraryMachine;
  status?: LocalStatus;
  /** The last connected folders from this machine, for display while it is offline. */
  offlineFolders?: LocalStatus['folders'];
  /** Missing for this computer: it has the system's own picker. */
  browse?: MachineChoice;
}

/** This person's other machines. Each one is asked by itself, so a slow one holds up nothing. */
export function useOtherMachines(network: string, me: string, asks: boolean, version: string) {
  const choices = useMachineChoices();
  const [known, setKnown] = useState<Record<string, LocalStatus>>({});
  const mine = useMemo(() => choices.filter((one) => one.mine), [choices]);
  const reachable = mine.flatMap((one) => (one.unavailable ? [] : [one.id])).join();
  const latest = useRef(new Map<string, number>());
  const asked = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is the trigger to ask again
  useEffect(() => {
    if (!asks || !network) return;
    for (const id of reachable.split(',').filter(Boolean)) {
      const key = `${me} ${network} ${id}`;
      const turn = ++asked.current;
      callsOn(id)
        .library.status({ network })
        .then(
          (status) => {
            if (turn < (latest.current.get(key) ?? 0)) return;
            latest.current.set(key, turn);
            setKnown((before) => ({ ...before, [key]: status }));
          },
          // What it said last stays: one lost answer doesn't mean its folders are gone.
          () => {},
        );
    }
  }, [asks, network, me, reachable, version]);
  return useMemo(
    () =>
      mine.map(
        (browse): FolderMachine => ({
          id: browse.id,
          calls: callsOn(browse.id).library,
          status: browse.unavailable ? undefined : known[`${me} ${network} ${browse.id}`],
          offlineFolders: browse.online
            ? undefined
            : known[`${me} ${network} ${browse.id}`]?.folders,
          browse,
        }),
      ),
    [mine, known, me, network],
  );
}
