import { createContext, type ReactNode, useContext } from 'react';
import type { ConfigOp, ConfigReply, RemoteSettings } from '../src/contracts/machine-config';
import type { MachineState } from '../src/contracts/machines';
import { useSettings } from './settings';
import { type ConduitMcpApi, useConduitMcp } from './use-conduit-mcp';

export interface MachineRef {
  machineId: string;
  name: string;
  state: MachineState;
}

export type TargetState =
  | { kind: 'ready' }
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'readonly'; reason: string }
  | { kind: 'old' };

export interface SettingsTarget {
  machine: MachineRef | null;
  values: RemoteSettings;
  state: TargetState;
  status(key: keyof RemoteSettings): 'idle' | 'saving' | 'stale' | 'failed';
  set<K extends keyof RemoteSettings>(key: K, value: RemoteSettings[K]): void;
  applyMine(key: keyof RemoteSettings): void;
  useTheirs(key: keyof RemoteSettings): void;
  retry(key: keyof RemoteSettings): void;
  reload(): void;
  config(op: ConfigOp): Promise<ConfigReply>;
  mcp: ConduitMcpApi;
}

const Target = createContext<SettingsTarget | null>(null);

export function SettingsTargetProvider({
  children,
}: {
  machineId: string | null;
  children: ReactNode;
}) {
  const { settings, update } = useSettings();
  const mcp = useConduitMcp();
  const target: SettingsTarget = {
    machine: null,
    values: settings,
    state: { kind: 'ready' },
    status: () => 'idle',
    set: (key, value) => update({ [key]: value }),
    applyMine: () => {},
    useTheirs: () => {},
    retry: () => {},
    reload: () => {},
    config: async () => ({ ok: false, error: 'refused', message: 'Choose a linked machine.' }),
    mcp,
  };
  return <Target.Provider value={target}>{children}</Target.Provider>;
}

export function useSettingsTarget(): SettingsTarget {
  const target = useContext(Target);
  if (!target) throw new Error('Missing Settings target');
  return target;
}
