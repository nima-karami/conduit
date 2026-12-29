import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { ChannelClosed, CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import {
  type CloudCaller,
  type CloudCallerHooks,
  createCloudCaller,
  requestAdmission,
} from '@conduit/protocol/network/cloud-caller';
import { JOIN_LIFETIME_MS, type NewDeviceKeys } from '@conduit/protocol/network/identity';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { signRegistration, verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { samePublicKey } from '@conduit/protocol/public-key';
import type {
  LocalNetworkCalls,
  LocalNetworkState,
  SignOutRemainder,
} from '@conduit/workspace/contracts/local-network';
import { type DesktopKeyStore, IdentityStorageUnavailable } from './desktop-keys';
import { parseProtocolLink } from './protocol-link';
import { type Removal, removalStore } from './removal';

export type PendingRemovalNotice = (
  cancel: (() => Promise<void>) | undefined,
  signal: AbortSignal,
) => void;
type Options = {
  cloudHooks?: CloudCallerHooks;
  onRemovalPending?: PendingRemovalNotice;
  onRemovalFailed?: () => void | Promise<void>;
  onSignOutRemainder?(remaining: readonly SignOutRemainder[]): void;
  origin: string;
  version: string;
  system: 'linux' | 'win32' | 'darwin';
  cloud: CloudCaller;
  keys: DesktopKeyStore;
  engine: Pick<LocalNetworkCalls, 'network.state' | 'network.adopt' | 'network.leave'> &
    Partial<Pick<LocalNetworkCalls, 'network.acknowledgeRemovalWarning'>>;
  open(url: string): Promise<void>;
  detach?(): Promise<void>;
  removalFile?: string;
  report?(error: unknown): void;
};
type Pending = {
  id: string;
  verifier: string;
  expiresAt: number;
  pair: NewDeviceKeys;
  local: LocalNetworkState;
};
function unwrap<T>(answer: NetworkResult<T>) {
  if (!answer.ok) throw new ChannelClosed(answer.error);
  return answer.value;
}
export function createSignIn({
  origin,
  version,
  system,
  cloud,
  keys,
  engine,
  open,
  detach,
  removalFile,
  onRemovalPending,
  onRemovalFailed,
  onSignOutRemainder,
  report,
  cloudHooks,
}: Options) {
  let state: 'signed-out' | 'starting' | 'waiting' | 'finishing' | 'signed-in' | 'signing-out' =
    'signed-out';
  let pending: Pending | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | undefined;
  const listeners = new Set<() => void>();
  const warnings = new Set<string>();
  function showRemovalWarning(local: LocalNetworkState) {
    const id = local.removalWarning;
    if (!onRemovalFailed || (!id && !(local.state === 'signed_out' && local.removalFailed))) return;
    if (id) {
      if (warnings.has(id)) return;
      warnings.add(id);
    }
    void Promise.resolve()
      .then(onRemovalFailed)
      .then(async () => {
        if (id) await engine['network.acknowledgeRemovalWarning']?.({ id });
      })
      // The warning comes back if it wasn't acknowledged.
      .catch(() => {})
      .finally(() => {
        if (id) warnings.delete(id);
      });
  }
  function change(next: typeof state) {
    state = next;
    for (const cb of listeners) cb();
  }
  function reset() {
    clearTimeout(timer);
    pending = undefined;
    active?.abort();
    active = undefined;
  }
  async function cancel() {
    if (state !== 'waiting' && state !== 'starting') return;
    reset();
    await keys.discard();
    change('signed-out');
  }
  async function start() {
    if (state !== 'signed-out') return;
    clearTimeout(retry);
    clearNotice();
    const attempt = new AbortController();
    const { signal } = attempt;
    active = attempt;
    change('starting');
    try {
      // The key may have been out of reach only when the app started.
      if (await keys.load().catch(() => null)) {
        if (signal.aborted) return;
        change('signed-in');
        return await resumeRemoval();
      }
      signal.throwIfAborted();
      const local = unwrap(await engine['network.state']({ prepare: true }));
      signal.throwIfAborted();
      showRemovalWarning(local);
      // An engine that can't read its own storage has a reason to give, or no key to offer.
      if (
        (local.state === 'refused' && local.reason) ||
        (local.state === 'signed_out' && !local.engine)
      )
        throw new IdentityStorageUnavailable();
      // "Someone else's network" is what a conflict says, so only these may be one.
      if (
        local.state === 'owned' ||
        local.state === 'refused' ||
        (local.state === 'connected' && local.origin !== origin)
      )
        throw new ChannelClosed('conflict');
      if (local.state !== 'connected' && local.state !== 'signed_out')
        throw new ChannelClosed('invalid');
      const pair = await keys.create('client');
      signal.throwIfAborted();
      const verifier = randomBytes(32).toString('base64url');
      const proof = await signRegistration(pair, origin, Date.now());
      const result = unwrap(
        await cloud.call('POST desktop/start', {
          body: {
            codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
            client: {
              sign: pair.sign,
              encrypt: pair.encrypt,
              proof,
              // The approval page asks about this name.
              name: hostname().slice(0, 80),
              version,
              system,
            },
            engine: local.state === 'signed_out' ? (local.engine ?? null) : null,
          },
          signal,
        }),
      );
      signal.throwIfAborted();
      const url = new URL(result.url);
      if (url.origin !== origin || url.username || url.password) throw new ChannelClosed('invalid');
      const expiresAt = Math.min(result.expiresAt, Date.now() + JOIN_LIFETIME_MS);
      if (expiresAt <= Date.now()) throw new ChannelClosed('expired');
      pending = { id: result.id, expiresAt, pair, local, verifier };
      timer = setTimeout(() => void cancel(), expiresAt - Date.now());
      change('waiting');
      await open(url.href);
    } catch (error) {
      if (signal.aborted) return;
      await cancel();
      throw error;
    }
  }
  async function finish(id: string, code: string) {
    const current = pending;
    if (!current || current.id !== id || !code || code.length > 64 || state !== 'waiting')
      return false;
    if (current.expiresAt <= Date.now()) {
      await cancel();
      return false;
    }
    // Both the protocol event and a typed code can arrive before the first reply.
    reset();
    change('finishing');
    let issued = false;
    let clientId: string | undefined;
    let machineId: string | undefined;
    let joined = false;
    try {
      const { pair, local, verifier } = current;
      const trusted = unwrap(await cloud.call('GET keys'));
      const complete = () => cloud.call('POST desktop/finish', { body: { id, code, verifier } });
      const first = await complete();
      const retryable =
        !first.ok && (first.error === 'timeout' || first.error === 'cloud_unreachable');
      const reply = unwrap(retryable && current.expiresAt > Date.now() ? await complete() : first);
      issued = true;
      const expected = { issuer: origin, now: Date.now(), skew: CLOCK_SKEW_MS };
      const client = unwrap(await verifyDeviceCertificate(reply.client, trusted, expected));
      if (
        client.kind !== 'client' ||
        !samePublicKey(client.sign, pair.sign) ||
        !samePublicKey(client.encrypt, pair.encrypt)
      )
        throw new ChannelClosed('invalid');
      clientId = client.sub;
      if (local.state === 'connected') {
        if (local.person !== client.person || reply.engine !== null)
          throw new ChannelClosed('conflict');
      } else {
        if (local.state !== 'signed_out' || !local.engine || !reply.engine)
          throw new ChannelClosed('invalid');
        const machine = unwrap(
          await verifyDeviceCertificate(reply.engine, trusted, {
            ...expected,
            person: client.person,
          }),
        );
        if (
          machine.kind !== 'engine' ||
          !samePublicKey(machine.sign, local.engine.sign) ||
          !samePublicKey(machine.encrypt, local.engine.encrypt)
        )
          throw new ChannelClosed('invalid');
        machineId = machine.sub;
        unwrap(await engine['network.adopt']({ origin, certificate: reply.engine }));
        joined = true;
      }
      // A fresh client never takes over another client's removal.
      await tasks.save();
      await keys.adopt(client.sub, pair);
      change('signed-in');

      return true;
    } catch (error) {
      if (
        !issued &&
        error instanceof ChannelClosed &&
        (error.code === 'no_access' || error.code === 'limit') &&
        current.expiresAt > Date.now()
      ) {
        pending = current;
        timer = setTimeout(() => void cancel(), current.expiresAt - Date.now());
        change('waiting');
        throw error;
      }
      try {
        if (clientId) {
          // Local persistence may have failed. Use the verified pending pair for cleanup only.
          const device = { ...current.pair, id: clientId };
          const cleanup = createCloudCaller({
            ...cloudHooks,
            origin,
            token: async () => unwrap(await requestAdmission(cloud, origin, device)).token,
          });
          const undo = async () => {
            try {
              if (machineId)
                unwrap(await cleanup.call('DELETE devices/:id', { params: { id: machineId } }));
            } finally {
              unwrap(await cleanup.call('DELETE devices/:id', { params: { id: device.id } }));
            }
          };
          const results = await Promise.allSettled([
            undo(),
            ...(joined ? [engine['network.leave']().then(unwrap)] : []),
          ]);
          for (const result of results) if (result.status === 'rejected') throw result.reason;
        }
      } finally {
        await keys.discard();
        change('signed-out');
      }
      throw error;
    }
  }
  let leaving: Promise<void> | undefined;
  let notice: AbortController | undefined;
  let cancelled = false;
  function clearNotice() {
    notice?.abort();
    notice = undefined;
  }
  function showPending(task: Removal) {
    if (notice || stopped) return;
    const controller = new AbortController();
    notice = controller;
    async function cancelRemoval() {
      if (controller.signal.aborted) return;
      cancelled = true;
      clearTimeout(retry);
      // Whoever started that sign-out hears of its failure.
      await leaving?.catch(() => {});
      if (controller.signal.aborted) return;
      await tasks.save();
      clearNotice();
    }
    onRemovalPending?.(task.step === 'queued' ? cancelRemoval : undefined, controller.signal);
  }
  class ChangedIdentity extends ChannelClosed {
    constructor() {
      super('conflict');
    }
  }
  const tasks = removalStore(removalFile, report);
  let stopped = false;
  let revokedWhileLeaving = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1000;
  async function confirmedRemoved(task: Removal) {
    const account = unwrap(await cloud.call('GET account'));
    if (account.id !== task.person) throw new ChangedIdentity();
    return !account.devices.some((device) => device.id === task.machine);
  }
  async function leaveLocal(params: Parameters<LocalNetworkCalls['network.leave']>[0]) {
    const result = await engine['network.leave'](params);
    if (result.remaining?.length) onSignOutRemainder?.(result.remaining);
    return result;
  }
  async function beginRemoval(expected?: string | null): Promise<Removal | null> {
    let local = unwrap(await engine['network.state']());
    if (local.state === 'refused' && local.reason) {
      const erased = await leaveLocal({ ifUnavailable: true });
      if (erased.ok) {
        const after = await engine['network.state']().catch(() => null);
        if (after?.ok) showRemovalWarning(after.value);
        return null;
      }
      if (erased.error !== 'no_access') throw new ChannelClosed(erased.error);
      local = unwrap(await engine['network.state']());
    }
    if (local.state === 'signed_out' && local.removalFailed) {
      showRemovalWarning(local);
      return null;
    }
    if (
      local.state !== 'connected' ||
      local.origin !== origin ||
      (expected !== undefined && expected !== local.machine)
    )
      throw new ChannelClosed('conflict');
    const client = await keys.load();
    if (!client) throw new ChannelClosed('signed_out');
    const task: Removal = {
      machine: local.machine,
      person: local.person,
      origin,
      client: client.id,
      step: 'queued',
    };
    await tasks.save(task);
    return task;
  }
  function unreachable(error: unknown) {
    return (
      error instanceof ChannelClosed &&
      (error.code === 'cloud_unreachable' || error.code === 'timeout')
    );
  }
  async function removeFromCloud(task: Removal) {
    let offline = false;
    try {
      if (await confirmedRemoved(task)) return;
    } catch (error) {
      if (!unreachable(error)) throw error;
      offline = true;
    }
    const current = unwrap(await engine['network.state']());
    if (current.state !== 'connected') throw new ChannelClosed('conflict');
    if (
      current.origin !== origin ||
      current.machine !== task.machine ||
      current.person !== task.person
    )
      throw new ChangedIdentity();
    if (cancelled || stopped) return;
    // The local Engine can queue its own signed removal without a client admission.
    if (offline) return;
    // Once DELETE may have left this computer, a lost answer has to be reconciled.
    clearNotice();
    await tasks.save({ ...task, step: 'cloud' });
    const result = await cloud.call('DELETE devices/:id', { params: { id: task.machine } });
    if (result.ok) return;
    if (['timeout', 'cloud_unreachable', 'invalid'].includes(result.error)) {
      if (await confirmedRemoved(task)) return;
    }
    // A definite refusal leaves the account signed in and the engine alone.
    await tasks.save();
    throw new ChannelClosed(result.error);
  }
  async function leaveRemoved(local: Removal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const current = unwrap(await engine['network.state']());
      if (current.state === 'signed_out') {
        showRemovalWarning(current);
        return;
      }
      if (current.state !== 'connected') throw new ChannelClosed('conflict');
      if (
        current.origin !== origin ||
        current.machine !== local.machine ||
        current.person !== local.person
      )
        throw new ChangedIdentity();
      try {
        unwrap(
          await leaveLocal({
            expected: { origin, machine: local.machine, person: local.person },
          }),
        );
        if (onRemovalFailed) {
          const after = await engine['network.state']().catch(() => null);
          if (after?.ok) showRemovalWarning(after.value);
        }
        return;
      } catch (error) {
        if (attempt === 1) throw error;
      }
    }
  }
  async function endSession(removing = false) {
    change('signing-out');
    // Once removal is confirmed, a failure in one step must not skip the remaining cleanup.
    const steps = [
      detach,
      async () => {
        const result = await cloud.call('POST auth/sign-out');
        if (
          !result.ok &&
          removing &&
          (result.error === 'cloud_unreachable' || result.error === 'timeout')
        )
          return;
        if (!result.ok && result.error !== 'signed_out') throw new ChannelClosed(result.error);
      },
      () => keys.clear(),
    ];
    let failure: unknown;
    for (const step of steps) {
      try {
        await step?.();
      } catch (error) {
        failure ??= error;
      }
    }
    change('signed-out');
    if (failure) throw failure;
  }
  function schedule(task: Removal) {
    if (stopped) return;
    clearTimeout(retry);
    retry = setTimeout(
      () =>
        void signOut(true, task.machine).catch((error) => {
          if (!retry) report?.(error);
        }),
      delay,
    );
    delay = Math.min(delay * 2, 30000);
  }
  async function signOut(remove = false, expected?: string | null) {
    if (!remove && (notice || leaving)) cancelled = true;
    if (leaving) {
      if (remove) throw new ChannelClosed('conflict');
      // Whoever started that sign-out hears of its failure.
      await leaving.catch(() => {});
    }
    leaving = runSignOut(remove, expected);
    try {
      await leaving;
    } finally {
      leaving = undefined;
    }
  }
  /** The removal that was still waiting when the app closed. */
  async function resumeRemoval() {
    const task = await tasks.load();
    if (!task) return;
    if (task.step === 'queued' && task.client === (await keys.load())?.id && task.origin === origin)
      showPending(task);
    await signOut(true, task.machine);
  }
  async function runSignOut(remove: boolean, expected?: string | null) {
    clearTimeout(retry);
    retry = undefined;
    try {
      let task = await tasks.load();
      // Signing out needs no key. A removal waits for it instead of being dropped.
      const client = await keys.load().catch((error) => {
        if (remove) throw error;
        return null;
      });
      if (
        task &&
        (task.origin !== origin ||
          (client && client.id !== task.client) ||
          (!client && (task.step === 'queued' || task.step === 'cloud')))
      ) {
        await tasks.save();
        clearNotice();
        if (remove) return;
        task = undefined;
      }
      if (!remove) {
        clearNotice();
        if (task) await tasks.save();
        if (state === 'signed-out') return await keys.clear();
        if (state !== 'signed-in' && state !== 'signing-out') return await cancel();
        return await endSession();
      }
      if (!task) {
        if (state !== 'signed-in') return;
        cancelled = false;
        const started = await beginRemoval(expected);
        if (!started) return await endSession(true);
        task = started;
      }
      if (expected != null && expected !== task.machine) throw new ChangedIdentity();
      if (task.step === 'queued' || task.step === 'cloud') {
        await removeFromCloud(task);
        if (cancelled || stopped) return;
        clearNotice();
        task = { ...task, step: 'leave' };
        await tasks.save(task);
      }
      if (task.step === 'leave') {
        change('signing-out');
        await leaveRemoved(task);
        await tasks.save({ ...task, step: 'sign-out' });
      }
      if (client) await endSession(true);
      else change('signed-out');
      await tasks.save();
      delay = 1000;
    } catch (error) {
      const task = await tasks.load();
      if (!task) throw error;
      if (
        error instanceof ChangedIdentity ||
        (error instanceof ChannelClosed &&
          (error.code === 'no_access' || error.code === 'signed_out'))
      ) {
        clearNotice();
        await tasks.save();
        if (state === 'signing-out') await endSession();
        throw error;
      }
      if (task.step === 'sign-out' && !(await keys.load())) {
        await tasks.save();
        throw error;
      }
      if (cancelled || stopped) return;
      schedule(task);
      if (task.step === 'queued' || task.step === 'cloud') showPending(task);
    } finally {
      if (revokedWhileLeaving && state === 'signed-in') {
        await keys.clear();
        change('signed-out');
      }
      revokedWhileLeaving = false;
    }
  }
  return {
    start,
    showRemovalWarning,
    cancel,
    state: () => state,
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async revoked() {
      if (leaving) {
        revokedWhileLeaving = true;
        return;
      }
      reset();
      await keys.clear();
      change('signed-out');
    },
    async restore() {
      // Somebody may have pressed Sign in while the keychain answered.
      if (state === 'signed-out' && (await keys.load()) && state === 'signed-out')
        change('signed-in');
      await resumeRemoval();
    },
    async link(url: string) {
      const handback = parseProtocolLink(url);
      return handback ? finish(handback.id, handback.code) : false;
    },
    async code(value: string) {
      return pending ? finish(pending.id, value.trim()) : false;
    },
    signOut,
    stop() {
      stopped = true;
      clearNotice();
      clearTimeout(retry);
    },
  };
}
