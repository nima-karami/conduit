import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import type {
  ConfigOp,
  ConfigReply,
  ConfigResult,
  Consequence,
  RemoteSettings,
} from '../src/contracts/machine-config';
import type { MachineState } from '../src/contracts/machines';
import { CONFIG_OP_MS } from '../src/contracts/server-protocol';
import { DEFAULT_SETTINGS } from '../src/settings';
import { subscribe } from './bridge';
import { ConfirmDialog, type ConfirmState } from './components/confirm-dialog';
import { requestHost } from './host-request';
import { type MachineSessionRules, machineMcpApi } from './machine-mcp-api';
import { useNetworkState } from './network-store';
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

type Key = keyof RemoteSettings;
type Snapshot = Extract<ConfigResult, { op: 'settings' }>;
type Edit = {
  base: Snapshot;
  value: RemoteSettings[Key];
  state: 'saving' | 'stale' | 'failed';
  message?: string;
};

interface TargetDetail {
  hasValues: boolean;
  sessionRules?: MachineSessionRules;
  error(key: Key): string | undefined;
}

const Target = createContext<(SettingsTarget & TargetDetail) | null>(null);
const latest = new Map<string, Snapshot>();

export function SettingsTargetProvider({
  machineId,
  loadMcp = false,
  children,
}: {
  machineId: string | null;
  loadMcp?: boolean;
  children: ReactNode;
}) {
  const network = useNetworkState();
  const machine = network?.machines.find((row) => row.machine_id === machineId);
  if (!machine) return <LocalTarget>{children}</LocalTarget>;
  return (
    <RemoteTarget
      key={machine.machine_id}
      loadMcp={loadMcp}
      machine={{
        machineId: machine.machine_id,
        name: machine.machine,
        state: machine.state,
      }}
    >
      {children}
    </RemoteTarget>
  );
}

function LocalTarget({ children }: { children: ReactNode }) {
  const { settings, update } = useSettings();
  const mcp = useConduitMcp();
  const target: SettingsTarget & TargetDetail = {
    machine: null,
    hasValues: true,
    error: () => undefined,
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

function useTarget(): SettingsTarget & TargetDetail {
  const target = useContext(Target);
  if (!target) throw new Error('Missing Settings target');
  return target;
}

export function useSettingsTarget(): SettingsTarget {
  return useTarget();
}

export function useSettingsTargetDetail(): TargetDetail {
  return useTarget();
}

async function requestConfig(machineId: string, op: ConfigOp): Promise<ConfigReply> {
  const reply = await requestHost(
    (requestId) => ({ type: 'remote:config', requestId, machineId, op }),
    ['remote:configResult'],
    op.op === 'setup.apply' ? 65_000 : CONFIG_OP_MS + 2_000,
  ).catch(() => null);
  return reply?.result ?? { ok: false, error: 'no_answer', message: 'The machine did not answer.' };
}

function loadState(reply: ConfigReply): TargetState {
  if (reply.ok) return { kind: 'ready' };
  if (reply.error === 'peer_incompatible') return { kind: 'old' };
  if (reply.error === 'unavailable') return { kind: 'readonly', reason: reply.message };
  return { kind: 'failed', message: reply.message };
}

function RemoteTarget({
  machine,
  loadMcp,
  children,
}: {
  machine: MachineRef;
  loadMcp: boolean;
  children: ReactNode;
}) {
  const mcp = useConduitMcp();
  const { machineId, name } = machine;
  const connected = machine.state === 'up' || machine.state === 'degraded';
  const online = useRef(connected);
  online.current = connected;
  const current = useRef(latest.get(machineId));
  const [snapshot, setSnapshot] = useState(current.current);
  const [loaded, setLoaded] = useState<TargetState>({ kind: 'loading' });
  const [edits, setEdits] = useState<Partial<Record<Key, Edit>>>({});
  const editRef = useRef(edits);
  const [confirmation, setConfirmation] = useState<ConfirmState | null>(null);
  const finishConfirmation = useRef<((confirmed: boolean) => void) | null>(null);
  const alive = useRef(false);
  const readId = useRef(0);
  const writes = useRef(0);
  const refreshAfterWrite = useRef(false);
  const writeQueue = useRef(Promise.resolve());

  const remember = useCallback(
    (next: Snapshot) => {
      current.current = next;
      latest.set(machineId, next);
      setSnapshot(next);
    },
    [machineId],
  );

  const reload = useCallback(() => {
    if (!online.current) return;
    if (writes.current) {
      refreshAfterWrite.current = true;
      return;
    }
    const id = ++readId.current;
    if (!current.current) setLoaded({ kind: 'loading' });
    void requestConfig(machineId, { op: 'settings.get' }).then((reply) => {
      if (!alive.current || id !== readId.current || !online.current) return;
      if (reply.ok && reply.result.op === 'settings') remember(reply.result);
      setLoaded(loadState(reply));
    });
  }, [machineId, remember]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      readId.current += 1;
      finishConfirmation.current?.(false);
    };
  }, []);
  useEffect(() => {
    if (!connected) {
      readId.current += 1;
      setLoaded({ kind: 'loading' });
      return;
    }
    reload();
    return subscribe((event) => {
      if (
        event.type === 'remote:configChanged' &&
        event.machineId === machineId &&
        event.revs.settings
      )
        reload();
    });
  }, [connected, machineId, reload]);

  function showEdit(key: Key, edit?: Edit): void {
    const next = { ...editRef.current };
    if (edit) next[key] = edit;
    else delete next[key];
    editRef.current = next;
    if (alive.current) setEdits(next);
  }

  async function confirm(consequences: Consequence[]): Promise<boolean> {
    return new Promise((resolve) => {
      finishConfirmation.current = (approved) => {
        finishConfirmation.current = null;
        resolve(approved);
      };
      const losesAccess = consequences.includes('agents_lose_access');
      setConfirmation({
        title: losesAccess ? 'Turn off Conduit MCP?' : 'Change the native launch mode?',
        message: losesAccess
          ? `Agents on ${name} will lose access to Conduit’s tools.`
          : `This changes how agents on ${name} launch.`,
        confirmLabel: losesAccess ? 'Turn off' : 'Change mode',
        focusCancel: true,
        onConfirm: () => finishConfirmation.current?.(true),
        onCancel: () => finishConfirmation.current?.(false),
      });
    });
  }

  function save(key: Key, edit: Edit, refresh = false): void {
    if (!online.current || editRef.current[key]?.state === 'saving') return;
    showEdit(key, { ...edit, state: 'saving' });
    readId.current += 1;
    writes.current += 1;

    const run = async () => {
      if (!alive.current) return;
      let base = edit.base;
      let confirmed: Consequence[] = [];
      let rebased = false;
      if (refresh) {
        const reply = await requestConfig(machineId, { op: 'settings.get' });
        if (!alive.current) return;
        if (!reply.ok || reply.result.op !== 'settings') {
          showEdit(key, {
            ...edit,
            state: 'failed',
            message: reply.ok ? 'The machine returned an unexpected result.' : reply.message,
          });
          return;
        }
        remember(reply.result);
        if (reply.result.values[key] === edit.value) {
          showEdit(key);
          return;
        }
        if (reply.result.values[key] !== base.values[key]) {
          showEdit(key, { ...edit, state: 'stale' });
          return;
        }
        base = reply.result;
      }
      while (alive.current && online.current) {
        const reply = await requestConfig(machineId, {
          op: 'settings.set',
          baseRev: base.rev,
          patch: { [key]: edit.value },
          confirmed,
        });
        if (!alive.current) return;
        if (reply.ok && reply.result.op === 'settings') {
          remember(reply.result);
          setLoaded({ kind: 'ready' });
          showEdit(key);
          return;
        }
        if (!reply.ok && reply.error === 'stale' && reply.current?.op === 'settings') {
          const newest = reply.current;
          remember(newest);
          if (newest.values[key] === edit.value) {
            showEdit(key);
            return;
          }
          if (!rebased && newest.values[key] === base.values[key]) {
            rebased = true;
            base = newest;
            continue;
          }
          showEdit(key, { ...edit, state: 'stale' });
          return;
        }
        if (
          !reply.ok &&
          reply.error === 'needs_confirmation' &&
          reply.consequences?.length &&
          !confirmed.length
        ) {
          if (!(await confirm(reply.consequences))) {
            showEdit(key);
            return;
          }
          confirmed = reply.consequences;
          continue;
        }
        showEdit(key, {
          ...edit,
          state: 'failed',
          message: reply.ok ? 'The machine returned an unexpected result.' : reply.message,
        });
        return;
      }
      showEdit(key, { ...edit, state: 'failed', message: `${name} is disconnected.` });
    };
    writeQueue.current = writeQueue.current.then(run).finally(() => {
      writes.current -= 1;
      if (writes.current === 0 && refreshAfterWrite.current && alive.current) {
        refreshAfterWrite.current = false;
        reload();
      }
    });
  }

  const [sessionRules, setSessionRules] = useState<MachineSessionRules>();
  const ruleRequest = useRef(0);
  const config = useCallback((op: ConfigOp) => requestConfig(machineId, op), [machineId]);
  const rememberRules = useCallback((rules: MachineSessionRules) => {
    if (!alive.current || !online.current) return;
    ruleRequest.current += 1;
    setSessionRules(rules);
  }, []);
  useEffect(() => {
    if (!loadMcp || !connected || loaded.kind !== 'ready') return;
    const refresh = () => {
      const id = ++ruleRequest.current;
      void config({ op: 'sessionRules.get' }).then((reply) => {
        if (ruleRequest.current === id && reply.ok && reply.result.op === 'sessionRules') {
          rememberRules(reply.result);
        }
      });
    };
    refresh();
    const unsubscribe = subscribe((event) => {
      if (
        event.type === 'remote:configChanged' &&
        event.machineId === machineId &&
        event.revs.sessionRules
      ) {
        refresh();
      }
    });
    return () => {
      ruleRequest.current += 1;
      unsubscribe();
    };
  }, [connected, config, loadMcp, loaded.kind, machineId, rememberRules]);

  const writable = connected && loaded.kind === 'ready';
  const state: TargetState = connected
    ? loaded
    : machine.state === 'incompatible'
      ? { kind: 'old' }
      : { kind: 'readonly', reason: `${name} is disconnected.` };
  const target: SettingsTarget & TargetDetail = {
    machine,
    values: snapshot?.values ?? DEFAULT_SETTINGS,
    hasValues: snapshot !== undefined,
    error: (key) => edits[key]?.message,
    state,
    status: (key) => edits[key]?.state ?? 'idle',
    set(key, value) {
      if (writable && current.current) save(key, { base: current.current, value, state: 'saving' });
    },
    applyMine(key) {
      const edit = editRef.current[key];
      if (writable && edit && current.current) save(key, { ...edit, base: current.current });
    },
    useTheirs: (key) => showEdit(key),
    retry(key) {
      const edit = editRef.current[key];
      if (writable && edit) save(key, edit, true);
    },
    reload,
    config,
    sessionRules,
    mcp: machineMcpApi(mcp, machine, config, sessionRules, rememberRules),
  };
  return (
    <Target.Provider value={target}>
      {children}
      {confirmation && <ConfirmDialog state={confirmation} onClose={() => setConfirmation(null)} />}
    </Target.Provider>
  );
}
