// see POL §4.1
import * as path from 'node:path';
import type { PolicyTarget } from '@conduit/workspace/conduit-mcp/policy-types';
import type { ToolName } from '@conduit/workspace/conduit-mcp/tool-policy';
import { HUMAN_HANDLE } from '@conduit/workspace/conduit-mcp/types';
import { parseAddress } from '@conduit/workspace/network/addresses';
import type { SessionOpener } from '@conduit/workspace/types';
import { z } from 'zod';

export interface PolicyTargetSession {
  id: string;
  cwd: string | null;
  projectId: string | null;
  /** See `Session.rulesFrom`. */
  rulesFrom?: string | null;
}

export interface TargetDeps {
  // Resolves a handle or a session id.
  sessionByHandle(h: string): PolicyTargetSession | null;
  childrenOf(sessionId: string): PolicyTargetSession[];
  /** It has subagents on another machine. */
  hasChildrenAway?(sessionId: string): boolean;
  /** Null when nothing is there, or when it has no place. */
  realPath(p: string): string | null;
  /** Where a path leads, also a missing one. See `placeOf` in packages/workspace/files/place.ts. */
  placeOf(p: string): string | null;
}

export interface TargetCaller {
  /** Null for a remote lead, which has no session here (plan decision 4). */
  sessionId: string | null;
  home: string | null;
}

type Args = Record<string, unknown>;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

const oneString = (v: unknown): string[] => (typeof v === 'string' ? [v] : []);

/** Two for a session whose owner hasn't agreed to the rules of its new space: the stricter one decides. */
const targetsOf = ({ id, cwd, projectId, rulesFrom }: PolicyTargetSession): PolicyTarget[] =>
  (rulesFrom === undefined ? [projectId] : [rulesFrom, projectId]).map((space) => ({
    sessionId: id,
    path: null,
    folder: cwd,
    projectId: space,
  }));

function sessionTargets(sessions: readonly PolicyTargetSession[]): PolicyTarget[] {
  const seen = new Set<string>();
  const out: PolicyTarget[] = [];
  for (const s of sessions) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(...targetsOf(s));
  }
  return out;
}

/** A session on another machine: no rule here names its folder or space, so only the general ones hold. */
const ELSEWHERE: PolicyTarget = { sessionId: null, path: null, folder: null, projectId: null };

function handleRefs(handles: readonly string[], deps: TargetDeps): PolicyTargetSession[] {
  const found: PolicyTargetSession[] = [];
  for (const h of handles) {
    const s = deps.sessionByHandle(h);
    if (s !== null) found.push(s);
  }
  return found;
}

function absolutePath(raw: string, caller: TargetCaller): string | null {
  if (path.isAbsolute(raw)) return path.resolve(raw);
  return caller.home === null ? null : path.resolve(caller.home, raw);
}

function realOf(raw: string, caller: TargetCaller, deps: TargetDeps): string | null {
  const abs = absolutePath(raw, caller);
  return abs === null ? null : (deps.realPath(abs) ?? deps.placeOf(abs) ?? abs);
}

function folderTargets(
  raw: readonly string[],
  caller: TargetCaller,
  deps: TargetDeps,
): PolicyTarget[] {
  const out: PolicyTarget[] = [];
  for (const p of raw) {
    const real = realOf(p, caller, deps);
    if (real !== null) out.push({ sessionId: null, path: real, folder: real, projectId: null });
  }
  return out;
}

function fileTargets(
  raw: readonly string[],
  caller: TargetCaller,
  deps: TargetDeps,
): PolicyTarget[] {
  const out: PolicyTarget[] = [];
  for (const p of raw) {
    const real = realOf(p, caller, deps);
    if (real !== null) {
      out.push({ sessionId: null, path: real, folder: path.dirname(real), projectId: null });
    }
  }
  return out;
}

export function captureTargets(tool: ToolName, args: Args, caller: TargetCaller, deps: TargetDeps) {
  const paths = new Map<string, string | null>();
  const targets = resolveTargets(tool, args, caller, {
    ...deps,
    realPath: (abs) => {
      if (!paths.has(abs)) paths.set(abs, deps.realPath(abs));
      return paths.get(abs) ?? null;
    },
  });
  return {
    targets,
    boundPath: (abs: string) => paths.get(path.resolve(abs)) ?? abs,
    /** A path that nobody can judge: something is there, and the system won't say where it is. */
    unplacedPath: () => {
      for (const [abs, real] of paths) if (real === null && deps.placeOf(abs) === null) return abs;
      return null;
    },
    changedPath: () => {
      for (const [abs, real] of paths) {
        const bound = real ?? abs;
        if (deps.realPath(bound) !== real) return bound;
      }
      return null;
    },
  };
}

/**
 * A remote principal reaches a session only while it is its parent (reach `opened`). A handle is
 * only unique on its own machine, so the machine must match too.
 */
export function isRemoteParentOf(
  parent: SessionOpener | null | undefined,
  principal: { handle: string; machineId: string },
): boolean {
  return parent?.machineId === principal.machineId && parent.handle === principal.handle;
}

export function resolveTargets(
  tool: ToolName,
  args: Args,
  caller: TargetCaller,
  deps: TargetDeps,
): PolicyTarget[] {
  switch (tool) {
    case 'browse_library':
    case 'read_library':
    case 'search_library':
      return oneString(tool === 'search_library' ? args.query : args.path).map((target) => ({
        sessionId: null,
        path: target,
        folder: null,
        projectId: null,
      }));
    case 'close_session': {
      const children =
        args.children === true && caller.sessionId !== null
          ? deps.childrenOf(caller.sessionId)
          : [];
      const listed = strings(args.sessions);
      const explicit = handleRefs([...oneString(args.session), ...listed], deps);
      // Beside sessions here, those elsewhere need a verdict of their own: the strictest one holds.
      const away =
        listed.some((ref) => !deps.sessionByHandle(ref) && !!parseAddress(ref)?.machine) ||
        (args.children === true &&
          caller.sessionId !== null &&
          deps.hasChildrenAway?.(caller.sessionId) === true);
      // As a lead on another machine asks: the way down may go on to sessions here. See led-close.ts.
      const path = z.array(z.object({ session: z.string() })).safeParse(args.path).data ?? [];
      const further = handleRefs(
        path.map(({ session }) => session),
        deps,
      );
      return [
        ...sessionTargets([...children, ...explicit, ...further]),
        ...(away ? [ELSEWHERE] : []),
      ];
    }
    case 'send_input':
    case 'read_screen':
    case 'focus_session':
      return sessionTargets(handleRefs(oneString(args.session), deps));
    case 'send_message':
      return sessionTargets(
        handleRefs(
          strings(args.to).filter((h) => h !== HUMAN_HANDLE),
          deps,
        ),
      );
    case 'attach_folder': {
      // A session on another machine: its folder is that machine's to check (callAsRemote), so none is named here.
      const onAnotherMachine = oneString(args.session).some((s) => s.includes('@'));
      return [
        ...sessionTargets(handleRefs(oneString(args.session), deps)),
        ...(onAnotherMachine ? [] : folderTargets(oneString(args.path), caller, deps)),
      ];
    }
    case 'open_session':
    case 'open_terminal':
      // A path on another machine is no folder of mine, so it names no folder target (CON-40 S3).
      return args.machine === undefined ? folderTargets(oneString(args.path), caller, deps) : [];
    case 'open_review':
    case 'open_git_history':
      return folderTargets(oneString(args.repo), caller, deps);
    case 'open_file':
      return fileTargets([...oneString(args.path), ...strings(args.paths)], caller, deps);
    case 'close_files':
      return fileTargets(strings(args.paths), caller, deps);
    case 'open_diff':
      return fileTargets(oneString(args.patch_file), caller, deps);
    default:
      return [];
  }
}
