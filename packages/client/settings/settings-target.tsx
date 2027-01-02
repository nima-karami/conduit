import type {
  ConfigOp,
  ConfigReply,
  ConfigResult,
  Consequence,
  RemoteSettings,
} from '@conduit/workspace/contracts/machine-config';
import type { PermissionOp } from '@conduit/workspace/contracts/machine-permissions';
import type { MachineState } from '@conduit/workspace/contracts/machines';
import { DEFAULT_SETTINGS } from '@conduit/workspace/settings';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type MachineSessionRules,
  machineActivity,
  machineMcpApi,
  machinePolicy,
} from '../agent-setup/machine-mcp-api';
import { callsOn, personAsks, subscribe } from '../bridge';
import { ConfirmDialog, type ConfirmState } from '../components/confirm-dialog';
import { readWithRecovery } from '../host/read-recovery';
import { type ConduitMcpApi, useConduitMcp } from '../messages/use-conduit-mcp';
import { useLastRead, useNativeRead } from './last-read';
import { useSettings } from './settings';
import { useSettingsMachine } from './settings-machines';

export interface MachineRef {
  machineId: string;
  name: string;
  state: MachineState;
  remoteAccess?: boolean;
  version?: string;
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
  config(op: ConfigOp, wanted?: () => boolean): Promise<ConfigReply>;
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
  /** Why the newest permissions can't be shown: null while they load. */
  rulesProblem?: string | null;
  reloadRules?(): void;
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
  const machine = useSettingsMachine(machineId);
  if (!machine) return <LocalTarget>{children}</LocalTarget>;
  return (
    <RemoteTarget key={machine.machineId} loadMcp={loadMcp} machine={machine}>
      {children}
    </RemoteTarget>
  );
}

const localConfig = (op: ConfigOp) => callsOn(null).config(op);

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
    config: localConfig,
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

const requestConfig = (machineId: string, op: ConfigOp): Promise<ConfigReply> =>
  callsOn(machineId).config(op);

function loadState(reply: ConfigReply): TargetState {
  if (reply.ok) return { kind: 'ready' };
  if (reply.error === 'peer_incompatible') return { kind: 'old' };
  if (reply.error === 'unavailable' || reply.error === 'refused' || reply.error === 'peer_revoked')
    return { kind: 'readonly', reason: reply.message };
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
  const { machineId, name, state: machineState } = machine;
  const connected = machine.state === 'up' || machine.state === 'degraded';
  const online = useRef(connected);
  online.current = connected;
  const gone = machine.state === 'revoked';
  const isGone = useRef(gone);
  isGone.current = gone;
  const current = useRef(latest.get(machineId));
  const [snapshot, setSnapshot] = useState(current.current);
  const [loaded, setLoaded] = useState<TargetState>({ kind: 'loading' });
  const [edits, setEdits] = useState<Partial<Record<Key, Edit>>>({});
  const editRef = useRef(edits);
  const [confirmation, setConfirmation] = useState<ConfirmState | null>(null);
  const finishConfirmation = useRef<((confirmed: boolean) => void) | null>(null);
  const alive = useRef(false);
  const readId = useRef(0);
  const readScope = useRef<AbortController | null>(null);
  readScope.current ??= new AbortController();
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

  const recover = useCallback(
    <T extends { ok: boolean; error?: string }>(
      read: () => Promise<T>,
      wanted?: () => boolean,
      waiting?: () => void,
    ) =>
      readWithRecovery(read, {
        signal: readScope.current?.signal,
        wanted: () => online.current && (wanted?.() ?? true),
        waiting,
      }),
    [],
  );

  const config = useCallback(
    (op: ConfigOp, wanted?: () => boolean) => {
      const read = () => requestConfig(machineId, op);
      return op.op.endsWith('.get') ? recover(read, wanted) : read();
    },
    [machineId, recover],
  );

  const reload = useCallback(() => {
    if (!online.current) return;
    if (writes.current) {
      refreshAfterWrite.current = true;
      return;
    }
    const id = ++readId.current;
    const wanted = () => alive.current && id === readId.current && online.current;
    if (!current.current) setLoaded({ kind: 'loading' });
    void recover(
      () => requestConfig(machineId, { op: 'settings.get' }),
      wanted,
      () => setLoaded({ kind: 'loading' }),
    ).then((reply) => {
      if (!wanted()) return;
      if (reply.ok && reply.result.op === 'settings') remember(reply.result);
      setLoaded(loadState(reply));
    });
  }, [machineId, recover, remember]);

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
    const unsubscribe = subscribe((event, from) => {
      if (event.type === 'config:changed' && from === machineId && event.revs.settings) reload();
    });
    return () => {
      readScope.current?.abort();
      readScope.current = new AbortController();
      unsubscribe();
    };
  }, [connected, machineId, reload]);

  // A machine that went away can't be asked about any more, whoever has it when it is back.
  useEffect(() => {
    if (!gone) return;
    finishConfirmation.current?.(false);
    setConfirmation(null);
  }, [gone]);

  function showEdit(key: Key, edit?: Edit): void {
    const next = { ...editRef.current };
    if (edit) next[key] = edit;
    else delete next[key];
    editRef.current = next;
    if (alive.current) setEdits(next);
  }

  function ask(copy: Pick<ConfirmState, 'title' | 'message' | 'confirmLabel'>): Promise<boolean> {
    if (isGone.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      finishConfirmation.current = (approved) => {
        finishConfirmation.current = null;
        resolve(approved);
      };
      setConfirmation({
        ...copy,
        focusCancel: true,
        onConfirm: () => finishConfirmation.current?.(true),
        onCancel: () => finishConfirmation.current?.(false),
      });
    });
  }
  const launchCopy = {
    title: 'Change the native launch mode?',
    message: `This changes how agents on ${name} launch.`,
    confirmLabel: 'Change mode',
  };
  const confirm = (consequences: Consequence[]) =>
    ask(
      consequences.includes('agents_lose_access')
        ? {
            title: 'Turn off Conduit MCP?',
            message: `Agents on ${name} will lose access to Conduit’s tools.`,
            confirmLabel: 'Turn off',
          }
        : launchCopy,
    );
  const confirmRules = (consequences: Consequence[]) =>
    ask(
      consequences.includes('agents_lose_access')
        ? {
            title: 'Take access from running agents?',
            message: `Agents running on ${name} can do less from now on.${
              consequences.includes('native_launch') ? ` ${launchCopy.message}` : ''
            }`,
            confirmLabel: 'Take access',
          }
        : launchCopy,
    );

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
      showEdit(key, { ...edit, state: 'failed', message: `${name} is offline.` });
    };
    writeQueue.current = writeQueue.current.then(run).finally(() => {
      writes.current -= 1;
      if (writes.current === 0 && refreshAfterWrite.current && alive.current) {
        refreshAfterWrite.current = false;
        reload();
      }
    });
  }

  const getActivity = useMemo(
    () => (connected ? machineActivity(config) : async () => null),
    [config, connected],
  );
  const readsRules = loadMcp && connected && loaded.kind === 'ready';
  const policy = useLastRead(machineId, 'policy', config, readsRules);
  const sessionRules = useLastRead(machineId, 'sessionRules', config, readsRules);

  const permissions = useCallback(
    (op: PermissionOp, wanted?: () => boolean) => {
      const read = () => callsOn(machineId).permissions(op);
      return op.op.endsWith('.get') ? recover(read, wanted) : read();
    },
    [machineId, recover],
  );
  const native = useNativeRead(machineId, permissions, readsRules);
  const rulesProblem = policy.problem ?? sessionRules.problem ?? native.problem;
  const rulesCurrent = rulesProblem === null;
  const policyView = useMemo(
    () =>
      machinePolicy({
        machine: { state: machineState },
        policy: policy.value,
        sessionRules: sessionRules.value,
        current: rulesCurrent,
      }),
    [machineState, policy.value, sessionRules.value, rulesCurrent],
  );
  const writable = connected && loaded.kind === 'ready';
  const state: TargetState = connected
    ? loaded
    : machine.state === 'incompatible'
      ? { kind: 'old' }
      : {
          kind: 'readonly',
          reason:
            machine.state === 'revoked'
              ? `${name} isn’t available any more.`
              : `${name} is offline.`,
        };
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
      if (!writable || !edit) return;
      personAsks(machine.machineId);
      save(key, edit, true);
    },
    reload,
    config,
    sessionRules: sessionRules.value,
    rulesProblem: connected ? rulesProblem : '',
    reloadRules() {
      personAsks(machine.machineId);
      void policy.reload();
      void sessionRules.reload();
      void native.reload();
    },
    mcp: machineMcpApi({
      config,
      getActivity,
      permissions,
      native: native.value,
      view: policyView,
      onPolicy: policy.remember,
      onSessionRules: sessionRules.remember,
      confirm: confirmRules,
    }),
  };
  return (
    <Target.Provider value={target}>
      {children}
      {confirmation && <ConfirmDialog state={confirmation} onClose={() => setConfirmation(null)} />}
    </Target.Provider>
  );
}
