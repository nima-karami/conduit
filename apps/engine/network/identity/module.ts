import { setTimeout as wait } from 'node:timers/promises';
import {
  type CloudCallerHooks,
  createCloudCaller,
  signChallenge,
} from '@conduit/protocol/network/cloud-caller';
import {
  CERTIFICATE_RENEW_AFTER_MS,
  type CloudKeys,
  type DeviceCertificate,
  type DeviceKeys,
  engineRequest,
  JOIN_LIFETIME_MS,
} from '@conduit/protocol/network/identity';
import { compactJws, type NetworkResult } from '@conduit/protocol/network/result';
import { signRegistration, verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { samePublicKey } from '@conduit/protocol/public-key';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import type {
  LocalNetworkCalls,
  LocalNetworkState,
  LocalSignOutResult,
  SignOutRemainder,
} from '@conduit/workspace/contracts/local-network';
import { z } from 'zod';
import { notifyListeners } from '../faults';
import { storageCheckTimedOut, windowsCheckReady } from '../private-storage';
import { createEngineConnection } from './connection';
import { pollJoin } from './join';
import { createEngineKeyStore, DamagedDeviceKeys, UnreadableDeviceKeys } from './key-store';
import { createRemovalWarning } from './removal-warning';
import { createRemovals } from './removals';

type LeaveData = Promise<void> | Promise<readonly SignOutRemainder[] | undefined>;
type Options = Pick<z.infer<typeof engineRequest>, 'name' | 'form' | 'version' | 'system'> & {
  dir: string;
  origin: string;
  /** This machine is no longer the person's. The identity is cleared once what was kept for them is gone. */
  leaving(person: string | undefined): LeaveData;
  /** A caller is told only `invalid`, so what threw has to be written down here. */
  failed?(method: string, error: unknown): void;
  cloudHooks?: CloudCallerHooks;
};
const invalid = { ok: false, error: 'invalid' } as const;
const refused = { ok: false, error: 'no_access' } as const;
const ok = { ok: true, value: undefined } as const;
const stateParams = z.strictObject({ prepare: z.boolean().optional() });
const destination = z.strictObject({ origin: z.string() });
const adoption = destination.extend({ certificate: compactJws });
const leaveParams = z.strictObject({
  waitForCloud: z.boolean().optional(),
  ifUnavailable: z.literal(true).optional(),
  expected: z.strictObject({ origin: z.url(), person: z.uuid(), machine: z.uuid() }).optional(),
});
function leaveResult(remaining: readonly SignOutRemainder[]): LocalSignOutResult {
  if (remaining.includes('keys')) return { ...invalid, remaining };
  return remaining.length ? { ...ok, remaining } : ok;
}
class IncompleteSignOut extends Error {
  constructor(
    cause: unknown,
    readonly remaining: readonly SignOutRemainder[],
  ) {
    super(cause instanceof Error ? cause.message : 'Could not erase device keys', { cause });
  }
}
async function cleanData(leaving: () => LeaveData): Promise<readonly SignOutRemainder[]> {
  try {
    return (await leaving()) ?? [];
  } catch {
    return ['library', 'letters', 'installed settings'];
  }
}
function cannotRead(store: ReturnType<typeof createEngineKeyStore>) {
  return store.validate().then(
    () => false,
    () => true,
  );
}
export async function clearDisabledIdentity(
  dir: string,
  params: unknown,
  leaving: () => LeaveData,
  warning = createRemovalWarning(dir),
): Promise<LocalSignOutResult> {
  const input = leaveParams.safeParse(params ?? {});
  if (!input.success || input.data.expected) return refused;
  const store = createEngineKeyStore(dir);
  if (input.data.ifUnavailable && !(await cannotRead(store))) return refused;
  const cleanup = cleanData(leaving);
  warning.mark();
  const cleared = await store.clear().then(
    () => true,
    () => false,
  );
  const remaining = await cleanup;
  return leaveResult(cleared ? remaining : ['keys', ...remaining]);
}
export function createNetworkIdentity(options: Options) {
  const { origin, dir, name, system, form, version } = options;
  const store = createEngineKeyStore(dir);
  const cloud = createCloudCaller({ origin, token: async () => null, ...options.cloudHooks });
  const removals = createRemovals(dir, origin, cloud, options.cloudHooks, {
    failed: (error) => options.failed?.('open removals', error),
    opened: noteUnsafe,
  });
  const warning = createRemovalWarning(dir);
  function noteUnsafe() {
    if (removals.unsafe()) warning.mark();
  }
  noteUnsafe();
  /** An unfinished sign-out may be in there, so without it nobody can say whose machine this is. */
  function needRemovals() {
    if (!removals.ready()) throw Error('The removal queue is not open');
  }
  let state: LocalNetworkState = { state: 'signed_out' };
  let bound = false;
  let person: string | undefined;
  let active: { signed: string; certificate: DeviceCertificate; keys: CloudKeys } | undefined;
  let connection: ReturnType<typeof createEngineConnection> | null = null;
  let operation = new AbortController();
  let renewal: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let busy: symbol | undefined;
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let sending: Promise<void> | undefined;
  let going: Promise<LocalSignOutResult> | undefined;
  let known = false;
  let reading: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  function update(next: LocalNetworkState) {
    state = next;
    notifyListeners(listeners);
  }
  function cancel() {
    operation.abort();
    connection = null;
    clearTimeout(renewal);
    operation = new AbortController();
  }
  async function prepare() {
    const keys = await store.create('engine');
    return engineRequest.parse({
      sign: keys.sign,
      encrypt: keys.encrypt,
      proof: await signRegistration(keys, origin, Date.now()),
      name,
      system,
      version,
      form,
    });
  }
  function savedState(stored: ReturnType<typeof store.membership>): LocalNetworkState {
    if (!stored?.certificate || !stored.id) return { state: 'signed_out' };
    if (!stored.membership) return { state: 'expired' };
    if (stored.membership.origin !== origin) return { state: 'refused' };
    return { state: 'connected', person: stored.membership.person, machine: stored.id, origin };
  }
  // The Engine listens before start() and may never reach it, so an early call reads for itself.
  function readBeforeStart() {
    if (known || stopped) return;
    try {
      needRemovals();
      const stored = store.membership();
      // An unfinished sign-out is start()'s to finish: its membership is no longer the person's.
      const unfinished = !!stored?.id && removals.contains(stored.id);
      const next: LocalNetworkState = unfinished ? { state: 'signed_out' } : savedState(stored);
      person = stored?.membership?.person;
      bound = unfinished || next.state !== 'signed_out';
      known = true;
      if (next.state !== 'signed_out' || state.state !== 'signed_out') update(next);
    } catch {
      bound = true;
      if (state.state !== 'refused') update({ state: 'refused', reason: 'identity_storage' });
    }
  }
  let binding: Promise<void> | undefined;
  async function install(
    signed: string,
    signal: AbortSignal,
    device?: string,
  ): Promise<NetworkResult<void>> {
    const keys = await cloud.call('GET keys', { signal });
    if (!keys.ok) return keys;
    const result = await verifyDeviceCertificate(signed, keys.value, {
      issuer: origin,
      device,
      person,
      now: Date.now(),
      skew: 120000,
    });
    if (!result.ok) return result;
    if (signal.aborted || result.value.kind !== 'engine') return refused;
    const pending = await store.create('engine');
    const cert = result.value;
    if (
      signal.aborted ||
      !samePublicKey(pending.sign, cert.sign) ||
      !samePublicKey(pending.encrypt, cert.encrypt)
    )
      return refused;
    const write = store.bind(cert.sub, signed, { origin, person: cert.person });
    binding = write;
    try {
      await write;
    } finally {
      if (binding === write) binding = undefined;
    }
    if (signal.aborted) return refused;
    bound = true;
    person = cert.person;
    if (going) return refused;
    active = { signed, certificate: cert, keys: keys.value };
    connection ??= createEngineConnection(
      cloud,
      origin,
      {
        id: cert.sub,
        signKey: pending.signKey,
        decryptKey: pending.decryptKey,
        frames: pending.frames,
      },
      cert.person,
      signal,
      () => active,
    );
    update({ state: 'connected', machine: cert.sub, person: cert.person, origin });
    scheduleRenewal(signal, Math.max(1000, cert.iat + CERTIFICATE_RENEW_AFTER_MS - Date.now()), 0);
    return ok;
  }
  function scheduleRenewal(signal: AbortSignal, delay: number, attempt: number) {
    if (signal.aborted) return;
    clearTimeout(renewal);
    renewal = setTimeout(() => void renew(signal, attempt), delay);
    renewal.unref();
  }
  async function renew(signal: AbortSignal, attempt: number) {
    const retry = () => scheduleRenewal(signal, reconnectDelay(attempt), attempt + 1);
    try {
      const keys = await store.load();
      if (signal.aborted) return;
      if (!keys) return retry();
      const proof = await signChallenge(cloud, origin, keys, 'certificate', signal);
      const response = proof.ok
        ? await cloud.call('POST devices/:id/certificate', {
            params: { id: keys.id },
            body: { proof: proof.value },
            signal,
          })
        : proof;
      if (signal.aborted) return;
      const result = response.ok
        ? await install(response.value.certificate, signal, keys.id)
        : response;
      if (!result.ok && !signal.aborted) {
        if (
          result.error === 'no_access' ||
          result.error === 'signed_out' ||
          result.error === 'not_found'
        )
          await leave();
        else retry();
      }
    } catch {
      if (!signal.aborted) retry();
    }
  }
  /** Asked for, and told by the Cloud, may come at once. The second must not clear what a later sign-in made. */
  function leave(remove = false, unreadable = false) {
    clearTimeout(cleanup);
    if (!going && !active) cancel();
    going ??= forget(remove, unreadable).finally(() => {
      going = undefined;
    });
    return going;
  }
  async function forget(remove: boolean, unreadable: boolean) {
    // A certificate already being saved belongs to this sign-out, even if the caller disconnects.
    busy = undefined;
    if (binding) await Promise.allSettled([binding]);
    let failed = unreadable;
    let device: string | undefined;
    let retryable = true;
    let removed: Promise<readonly SignOutRemainder[]> | undefined;
    let remaining: readonly SignOutRemainder[] = [];
    try {
      if (remove && !unreadable) {
        try {
          const stored = store.membership();
          if (stored?.membership && stored.membership.origin !== origin) {
            retryable = false;
            throw Error('Wrong Cloud');
          }
          person ??= stored?.membership?.person;
          device = stored?.id;
          if (device) failed = !removals.begin(device);
        } catch (error) {
          if (!(error instanceof DamagedDeviceKeys || error instanceof UnreadableDeviceKeys))
            throw error;
          failed = true;
        }
      }
      if (person !== undefined || remove) removed = cleanData(() => options.leaving(person));
      cancel();
      active = undefined;
      remaining = (await removed) ?? [];
      let keys: DeviceKeys | null = null;
      if (device && !failed) {
        try {
          keys = await store.load();
          if (keys?.id !== device) {
            retryable = false;
            throw Error('Engine changed during sign-out');
          }
          failed = !(await removals.prepare(keys));
        } catch (error) {
          if (!(error instanceof DamagedDeviceKeys || error instanceof UnreadableDeviceKeys))
            throw error;
          failed = true;
        }
      }
      if (failed) warning.mark();
      await store.clear();
      if (failed) removals.discardUnsigned(device);
      else if (keys) sending = removals.send(keys);
    } catch (error) {
      if (!retryable) throw error;
      cancel();
      active = undefined;
      bound = true;
      update({ state: 'refused', reason: 'identity_storage' });
      remaining = (await (removed ?? cleanData(() => options.leaving(person)))) ?? [];
      if (!stopped) {
        cleanup = setTimeout(() => {
          void leave(remove, unreadable).catch(() => invalid);
        }, reconnectDelay(failures++));
        cleanup.unref();
      }
      if (device) removals.defer(device);
      throw new IncompleteSignOut(error, ['keys', ...remaining]);
    }
    failures = 0;
    bound = false;
    person = undefined;
    update({ state: 'signed_out' });
    return leaveResult(remaining);
  }
  const calls: LocalNetworkCalls = {
    'network.state': async (params) => {
      if (params?.prepare && !bound && state.state === 'signed_out') {
        const current = state;
        const { signal } = operation;
        const engine = await prepare();
        if (signal.aborted) return refused;
        return { ok: true, value: warning.state({ ...current, engine }) };
      }
      const value = warning.state(state);
      if (value.state === 'signed_out' && !value.removalFailed && removals.pending())
        return { ok: true, value: { state: 'signed_out', removalPending: true } };
      return { ok: true, value };
    },
    'network.acknowledgeRemovalWarning': async (params) => warning.acknowledge(params),
    'network.leave': () => leave(true),
    'network.adopt': async (input) => {
      if (input.origin !== origin || bound || going || !removals.ready()) return refused;
      cancel();
      return install(input.certificate, operation.signal);
    },
    'network.join': async (input) => {
      if (input.origin !== origin || bound || going || !removals.ready()) return refused;
      cancel();
      const { signal } = operation;
      const body = await prepare();
      if (signal.aborted) return refused;
      const answer = await cloud.call('POST join', { body, signal });
      if (!answer.ok) return answer;
      const { code, verifyUrl, expiresAt } = answer.value;
      if (
        signal.aborted ||
        new URL(verifyUrl).origin !== origin ||
        expiresAt <= Date.now() ||
        expiresAt > Date.now() + JOIN_LIFETIME_MS + 120000
      )
        return invalid;
      update({ state: 'waiting', code, verifyUrl, expiresAt });
      pollJoin(cloud, answer.value, signal, async (reply) => {
        if (signal.aborted) return;
        if (reply.state !== 'connected') {
          update(reply);
          return;
        }
        try {
          const installed = await install(reply.certificate, signal);
          if (!installed.ok && !signal.aborted) update({ state: 'refused' });
        } catch {
          if (!signal.aborted) update({ state: 'refused' });
        }
      });
      return { ok: true, value: { code, verifyUrl, expiresAt } };
    },
  };
  function handle(method: string, params: unknown, _connection?: number) {
    if (!Object.hasOwn(calls, method)) return null;
    if (!stopped && reading) return reading.then(async () => await answer(method, params));
    return answer(method, params);
  }
  async function currentState() {
    // Only its end matters here: the state says how it went.
    await going?.catch(() => {});
    return calls['network.state']({});
  }
  function answer(method: string, params: unknown) {
    readBeforeStart();
    if (!stopped && method === 'network.leave') {
      const input = leaveParams.safeParse(params ?? {});
      if (!input.success) return Promise.resolve(invalid);
      const expected = input.data.expected;
      if (expected && input.data.ifUnavailable) return Promise.resolve(invalid);
      if (
        expected &&
        (state.state !== 'connected' ||
          expected.origin !== origin ||
          expected.machine !== state.machine ||
          expected.person !== state.person)
      )
        return Promise.resolve(refused);
      async function requestedLeave() {
        if (input.success && input.data.ifUnavailable) {
          const before = operation.signal;
          if (
            !(state.state === 'refused' && state.reason === 'identity_storage') ||
            !(await cannotRead(store)) ||
            before.aborted ||
            !(state.state === 'refused' && state.reason === 'identity_storage')
          )
            return refused;
        }
        return calls['network.leave']();
      }
      return requestedLeave()
        .then(async (result) => {
          if (input.data.waitForCloud) await sending;
          return result;
        })
        .catch((error: unknown) =>
          error instanceof IncompleteSignOut ? leaveResult(error.remaining) : invalid,
        );
    }
    if (!stopped && method === 'network.acknowledgeRemovalWarning')
      return Promise.resolve()
        .then(() => warning.acknowledge(params))
        .catch(() => invalid);
    if (!stopped && method === 'network.state') {
      const parsed = stateParams.safeParse(params ?? {});
      if (!parsed.success) return Promise.resolve(invalid);
      // Reading changes nothing, so it doesn't compete with the calls that do.
      if (!parsed.data.prepare) return currentState();
    }
    if (stopped || busy || going) return Promise.resolve({ ok: false, error: 'conflict' } as const);
    const call = Symbol();
    busy = call;
    async function dispatch() {
      switch (method) {
        case 'network.state': {
          const parsed = stateParams.safeParse(params ?? {});
          return parsed.success ? calls[method](parsed.data) : invalid;
        }
        case 'network.join': {
          const parsed = destination.safeParse(params);
          return parsed.success ? calls[method](parsed.data) : invalid;
        }
        case 'network.adopt': {
          const parsed = adoption.safeParse(params);
          return parsed.success ? calls[method](parsed.data) : invalid;
        }
        default:
          return invalid;
      }
    }
    return dispatch()
      .catch((error: unknown) => {
        options.failed?.(method, error);
        return invalid;
      })
      .finally(() => {
        if (busy === call) busy = undefined;
      });
  }
  async function restore(answerable: () => void) {
    const signal = operation.signal;
    let stored: ReturnType<typeof store.membership>;
    let resumeRemoval = false;
    for (let attempt = 0; ; attempt++) {
      try {
        needRemovals();
        stored = store.membership();
        if (stored) {
          bound = true;
          person = stored.membership?.person;
          resumeRemoval = !!stored.id && removals.contains(stored.id);
          if (!resumeRemoval) await store.validate();
        }
        break;
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof DamagedDeviceKeys) {
          await leave(true, true);
          return;
        }
        bound = true;
        if (!(state.state === 'refused' && state.reason === 'identity_storage'))
          update({ state: 'refused', reason: 'identity_storage' });
        answerable();
        if (removals.ready()) options.failed?.('read identity', error);
        if (storageCheckTimedOut(error)) await windowsCheckReady(signal);
        // A stop ends the wait early.
        else await wait(reconnectDelay(attempt), undefined, { signal, ref: false }).catch(() => {});
        if (signal.aborted) return;
      }
    }
    if (signal.aborted) return;
    if (resumeRemoval) {
      await leave(true);
      return;
    }
    sending = removals.attempt();
    if (!stored?.certificate || !stored.id) {
      if (removals.recovered()) {
        await leave(true, true);
        return;
      }
      bound = false;
      // A join accepted before start() is already waiting for its code.
      if (state.state !== 'signed_out' && state.state !== 'waiting')
        update({ state: 'signed_out' });
      return;
    }
    person = stored.membership?.person ?? person;
    const saved = savedState(stored);
    update(saved);
    if (saved.state === 'refused') return;
    answerable();
    // Cached membership is display-only. No connection until verification succeeds.
    try {
      const restored = await install(stored.certificate, signal, stored.id);
      if (restored.ok) return;
    } catch {
      /* Temporary storage or key import failure. */
    }
    scheduleRenewal(signal, 1000, 0);
  }
  return {
    handle,
    keepingAlive: removals.keepingAlive,
    state: () => warning.state(state),
    /** Undefined while storage cannot say, null when this machine is known to be in no network. */
    member() {
      if (!removals.ready()) return undefined;
      if (state.state === 'refused' && state.reason === 'identity_storage') return undefined;
      const stored = store.membership();
      return (stored?.certificate && stored.id) || null;
    },
    connection: () => (active && active.certificate.exp > Date.now() ? connection : null),
    certificate: () => (active && active.certificate.exp > Date.now() ? active.signed : null),
    onChange(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    join: (server: string) => calls['network.join']({ origin: server }),
    leave,
    async start() {
      const first = Promise.withResolvers<void>();
      reading = first.promise;
      known = true;
      // Calls wait for what is saved on disk, never for the retries or the Cloud after it.
      const answerable = () => {
        reading = undefined;
        first.resolve();
      };
      try {
        await restore(answerable);
      } finally {
        answerable();
      }
    },
    connectionClosed(_connection: number) {},
    async close() {
      if (stopped) return;
      stopped = true;
      clearTimeout(cleanup);
      cancel();
      active = undefined;
      listeners.clear();
      // Only its end matters here: the state says how it went.
      await going?.catch(() => {});
      removals.close();
    },
  };
}
