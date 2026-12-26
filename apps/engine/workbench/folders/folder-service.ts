import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import type { AccessDecision, Principal } from '@conduit/protocol/network/access';
import {
  FOLDER_REPLY_MS,
  FOLDER_SEARCH,
  type FolderCalls,
  type FolderError,
  type FolderReply,
} from '@conduit/protocol/network/folders';
import { gitWriteDenied } from '@conduit/workspace/network/fs-deny';
import type { FolderRequest, FolderValues } from './folder-process';
import type { FolderRunner } from './folder-runner';
import type { FolderFiles } from './list-folders';
import type { RecentFolders } from './recent-folders';

export interface FolderServiceDeps {
  profile: string;
  runner: FolderRunner;
  recent: RecentFolders;
  /** May this person browse this machine's folders, and is anything held back from them? */
  access(who: Principal): AccessDecision;
  /** The folders of each running agent. */
  running(): string[][];
}

/** The owner's list is one list, whether they sit at this computer or not. */
export const OWNER = 'owner';
/** Drives rarely change, and asking a disconnected one takes a second. */
const ROOTS_MS = 30_000;
/** A search ends itself with what it found; this only catches one that can't. */
const SEARCH_GRACE_MS = 1000;
const refused = { ok: false, error: 'denied' } as const;

type Refusal<K extends FolderRequest['op']> = K extends 'create'
  ? FolderError | 'bad-name' | 'exists'
  : FolderError;

/** `signal` ends whatever the client still has running. */
export function createFolderService(o: FolderServiceDeps) {
  let roots: { value: string[]; until: number } | null = null;

  async function ask<K extends FolderRequest['op']>(
    request: Extract<FolderRequest, { op: K }>,
    options: { person: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<FolderReply<FolderValues[K], Refusal<K>> | 'cancelled'> {
    const outcome = await o.runner.run(request, options);
    if (outcome === 'timeout') return { ok: false, error: 'timeout' as Refusal<K> };
    // The process is ours, and answers each request with the value its name maps to.
    return outcome as FolderReply<FolderValues[K], Refusal<K>> | 'cancelled';
  }

  async function list(
    person: string,
    path: string | null,
    hidden: boolean,
    files: FolderFiles,
    signal?: AbortSignal,
  ) {
    const known = roots && Date.now() < roots.until ? roots.value : null;
    const reply = await ask<'list'>(
      { op: 'list', path, hidden, profile: o.profile, files, roots: known },
      { person, timeoutMs: FOLDER_REPLY_MS, signal },
    );
    if (reply === 'cancelled') return { ok: false, error: 'timeout' } as const;
    if (reply.ok && !known) roots = { value: reply.value.roots, until: Date.now() + ROOTS_MS };
    return reply;
  }
  const calls = (who: Principal | 'local', signal?: AbortSignal): FolderCalls => {
    const searches = new Map<string, AbortController>();
    const asking = who === 'local' ? OWNER : who.person;
    const plain = { person: asking, timeoutMs: FOLDER_REPLY_MS, signal };
    const ended = { ok: false, error: 'timeout' } as const;

    /** Asked on every call: access can end while the browser is open. */
    const files = (): FolderFiles | null => {
      if (who === 'local') return 'owner';
      const decision = o.access(who);
      return decision.ok ? decision.files : null;
    };

    return {
      async list({ path, hidden }) {
        const allowed = files();
        if (!allowed) return refused;
        return list(asking, path, hidden, allowed, signal);
      },

      async recent() {
        const allowed = files();
        if (!allowed) return refused;
        const person = who === 'local' || allowed === 'owner' ? OWNER : who.person;
        const paths = o.recent.of(person);
        if (paths.length === 0) return { ok: true, value: { last: null, recent: [] } };
        const reply = await ask<'usable'>(
          { op: 'usable', paths, profile: o.profile, files: allowed },
          plain,
        );
        if (reply === 'cancelled') return ended;
        if (!reply.ok) return reply;
        return { ok: true, value: { last: reply.value[0] ?? null, recent: reply.value } };
      },

      async details({ paths }) {
        const allowed = files();
        if (!allowed) return refused;
        const reply = await ask<'details'>(
          { op: 'details', paths, running: o.running(), profile: o.profile, files: allowed },
          plain,
        );
        return reply === 'cancelled' ? ended : reply;
      },

      async search({ id, under, text, hidden }) {
        const allowed = files();
        if (!allowed) return refused;
        searches.get(id)?.abort();
        const own = new AbortController();
        searches.set(id, own);
        try {
          const reply = await ask<'search'>(
            { op: 'search', under, text, hidden, profile: o.profile, files: allowed },
            {
              person: asking,
              timeoutMs: FOLDER_SEARCH.ms + SEARCH_GRACE_MS,
              signal: signal ? AbortSignal.any([own.signal, signal]) : own.signal,
            },
          );
          return reply === 'cancelled'
            ? { ok: true, value: { matches: [], truncated: true } }
            : reply;
        } finally {
          if (searches.get(id) === own) searches.delete(id);
        }
      },

      async cancelSearch({ id }) {
        searches.get(id)?.abort();
      },

      async create({ parent, name }) {
        const allowed = files();
        if (!allowed) return refused;
        const denies = who === 'local' ? undefined : await gitWriteDenied(() => {});
        const home = parent === '~' || parent.startsWith('~/') || parent.startsWith(`~${sep}`);
        const folder = home ? join(homedir(), parent.slice(1)) : parent;
        if (denies && (!isAbsolute(folder) || denies(join(folder, name)))) return refused;
        const release = denies?.reserve();
        try {
          const reply = await ask<'create'>(
            { op: 'create', parent, name, profile: o.profile, files: allowed },
            plain,
          );
          return reply === 'cancelled' ? ended : reply;
        } finally {
          release?.();
        }
      },
    };
  };
  // Linked peers have already passed drive authorization. Expose only the filtered listing.
  return Object.assign(calls, {
    linkedList: (path: string | null) => list('linked', path, false, 'filtered'),
  });
}
