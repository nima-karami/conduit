import { ChannelClosed } from '@conduit/protocol/network/channel';
import {
  type CloudCallerHooks,
  createCloudCaller,
  requestAdmission,
  signChallenge,
} from '@conduit/protocol/network/cloud-caller';
import type { Admission } from '@conduit/protocol/network/identity';
import type { ConnectNetworkPeer, NetworkPeer } from '@conduit/protocol/network/peer';
import { personMailRequest } from '@conduit/protocol/network/person-mail-request';
import { postPersonMail } from '@conduit/protocol/network/post-person-mail';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type {
  LocalNetworkCalls,
  SignOutRemainder,
} from '@conduit/workspace/contracts/local-network';
import { type createDesktopAgentAlerts, watchDirectory } from './agent-alerts';
import { type DesktopKeyStore, IdentityStorageUnavailable } from './desktop-keys';
import { watchLibraryApprovals } from './library-approvals';
import { createSignIn, type PendingRemovalNotice } from './sign-in';

type Options = {
  cloudHooks?: CloudCallerHooks;
  onAccessRequests?(count: number): void;
  onLibraryApprovals?(count: number): void;
  agents?: Pick<ReturnType<typeof createDesktopAgentAlerts>, 'directory' | 'closed'>;
  origin: string;
  version: string;
  system: 'linux' | 'win32' | 'darwin';
  engine: Omit<LocalNetworkCalls, 'network.acknowledgeRemovalWarning'> &
    Partial<Pick<LocalNetworkCalls, 'network.acknowledgeRemovalWarning'>>;
  keys: DesktopKeyStore;
  removalFile?: string;
  connect: ConnectNetworkPeer;
  onRemovalPending?: PendingRemovalNotice;
  onRemovalFailed?: () => void | Promise<void>;
  onSignOutRemainder?(remaining: readonly SignOutRemainder[]): void;
  onConnectionLimit?(retry: () => void): void;
  register(scheme: string): boolean;
  open(url: string): Promise<void>;
  onOpenUrl(callback: (url: string) => void): () => void;
  focus(): void;
};
function unwrap<T>(result: NetworkResult<T>) {
  if (!result.ok) throw new ChannelClosed(result.error);
  return result.value;
}

const UNREAD_RETRY_MS = 30_000;
export function createDesktopNetwork(options: Options) {
  const { origin, keys, engine } = options;
  const registered = options.register('conduit');
  const listeners = new Set<() => void>();
  let admission: Admission | undefined;
  let admitting:
    | { attempt: number; device: string; answer: ReturnType<typeof requestAdmission> }
    | undefined;
  let peer: NetworkPeer | undefined;
  let machine: string | null = null;
  let failure: string | null = null;
  let stopLibraryApprovals: (() => void) | undefined;
  let stopDirectory: (() => void) | undefined;
  let closed = false;
  const notify = () => {
    for (const cb of listeners) cb();
  };
  const publicCloud = createCloudCaller({
    origin,
    token: async () => null,
    ...options.cloudHooks,
  });
  const cloud = createCloudCaller({
    ...options.cloudHooks,
    origin,
    token: async (refused) => {
      if (closed) throw new ChannelClosed(whyNot());
      const attempt = generation;
      const saved = await keys.load();
      if (!saved) throw new ChannelClosed(whyNot());
      if (
        !admission ||
        admission.token === refused ||
        admission.device !== saved.id ||
        admission.expiresAt <= Date.now() + 30000
      ) {
        // Shared, as after a sleep every window asks at the same moment.
        if (admitting?.attempt !== attempt || admitting.device !== saved.id) {
          const asked = {
            attempt,
            device: saved.id,
            answer: requestAdmission(publicCloud, origin, saved).finally(() => {
              if (admitting === asked) admitting = undefined;
            }),
          };
          admitting = asked;
        }
        const result = await admitting.answer;
        if (closed || attempt !== generation) throw new ChannelClosed(whyNot());
        if (!result.ok && ['no_access', 'signed_out'].includes(result.error))
          revoke(attempt, result.error);
        admission = unwrap(result);
      }
      return admission.token;
    },
  });
  /** While the person is signed in, a key that can't be read or a connection that was replaced is no sign-out. */
  const whyNot = () =>
    session.state() === 'signed-in' ? ('cloud_unreachable' as const) : ('signed_out' as const);
  const session = createSignIn({ ...options, cloud, detach, report });
  const off = session.subscribe(notify);
  let generation = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function reconnect(delay = 1000) {
    const attempt = generation;
    if (closed || session.state() !== 'signed-in') return;
    void attach(attempt).catch((error) => {
      if (closed || attempt !== generation) return;
      report(error);
      retry = setTimeout(() => reconnect(Math.min(delay * 2, 30000)), delay);
    });
  }
  async function localState() {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return unwrap(
        await Promise.race([
          engine['network.state'](),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new ChannelClosed('machine_offline')), 20000);
          }),
        ]),
      );
    } catch (error) {
      if (error instanceof ChannelClosed) throw error;
      throw new ChannelClosed('machine_offline');
    } finally {
      clearTimeout(timeout);
    }
  }
  function revoke(attempt: number, reason: string) {
    if (closed || attempt !== generation || session.state() !== 'signed-in') return;
    failure = reason;
    void detach()
      .then(() => session.revoked())
      .catch(report);
  }
  let mailAbort = new AbortController();
  function trust(
    identity: NonNullable<Awaited<ReturnType<typeof keys.load>>>,
    attempt: number,
    signal?: AbortSignal,
  ) {
    return {
      cloudKeys: async () => unwrap(await publicCloud.call('GET keys', { signal })),
      certificate: async () => {
        const proof = unwrap(
          await signChallenge(publicCloud, origin, identity, 'certificate', signal),
        );
        const result = await publicCloud.call('POST devices/:id/certificate', {
          params: { id: identity.id },
          body: { proof },
          signal,
        });
        if (!result.ok && (result.error === 'no_access' || result.error === 'signed_out'))
          revoke(attempt, result.error);
        return unwrap(result).certificate;
      },
    };
  }
  async function attach(attempt: number) {
    const identity = await keys.load();
    if (!identity || closed || session.state() !== 'signed-in') return;
    const local = await localState();
    if (closed || attempt !== generation || session.state() !== 'signed-in') return;
    session.showRemovalWarning(local);
    failure = null;
    machine = local.state === 'connected' && local.origin === origin ? local.machine : null;
    let warned = false;
    peer = options.connect({
      keys: identity,
      origin,
      onNetworkChange(wake) {
        wakes.add(wake);
        return () => wakes.delete(wake);
      },
      cloudHooks: options.cloudHooks,
      onConnectionLimit(resume) {
        if (closed || attempt !== generation) return;
        failure = 'limit';
        notify();
        const retryPage = () => {
          if (closed || attempt !== generation || retry !== timer) return;
          clearTimeout(retry);
          retry = undefined;
          failure = null;
          resume();
          notify();
        };
        const timer = setTimeout(retryPage, 30000);
        retry = timer;
        if (!warned) options.onConnectionLimit?.(retryPage);
        warned = true;
      },
      ...trust(identity, attempt),
    });
    peer.accept((_from, channel) => channel.close('no_access'));
    stopLibraryApprovals?.();
    if (options.onLibraryApprovals)
      stopLibraryApprovals = watchLibraryApprovals(peer, cloud, options.onLibraryApprovals);
    stopDirectory?.();
    const agents = options.agents;
    if (agents)
      stopDirectory = watchDirectory(peer, cloud, (directory) =>
        agents.directory(directory, machine),
      );
    let requestRevision = 0;
    async function readRequestCount() {
      if (!options.onAccessRequests) return;
      const revision = ++requestRevision;
      const [account, requests] = await Promise.all([
        cloud.call('GET account'),
        cloud.call('GET access-requests'),
      ]);
      if (closed || generation !== attempt || revision !== requestRevision) return;
      if (account.ok && requests.ok)
        options.onAccessRequests(
          requests.value.filter(({ from }) => from !== account.value.id).length,
        );
    }
    peer.onState(() => {
      if (peer?.state() === 'online') {
        warned = false;
        void readRequestCount();
      }
      notify();
    });
    peer.onEvent((event) => {
      if (event.t === 'signed-out') revoke(attempt, 'signed_out');
      if (event.t === 'requests' && generation === attempt && !closed) {
        requestRevision++;
        options.onAccessRequests?.(event.count);
      }
    });
    notify();
  }
  async function detach() {
    generation++;
    mailAbort.abort();
    mailAbort = new AbortController();
    clearTimeout(retry);
    const current = peer;
    peer = undefined;
    machine = null;
    stopLibraryApprovals?.();
    stopLibraryApprovals = undefined;
    stopDirectory?.();
    stopDirectory = undefined;
    options.agents?.closed();
    options.onAccessRequests?.(0);
    admission = undefined;
    await current?.close();
  }
  function report(error: unknown) {
    failure =
      error instanceof IdentityStorageUnavailable
        ? 'identity_storage'
        : error instanceof ChannelClosed
          ? error.code
          : 'cloud_unreachable';
    notify();
  }
  async function finish(accepted: Promise<boolean>) {
    if (!(await accepted) || closed) return false;
    options.focus();
    reconnect();
    return true;
  }
  const unlisten = options.onOpenUrl((url) => void finish(session.link(url)).catch(report));
  const wakes = new Set<() => void>();
  /** The key was there and could not be read, so nobody signed out. */
  let unread = false;
  let unreadRetry: ReturnType<typeof setTimeout> | undefined;
  function readLater() {
    // Each try may ask for a password on a Mac, so there only waking, unlocking and Sign in try again.
    if (!unread || closed || options.system === 'darwin') return;
    clearTimeout(unreadRetry);
    unreadRetry = setTimeout(restoreAgain, UNREAD_RETRY_MS);
  }
  function restore() {
    clearTimeout(unreadRetry);
    return session
      .restore()
      .then(() => {
        if (unread) failure = null;
        unread = false;
      })
      .catch((error) => {
        unread = error instanceof IdentityStorageUnavailable;
        readLater();
        report(error);
      })
      .then(() => reconnect());
  }
  let restoring: Promise<void> | undefined;
  function restoreAgain() {
    if (closed || restoring || !unread) return;
    const state = session.state();
    if (state === 'signed-in') unread = false;
    // A sign-in is under way, and may be given up.
    else if (state !== 'signed-out') readLater();
    if (state !== 'signed-out') return;
    restoring = restored = restore().finally(() => {
      restoring = undefined;
    });
  }
  let restored = restore();
  return {
    cloud,
    async personMail(raw: unknown): Promise<NetworkResult<Record<string, never>>> {
      if (closed || session.state() !== 'signed-in') return { ok: false, error: whyNot() };
      const request = personMailRequest.safeParse(raw);
      if (!request.success) return { ok: false, error: 'invalid' };
      const { signal } = mailAbort;
      const attempt = generation;
      const identity = await keys.load();
      if (!identity || signal.aborted) return { ok: false, error: whyNot() };
      const directory = await cloud.call('GET directory', { signal });
      if (!directory.ok) return directory;
      const { to, session: target } = request.data;
      if (
        !directory.value.sessions.some(
          ({ machine, session: id, access, state }) =>
            machine === to && id === target && access !== 'view' && state !== 'ended',
        )
      )
        return { ok: false, error: 'no_access' };
      return postPersonMail(request.data, {
        cloud,
        origin,
        keys: identity,
        signal,
        ...trust(identity, attempt, signal),
      });
    },
    /** The computer woke up, or the person unlocked it. A line that died in a sleep still looks open. */
    resumed() {
      for (const wake of wakes) wake();
      restoreAgain();
    },
    peer: () => peer,
    status: () => ({
      origin,
      state: session.state(),
      connection: peer?.state() ?? 'offline',
      machine,
      registered,
      failure,
    }),
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async start() {
      await restored;
      if (closed || session.state() !== 'signed-out') return;
      failure = null;
      try {
        // It may find the key it could not read before, and stay signed in although a removal is refused.
        await session.start().finally(() => reconnect());
      } catch (error) {
        if (!(error instanceof IdentityStorageUnavailable)) throw error;
        failure = 'identity_storage';
        notify();
      }
    },
    cancel: session.cancel,
    code: (code: string) => finish(session.code(code)),
    async signOut(removeComputer = false) {
      await restored;
      try {
        await session.signOut(removeComputer, machine);
      } finally {
        if (session.state() === 'signed-out') admission = undefined;
      }
    },
    async close() {
      closed = true;
      clearTimeout(unreadRetry);
      unlisten();
      off();
      listeners.clear();
      session.stop();
      await session.cancel();
      await detach();
    },
  };
}
