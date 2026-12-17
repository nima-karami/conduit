import type { LinkState } from '../../src/contracts/link-protocol';
import type {
  ConnectMachineResult,
  DisconnectMachineResult,
  MachineError,
  MachineMeta,
  MachineMode,
  MachineView,
} from '../../src/contracts/machines';
import type {
  AddSshPeerResult,
  BootstrapResult,
  SshEndpoint,
  SshFailure,
} from '../../src/contracts/ssh-link';
import { isController, type LinkRecord } from '../../src/network/link-file';
import { isSshTarget } from '../../src/network/ssh-argv';
import { RpcFault } from '../transport/pipe';
import type { AgentProbe } from './bootstrap';
import type { LinkStore } from './link-store';

// The machines an agent sees: the pinned ssh records (plan Architecture, one source of truth), with
// resolve, connect, disconnect and list over them. Errors leave here as MachineError codes; the MCP
// side turns them into tool errors.

/** A dial of a known machine waits this long for up (spec 7). */
const DIAL_WAIT_MS = 30_000;

const TIMED_OUT: ConnectMachineResult = {
  ok: false,
  error: { code: 'ssh_unreachable', detail: { detail: 'timeout' } },
};

/** The manager's view of a link: what a machine's state and last activity are read from. */
export interface MachinesManager {
  view(machineId: string): { state: LinkState; lastActivity: string | null } | null;
  disconnect(machineId: string): boolean;
  enable(machineId: string): boolean;
  addSshPeer(ssh: SshEndpoint, expected: LinkRecord): Promise<AddSshPeerResult>;
  forget(machineId: string): boolean;
  forgetDialed(machineId: string): boolean;
  waitUp(
    machineId: string,
    ms: number,
    signal: AbortSignal,
  ): Promise<{ up: true } | { up: false; failure: SshFailure | null }>;
}

export interface MachinesDeps {
  manager: MachinesManager;
  store: Pick<LinkStore, 'links' | 'update' | 'setMachine'>;
  /** Pins a target (bootstrapAndLink): on success the peer is linked and its machine block written. */
  bootstrap(target: string): Promise<BootstrapResult>;
  /** The remote directory: a machine's sessions are the rows its id owns. */
  directory: { entries(): ReadonlyArray<{ machineId: string }> };
  /** The agent re-probe of one target (bootstrap.ts createAgentProbe). */
  probe(target: string): Promise<AgentProbe>;
  refreshRuntime(ssh: SshEndpoint): Promise<SshEndpoint | null>;
  /** Something a peer may see changed: a mode or an agent list was written. */
  changed(): void;
}

export interface Machines {
  list(): MachineView[];
  /** The caller's budget is `signal`: when it fires the work keeps going and still records its result. */
  connect(machine: string, signal: AbortSignal): Promise<ConnectMachineResult>;
  disconnect(machine: string): Promise<DisconnectMachineResult>;
  /** Renames an ssh machine. Throws RpcFault: invalid for a bad name or a non-ssh record, not_found. */
  rename(machineId: string, name: string): void;
  /** Forgets an ssh machine locally (manager.forget). Throws RpcFault like rename. */
  remove(machineId: string): void;
  /** Sets an ssh machine's mode. Throws RpcFault like rename; a machine with no block is invalid. */
  setMode(machineId: string, mode: MachineMode): void;
  /** Re-probes the machine's CLIs and writes only meta.agents. Throws RpcFault on a failed probe. */
  probeAgents(machineId: string): Promise<{ agents: string[] }>;
}

/** A machine's display name is 1 to 64 characters once trimmed, with no control characters. */
const MAX_MACHINE_NAME = 64;

interface Pinned {
  record: LinkRecord;
  target: string;
}

type Resolved =
  | { kind: 'pinned'; pinned: Pinned }
  | { kind: 'target'; target: string }
  | { kind: 'error'; error: MachineError };

type BootstrapFailure = Extract<BootstrapResult, { ok: false }>['error'];

const unknown = (candidates?: string[]): Resolved => ({
  kind: 'error',
  error:
    candidates === undefined
      ? { code: 'machine_unknown', detail: {} }
      : { code: 'machine_unknown', detail: {}, candidates },
});

/** Only ssh records that name an endpoint are machines; a controller's record has none to dial. */
function pinnedOf(store: Pick<LinkStore, 'links'>): Pinned[] {
  const out: Pinned[] = [];
  for (const record of store.links()) {
    if (record.transport === 'ssh' && record.ssh !== null) {
      out.push({ record, target: record.ssh.target });
    }
  }
  return out;
}

/** Id, then name, then ssh target, then a target to bootstrap (plan decision 5). */
function resolve(store: Pick<LinkStore, 'links'>, machine: string): Resolved {
  const all = pinnedOf(store);
  const byId = all.find((p) => p.record.machineId === machine);
  if (byId) return { kind: 'pinned', pinned: byId };
  const [first, ...rest] = all.filter((p) => p.record.name === machine);
  if (first && rest.length === 0) return { kind: 'pinned', pinned: first };
  if (first) return unknown([first, ...rest].map((p) => p.record.machineId));
  const byTarget = all.find((p) => p.target === machine);
  if (byTarget) return { kind: 'pinned', pinned: byTarget };
  if (isSshTarget(machine)) return { kind: 'target', target: machine };
  return unknown();
}

/** The one place a bootstrap's failure becomes a machine error (spec 5.2 codes, plan decision 6). */
function machineErrorOf(e: BootstrapFailure): MachineError {
  switch (e.code) {
    case 'ssh_needs_person':
      return { code: 'ssh_needs_person', detail: { reason: e.reason } };
    case 'ssh_auth_failed':
      return { code: 'ssh_auth_failed', detail: {} };
    case 'ssh_unreachable':
    case 'ssh_failed':
      return { code: 'ssh_unreachable', detail: { detail: e.detail } };
    case 'bridge_no_server':
    case 'bridge_no_secret':
    case 'bridge_refused':
    case 'bridge_untrusted_endpoint':
      return { code: 'ssh_unreachable', detail: { detail: e.code } };
    case 'remote_unsupported':
      return { code: 'remote_unsupported', detail: { os: e.os, arch: e.arch } };
    case 'remote_app_closed':
      return { code: 'remote_app_closed', detail: {} };
    case 'install_failed':
      return { code: 'install_failed', detail: { step: e.step, detail: e.detail } };
    case 'peer_incompatible':
      return { code: 'peer_incompatible', detail: { remote: e.remote } };
    case 'identity-changed':
      return { code: 'identity_changed', detail: {} };
    case 'identity-conflict':
      return { code: 'identity_conflict', detail: { machine: e.machine } };
    case 'incompatible':
      return { code: 'peer_incompatible', detail: e.machine ? { mutualMachine: e.machine } : {} };
    case 'bad-hello':
      return { code: 'ssh_unreachable', detail: { detail: 'bad_hello' } };
    case 'bad-proof':
      return { code: 'ssh_unreachable', detail: { detail: 'bad_proof' } };
    case 'timeout':
      return { code: 'ssh_unreachable', detail: { detail: 'timeout' } };
  }
}

/** A dial that ended without up: the state says why, and the wait's timeout is the rest. */
function downErrorOf(state: LinkState | undefined): MachineError {
  switch (state) {
    case 'identity-changed':
      return { code: 'identity_changed', detail: {} };
    case 'incompatible':
      return { code: 'peer_incompatible', detail: {} };
    case 'revoked':
      return { code: 'machine_unknown', detail: { reason: 'revoked' } };
    default:
      return { code: 'ssh_unreachable', detail: { detail: 'timeout' } };
  }
}

/** The record a machine id names, or undefined. */
function recordOf(store: Pick<LinkStore, 'links'>, machineId: string): LinkRecord | undefined {
  return store.links().find((l) => l.machineId === machineId);
}

/** The one record a rename or remove may touch: an ssh record that exists. */
function sshRecordOf(store: Pick<LinkStore, 'links'>, machineId: string): LinkRecord {
  const record = recordOf(store, machineId);
  if (record === undefined) throw new RpcFault('not_found', `No machine ${machineId}`);
  if (record.transport !== 'ssh') {
    throw new RpcFault('invalid', 'Only an ssh machine can be changed here');
  }
  return record;
}

/** A machine block is written by a connect; a record without one has no mode or agents to keep. */
function requireBlock(record: LinkRecord): MachineMeta {
  if (record.machine === null) {
    throw new RpcFault('invalid', 'Connect the machine once before changing it');
  }
  return record.machine;
}

export function createMachines(deps: MachinesDeps): Machines {
  // Concurrent connects to one machine share one run; each caller still waits on its own budget.
  const runs = new Map<string, Promise<ConnectMachineResult>>();

  const shared = (
    key: string,
    work: () => Promise<ConnectMachineResult>,
    signal: AbortSignal,
  ): Promise<ConnectMachineResult> => {
    let run = runs.get(key);
    if (run === undefined) {
      run = work().finally(() => runs.delete(key));
      runs.set(key, run);
    }
    const current = run;
    if (signal.aborted) return Promise.resolve(TIMED_OUT);
    return new Promise<ConnectMachineResult>((resolveOuter, rejectOuter) => {
      const onAbort = () => resolveOuter(TIMED_OUT);
      signal.addEventListener('abort', onAbort, { once: true });
      current.then(
        (result) => {
          signal.removeEventListener('abort', onAbort);
          resolveOuter(result);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          rejectOuter(error);
        },
      );
    });
  };

  const nameOf = (machineId: string): string | null =>
    recordOf(deps.store, machineId)?.name ?? null;

  // The one wait for a link to be up, shared by both paths: a bootstrap's pin does not mean up (the
  // link may still be settling), and a redial must not be reported before its dial finishes.
  const waitForUp = (machineId: string) =>
    deps.manager.waitUp(machineId, DIAL_WAIT_MS, new AbortController().signal);

  const waitError = (machineId: string, failure: SshFailure | null): MachineError =>
    failure === null ? downErrorOf(deps.manager.view(machineId)?.state) : machineErrorOf(failure);

  const bootstrapTo = async (target: string): Promise<ConnectMachineResult> => {
    const r = await deps.bootstrap(target);
    if (!r.ok) return { ok: false, error: machineErrorOf(r.error) };
    const name = nameOf(r.machineId);
    if (name === null) {
      return { ok: false, error: { code: 'ssh_unreachable', detail: { detail: 'not_recorded' } } };
    }
    const waited = await waitForUp(r.machineId);
    if (!waited.up) return { ok: false, error: waitError(r.machineId, waited.failure) };
    // Read after the wait: the owner may have changed the mode while the link came up.
    const mode = recordOf(deps.store, r.machineId)?.machine?.mode;
    if (mode === undefined) {
      return { ok: false, error: { code: 'ssh_unreachable', detail: { detail: 'not_recorded' } } };
    }
    return {
      ok: true,
      value: {
        machine: name,
        machine_id: r.machineId,
        state: 'up',
        os: r.summary.os,
        arch: r.summary.arch,
        mode,
        conduit_version: r.summary.version,
        reused: false,
        installed: r.summary.installed,
        upgraded: r.summary.upgraded,
      },
    };
  };

  const redialTo = async (record: LinkRecord): Promise<ConnectMachineResult> => {
    if (!deps.manager.enable(record.machineId)) {
      return { ok: false, error: { code: 'machine_unknown', detail: {} } };
    }
    const waited = await waitForUp(record.machineId);
    if (!waited.up) {
      const failure = waitError(record.machineId, waited.failure);
      if (waited.failure?.code !== 'ssh_failed' || record.ssh === null)
        return { ok: false, error: failure };
      const next = await deps.refreshRuntime(record.ssh);
      if (next === null) return { ok: false, error: failure };
      const added = await deps.manager.addSshPeer(next, record);
      if (!added.ok) return { ok: false, error: machineErrorOf(added.error) };
      const refreshed = await waitForUp(record.machineId);
      if (!refreshed.up)
        return { ok: false, error: waitError(record.machineId, refreshed.failure) };
    }
    const current = recordOf(deps.store, record.machineId);
    if (current?.machine == null)
      return { ok: false, error: { code: 'machine_unknown', detail: {} } };
    const currentMeta = current.machine;
    return {
      ok: true,
      value: {
        machine: current.name,
        machine_id: record.machineId,
        state: 'up',
        os: currentMeta.os,
        arch: currentMeta.arch,
        mode: currentMeta.mode,
        conduit_version: currentMeta.version,
        reused: false,
        installed: false,
        upgraded: false,
      },
    };
  };

  return {
    list() {
      const sessions = new Map<string, number>();
      for (const entry of deps.directory.entries()) {
        sessions.set(entry.machineId, (sessions.get(entry.machineId) ?? 0) + 1);
      }
      return pinnedOf(deps.store).map(({ record, target }) => {
        const meta = record.machine;
        const enabled = meta?.enabled ?? true;
        const view = deps.manager.view(record.machineId);
        return {
          machine: record.name,
          machine_id: record.machineId,
          target,
          state: enabled ? (view?.state ?? 'down') : 'disabled',
          mode: meta?.mode ?? null,
          os: meta?.os ?? null,
          arch: meta?.arch ?? null,
          conduit_version: meta?.version ?? null,
          agents: meta?.agents ?? [],
          sessions: sessions.get(record.machineId) ?? 0,
          last_seen: view?.lastActivity ?? null,
          survives_logout: meta?.survivesLogout ?? null,
        };
      });
    },

    connect(machine, signal) {
      const r = resolve(deps.store, machine);
      if (r.kind === 'error') return Promise.resolve({ ok: false, error: r.error });
      if (r.kind === 'target') {
        return shared(r.target, () => bootstrapTo(r.target), signal);
      }
      const { record, target } = r.pinned;
      const meta = record.machine;
      // A record with no machine block (version 2) is refreshed by a bootstrap before it is reused.
      if (meta === null) return shared(record.machineId, () => bootstrapTo(target), signal);
      if (meta.enabled && deps.manager.view(record.machineId)?.state === 'up') {
        return Promise.resolve({
          ok: true,
          value: {
            machine: record.name,
            machine_id: record.machineId,
            state: 'up',
            os: meta.os,
            arch: meta.arch,
            mode: meta.mode,
            conduit_version: meta.version,
            reused: true,
            installed: false,
            upgraded: false,
          },
        });
      }
      return shared(record.machineId, () => redialTo(record), signal);
    },

    async disconnect(machine) {
      const r = resolve(deps.store, machine);
      if (r.kind === 'error') return { ok: false, error: r.error };
      if (r.kind === 'target') return { ok: false, error: { code: 'machine_unknown', detail: {} } };
      const { record } = r.pinned;
      // The flag is what keeps a disconnected machine from redialing, and only a machine block holds it.
      if (record.machine === null) {
        return {
          ok: false,
          error: { code: 'ssh_unreachable', detail: { detail: 'no_machine_block' } },
        };
      }
      if (!deps.manager.disconnect(record.machineId)) {
        return { ok: false, error: { code: 'machine_unknown', detail: {} } };
      }
      // No master exit here: the batch dialer's ControlMaster expires by itself (ControlPersist 60), and
      // the owner's needs-person pane shares that ControlPath, so closing it would end their session.
      return { ok: true, value: { machine: record.name, state: 'down' } };
    },

    rename(machineId, name) {
      const record = sshRecordOf(deps.store, machineId);
      const trimmed = name.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_MACHINE_NAME || /\p{Cc}/u.test(trimmed)) {
        throw new RpcFault(
          'invalid',
          `A machine name is 1 to ${MAX_MACHINE_NAME} printable characters`,
        );
      }
      deps.store.update(record.machineId, { name: trimmed });
    },

    remove(machineId) {
      const record = sshRecordOf(deps.store, machineId);
      const removed =
        record.ssh !== null && isController(record)
          ? deps.manager.forgetDialed(record.machineId)
          : deps.manager.forget(record.machineId);
      if (!removed) {
        throw new RpcFault('not_found', `No machine ${machineId}`);
      }
    },

    setMode(machineId, mode) {
      const record = sshRecordOf(deps.store, machineId);
      const meta = requireBlock(record);
      deps.store.setMachine(record.machineId, { ...meta, mode });
      deps.changed();
    },

    async probeAgents(machineId) {
      const record = sshRecordOf(deps.store, machineId);
      requireBlock(record);
      if (record.ssh === null) throw new RpcFault('invalid', 'Only an ssh machine can be probed');
      const probed = await deps.probe(record.ssh.target);
      if (!probed.ok) throw new RpcFault('unavailable', probed.detail);
      // The probe is a round trip: the record is read again, so a mode set meanwhile is kept.
      const current = requireBlock(sshRecordOf(deps.store, machineId));
      deps.store.setMachine(machineId, { ...current, agents: probed.agents });
      deps.changed();
      return { agents: probed.agents };
    },
  };
}
