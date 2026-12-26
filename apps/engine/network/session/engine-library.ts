import type { Principal } from '@conduit/protocol/network/access';
import {
  type LibraryCopyCalls,
  type LibraryMachineCalls,
  libraryMachineRequests,
} from '@conduit/workspace/contracts/client-host';
import type { SignOutRemainder } from '@conduit/workspace/contracts/local-network';
import type { LibraryTools, NetworkView, SessionReader } from '../../compose/module';
import {
  composeLibrary,
  finishLibraryRemovals,
  hasLibraryCopy,
  LibrarySettingsRemaining,
  removeLibraryCopies,
  removeLibraryCopy,
} from '../../library/compose';
import { RpcFault } from '../../transport/pipe';

type Library = ReturnType<typeof composeLibrary>;
type Options = Parameters<typeof composeLibrary>[0];
type Cloud = Options['cloud'];
interface Deps extends Pick<Options, 'homes' | 'local' | 'defaultClaudeHome'> {
  /** The signed-in connection's, another object after each sign-in. Null while signed out. */
  cloud(): Cloud | null;
  network: NetworkView;
  sessions: SessionReader;
  directory: string;
  /**
   * Who this machine belongs to by what it keeps itself, whether or not the Cloud has confirmed it since this
   * start. Good for reading the saved copy and for nothing else.
   */
  signedIn: {
    current(): { person: string; device: string } | null;
    onChange(listener: () => void): () => void;
  };
  /** Agents get other tools once it is open, and again when it closes. */
  changed(): void;
  warn(): void;
}
const signInFirst = () => new RpcFault('unavailable', 'Sign in to use Library.');
const unreached: Cloud = {
  library: async () => ({ ok: false, error: 'cloud_unreachable' }),
};
function onlyCopy(calls: LibraryMachineCalls & LibraryCopyCalls) {
  const refused = Object.keys(libraryMachineRequests).map((name) => [
    name,
    async () => {
      throw signInFirst();
    },
  ]);
  const { copy, copyFile } = calls;
  return { ...(Object.fromEntries(refused) as LibraryMachineCalls), copy, copyFile };
}
// A proposal is kept and sent on return; the Cloud judges it then (spec §4).
const offline = new Set([
  'browse_library',
  'search_library',
  'read_library',
  'submit_library_proposal',
]);
function withoutCloud(tools: LibraryTools): LibraryTools {
  return {
    async call(tool, raw, from) {
      return offline.has(tool)
        ? tools.call(tool, raw, from)
        : { ok: false, error: 'cloud_unreachable', message: 'cloud_unreachable' };
    },
  };
}
/** The Library of whoever this engine belongs to now: one at a time, because each keeps its files open. */
export function createEngineLibrary(d: Deps) {
  let open:
    | {
        cloud: Cloud | null;
        library: Library;
        person: string | undefined;
        device: string | undefined;
        /** Only the saved copy, because the networks aren't known. */
        heldOnly: boolean;
      }
    | undefined;
  /** Being removed, so nobody gets it any more. */
  let leaving: Library | undefined;
  /** Of a machine that left. Until it has another, whatever still arrives is the old sign-in's. */
  let left: string | undefined;
  let stopped = false;
  let pending = Promise.resolve();
  let warned = false;
  async function cleanUp() {
    try {
      await finishLibraryRemovals(d.directory, d.homes);
      warned = false;
    } catch {
      if (!warned) d.warn();
      warned = true;
    }
  }
  const who = () => d.network.self() ?? d.signedIn.current();
  /** Whose settings apply here depends on the networks, so nothing is applied before they are known. */
  const whole = () => !!d.cloud() && !!d.network.networks();
  function current() {
    if (stopped || !open || open.library === leaving) return null;
    if (!open.heldOnly) return open.cloud === d.cloud() ? open : null;
    const now = who();
    return now && !whole() && now.person === open.person && now.device === open.device
      ? open
      : null;
  }
  async function erase(person: string | undefined) {
    const old = open;
    open = undefined;
    if (person === undefined) {
      try {
        await old?.library.signOut();
      } finally {
        await removeLibraryCopies(d.directory, d.homes);
      }
    } else if (old?.person === person) {
      await old.library.signOut();
    } else {
      await old?.library.module.close();
      await removeLibraryCopy(d.directory, person, d.homes);
    }
  }

  async function sync() {
    if (current()) return;
    const old = open;
    open = undefined;
    await old?.library.module.close();
    await cleanUp();
    const self = who();
    if (left !== undefined && self?.device === left) return;
    const cloud = d.cloud();
    if (cloud && d.network.networks()) {
      const library = composeLibrary({ ...d, cloud });
      const signed = d.network.self();
      open = {
        cloud,
        library,
        person: signed?.person,
        device: signed?.device,
        heldOnly: false,
      };
      await library.module.start();
    } else if (self && !d.network.networks() && hasLibraryCopy(d.directory, self.person)) {
      const { person, device } = self;
      const heldOnly = true;
      // Never started: no timer, no folders, no settings.
      const library: Library = composeLibrary({
        ...d,
        heldOnly,
        cloud: unreached,
        network: {
          self: who,
          networks: () => d.network.networks() ?? library.module.held(),
          onEvent: (fn) => d.network.onEvent(fn),
        },
      });
      open = { cloud: null, library, person, device, heldOnly };
    }
  }
  const update = () => {
    pending = pending.then(sync).catch(d.warn).then(d.changed);
  };
  const off = d.network.onEvent((event) => {
    if (event === null) update();
  });
  const offSignedIn = d.signedIn.onChange(update);
  update();
  return {
    /**
     * One connection's calls, which outlive a sign-in: ask for them again each time. Throws while signed out.
     * `pick` shows that client's folder picker, and only a client on this computer has one.
     */
    machine(caller: Principal | 'local', pick?: () => Promise<string | null>) {
      let made: { library: Library; calls: LibraryMachineCalls & LibraryCopyCalls } | undefined;
      return (): LibraryMachineCalls & LibraryCopyCalls => {
        const now = current();
        if (!now) throw signInFirst();
        const { library, heldOnly } = now;
        if (made?.library !== library) {
          const calls = library.machine(caller, pick);
          made = { library, calls: heldOnly ? onlyCopy(calls) : calls };
        }
        return made.calls;
      };
    },
    /** For a machine that is no longer this person's, not for one that is only offline or stopping. */
    remove(person: string | undefined) {
      leaving = open?.library;
      left = open?.device ?? who()?.device;
      const removed = pending
        .then(() => erase(person))
        .then((): readonly SignOutRemainder[] => [])
        .catch((error: unknown): readonly SignOutRemainder[] => {
          d.warn();
          warned = true;
          return remainingLibraryData(error);
        });
      pending = removed.then(() => {});
      return removed;
    },
    tools(): LibraryTools | null {
      const now = current();
      if (!now) return null;
      const { tools } = now.library.module;
      return now.heldOnly ? withoutCloud(tools) : tools;
    },
    async close() {
      stopped = true;
      off();
      offSignedIn();
      await pending;
      await open?.library.module.close();
      open = undefined;
    },
  };
}

export function remainingLibraryData(error: unknown): readonly SignOutRemainder[] {
  if (error instanceof LibrarySettingsRemaining) return ['installed settings'];
  if (error instanceof AggregateError && error.errors.length)
    return [...new Set(error.errors.flatMap(remainingLibraryData))];
  return ['library', 'installed settings'];
}
