import { mapWithConcurrency } from '@conduit/git/git-exec';
import { GIT_TIMEOUT } from '@conduit/protocol/git';
import { type FolderProbeResult, MAX_PROBE_PATHS } from '../protocol';
import type { GitInterrogation } from '../source-control/git-info';
import { withTimeout } from '../with-timeout';
import type { probeFolder } from './folder-validation';

const GIT_CONCURRENCY = 4;
export const FOLDER_PROBE_GIT_CALL_MS = GIT_TIMEOUT.history;
const FOLDER_VALIDATION_MS = 10_000;
const GIT_INTERROGATION_MS = 4 * FOLDER_PROBE_GIT_CALL_MS;
// Four waves of validation and interrogation, plus time to deliver the RPC reply.
export const FOLDER_PROBE_RPC_MS =
  Math.ceil(MAX_PROBE_PATHS / GIT_CONCURRENCY) * (FOLDER_VALIDATION_MS + GIT_INTERROGATION_MS) +
  5000;

/** Read-only: mf-model's one folder validator, then the existing git interrogation for a branch. */
export async function probeFolders(
  paths: unknown,
  deps: {
    probe: (raw: unknown) => ReturnType<typeof probeFolder>;
    interrogate: (dir: string) => Promise<GitInterrogation>;
  },
): Promise<FolderProbeResult[]> {
  if (!Array.isArray(paths)) return [];
  const wanted = paths.slice(0, MAX_PROBE_PATHS).filter((p): p is string => typeof p === 'string');
  return mapWithConcurrency(wanted, GIT_CONCURRENCY, async (path) => {
    const probed = await withTimeout(
      deps.probe(path).catch(() => null),
      FOLDER_VALIDATION_MS,
      null,
    );
    if (!probed) return { path, exists: false, folderUnreadable: true };
    if ('reason' in probed || probed.status !== 'present') return { path, exists: false };
    const git = await withTimeout(
      deps.interrogate(probed.stored).catch(() => null),
      GIT_INTERROGATION_MS,
      null,
    );
    if (git?.failure === 'not-found') return { path, exists: true };
    if (!git || git.failure) return { path, exists: true, branchUnreadable: true };
    const { info } = git;
    if (info.kind === 'branch' && info.branch) return { path, exists: true, branch: info.branch };
    if (info.kind === 'detached' && info.sha) {
      return { path, exists: true, branch: info.sha, detached: true };
    }
    return { path, exists: true };
  });
}
