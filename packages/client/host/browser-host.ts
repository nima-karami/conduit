import type { Channel } from '@conduit/protocol/network/channel';
import { ChannelClosed, CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import {
  type CloudCaller,
  createCloudCaller,
  requestAdmission,
  signChallenge,
} from '@conduit/protocol/network/cloud-caller';
import type { Admission, DeviceKeyStore } from '@conduit/protocol/network/identity';
import type { ConnectNetworkPeer } from '@conduit/protocol/network/peer';
import type { PersonMailRequest } from '@conduit/protocol/network/person-mail-request';
import type { NetworkResult } from '@conduit/protocol/network/result';
import { sessionId } from '@conduit/protocol/network/result';
import { signRegistration, verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { samePublicKey } from '@conduit/protocol/public-key';
import { split } from '@conduit/workspace/contracts/machine-id';
import { createBrowserKeys } from './browser-keys';
import { createLatePeer } from './late-peer';
import { createNetworkStore } from './network-store';
import { createPreferenceCache } from './preference-cache';
import { startOver } from './start-over';
import { createTransport, machineReachable } from './transport';

function unwrap<T>(answer: NetworkResult<T>) {
  if (!answer.ok) throw new ChannelClosed(answer.error);
  return answer.value;
}
type Registration = {
  cloud: CloudCaller;
  origin: string;
  version: string;
  keys: DeviceKeyStore;
  person: string;
};
function browserName(agent: string) {
  const browser = /Edg(A|iOS)?\//.test(agent)
    ? 'Edge'
    : /Firefox|FxiOS/.test(agent)
      ? 'Firefox'
      : /Chrome|CriOS/.test(agent)
        ? 'Chrome'
        : /Safari/.test(agent)
          ? 'Safari'
          : 'Web browser';
  const system = /Android/.test(agent)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(agent)
      ? 'iOS'
      : /Windows/.test(agent)
        ? 'Windows'
        : /Macintosh/.test(agent)
          ? 'macOS'
          : /CrOS/.test(agent)
            ? 'ChromeOS'
            : /Linux/.test(agent)
              ? 'Linux'
              : null;
  return system ? `${browser} on ${system}` : browser;
}
export async function registerBrowser({ cloud, origin, version, keys, person }: Registration) {
  const pair = await keys.create('client');
  const proof = await signRegistration(pair, origin, Date.now());
  const { certificate } = unwrap(
    await cloud.call('POST devices', {
      body: {
        sign: pair.sign,
        encrypt: pair.encrypt,
        name: browserName(globalThis.navigator?.userAgent ?? ''),
        version,
        system: null,
        proof,
      },
    }),
  );
  const trusted = unwrap(await cloud.call('GET keys'));
  const device = unwrap(
    await verifyDeviceCertificate(certificate, trusted, {
      issuer: origin,
      now: Date.now(),
      skew: CLOCK_SKEW_MS,
      person,
    }),
  );
  if (
    device.kind !== 'client' ||
    !samePublicKey(device.sign, pair.sign) ||
    !samePublicKey(device.encrypt, pair.encrypt)
  )
    throw new ChannelClosed('invalid');
  return keys.adopt(device.sub);
}

type BrowserNotificationPermission = NotificationPermission | 'unsupported' | 'failed';

export function createBrowserNotifications(
  read: () => NotificationPermission | 'unsupported',
  request: () => Promise<NotificationPermission>,
  show: (title: string, onClick?: () => void) => void,
) {
  let permission: BrowserNotificationPermission = read();
  let pending: Promise<BrowserNotificationPermission> | undefined;
  return {
    permission: () => permission,
    refresh() {
      const current = read();
      if (current !== 'default' || permission !== 'failed') permission = current;
    },
    async ask() {
      if (pending) return pending;
      permission = read();
      if (permission !== 'default') return permission;
      // An off/on sequence can happen while the same browser prompt is still open.
      pending = (async () => {
        try {
          permission = await request();
        } catch {
          permission = 'failed';
        }
        return permission;
      })();
      try {
        return await pending;
      } finally {
        pending = undefined;
      }
    },
    notify(title: string, onClick?: () => void) {
      if (read() === 'granted') show(title, onClick);
    },
  };
}

export type PreviewTarget =
  | { kind: 'document'; machine: string; token: string }
  | { kind: 'preview'; root: string }
  | { kind: 'localhost'; session: string; port: number };
export function createBrowserPreview(
  open: (machine: string, kind: 'localhost' | 'preview', name: string) => Promise<Channel>,
  issue: (machine: string, root: string) => Promise<{ origin: string; token: string }>,
) {
  return async (
    target: PreviewTarget,
  ): Promise<{ channel: Channel; open?: (port: number) => Promise<Channel> }> => {
    if (target.kind === 'document')
      return { channel: await open(target.machine, 'preview', target.token) };
    const { machine, id } = split(target.kind === 'preview' ? target.root : target.session);
    if (!machine || split(id).machine) throw new ChannelClosed('invalid');
    if (target.kind === 'preview') {
      const { token } = await issue(machine, id);
      return { channel: await open(machine, 'preview', token) };
    }
    sessionId.parse(id);
    async function localhost(port: number) {
      if (!machine || !Number.isInteger(port) || port < 1 || port > 65535)
        throw new ChannelClosed('invalid');
      return open(machine, 'localhost', `${id}/${port}`);
    }
    return { channel: await localhost(target.port), open: localhost };
  };
}
type BrowserOptions = {
  origin: string;
  version: string;
  loadPeer: () => Promise<ConnectNetworkPeer>;
  events: Pick<Parameters<typeof createTransport>[0], 'closeViews' | 'terminal' | 'closeSession'>;
  install(transport: ReturnType<typeof createTransport>): () => void;
};
export async function createBrowserHost({
  origin,
  version,
  loadPeer,
  events,
  install,
}: BrowserOptions) {
  const cache = createPreferenceCache();
  const keys = createBrowserKeys();
  const cookie = createCloudCaller({ origin, token: async () => null });
  let device = await keys.load();
  const account = await cookie.call('GET account');
  if (!account.ok && account.error === 'signed_out') {
    await keys.clear();
    cache.clear();
    return {
      person: undefined,
      network: createNetworkStore(cookie, null, undefined, origin),
      close: async () => {},
      preview: undefined,
    };
  }
  const person = unwrap(account);
  if (device && !person.devices.some((d) => d.id === device?.id)) {
    await keys.clear();
    cache.clear();
    device = null;
  }
  const identity =
    device ?? (await registerBrowser({ cloud: cookie, origin, version, person: person.id, keys }));
  let admission: Admission | undefined;
  const abort = new AbortController();
  const { signal } = abort;
  const cloud = createCloudCaller({
    origin,
    token: async (refused) => {
      if (signal.aborted) throw new ChannelClosed('cloud_unreachable');
      if (!admission || admission.token === refused || admission.expiresAt <= Date.now() + 30000) {
        const result = await requestAdmission(cookie, origin, identity, signal);
        if (signal.aborted) throw new ChannelClosed('cloud_unreachable');
        if (
          result.ok
            ? result.value.person !== person.id
            : ['signed_out', 'no_access'].includes(result.error)
        ) {
          network.disconnect();
          throw new ChannelClosed(result.ok ? 'signed_out' : result.error);
        }
        admission = unwrap(result);
      }
      return admission.token;
    },
  });
  const trust = {
    cloudKeys: async () => unwrap(await cookie.call('GET keys', { signal })),
    certificate: async () => {
      const proof = unwrap(await signChallenge(cookie, origin, identity, 'certificate', signal));
      return unwrap(
        await cookie.call('POST devices/:id/certificate', {
          params: { id: identity.id },
          body: { proof },
          signal,
        }),
      ).certificate;
    },
  };
  const peer = createLatePeer(
    loadPeer,
    {
      origin,
      keys: identity,
      signal,
      ...trust,
    },
    startOver,
  );
  peer.accept((_from, ch) => ch.close('no_access'));
  const network = {
    ...createNetworkStore(cloud, null, cache, origin),
    async personMail(request: PersonMailRequest) {
      const { postPersonMail } = await import('@conduit/protocol/network/post-person-mail');
      return postPersonMail(request, { cloud, origin, keys: identity, signal, ...trust });
    },
  };
  const transport = createTransport({
    ...events,
    peer,
    askDirectory: () => network.retry(),
    owner: (id) =>
      network.directory()?.machines.some((m) => m.id === id && m.owner === person.id) ?? false,
    online: (id) => network.status() === 'online' && machineReachable(network.directory(), id),
  });
  const uninstall = install(transport);
  async function close() {
    if (signal.aborted) return;
    abort.abort();
    transport.close();
    uninstall();
    network.disconnect(false);
    await peer.close();
  }
  network.subscribe(() => {
    transport.refresh(network.status() === 'online' ? network.directory() : null);
    if (network.status() === 'signed-out' && !signal.aborted) void close().then(() => keys.clear());
  });
  await network.connect(peer);
  const preview = createBrowserPreview(
    (machine, kind, name) => peer.open(machine, kind, name),
    (machine, root) => transport.calls(machine).previewOrigin(root),
  );
  return {
    person: person.id,
    network: {
      ...network,
      retry() {
        peer.retry();
        network.retry();
      },
    },
    close,
    preview,
  };
}
