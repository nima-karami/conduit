import type { CloudCaller } from '@conduit/protocol/network/cloud-caller';
import type {
  Collection,
  FileChange,
  LibraryChange,
  libraryRoutes,
} from '@conduit/protocol/network/library';
import { libraryItemLabel, sameLibraryPaths } from '@conduit/protocol/network/library-policy';
import type { NetworkResult } from '@conduit/protocol/network/result';
import type * as z from '@conduit/protocol/zod-mini';
import { Unanswered } from '../../host/remote-session';
import { approve, contentOf, reviewDigest, type Sign } from './approval';
import type { BrowserReview, FolderPreview, LibraryMachine } from './machine';
import { Refusal, unanswered } from './refusal';

export type Loaded = Awaited<ReturnType<ReturnType<typeof client>['load']>> & {
  /** Read from this machine's saved copy, last updated then. Nothing that needs the Cloud is offered. */
  savedAt?: number;
};
export type Entry = z.output<(typeof libraryRoutes)['GET versions/:n/tree']['result']>[number];
export type FrictionEntry = z.output<
  (typeof libraryRoutes)['GET friction']['result']
>['entries'][number];
export type FilePair = {
  path: string;
  before: string;
  after: string;
  from?: string;
  binary?: boolean;
  action?: 'Add' | 'Edit' | 'Delete' | 'Rename';
};
function display(content: { text: string } | { base64: string }) {
  if ('text' in content) return { text: content.text, binary: false };
  const bytes = Uint8Array.from(atob(content.base64), (c) => c.charCodeAt(0));
  if (!bytes.includes(0)) {
    try {
      return {
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
        binary: false,
      };
    } catch {
      /* Show binary payloads without a lossy conversion. */
    }
  }
  return { text: content.base64, binary: true };
}
export function pair(
  before: { text: string } | { base64: string },
  after: { text: string } | { base64: string },
) {
  const a = display(before),
    b = display(after);
  return { before: a.text, after: b.text, binary: a.binary || b.binary };
}
export const label = libraryItemLabel;
const pathOf = (f: FileChange) => (f.kind === 'rename' ? f.to : f.path);
export const titleOf = (change: LibraryChange) =>
  change.files.length ? label(pathOf(change.files[0])) : change.reason;
export const covers = (c: Collection, path: string) =>
  c.paths.some((p) => path === p || path.startsWith(`${p}/`));
export const pending = (c: Pick<LibraryChange, 'state'>) =>
  c.state === 'pending' || c.state === 'out_of_date';
const reasons: Record<string, string> = {
  'Use text for UTF-8 files.': 'Use text for UTF-8 files.',
  'nothing-to-restore': 'Nothing to restore.',
};
async function value<T>(r: Promise<NetworkResult<T>>) {
  const result = await r;
  if (result.ok) return result.value;
  const { error, current } = result;
  const reason =
    current && typeof current === 'object' && 'reason' in current ? String(current.reason) : '';
  throw new Refusal(error, reasons[reason]);
}
/** The same id for the same `text`, on every machine. */
async function idFrom(text: string) {
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  ).slice(0, 16);
  // The version and variant that RFC 9562 keeps for ids made this way.
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
export function client(
  cloud: CloudCaller,
  network: string,
  sign?: Sign,
  enroll?: (target: BrowserReview) => Promise<void>,
  openBrowser?: (target: BrowserReview) => void,
) {
  const authenticate: Sign = (options, digest) => {
    if (!sign) throw Error('Passkeys are unavailable here.');
    return sign(options, digest);
  };
  const tree = async (n: number) =>
    n ? value(cloud.library(network, 'GET versions/:n/tree', { params: { n: String(n) } })) : [];
  const file = async (n: number, path: string) =>
    value(
      cloud.library(network, 'GET versions/:n/file', { params: { n: String(n) }, query: { path } }),
    );
  const change = (id: string) =>
    value(cloud.library(network, 'GET changes/:id', { params: { id } }));
  const collections = () => value(cloud.library(network, 'GET collections'));
  const save = (body: Collection, expected?: Collection | null) =>
    value(
      cloud.library(network, 'PUT collections/:id', {
        params: { id: body.id },
        body: expected === undefined ? body : { ...body, expected },
      }),
    );
  async function connectFolder(
    machine: Pick<LibraryMachine, 'connect' | 'status'>,
    preview: FolderPreview,
    roles: string[],
    person: string,
  ): Promise<LibraryChange[]> {
    const { id, paths } = preview.collection;
    const current = await collections();
    const matches = current.filter(
      (one) => one.id === id || one.paths.some((path) => paths.includes(path)),
    );
    const [previous] = matches;
    if (matches.length > 1 || (previous && !sameLibraryPaths(previous.paths, paths)))
      throw Error('Choose an unused folder.');
    const saved = await save(
      {
        ...preview.collection,
        id: previous?.id ?? id,
        agentRoles: roles,
        people: [
          ...(previous?.people.filter((entry) => entry.id !== person) ?? []),
          { id: person, level: 'read-propose', agentsToo: true },
        ],
        spaces: previous?.spaces ?? [],
      },
      previous ?? null,
    );
    try {
      return await machine.connect({ network, token: preview.token, collection: saved.id });
    } catch (error) {
      if (error instanceof Unanswered) {
        // The unanswered call is the one to report.
        const status = await machine.status({ network }).catch(() => undefined);
        if (paths.every((path) => status?.folders.some((one) => one.prefix === path))) return [];
        // A dropped reply may leave the connection in progress. The next preview can use the same collection.
        throw error;
      }
      try {
        if (previous) await save(previous, saved);
        else
          await value(
            cloud.library(network, 'DELETE collections/:id', {
              params: { id: saved.id },
              body: { expected: saved },
            }),
          );
      } catch {
        // A concurrent collection edit or a disconnected client leaves the current definition alone.
      }
      throw error;
    }
  }
  /** A repeat with other content, or by somebody else, is a conflict: what the id already stands for counts. */
  async function once<T>(send: () => Promise<T>, find: () => Promise<T | undefined>) {
    try {
      return await send();
    } catch (error) {
      if (!unanswered(error) && !(error instanceof Refusal && error.code === 'conflict'))
        throw error;
      // The first error is the one to report.
      const found = await find().catch(() => undefined);
      if (found === undefined) throw error;
      return found;
    }
  }
  const submit = (base: number, files: FileChange[], reason: string, id: string) =>
    once(
      () => value(cloud.library(network, 'POST changes', { body: { base, files, reason, id } })),
      () => change(id),
    );
  const withdraw = (id: string) =>
    value(cloud.library(network, 'POST changes/:id/withdraw', { params: { id } }));
  /** The same edit on the files as they are now: one replacement, whoever asks for it and however often. */
  async function replace(old: LibraryChange, base: number, entries: Entry[]) {
    const files = old.files.map((f): FileChange => {
      const current = entries.find((e) => e.path === (f.kind === 'rename' ? f.from : f.path));
      if (f.kind === 'put') return { ...f, previous: current?.oid ?? null };
      if (!current) throw Error('The original file is no longer available.');
      return { ...f, previous: current.oid };
    });
    return submit(base, files, old.reason, await idFrom(`${old.id} ${contentOf({ base, files })}`));
  }
  /** Restores without an answer yet, by what they restore. Pressing again repeats that one. */
  const restoring = new Map<string, string>();
  async function restore(version: number, paths: string[]) {
    const key = JSON.stringify([version, paths]);
    const id = restoring.get(key) ?? crypto.randomUUID();
    restoring.set(key, id);
    try {
      const made = await once(
        () => value(cloud.library(network, 'POST restore', { body: { id, version, paths } })),
        () => change(id),
      );
      restoring.delete(key);
      return made;
    } catch (error) {
      if (!unanswered(error)) restoring.delete(key);
      throw error;
    }
  }
  async function ensurePasskey(target: BrowserReview) {
    if (enroll && !(await value(cloud.call('GET account'))).passkeys.length) await enroll(target);
  }
  async function approveShown(shown: LibraryChange) {
    if (openBrowser) {
      if (
        shown.state !== 'pending' ||
        !shown.files.length ||
        shown.digest !== (await reviewDigest(shown))
      )
        throw Error('Review the updated change.');
      return openBrowser({ network, action: 'approve', id: shown.id, digest: shown.digest });
    }
    await ensurePasskey({ network, action: 'approve', id: shown.id, digest: shown.digest });
    return approve(shown, {
      request: (id) =>
        value(cloud.library(network, 'POST changes/:id/approve-options', { params: { id } })),
      sign: authenticate,
      send: (id, assertion) =>
        value(
          cloud.library(network, 'POST changes/:id/approve', {
            params: { id },
            body: { assertion },
          }),
        ),
    });
  }
  async function diff(item: LibraryChange) {
    const pairs: FilePair[] = [];
    for (const f of item.files) {
      const path = pathOf(f),
        from = f.kind === 'rename' ? f.from : undefined;
      const old = f.previous === null ? { text: '' } : await file(item.base, from ?? path);
      const next = f.kind === 'put' ? f.content : f.kind === 'delete' ? { text: '' } : old;
      pairs.push({
        path,
        from,
        action:
          f.kind === 'delete'
            ? 'Delete'
            : f.kind === 'rename'
              ? 'Rename'
              : f.previous === null
                ? 'Add'
                : 'Edit',
        ...pair(old, next),
      });
    }
    return pairs;
  }
  async function compare(left: number, right: number) {
    const [a, b] = await Promise.all([tree(left), tree(right)]);
    const old = new Map(a.map((e) => [e.path, e.oid])),
      next = new Map(b.map((e) => [e.path, e.oid]));
    const pairs: FilePair[] = [];
    for (const path of new Set([...old.keys(), ...next.keys()])) {
      if (old.get(path) === next.get(path)) continue;
      const before = old.has(path) ? await file(left, path) : { text: '' };
      const after = next.has(path) ? await file(right, path) : { text: '' };
      pairs.push({
        path,
        action: !next.has(path) ? 'Delete' : !old.has(path) ? 'Add' : 'Edit',
        ...pair(before, after),
      });
    }
    return pairs;
  }
  async function load() {
    const [head, collections, roles] = await Promise.all([
      value(cloud.library(network, 'GET current')),
      value(cloud.library(network, 'GET collections')),
      value(cloud.call('GET networks/:id/roles', { params: { id: network } })),
    ]);
    return {
      head,
      collections,
      roles,
      entries: await tree(head?.n ?? 0),
    };
  }
  return {
    network,
    load,
    change,
    save,
    connectFolder,
    submit,
    file,
    diff,
    compare,
    approveShown,
    changes: () => value(cloud.library(network, 'GET changes')),
    decline: (id: string, reason: string) =>
      value(
        cloud.library(network, 'POST changes/:id/decline', { params: { id }, body: { reason } }),
      ),
    withdraw,
    replace,
    history: () => value(cloud.library(network, 'GET history', { query: {} })),
    restore,
    eraseOptions: (path: string, paths?: string[]) =>
      value(cloud.library(network, 'POST erase-options', { body: { path, paths } })),
    erase: async (
      path: string,
      paths: string[],
      shown: z.output<(typeof libraryRoutes)['POST erase-options']['result']>,
    ) => {
      if (openBrowser) return openBrowser({ network, action: 'erase', path, paths });
      await ensurePasskey({ network, action: 'erase', path, paths });
      const {
        options,
        paths: covered,
        recommended,
        sameContent,
      } = JSON.stringify(paths) === JSON.stringify(shown.paths)
        ? shown
        : await value(cloud.library(network, 'POST erase-options', { body: { path, paths } }));
      if (
        JSON.stringify(paths) !== JSON.stringify(covered) ||
        JSON.stringify(recommended) !== JSON.stringify(shown.recommended) ||
        JSON.stringify(sameContent) !== JSON.stringify(shown.sameContent)
      )
        throw Error('Files changed. Review again.');
      return value(
        cloud.library(network, 'POST erase', {
          body: { path, paths, assertion: await authenticate(options) },
        }),
      );
    },
    machines: () => value(cloud.library(network, 'GET applied')),
    friction: (before?: string) =>
      value(cloud.library(network, 'GET friction', { query: { before } })),
    /** Resolves to the entry that `id` already stood for, if its text is another one. */
    async add(entry: Pick<FrictionEntry, 'id' | 'what' | 'project' | 'causes'>) {
      const known = await once<FrictionEntry | null>(
        async () => {
          await value(cloud.library(network, 'POST friction', { body: entry }));
          return null;
        },
        async () =>
          (await value(cloud.library(network, 'GET friction', { query: {} }))).entries.find(
            ({ id }) => id === entry.id,
          ),
      );
      const same = (['what', 'project', 'causes'] as const).every(
        (field) => known?.[field] === entry[field],
      );
      return known && !same ? known : null;
    },
    handled: (id: string, handled: boolean, change?: string) =>
      value(
        cloud.library(network, 'PATCH friction/:id', { params: { id }, body: { handled, change } }),
      ),
  };
}
