import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Principal } from '@conduit/protocol/network/access';
import { safeLibraryPath, sameLibraryPaths } from '@conduit/protocol/network/library-policy';
import {
  type LibraryCopyCalls,
  type LibraryMachineCalls,
  libraryCopyRequests,
  libraryMachineRequests as requests,
} from '@conduit/workspace/contracts/client-host';
import type { Preview } from './connected-folders';
import { answer, type LibraryCloud } from './mirror';
import type { createLibraryModule } from './reader';
import { blobId } from './secret-patterns';

type Module = ReturnType<typeof createLibraryModule>;
type Dependencies = Pick<
  Module,
  'folders' | 'queued' | 'refused' | 'imports' | 'saved' | 'savedFile'
> & {
  self(): string | undefined;
  networks(): { id: string; name: string; owner: string }[] | null;
  client: LibraryCloud;
  pick(): Promise<string | null>;
  roles?(): string[];
  settings?: {
    person: string;
    network: string;
    actions: Pick<
      NonNullable<Module['settings']>,
      'preview' | 'confirm' | 'compare' | 'resolve' | 'off' | 'discard'
    >;
  };
};
export function createLibraryMachine(
  d: Dependencies,
  caller: Principal | 'local',
): LibraryMachineCalls & LibraryCopyCalls {
  const { folders, imports, client } = d;
  let pending:
    | {
        network: string;
        person: string;
        token: string;
        source?: { root: string; prefix: string; preview: Preview; exclude: string[] };
      }
    | undefined;
  function check(network: string) {
    const person = d.self();
    if (
      !person ||
      !d.networks()?.some((n) => n.id === network) ||
      (caller !== 'local' && (caller.via !== 'client' || caller.person !== person))
    )
      throw Error('Access denied.');
    return person;
  }
  /** Not even the owner's other devices: the copy is read where it lies. */
  function here() {
    const person = d.self();
    if (caller !== 'local' || !person) throw Error('Access denied.');
    return person;
  }
  function settings(network: string) {
    const person = check(network);
    if (!d.settings || d.settings.network !== network || d.settings.person !== person)
      throw Error('Settings unavailable.');
    return { actions: d.settings.actions, who: { person, via: 'client' as const } };
  }
  return {
    async copy(raw) {
      const { network } = libraryCopyRequests.copy.parse(raw);
      const person = here();
      const kept = (d.networks() ?? []).flatMap(({ id, name, owner }) => {
        const snap = d.saved(id);
        return snap ? [{ id, name, owner, snap }] : [];
      });
      const chosen = network
        ? kept.find((n) => n.id === network)
        : (kept.find((n) => n.owner === person) ?? kept[0]);
      if (!chosen) return null;
      const { updated, version, collections, entries } = chosen.snap;
      return {
        network: chosen.id,
        person,
        networks: kept.map(({ id, name, owner }) => ({ id, name, owner })),
        updated,
        head: version,
        collections,
        entries,
      };
    },
    async copyFile(raw) {
      const { network, path } = libraryCopyRequests.copyFile.parse(raw);
      check(network);
      here();
      return d.savedFile(network, path);
    },
    async status(raw) {
      const { network } = requests.status.parse(raw);
      check(network);
      const refused = d.refused(network);
      const unsent = new Set(d.queued(network));
      for (const draft of refused) unsent.add(draft.id);
      return {
        unsent: unsent.size,
        folders: folders.status(network),
        roles: d.roles?.() ?? [],
        imports: imports?.list(network) ?? [],
        refused: refused.map(({ id, files, error }) => ({ id, files, error: error ?? 'invalid' })),
      };
    },
    async folder(raw) {
      const { network, existing, root: chosen } = requests.folder.parse(raw);
      const person = check(network);
      pending = undefined;
      if (existing) {
        if (!imports) throw Error('No local folders.');
        const { collection, token, ...summary } = await imports.preview(existing);
        pending = { person, network, token };
        const { id, name, paths, agentRoles } = collection;
        return { ...summary, name, agentRoles, token, collection: { id, name, paths } };
      }
      const root = chosen ?? (await d.pick());
      if (!root) return null;
      const prefix = basename(root);
      if (!safeLibraryPath(prefix) || check(network) !== person) throw Error('Folder unavailable.');
      const preview = await folders.preview(root, []);
      const token = randomUUID();
      pending = { network, person, token, source: { root, prefix, preview, exclude: [] } };
      return {
        token,
        name: prefix,
        files: [...preview.files.keys()].map((p) => `${prefix}/${p}`),
        excluded: preview.excluded,
        total: preview.total,
        agentRoles: [],
        collection: { id: randomUUID(), name: prefix, paths: [prefix] },
      };
    },
    async connect(raw) {
      const { network, token, collection: id } = requests.connect.parse(raw);
      const person = check(network);
      if (
        !pending ||
        pending.token !== token ||
        pending.person !== person ||
        pending.network !== network
      )
        throw Error('Preview changed.');
      const { source } = pending;
      pending = undefined;
      const selected = source ? [source] : imports?.take(token);
      if (!selected?.length) throw Error('Preview changed.');
      const existing = new Set(folders.status(network).map(({ prefix }) => prefix));
      if (source && existing.has(source.prefix)) throw Error('Choose an unused folder.');
      const added = selected.filter(({ prefix }) => !existing.has(prefix));
      const expected = new Map<string, string>();
      const prefixes = selected.map(({ prefix }) => prefix);
      for (const { prefix, preview } of added)
        for (const [path, hash] of preview.files)
          expected.set(`${prefix}/${path}`, hash.toString('hex'));

      async function confirmCollection() {
        const approved = await answer(
          client.library(network, 'GET collections/:id/connect', {
            params: { id },
          }),
        );
        if (
          check(network) !== person ||
          approved.id !== id ||
          !sameLibraryPaths(approved.paths, prefixes)
        )
          throw Error('Preview changed.');
      }
      await confirmCollection();
      for (const { root, exclude, preview } of added) {
        const current = await folders.preview(root, exclude);
        if (
          current.files.size !== preview.files.size ||
          [...current.files].some(([path, hash]) => !preview.files.get(path)?.equals(hash))
        )
          throw Error('Folder changed. Review the change.');
      }
      const connected: string[] = [];
      try {
        for (const { root, prefix, exclude, preview } of added) {
          if (check(network) !== person) throw Error('Signed out.');
          await folders.connect(network, root, prefix, exclude, preview);
          connected.push(prefix);
        }
        const changes = [];
        for (const folder of folders.status(network)) {
          if (!connected.includes(folder.prefix)) continue;
          for (const id of folder.parts) {
            if (check(network) !== person) throw Error('Signed out.');
            changes.push(
              await answer(client.library(network, 'GET changes/:id', { params: { id } })),
            );
          }
        }
        await confirmCollection();
        for (const change of changes) {
          for (const file of change.files) {
            if (file.kind !== 'put' || file.previous !== null)
              throw Error('Folder changed. Review the change.');
            const data =
              'text' in file.content
                ? Buffer.from(file.content.text)
                : Buffer.from(file.content.base64, 'base64');
            if (expected.get(file.path) !== blobId(data))
              throw Error('Folder changed. Review the change.');
            expected.delete(file.path);
          }
        }
        if (expected.size) throw Error('Folder changed. Review the change.');
        return changes;
      } catch (error) {
        await Promise.allSettled(
          connected.map(async (prefix) => {
            const parts =
              folders.status(network).find((folder) => folder.prefix === prefix)?.parts ?? [];
            await folders.disconnect(network, prefix);
            for (const id of parts)
              await client
                .library(network, 'POST changes/:id/withdraw', { params: { id } })
                // The error that led here is the one to report.
                .catch(() => undefined);
          }),
        );
        throw error;
      }
    },
    async locate(raw) {
      const { network, prefix, root: chosen } = requests.locate.parse(raw);
      const person = check(network);
      const root = chosen ?? (await d.pick());
      if (root && check(network) === person) await folders.locate(network, prefix, root);
    },
    async disconnect(raw) {
      const { network, prefix } = requests.disconnect.parse(raw);
      check(network);
      await folders.disconnect(network, prefix);
    },
    async resolveFolder(raw) {
      const { network, prefix, path, choice } = requests.resolveFolder.parse(raw);
      check(network);
      await folders.resolve(network, prefix, path, choice);
    },
    async folderCompare(raw) {
      const { network, prefix, path } = requests.folderCompare.parse(raw);
      check(network);
      return folders.compare(network, prefix, path);
    },
    async preview(raw) {
      const { network, choices } = requests.preview.parse(raw);
      const { actions, who } = settings(network);
      return actions.preview(who, choices);
    },
    async confirm(raw) {
      const { network, token, choices } = requests.confirm.parse(raw);
      const { actions, who } = settings(network);
      await actions.confirm(who, token, choices);
    },
    async compare(raw) {
      const { network, harness, path } = requests.compare.parse(raw);
      const { actions, who } = settings(network);
      return actions.compare(who, harness, path);
    },
    async resolve(raw) {
      const { network, token, decision } = requests.resolve.parse(raw);
      const { actions, who } = settings(network);
      await actions.resolve(who, decision.harness, decision.path, decision.choice, token);
    },
    async off(raw) {
      const { network, harness } = requests.off.parse(raw);
      const { actions, who } = settings(network);
      actions.off(who, harness);
    },
    async discard(raw) {
      const { network, harness } = requests.discard.parse(raw);
      const { actions, who } = settings(network);
      actions.discard(who, harness);
    },
  };
}
