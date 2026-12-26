import { createHash, randomUUID } from 'node:crypto';
import { collection } from '@conduit/protocol/network/library';
import { safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { agentToolArgs } from '@conduit/protocol/network/tasks';
import type { LibraryServer, LibrarySource } from '@conduit/workspace/contracts/library';
import { type Preview, previewFolder } from './connected-folders';

type Folders = { status(network: string): { prefix: string }[] };
export function createFolderImport(
  local: LibraryServer,
  folders: Folders,
  identity?: () => { device: string; person: string } | null,
) {
  const prepared = new Map<
    string,
    {
      revision: number;
      person?: string;
      device?: string;
      items: { source: LibrarySource; prefix: string; preview: Preview }[];
    }
  >();
  function list(network?: string) {
    const connected = new Set(network ? folders.status(network).map((s) => s.prefix) : []);
    return local
      .ui()
      .config.collections.map(({ id, name, sources }) => ({
        id,
        name,
        sources: sources
          .filter((s) => s.kind === 'folder' && !connected.has(`${name}/${s.name}`))
          .map(({ id, name }) => ({ id, name })),
      }))
      .filter((c) => c.sources.length);
  }
  async function preview(id: string) {
    const { person, device } = identity?.() ?? {};
    const config = local.ui().config;
    const old = config.collections.find((c) => c.id === id);
    if (!old) throw Error('Collection unavailable.');
    const items = [];
    for (const source of old.sources) {
      if (source.kind !== 'folder') continue;
      const prefix = `${old.name}/${source.name}`;
      if (!safeLibraryPath(prefix)) throw Error('Choose a different folder name.');
      items.push({ source, prefix, preview: await previewFolder(source.path, source.exclude) });
    }
    if (!items.length) throw Error('No folders.');
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([device, items.map((i) => i.source.path).sort()]))
      .digest('hex');
    const definition = collection.parse({
      id: [
        fingerprint.slice(0, 8),
        fingerprint.slice(8, 12),
        `8${fingerprint.slice(13, 16)}`,
        `a${fingerprint.slice(17, 20)}`,
        fingerprint.slice(20, 32),
      ].join('-'),
      name: old.name,
      paths: items.map((i) => i.prefix),
      agentRoles: Object.keys(config.roleCollections).filter((role) =>
        config.roleCollections[role].includes(id),
      ),
      spaces: [],
      people: person ? [{ id: person, level: 'read-propose', agentsToo: true }] : [],
    });
    const token = randomUUID();
    prepared.clear();
    prepared.set(token, { person, device, revision: config.rev, items });
    return {
      token,
      collection: structuredClone(definition),
      files: items.flatMap((i) => [...i.preview.files.keys()].map((p) => `${i.prefix}/${p}`)),
      excluded: [
        ...old.sources
          .filter((s) => s.kind === 'file')
          .map((s) => ({ path: `${old.name}/${s.name}`, reason: 'single_file' })),
        ...items.flatMap((i) =>
          i.preview.excluded.map((e) => ({ ...e, path: `${i.prefix}/${e.path}` })),
        ),
      ],
      total: items.reduce((sum, i) => sum + i.preview.total, 0),
    };
  }
  function take(token: string) {
    const plan = prepared.get(token);
    const self = identity?.();
    if (
      !plan ||
      plan.device !== self?.device ||
      plan.person !== self?.person ||
      plan.revision !== local.ui().config.rev
    )
      throw Error('Preview changed.');
    prepared.delete(token);
    return plan.items.map(({ source, prefix, preview }) => ({
      root: source.path,
      exclude: source.exclude,
      prefix,
      preview,
    }));
  }
  return { list, preview, take };
}

export function createLocalReads(local: LibraryServer, folders: Pick<Folders, 'status'>) {
  async function read(from: string, tool: string, raw: unknown, network?: string) {
    const prefixes = network ? folders.status(network).map((s) => s.prefix.toLowerCase()) : [];
    for (const c of local.ui().config.collections) {
      if (
        c.sources.length &&
        c.sources.every((s) => prefixes.includes(`${c.name}/${s.name}`.toLowerCase()))
      )
        prefixes.push(c.name.toLowerCase());
    }
    const retained = (path: string) =>
      !prefixes.some(
        (prefix) => path.toLowerCase() === prefix || path.toLowerCase().startsWith(`${prefix}/`),
      );

    const caller = { machine: 'local', sessionId: from, handle: from };
    switch (tool) {
      case 'browse_library': {
        const args = agentToolArgs.browse_library.parse(raw);
        if (args.path && !retained(args.path)) return;
        const result = await local.browse(caller, args);
        if (result.ok) result.value.entries = result.value.entries.filter((e) => retained(e.path));
        return result;
      }
      case 'search_library': {
        const result = await local.search(caller, agentToolArgs.search_library.parse(raw));
        if (result.ok) result.value.hits = result.value.hits.filter((e) => retained(e.path));
        return result;
      }
      case 'read_library': {
        const args = agentToolArgs.read_library.parse(raw);
        if (retained(args.path)) return local.read(caller, args);
      }
    }
  }
  function combine<T extends { path: string }>(rows: T[], additional: T[], max: number) {
    const paths = new Set(rows.map((e) => e.path));
    return [...rows, ...additional.filter((e) => !paths.has(e.path))].slice(0, max);
  }
  return { read, combine };
}
