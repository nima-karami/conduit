import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from '@conduit/node-support/start-process';
import { LspManager } from '@conduit/node-support/workbench/lsp-manager';
import { resolveServerRoot } from '@conduit/node-support/workbench/lsp-root';
import {
  createLspSearchContext,
  hostPlatformOf,
} from '@conduit/node-support/workbench/lsp-search-context';
import { startLanguageServer } from '@conduit/node-support/workbench/lsp-server';
import { watchServerRoot } from '@conduit/node-support/workbench/lsp-watcher';
import { defaultTreeKillDeps } from '@conduit/node-support/workbench/process-tree';
import {
  isTrustedAt,
  parseTrustStore,
  serializeTrustStore,
  trustedFolders,
} from '@conduit/node-support/workbench/workspace-trust';
import type { AccessCheck, Principal, RemoteAction } from '@conduit/protocol/network/access';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { CALL_RULES } from '@conduit/workspace/contracts/host-rules';
import { resolveServerBinary } from '@conduit/workspace/lsp-binary';
import {
  type LspCallType,
  type LspResult,
  type LspServerStatus,
  parseLspMessage,
} from '@conduit/workspace/lsp-protocol';
import {
  compileIgnoredDirs,
  compileRootMarkers,
  compileWatchGlobs,
  LANGUAGE_SERVERS,
} from '@conduit/workspace/lsp-registry';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { readRegular } from '@conduit/workspace/open-regular';
import { placeOf } from '@conduit/workspace/place';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { contained, permitted, type RealPath, resolvedOnce, type WindowScope } from '../git/scope';
import { languageServerEnv } from './tool-environment';

/** For one client. Far more than anyone has open: the client sends no file over 2 MB. */
export const LSP_MAX_DOCS = 200;
export const LSP_MAX_CHARS = 32 * 1024 * 1024;

type Client = Omit<WindowScope, 'owner'> & { who: Principal | 'local' };
function restricted(type?: LspCallType): LspResult<LspCallType> {
  switch (type) {
    case 'lsp:open':
      return { serverKey: null, state: 'restricted' };
    case 'lsp:request':
      return { kind: 'unavailable', reason: 'restricted' };
    case 'lsp:trustState':
      return { trusted: [], prompt: null };
    case 'lsp:trustRequest':
      return { ok: false, promptId: null };
    case 'lsp:statusSnapshot':
      return { servers: [], languages: [] };
    default:
      return { ok: false };
  }
}

/** One process pool and one trust file on the machine. A window never chooses its own id or epoch. */
type Role = 'owner' | 'starter' | 'none';
type Connected = {
  scope: WindowScope;
  role(): Role;
  person: string;
  statuses: Map<string, LspServerStatus>;
  target(file: string): boolean;
  safe(file: string, action?: RemoteAction, realPath?: RealPath): boolean;
  sync(): void;
};
export function createLanguageServers({
  userData,
  access,
  machine,
}: {
  userData: string;
  access?: Pick<AccessCheck, 'decide' | 'onChanged'> | null;
  machine?: () => string | null;
}) {
  const clients = new Map<number, Connected>();
  function role(who: Client['who']): Role {
    if (who === 'local') return 'owner';
    const id = machine?.();
    if (who.via !== 'client' || !id || !access) return 'none';
    const on = { kind: 'machine' as const, id };
    if (!access.decide(who, 'session.start', on).ok) return 'none';
    return access.decide(who, 'machine.settings', on).ok ? 'owner' : 'starter';
  }
  function sync() {
    for (const client of [...clients.values()]) client.sync();
  }
  let serial = 0,
    closed = false;
  const hostPlatform = hostPlatformOf(process.platform);
  const trustFile = path.join(userData, 'workspace-trust.json');
  let raw = '';
  try {
    raw = fs.readFileSync(trustFile, 'utf8');
  } catch {
    /* Missing or unreadable means no trusted folders. */
  }
  let trustStore = parseTrustStore(raw, hostPlatform);
  function rootsFor(c: Connected) {
    const roots = c.scope.roots();
    const realPath = resolvedOnce();
    return (c.role() === 'starter' ? [...roots, ...trustedFolders(trustStore)] : roots).filter(
      (r) => c.safe(r, 'files.read', realPath),
    );
  }
  const writeRoots = () => [...new Set([...clients.values()].flatMap(rootsFor))];
  function broadcast(
    m: Extract<HostToWebview, { type: 'lsp:trust' | 'lsp:status' }>,
    recipient?: number,
  ) {
    for (const [id, c] of clients) {
      if (recipient !== undefined && id !== recipient) continue;
      if (m.type === 'lsp:trust') {
        if (c.role() === 'owner' && c.scope.allow('machine.settings', c.scope.roots()[0] ?? ''))
          c.scope.emit(m);
      } else if (c.safe(m.status.root)) {
        if (m.status.state === 'stopped' || m.status.state === 'restricted')
          c.statuses.delete(m.status.serverKey);
        else c.statuses.set(m.status.serverKey, m.status);
        c.scope.emit(
          c.role() === 'owner'
            ? m
            : { ...m, status: { ...m.status, progress: undefined, pid: null } },
        );
      }
    }
  }
  // Server diagnostics can contain the user's source text.
  const log = { info() {}, warn() {}, error() {} };
  const LSP_TARGET_MAX_BYTES = 2 * 1024 * 1024;
  const lspSearch = createLspSearchContext(hostPlatform);
  const environment = (id?: number) =>
    languageServerEnv(process.env, id !== undefined && clients.get(id)?.role() === 'owner');
  const lspManager = new LspManager({
    trustStore: {
      get: () => trustStore,
      set: (s) => {
        atomicWriteFileSync(trustFile, serializeTrustStore(s));
        trustStore = s;
        sync();
      },
    },
    broadcastTrust: (state) => broadcast({ type: 'lsp:trust', ...state }),
    homeDir: os.homedir(),
    registry: LANGUAGE_SERVERS,
    platform: hostPlatform,
    workspaceRoots: writeRoots,
    documentIdentity: (file) => {
      const real = placeOf(file) ?? file;
      return hostPlatform === 'win32' ? real.toLowerCase() : real;
    },
    person: (id) => clients.get(id)?.person,
    realRoot: (root) => (fs.existsSync(root) ? placeOf(root) : null),
    canPrompt: (id) => clients.get(id)?.role() === 'owner',
    canUse: (id, file, root) => {
      const c = clients.get(id);
      return !!c && c.safe(file) && c.safe(root);
    },
    resolveBinary: (spec, active, id) =>
      resolveServerBinary(spec, {
        ...lspSearch,
        env: environment(id),
        execFile: (...args) => {
          if (!active()) throw Error('Access changed.');
          return lspSearch.execFile(...args);
        },
      }),
    resolveRoot: (p, spec, id) => {
      const c = id === undefined ? undefined : clients.get(id);
      if (!c) return Promise.resolve(null);
      return resolveServerRoot(
        p,
        rootsFor(c),
        spec,
        {
          exists: (f) =>
            fs.promises.access(f).then(
              () => true,
              () => false,
            ),
          realpath: (f) => fs.promises.realpath(f),
          list: (d) => fs.promises.readdir(d).catch(() => []),
        },
        hostPlatform,
      );
    },
    startServer: ({ spec, resolved, root, id }) =>
      startLanguageServer({
        spec,
        binary: resolved.binary,
        toolDir: resolved.toolDir,
        root,
        hostEnv: environment(id),
        platform: hostPlatform,
        spawn: (file, args, o) => spawn(file, [...args], o),
        tree: defaultTreeKillDeps(),
        log,
      }),
    watchRoot: (root, spec, onChanges, onMarker, onGone) =>
      watchServerRoot(
        root,
        {
          matches: compileWatchGlobs(spec.watchGlobs, spec.watchIgnoreDirs),
          isMarker: compileRootMarkers(spec),
          skips: compileIgnoredDirs(spec.watchIgnoreDirs),
        },
        onChanges,
        onMarker,
        onGone,
        { log: log.warn },
      ),
    readTarget: async (p, id) => {
      const visible = () => id !== undefined && clients.get(id)?.target(p);
      if (!visible()) return null;
      try {
        const data = await readRegular(p, LSP_TARGET_MAX_BYTES);
        return visible() && typeof data !== 'number' ? data.toString('utf8') : null;
      } catch {
        return null;
      }
    },
    broadcastStatus: (status, id) =>
      broadcast({ type: 'lsp:status', root: status.root, status }, id),
    log,
  });
  const unsubscribe = access?.onChanged(sync);
  function open(deps: Client) {
    if (closed) throw Error('Language servers closed.');
    const current = () => role(deps.who);
    const scope = {
      ...deps,
      get owner() {
        return current() === 'owner';
      },
    };
    const outside = new Set<string>();
    const statuses = new Map<string, LspServerStatus>();
    const safe = (
      file: string,
      action: RemoteAction = 'files.read',
      realPath: RealPath = placeOf,
    ) => {
      const r = current();
      if (
        r === 'none' ||
        (!contained(file, scope.roots(), realPath) && !(r === 'owner' && outside.has(file))) ||
        !permitted(scope, file, undefined, action, realPath)
      )
        return false;
      if (r === 'owner') return true;
      const real = realPath(file);
      return (
        real !== null &&
        !isEnginePathDenied(file) &&
        !isEnginePathDenied(real) &&
        isTrustedAt(trustStore, file, real, hostPlatform)
      );
    };
    const target = (file: string) => (current() === 'owner' ? permitted(scope, file) : safe(file));
    let id = ++serial,
      previous = current();
    const epoch = randomUUID();
    const docs = new Map<string, { opens: number; size: number }>();
    /** Whether this text can be kept too. The manager holds every open document whole. */
    function fits(file: string, size: number) {
      let total = size;
      for (const [other, doc] of docs) if (other !== file) total += doc.size;
      return total <= LSP_MAX_CHARS && (docs.has(file) || docs.size < LSP_MAX_DOCS);
    }
    const changed = new Set<string>();
    function refresh(checkPaths = false) {
      if (!clients.has(id)) return;
      const next = current();
      if (next === previous && !checkPaths) return;
      for (const [key, status] of statuses) {
        if (previous === next && safe(status.root)) continue;
        statuses.delete(key);
        scope.emit({
          type: 'lsp:status',
          root: status.root,
          status: {
            serverKey: key,
            root: status.root,
            languageId: status.languageId,
            state: 'restricted',
            pid: null,
          },
        });
      }
      if (next === previous) {
        const realPath = resolvedOnce();
        for (const file of docs.keys()) {
          if (
            safe(file, 'files.read', realPath) &&
            (!changed.has(file) || safe(file, 'files.write', realPath))
          )
            continue;
          lspManager.dropDocument(id, file);
          docs.delete(file);
          changed.delete(file);
        }
        return;
      }
      outside.clear();
      previous = next;
      clients.delete(id);
      lspManager.dropWebContents(id);
      docs.clear();
      changed.clear();
      id = ++serial;
      clients.set(id, client);
    }
    const client: Connected = {
      scope,
      statuses,
      target,
      role: current,
      get person() {
        return deps.who === 'local' || current() === 'owner'
          ? 'owner'
          : `starter:${deps.who.person}`;
      },
      safe,
      sync: () => refresh(true),
    };
    clients.set(id, client);
    async function lsp(raw: unknown): Promise<LspResult<LspCallType>> {
      const parsed = parseLspMessage(raw);
      refresh();
      if (!parsed || !clients.has(id)) return restricted(parsed?.type);
      const msg =
        parsed.type === 'lsp:visible'
          ? { ...parsed, paths: parsed.paths.filter((p) => safe(p)) }
          : parsed;
      if (
        parsed.type === 'lsp:visible' &&
        parsed.paths.length &&
        'paths' in msg &&
        !msg.paths.length
      )
        return restricted(msg.type);
      const action = CALL_RULES[msg.type].action;
      const request = id;
      const allowed = () => {
        if (!clients.has(request) || current() === 'none') return false;
        if (action === 'machine.settings' && current() !== 'owner') return false;
        if ('path' in msg)
          return msg.type === 'lsp:trustRevoke'
            ? scope.allow(action, msg.path)
            : safe(msg.path, action);
        if ('paths' in msg && msg.paths.length) return msg.paths.every((p) => safe(p, action));
        const roots = scope.roots();
        return roots.length
          ? roots.some((root) => scope.allow(action, root))
          : scope.allow(action, '');
      };
      if (!allowed()) {
        refresh(true);
        return restricted(msg.type);
      }
      if (msg.type === 'lsp:open') {
        if (!fits(msg.path, msg.text.length)) return restricted(msg.type);
        docs.set(msg.path, {
          opens: (docs.get(msg.path)?.opens ?? 0) + 1,
          size: msg.text.length,
        });
      }
      const edited = msg.type === 'lsp:change' ? docs.get(msg.path) : undefined;
      if (msg.type === 'lsp:change' && edited) {
        if (!fits(msg.path, msg.text.length)) {
          // Its server would answer from the old text.
          lspManager.dropDocument(id, msg.path);
          docs.delete(msg.path);
          changed.delete(msg.path);
          return restricted(msg.type);
        }
        edited.size = msg.text.length;
        changed.add(msg.path);
      }
      const result = await lspManager.handle(request, { epoch, msg });
      refresh();
      if (!allowed()) {
        refresh(true);
        return restricted(msg.type);
      }
      if (msg.type === 'lsp:close') {
        const doc = docs.get(msg.path);
        if (doc && doc.opens > 1) doc.opens--;
        else {
          docs.delete(msg.path);
          changed.delete(msg.path);
        }
      }
      if ('servers' in result) {
        const servers = result.servers.filter((s) => safe(s.root));
        for (const s of servers) statuses.set(s.serverKey, s);
        return {
          ...result,
          servers:
            current() === 'owner'
              ? servers
              : servers.map((s) => ({
                  ...s,
                  pid: null,
                  progress: undefined,
                  statusMessage: undefined,
                })),
        };
      }
      if ('kind' in result && result.kind === 'locations') {
        const locations = result.locations.filter((l) => target(l.path));
        if (current() === 'owner')
          for (const l of locations) if (!contained(l.path, scope.roots())) outside.add(l.path);
        return {
          ...result,
          locations,
          targets: result.targets.filter((t) => target(t.path)),
          dropped: result.dropped + result.locations.length - locations.length,
        };
      }
      if ('kind' in result && result.kind === 'unavailable' && current() !== 'owner')
        return { kind: result.kind, reason: result.reason };
      return result;
    }
    return {
      lsp,
      minimized(value: boolean) {
        refresh();
        if (clients.has(id) && current() !== 'none') lspManager.setWindowMinimized(id, value);
      },
      close() {
        if (clients.delete(id)) lspManager.dropWebContents(id);
      },
    };
  }
  return {
    open,
    sync,
    close() {
      unsubscribe?.();
      closed = true;
      clients.clear();
      lspManager.killAllSync();
    },
  };
}
