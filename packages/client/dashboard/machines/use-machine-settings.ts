import type { NetworkResult } from '@conduit/protocol/network/result';
import type {
  MachineCalls,
  MachineChange,
  MachineSettings,
} from '@conduit/workspace/contracts/machine-settings';
import { createLatest } from '@conduit/workspace/latest';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { callsOn } from '../../bridge';
import { readWithRecovery } from '../../host/read-recovery';
import { useNetworkStore } from '../../shell/seams';
import { comesTrue } from './comes-true';
import { isOpen, type OpenMachine } from './machine-list';

/** A channel that closes under a call rejects it, which is the same answer as being offline. */
export const answered = <T>(call: Promise<NetworkResult<T>>): Promise<NetworkResult<T>> =>
  call.catch(() => ({ ok: false, error: 'machine_offline' }));

export function useMachineCalls(): (machine: string | null) => MachineCalls {
  const { thisMachine } = useNetworkStore();
  return useCallback(
    (machine) => callsOn(machine === thisMachine ? null : machine).machine,
    [thisMachine],
  );
}

const READ_AGAIN_MS = 5 * 60_000;

/** What each of `machines` says of itself. Only its owner may ask, and only while it is on. */
export function useMachineSettings(
  machines: readonly OpenMachine[],
  { recoverReads = false }: { recoverReads?: boolean } = {},
) {
  const callsFor = useMachineCalls();
  const { thisMachine } = useNetworkStore();
  const [known, setKnown] = useState<ReadonlyMap<string | null, MachineSettings | 'failed'>>(
    new Map(),
  );
  // A repeated read can answer after a change that was made since it was asked.
  const [latest] = useState(() => createLatest<string | null>());
  const show = useCallback(
    (machine: string | null, settings: MachineSettings | 'failed') =>
      setKnown((all) => new Map(all).set(machine, settings)),
    [],
  );
  /** What a change brought. */
  const learn = useCallback(
    (machine: string | null, settings: MachineSettings) => {
      latest.wrote(machine);
      show(machine, settings);
    },
    [latest, show],
  );
  /** How many reads of a machine are under way. */
  const reading = useRef(new Map<string | null, number>());
  const scope = useRef<AbortController | null>(null);
  scope.current ??= new AbortController();
  useEffect(
    () => () => {
      scope.current?.abort();
      scope.current = new AbortController();
    },
    [],
  );
  const ask = useCallback(
    async (machine: string | null, wanted: () => boolean) => {
      const count = (by: number) =>
        reading.current.set(machine, (reading.current.get(machine) ?? 0) + by);
      count(1);
      const turn = latest.ask();
      const signal = scope.current?.signal;
      const read = () => answered(callsFor(machine).settings());
      const result =
        !recoverReads || machine === null || machine === thisMachine
          ? await read()
          : await readWithRecovery(read, { signal, wanted });
      count(-1);
      return { result, isNewest: () => !signal?.aborted && latest.accept(machine, turn) };
    },
    [callsFor, latest, recoverReads, thisMachine],
  );
  const read = useCallback(
    async (machine: string | null, wanted: () => boolean = () => true) => {
      const { result, isNewest } = await ask(machine, wanted);
      const settings = result.ok ? result.value : 'failed';
      if (wanted() && isNewest()) show(machine, settings);
      return settings;
    },
    [ask, show],
  );
  // Another version has other updates to offer.
  const wanted = machines.map(({ id, version }) => `${id}@${version}`).join(' ');
  useEffect(() => {
    let current = true;
    const ids = wanted
      .split(' ')
      .filter(Boolean)
      .map((machine) => machine.slice(0, machine.indexOf('@')));
    for (const id of ids) void read(id, () => current);

    // An update can turn up, or a restarted machine find one, long after the page opened.
    // A repeat that fails says nothing: what was read before still stands.
    const readAgain = () => {
      for (const id of ids)
        if (!reading.current.get(id))
          void ask(id, () => current).then(({ result, isNewest }) => {
            if (current && result.ok && isNewest()) show(id, result.value);
          });
    };
    let timer: ReturnType<typeof setInterval> | undefined;
    const schedule = () => {
      clearInterval(timer);
      if (document.visibilityState === 'visible') timer = setInterval(readAgain, READ_AGAIN_MS);
    };
    const seen = () => {
      if (document.visibilityState === 'visible') readAgain();
      schedule();
    };
    schedule();
    document.addEventListener('visibilitychange', seen);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [wanted, read, ask, show]);
  return useMemo(() => ({ known, learn, read }), [known, learn, read]);
}
export type KnownSettings = ReturnType<typeof useMachineSettings>;

/** Resolves to whether the machine has it so, also when its answer was lost. */
export type ChangeMachine = (machine: string | null, change: MachineChange) => Promise<boolean>;
export function useChangeMachine({ known, learn }: KnownSettings): ChangeMachine {
  const store = useNetworkStore();
  const callsFor = useMachineCalls();
  return async (machine, change) => {
    const calls = callsFor(machine);
    const changed = await answered(calls.change(change));
    if (changed.ok) {
      learn(machine, changed.value);
      return true;
    }
    const now = await answered(calls.settings());
    if (now.ok) {
      learn(machine, now.value);
      return now.value[change.set] === change.to;
    }
    // Only these two are in the directory. A machine with remote access off answers nobody but itself.
    if (machine === null || change.set === 'startsWithComputer') return false;
    const { set, to } = change;
    const isSo = await comesTrue(store, ({ machines }) =>
      machines.some((entry) => entry.id === machine && isOpen(entry) && entry[set] === to),
    );
    const before = known.get(machine);
    if (isSo && before && before !== 'failed') learn(machine, { ...before, [set]: to });
    return isSo;
  };
}
