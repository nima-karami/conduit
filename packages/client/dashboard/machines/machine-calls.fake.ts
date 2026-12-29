import type { NetworkResult } from '@conduit/protocol/network/result';
import type {
  MachineCalls,
  MachineChange,
  MachineSettings,
  MachineSetUp,
} from '@conduit/workspace/contracts/machine-settings';
import { MACHINES } from '../network.fake';

const SETTINGS: MachineSettings = {
  name: 'Machine',
  startsWithComputer: true,
  remoteAccess: true,
  update: null,
};

/** The settings of every machine, as each would answer for itself. The Mac has an update. */
export function createFakeMachineCalls(
  over: Record<string, Partial<MachineSettings>> = {
    [MACHINES.mac]: { update: { version: '0.84.0' } },
  },
) {
  const settings = new Map<string, MachineSettings>();
  /** `null` is this computer. */
  const asked: [
    machine: string | null,
    what: 'settings' | 'change' | 'update' | 'setUp',
    with_?: MachineChange | MachineSetUp | string,
  ][] = [];
  const refuse = new Set<'settings' | 'change' | 'update' | 'setUp'>();
  /** What is done all right, though its answer never comes back. */
  const lost = new Set<'change' | 'update'>();
  /** Nothing answers before this. */
  const held: { until: Promise<void> | null } = { until: null };
  /** Machines whose installer only started when `update` answered, like a real one. */
  const slow = new Set<string>();
  const now = (key: string) => settings.get(key) ?? { ...SETTINGS, ...over[key] };
  const set = (key: string, change: Partial<MachineSettings>) =>
    void settings.set(key, { ...now(key), ...change });
  const on = (machine: string | null): MachineCalls => {
    const key = machine ?? 'here';
    const read = () => now(key);
    const answer = async <T>(
      what: 'settings' | 'change' | 'update' | 'setUp',
      value: () => T,
    ): Promise<NetworkResult<T>> => {
      if (held.until) await held.until;
      if (refuse.has(what)) return { ok: false, error: 'machine_offline' };
      const done = value();
      return (what === 'change' || what === 'update') && lost.has(what)
        ? { ok: false, error: 'timeout' }
        : { ok: true, value: done };
    };
    return {
      settings: () => {
        asked.push([machine, 'settings']);
        // As they are now, however long the answer takes.
        const settings = read();
        return answer('settings', () => settings);
      },
      change: (change) => {
        asked.push([machine, 'change', change]);
        return answer('change', () => {
          settings.set(key, { ...read(), [change.set]: change.to });
          return read();
        });
      },
      update: (version) => {
        asked.push([machine, 'update', version]);
        return answer('update', () => {
          const updating = read().updating ?? { version, since: 1 };
          set(key, slow.has(key) ? { updating, updateFailed: undefined } : { update: null });
          return updating;
        });
      },
      setUp: (request) => {
        asked.push([machine, 'setUp', request]);
        return answer('setUp', () => ({ session: 'setup-1' }));
      },
    };
  };
  return { on, asked, refuse, lost, held, slow, set };
}
