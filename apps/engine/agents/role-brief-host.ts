// Owns every role-brief file operation (docs/specs/archive/2026-10-26-conduit-role-brief.md §2-§4;
// plan Contracts §role-brief-host). Brief IO on the spawn path is sync on purpose: it must sit
// inside term:start's synchronous block after the isAlive re-check (spec §4 race row).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { atomicWriteFileSync } from '@conduit/workspace/atomic-write';
import { adapterFor, type BriefSupport } from '@conduit/workspace/conduit-mcp/adapters';
import { batchGuarded } from '@conduit/workspace/launch-args';
import type { HostPlatform } from '@conduit/workspace/lsp-binary';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { readRegular, readRegularSync } from '@conduit/workspace/open-regular';
import type { HostToWebview } from '@conduit/workspace/protocol';
import {
  BRIEF_MAX_BYTES,
  type BriefBannerReason,
  briefArgs,
  briefBanner,
  briefByteCount,
  type DecodedBrief,
  decodeBrief,
  decodeBriefText,
  planBriefSpawn,
} from '@conduit/workspace/role-brief';
import type { SessionManager } from '@conduit/workspace/session-manager';
import type {
  AgentBriefSource,
  AgentDefinition,
  BriefError,
  BriefRequest,
  BriefState,
  SpawnSpec,
} from '@conduit/workspace/types';

export interface RoleBriefHostDeps {
  userData: string;
  agentBriefs: ReadonlyMap<string, AgentBriefSource>;
  mgr: Pick<SessionManager, 'get' | 'setBrief' | 'mintId'>;
  platform: HostPlatform;
  e2e: boolean;
  log: Record<
    'info' | 'warn' | 'error',
    (scope: string, msg: string, data?: Record<string, unknown>) => void
  >;
}

export type BriefCreation =
  | { ok: true; id: string; brief: BriefState | undefined; rollback(): void }
  | { ok: false; error: BriefError };

type AgentPreview = Omit<
  Extract<HostToWebview, { type: 'brief:agentPreviewed' }>,
  'type' | 'requestId'
>;

export interface RoleBriefHost {
  supportFor(def: AgentDefinition | undefined): BriefSupport | null;
  beginCreate(i: {
    def: AgentDefinition;
    request: BriefRequest | undefined;
    dialog: boolean;
    reservedId?: string;
  }): BriefCreation;
  beginDuplicate(sourceId: string): {
    id: string;
    brief: BriefState | undefined;
    rollback(): void;
  };
  prepareSpawn(
    sessionId: string,
    def: AgentDefinition | undefined,
    spec: SpawnSpec,
  ): { spec: SpawnSpec; banners: string[]; commit(alive: boolean): void };
  pathForContext(sessionId: string): string | null;
  onSessionDeleted(sessionId: string): Promise<void>;
  sweep(keepIds: ReadonlySet<string>): void;
  probe(
    p: unknown,
    includeText?: boolean,
  ): Promise<{ ok: true; bytes: number; text?: string | null } | { ok: false; error: BriefError }>;
  agentPreview(def: AgentDefinition | undefined): Promise<AgentPreview>;
}

const SANITIZE = /[^\w.-]/g;
const FIRST_LINE_MAX = 120;
const LOG_SCOPE = 'brief';

/** Same transform as scrollbackFileName, plus dot-only keys: unlike the `scrollback-` prefix there
 *  is no literal part here, so an id of `..` would otherwise name userData itself. Restored ids are
 *  untrusted, so it is total: an empty id would name the brief root, a non-string would throw. */
function keyOf(id: unknown): string | null {
  if (typeof id !== 'string' || id === '') return null;
  return id.replace(SANITIZE, '_').replace(/^\.+$/, (dots) => '_'.repeat(dots.length));
}

/** The renderer is never load-bearing: a malformed request yields undefined (the caller refuses
 *  it) rather than reaching `fs.readFileSync`, where a numeric path is a file descriptor. */
export function parseBriefRequest(raw: unknown): BriefRequest | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { kind, text, path: file } = raw as Record<string, unknown>;
  switch (kind) {
    case 'agent':
    case 'none':
      return { kind };
    case 'text':
      return typeof text === 'string' ? { kind, text } : undefined;
    case 'file':
      return typeof file === 'string' && path.isAbsolute(file) ? { kind, path: file } : undefined;
    default:
      return undefined;
  }
}

/** Sessions whose brief files must survive the startup sweep: live plus whatever sessions.json
 *  holds, because a restore-off run keeps that file (plan Decisions Needed). */
export function briefKeepIds(
  live: readonly { id: string }[],
  onDisk: readonly { id: string }[],
): Set<string> {
  return new Set([...live, ...onDisk].map((s) => s.id).filter((id) => keyOf(id) !== null));
}

function isEnoent(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function firstLineOf(text: string): string | undefined {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '');
  return line === undefined ? undefined : line.slice(0, FIRST_LINE_MAX);
}

const decodeFile = (data: Buffer | number): DecodedBrief =>
  typeof data === 'number' ? { ok: false, error: 'brief-too-large' } : decodeBrief(data);

export function createRoleBriefHost(deps: RoleBriefHostDeps): RoleBriefHost {
  const { userData, agentBriefs, mgr, platform, e2e, log } = deps;
  const verifiedPaths = new Map<string, string>();
  const storeDir = path.join(userData, 'brief-store');
  const exposedRoot = path.join(userData, 'briefs');
  const canonicalOf = (id: string): string | null => {
    const key = keyOf(id);
    return key === null ? null : path.join(storeDir, `${key}.md`);
  };
  const briefDirOf = (id: string): string | null => {
    const key = keyOf(id);
    return key === null ? null : path.join(exposedRoot, key);
  };
  const exposedFileOf = (dir: string) => path.join(dir, 'brief.md');

  /** Banners owed to a session whose brief was dropped before it had a launch (spec §2.2). */
  const queued = new Map<string, string[]>();
  const queue = (id: string, reason: BriefBannerReason) => {
    const list = queued.get(id) ?? [];
    list.push(briefBanner(reason));
    queued.set(id, list);
  };
  const drain = (id: string): string[] => {
    const banners = queued.get(id) ?? [];
    queued.delete(id);
    return banners;
  };

  const supportFor = (def: AgentDefinition | undefined): BriefSupport | null =>
    def ? (adapterFor(def, { e2e })?.brief ?? null) : null;

  const rmCanonical = (id: string) => {
    const file = canonicalOf(id);
    if (file !== null) fs.rmSync(file, { force: true });
  };

  /** A read failure is `brief-unreadable`; the decode rules are the pure core's. */
  function readSource(file: string): DecodedBrief | { ok: false; error: 'brief-unreadable' } {
    try {
      return decodeFile(readRegularSync(file, BRIEF_MAX_BYTES));
    } catch {
      return { ok: false, error: 'brief-unreadable' };
    }
  }

  function resolveText(
    request: BriefRequest | undefined,
    def: AgentDefinition,
  ): DecodedBrief | { ok: false; error: 'brief-unreadable' } {
    if (request?.kind === 'text') return decodeBriefText(request.text);
    if (request?.kind === 'file') return readSource(request.path);
    const source = agentBriefs.get(def.id);
    if (!source) return { ok: true, text: null };
    return source.kind === 'text' ? decodeBriefText(source.text) : readSource(source.path);
  }

  return {
    supportFor,

    pathForContext(sessionId) {
      const dir = briefDirOf(sessionId);
      if (dir === null || mgr.get(sessionId)?.brief === undefined) return null;
      const file = exposedFileOf(dir);
      return fs.existsSync(file) ? file : null;
    },

    beginCreate({ def, request, dialog, reservedId }) {
      if (supportFor(def) === null || request?.kind === 'none') {
        return { ok: true, id: reservedId ?? mgr.mintId(), brief: undefined, rollback() {} };
      }
      const decoded = resolveText(request, def);
      let error: BriefError | undefined = decoded.ok ? undefined : decoded.error;
      if (decoded.ok && decoded.text === null) {
        return { ok: true, id: reservedId ?? mgr.mintId(), brief: undefined, rollback() {} };
      }
      if (error !== undefined && dialog) return { ok: false, error };

      const id = reservedId ?? mgr.mintId();
      if (decoded.ok && decoded.text !== null) {
        try {
          const file = canonicalOf(id);
          if (file === null) throw new Error('session id has no brief key');
          fs.mkdirSync(storeDir, { recursive: true });
          atomicWriteFileSync(file, decoded.text);
        } catch (err) {
          log.warn(LOG_SCOPE, 'brief write failed', { id, error: String(err) });
          rmCanonical(id);
          error = 'brief-io';
        }
      }
      if (error !== undefined) {
        if (dialog) return { ok: false, error };
        queue(id, { code: error });
        return { ok: true, id, brief: undefined, rollback: () => void queued.delete(id) };
      }
      return {
        ok: true,
        id,
        brief: 'pending',
        rollback: () => {
          rmCanonical(id);
          queued.delete(id);
        },
      };
    },

    beginDuplicate(sourceId) {
      const id = mgr.mintId();
      const rollback = () => {
        rmCanonical(id);
        queued.delete(id);
      };
      if (mgr.get(sourceId)?.brief === undefined) return { id, brief: undefined, rollback };
      try {
        const from = canonicalOf(sourceId);
        const to = canonicalOf(id);
        if (from === null || to === null) throw new Error('session id has no brief key');
        fs.mkdirSync(storeDir, { recursive: true });
        fs.copyFileSync(from, to);
      } catch (err) {
        log.warn(LOG_SCOPE, 'brief copy failed', { sourceId, id, error: String(err) });
        rmCanonical(id);
        queue(id, { code: 'copy-failed' });
        return { id, brief: undefined, rollback };
      }
      return { id, brief: 'pending', rollback };
    },

    prepareSpawn(sessionId, def, spec) {
      const briefDir = briefDirOf(sessionId);
      const canonical = canonicalOf(sessionId);
      if (briefDir === null || canonical === null) {
        return { spec, banners: drain(sessionId), commit() {} };
      }
      const briefFile = exposedFileOf(briefDir);
      const plan = planBriefSpawn({
        state: mgr.get(sessionId)?.brief,
        support: supportFor(def),
        canonicalExists: fs.existsSync(canonical),
        guarded: batchGuarded(platform, spec.command),
        briefDir,
        briefFile,
      });
      const banners: string[] = [];
      let out = spec;
      let sendPrompt = false;

      if (plan.kind === 'clear') {
        mgr.setBrief(sessionId, undefined);
        log.warn(LOG_SCOPE, 'role brief dropped at launch', { sessionId, drop: plan.drop.code });
        if (plan.banner) banners.push(briefBanner(plan.drop));
      } else if (plan.kind === 'args') {
        const support = supportFor(def);
        try {
          // Rebuilt every spawn so an agent's edits or stray files in the exposed dir never persist.
          fs.rmSync(briefDir, { recursive: true, force: true });
          fs.mkdirSync(briefDir, { recursive: true });
          fs.copyFileSync(canonical, briefFile);
          if (support) {
            out = {
              ...spec,
              args: [
                ...spec.args,
                ...briefArgs(support, { briefDir, briefFile, sendPrompt: plan.sendPrompt }),
              ],
            };
            sendPrompt = plan.sendPrompt;
          }
        } catch (err) {
          log.warn(LOG_SCOPE, 'brief rebuild failed', { sessionId, error: String(err) });
          // A `sent` brief was delivered at an earlier launch, so nothing is owed or retried.
          if (plan.sendPrompt) banners.push(briefBanner({ code: 'rebuild-failed' }));
        }
      }
      banners.unshift(...drain(sessionId));

      return {
        spec: out,
        banners,
        commit(alive) {
          if (sendPrompt && alive) mgr.setBrief(sessionId, 'sent');
        },
      };
    },

    async onSessionDeleted(sessionId) {
      queued.delete(sessionId);
      for (const target of [canonicalOf(sessionId), briefDirOf(sessionId)]) {
        if (target === null) continue;
        try {
          await fs.promises.rm(target, { recursive: true, force: true });
        } catch (err) {
          log.warn(LOG_SCOPE, 'brief delete failed', { sessionId, target, error: String(err) });
        }
      }
    },

    sweep(keepIds) {
      const keep = new Set([...keepIds].map(keyOf));
      keep.delete(null);
      for (const [dir, keyOfEntry] of [
        [storeDir, (n: string) => (n.endsWith('.md') ? n.slice(0, -3) : n)],
        [exposedRoot, (n: string) => n],
      ] as const) {
        let names: string[];
        try {
          names = fs.readdirSync(dir);
        } catch (err) {
          if (!isEnoent(err))
            log.warn(LOG_SCOPE, 'brief sweep list failed', { dir, error: String(err) });
          continue;
        }
        for (const name of names) {
          if (keep.has(keyOfEntry(name))) continue;
          try {
            fs.rmSync(path.join(dir, name), { recursive: true, force: true });
          } catch (err) {
            log.warn(LOG_SCOPE, 'brief sweep remove failed', { dir, name, error: String(err) });
          }
        }
      }
    },

    async probe(p, includeText = false) {
      if (typeof p !== 'string' || !path.isAbsolute(p))
        return { ok: false, error: 'brief-unreadable' };
      const file = path.normalize(p);
      let bytes: Buffer | number;
      let real: string;
      try {
        if (includeText && (isEnginePathDenied(file) || !verifiedPaths.has(file)))
          return { ok: false, error: 'brief-unreadable' };
        real = await fs.promises.realpath(file);
        if (includeText) {
          if (verifiedPaths.get(file) !== real || isEnginePathDenied(real))
            return { ok: false, error: 'brief-unreadable' };
          const handle = await fs.promises.open(
            real,
            fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (fs.constants.O_NOFOLLOW ?? 0),
          );
          try {
            const stat = await handle.stat();
            if (!stat.isFile()) return { ok: false, error: 'brief-unreadable' };
            if (stat.size > BRIEF_MAX_BYTES) return { ok: false, error: 'brief-too-large' };
            const buffer = Buffer.alloc(BRIEF_MAX_BYTES + 1);
            let size = 0;
            while (size < buffer.length) {
              const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
              if (bytesRead === 0) break;
              size += bytesRead;
            }
            if (size > BRIEF_MAX_BYTES) return { ok: false, error: 'brief-too-large' };
            bytes = buffer.subarray(0, size);
          } finally {
            await handle.close();
          }
        } else bytes = await readRegular(real, BRIEF_MAX_BYTES);
      } catch {
        return { ok: false, error: 'brief-unreadable' };
      }
      const decoded = decodeFile(bytes);
      if (!decoded.ok) return { ok: false, error: decoded.error };
      if (!includeText && !isEnginePathDenied(file) && !isEnginePathDenied(real)) {
        verifiedPaths.delete(file);
        verifiedPaths.set(file, real);
        if (verifiedPaths.size > 64) {
          const oldest = verifiedPaths.keys().next();
          if (!oldest.done) verifiedPaths.delete(oldest.value);
        }
      }
      return {
        ok: true,
        bytes: decoded.text === null ? 0 : briefByteCount(decoded.text),
        ...(includeText && { text: decoded.text }),
      };
    },

    async agentPreview(def) {
      const supported = supportFor(def) !== null;
      const source = def ? agentBriefs.get(def.id) : undefined;
      if (!source) return { supported, has: false };
      let decoded: DecodedBrief | { ok: false; error: 'brief-unreadable' };
      if (source.kind === 'text') decoded = decodeBriefText(source.text);
      else {
        try {
          decoded = decodeFile(await readRegular(source.path, BRIEF_MAX_BYTES));
        } catch {
          decoded = { ok: false, error: 'brief-unreadable' };
        }
      }
      // Whitespace-only is "no brief" to beginCreate, so the dialog must not offer or preview one.
      if (decoded.ok && decoded.text === null) return { supported, has: false };
      const where = source.kind === 'file' ? { path: source.path } : {};
      if (!decoded.ok) return { supported, has: true, ...where, error: decoded.error };
      return { supported, has: true, ...where, firstLine: firstLineOf(decoded.text ?? '') };
    },
  };
}
