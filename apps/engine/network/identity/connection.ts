import { networkInterfaces } from 'node:os';
import {
  type CloudCaller,
  type CloudCallerHooks,
  createCloudCaller,
  requestAdmission,
} from '@conduit/protocol/network/cloud-caller';
import type {
  Admission,
  CloudKeys,
  DeviceCertificate,
  DeviceKeys,
} from '@conduit/protocol/network/identity';
import { RECOVERY_TIMEOUT_MS, recoveryDelay } from '@conduit/protocol/reconnect';

function addresses() {
  try {
    // Node lists assigned addresses on active interfaces. Ignore local-link churn on bridges.
    return Object.values(networkInterfaces())
      .flatMap(
        (entries) =>
          entries
            ?.filter(
              ({ internal, address }) =>
                !internal && !/^(?:169\.254\.|fe[89ab][0-9a-f]:)/i.test(address),
            )
            .map((entry) => entry.address) ?? [],
      )
      .sort()
      .join(',');
  } catch {
    return undefined;
  }
}

function onNetworkChange(wake: () => void) {
  let last = Date.now();
  let previous = addresses();
  const timer = setInterval(() => {
    const now = Date.now();
    const current = addresses();
    // Suspended machines can wake up on the same Wi-Fi with a dead socket.
    const resumed = now - last > RECOVERY_TIMEOUT_MS;
    last = now;
    const changed = current !== undefined && previous !== undefined && current !== previous;
    if (current !== undefined) previous = current;
    if (resumed || changed) wake();
  }, 2000);
  timer.unref();
  return () => clearInterval(timer);
}

export function createEngineConnection(
  publicCloud: CloudCaller,
  origin: string,
  keys: DeviceKeys,
  owner: string,
  signal: AbortSignal,
  read: () => { signed: string; certificate: DeviceCertificate; keys: CloudKeys } | undefined,
  cloudHooks?: CloudCallerHooks,
) {
  let admission: Admission | undefined;
  let inFlight: Promise<string> | undefined;
  let pending: AbortController | undefined;
  let retryAt = 0;
  let attempts = 0;
  function current() {
    const active = read();
    if (
      signal.aborted ||
      !active ||
      active.certificate.sub !== keys.id ||
      active.certificate.person !== owner ||
      active.certificate.exp <= Date.now()
    )
      throw Error('Engine is not connected');
    return active;
  }
  async function renew() {
    const attempt = new AbortController();
    pending = attempt;
    const timer = setTimeout(
      () => attempt.abort(new DOMException('No answer in time', 'TimeoutError')),
      RECOVERY_TIMEOUT_MS,
    );
    try {
      const response = await requestAdmission(
        publicCloud,
        origin,
        keys,
        AbortSignal.any([signal, attempt.signal]),
      );
      current();
      if (attempt.signal.aborted && admission && admission.expiresAt > Date.now() + 15000)
        return admission.token;
      if (!response.ok || response.value.person !== owner || response.value.expiresAt <= Date.now())
        throw Error('Admission refused');
      admission = response.value;
      attempts = 0;
      return admission.token;
    } catch (error) {
      retryAt = Date.now() + recoveryDelay(attempts++);
      throw error;
    } finally {
      clearTimeout(timer);
      pending = undefined;
      inFlight = undefined;
    }
  }
  const cloud = createCloudCaller({
    ...cloudHooks,
    origin,
    token: async (refused) => {
      current();
      if (admission && admission.token !== refused && admission.expiresAt > Date.now() + 15000)
        return admission.token;
      if (Date.now() < retryAt) throw Error('Admission unavailable');
      inFlight ??= renew();
      return inFlight;
    },
  });
  signal.addEventListener(
    'abort',
    () => {
      admission = undefined;
    },
    { once: true },
  );
  return {
    origin,
    owner,
    keys,
    signal,
    cloud,
    cloudHooks,
    onNetworkChange,
    onRelayOnline(fresh: Admission) {
      if (
        signal.aborted ||
        fresh.device !== keys.id ||
        fresh.person !== owner ||
        fresh.expiresAt <= Date.now()
      )
        return;
      admission = fresh;
      attempts = 0;
      retryAt = 0;
      pending?.abort();
    },
    certificate: async () => current().signed,
    cloudKeys: async () => current().keys,
  };
}
