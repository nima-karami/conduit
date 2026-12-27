/**
 * What a preview may read (ADR 0005): each root has its own unguessable token and so its own web origin, and every
 * request is confined to the root of its token. The client is never load-bearing: it only asks and renders the answer.
 */

import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isInsideRoot, realLeaf } from '@conduit/workspace/path-guard';
import {
  MAX_PREVIEW_BYTES,
  type PreviewReason,
  previewContentType,
} from '@conduit/workspace/preview-url';

export { MAX_PREVIEW_BYTES } from '@conduit/workspace/preview-url';

/** An open root by its name, and the folder that name led to when its token was made. */
export interface PreviewRoot {
  root: string;
  real: string;
}

/**
 * Tokens come from a key this machine keeps, not from chance: a page that is open while the engine restarts must still
 * load under the address it has.
 */
export function createPreviewTokens(
  key: Uint8Array,
  realRoot: (root: string) => Promise<string> = (root) => fs.promises.realpath(root),
) {
  const granted = new Map<string, PreviewRoot>();
  const half = (text: string) => createHmac('sha256', key).update(text).digest('hex').slice(0, 16);
  /** Its first half names the root, its second the folder the root led to: ADR 0005 §3. */
  const tokenOf = ({ root, real }: PreviewRoot) => half(root) + half(`${root}\0${real}`);

  /** Undefined when the root leads nowhere, and then nothing of it is served. */
  async function grant(root: string): Promise<(PreviewRoot & { token: string }) | undefined> {
    const real = await realRoot(root).catch(() => undefined);
    if (real === undefined) return undefined;
    const token = tokenOf({ root, real });
    granted.set(token, { root, real });
    return { token, root, real };
  }
  /** Only the name, for a first access check. What may be read is for `granted` to say. */
  function rootOf(token: string, openRoots: readonly string[]): string | undefined {
    return granted.get(token)?.root ?? openRoots.find((root) => token.slice(0, 16) === half(root));
  }
  /** The folder as it was when the token was made, also after a restart. */
  async function grantOf(
    token: string,
    openRoots: readonly string[],
  ): Promise<PreviewRoot | undefined> {
    const known = granted.get(token);
    if (known) return known;
    const root = rootOf(token, openRoots);
    const now = root === undefined ? undefined : await grant(root);
    return now?.token === token ? now : undefined;
  }
  return { grant, rootOf, grantOf };
}
export type PreviewTokens = ReturnType<typeof createPreviewTokens>;

/** Which file a request may have. */
export type PreviewVerdict =
  | { ok: true; path: string; contentType: string }
  | { ok: false; reason: PreviewReason; status: 404 | 413 | 500; detail?: string };

/**
 * What a stat probe found. A single nullable result cannot carry this: collapsing ENOENT and
 * EACCES into one `null` made a permission-denied file report "no longer exists", which is a
 * lie to the user about why they cannot see their own file.
 */
export type PreviewStat =
  | { kind: 'file'; size: number }
  | { kind: 'other' }
  | { kind: 'missing' }
  | { kind: 'unreadable'; detail: string };

/** Rejects when the real location can't be confirmed. A missing file resolves through its folder. See ADR 0005 §3. */
export async function previewRealPath(p: string): Promise<string> {
  try {
    return await fs.promises.realpath(p);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return realLeaf(p);
    throw e;
  }
}

/** `fs`-backed `stat` adapter for `previewVerdictForPath`, shared with `html:canPreview`. */
export async function previewStat(p: string): Promise<PreviewStat> {
  try {
    const st = await fs.promises.stat(p);
    return st.isFile() ? { kind: 'file', size: st.size } : { kind: 'other' };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
    return { kind: 'unreadable', detail: code ?? 'Unknown error.' };
  }
}

/**
 * Pure, with `stat`/`realPath` injected so it needs no filesystem and no Electron.
 *
 * Confined to ONE root, never "any open root": the root is the origin (ADR 0005 §1), and a
 * file of another open root served under this one's token is a cross-project read.
 * Containment is checked TWICE on purpose: `isInsideRoot` is purely lexical and catches
 * `../..`, while only re-checking the symlink-resolved path catches a file (or parent dir)
 * inside the root that links outside it. The real path is held to the root's own real path, for the
 * root itself may be a link.
 */
export async function previewVerdictForPath(
  absPath: string,
  { root, real: realRoot }: PreviewRoot,
  stat: (p: string) => Promise<PreviewStat>,
  realPath: (p: string) => Promise<string>,
): Promise<PreviewVerdict> {
  if (!isInsideRoot(absPath, root)) {
    return { ok: false, reason: 'blocked', status: 404, detail: 'Outside the open workspace.' };
  }
  let real: string;
  try {
    real = await realPath(absPath);
  } catch (e) {
    // One answer for everything outside: the difference is itself a leak.
    if (!isInsideRoot(await realLeaf(absPath), realRoot))
      return {
        ok: false,
        reason: 'blocked',
        status: 404,
        detail: 'Resolves outside the workspace.',
      };
    const detail = (e as NodeJS.ErrnoException).code ?? 'Unknown error.';
    return { ok: false, reason: 'unreadable', status: 500, detail };
  }
  if (!isInsideRoot(real, realRoot)) {
    return { ok: false, reason: 'blocked', status: 404, detail: 'Resolves outside the workspace.' };
  }
  const st = await stat(real);
  if (st.kind === 'unreadable') {
    return { ok: false, reason: 'unreadable', status: 500, detail: st.detail };
  }
  if (st.kind !== 'file') {
    return { ok: false, reason: 'missing', status: 404, detail: 'No such file.' };
  }
  if (st.size > MAX_PREVIEW_BYTES) {
    return { ok: false, reason: 'too-large', status: 413, detail: 'Over the 8 MB preview limit.' };
  }
  return { ok: true, path: real, contentType: previewContentType(real) };
}

/** A request's decision: the token's root, and only while that root is still open. */
export async function previewVerdictForRequest(
  tokens: PreviewTokens,
  parsed: { token: string; segments: readonly string[] },
  openRoots: readonly string[],
  stat: (p: string) => Promise<PreviewStat>,
  realPath: (p: string) => Promise<string>,
): Promise<PreviewVerdict> {
  const granted = await tokens.grantOf(parsed.token, openRoots);
  if (granted === undefined) return { ok: false, reason: 'unsupported', status: 404 };
  if (!openRoots.includes(granted.root)) {
    return { ok: false, reason: 'blocked', status: 404, detail: 'Outside the open workspace.' };
  }
  return previewVerdictForPath(
    path.join(granted.root, ...parsed.segments),
    granted,
    stat,
    realPath,
  );
}

type PreviewRefusal = Extract<PreviewVerdict, { ok: false }>;
export type PreviewTarget =
  | PreviewRefusal
  | (PreviewRoot & { ok: true; token: string; path: string; contentType: string });

/**
 * `html:canPreview`'s decision: the DEEPEST open root that passes `previewVerdictForPath` on its
 * own, so the URL built from its token is one the handler will serve. Deepest, not first: a
 * project nested under an open enclosing folder (a session at the home dir) must not be issued
 * the enclosing origin, which can read everything under it. A path inside X that resolves into
 * Y is refused, not re-homed under Y's origin.
 */
export async function previewTargetForPath(
  tokens: PreviewTokens,
  absPath: string,
  openRoots: readonly string[],
  stat: (p: string) => Promise<PreviewStat>,
  realPath: (p: string) => Promise<string>,
): Promise<PreviewTarget> {
  // Every candidate contains absPath, so they are ancestors of one another: longer is deeper.
  const candidates = openRoots
    .filter((root) => isInsideRoot(absPath, root))
    .sort((a, b) => path.resolve(b).length - path.resolve(a).length);
  let refusal: PreviewRefusal | undefined;
  for (const root of candidates) {
    const granted = await tokens.grant(root);
    if (!granted) continue;
    const verdict = await previewVerdictForPath(absPath, granted, stat, realPath);
    if (verdict.ok) return { ...verdict, ...granted };
    refusal ??= verdict;
  }
  return (
    refusal ?? { ok: false, reason: 'blocked', status: 404, detail: 'Outside the open workspace.' }
  );
}
