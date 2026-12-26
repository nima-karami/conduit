import { folderKey } from '@conduit/workspace/folder-key';
import type { ChangeDTO } from '@conduit/workspace/protocol';
import { isUnderRoot } from '@conduit/workspace/repo-rel';
import type { Session } from '@conduit/workspace/types';
import { gitRootForSession } from '@conduit/workspace/workbench/active-cwd';
import { useCallback } from 'react';
import { gitAction } from '../bridge';
import type { ConfirmState } from '../components/confirm-dialog';
import type { OpenDoc } from '../editor/docs';
import { pushToast } from '../overlays/toast-store';
import { useStableCallback } from '../use-stable-callback';
import { type DiscardAllPlan, discardAllPlan, runDiscardAll } from './changes-actions';
import type { BulkTarget, GitActionIntent } from './git-intent';
import { repoBaseName, repoLabel } from './repo-display';

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** The Changes tab's git actions: what each intent asks first, runs, and refreshes after. */
export function useGitActions({
  active,
  repoChanges,
  showConfirm,
  refreshChanges,
  rereadOpenDiffs,
}: {
  active: Session | undefined;
  repoChanges: readonly { root: string; changes: ChangeDTO[] }[] | undefined;
  showConfirm: (state: ConfirmState) => void;
  refreshChanges: () => void;
  rereadOpenDiffs: (match: (doc: OpenDoc) => boolean) => void;
}) {
  // No repoRoot = the active repo's list.
  const changesOfRepo = useStableCallback((repoRoot: string | undefined): ChangeDTO[] => {
    const root = repoRoot ?? active?.activeRepoRoot;
    if (root === undefined) return [];
    return repoChanges?.find((r) => folderKey(r.root) === folderKey(root))?.changes ?? [];
  });

  // Run a git action (stage/unstage/discard/stash) in one repo — `repoRoot`, else the active
  // one — then re-fetch the change list so the UI reflects the new state. Failures toast.
  const runGit = useStableCallback(
    async (op: GitActionIntent['op'], path?: string, repoRoot?: string, paths?: string[]) => {
      // A settled root needs no session: the one that asked can close while its dialog is open.
      const root = repoRoot ?? (active && gitRootForSession(active));
      if (root === undefined) return;
      // 'discardAll' is a renderer-only intent; map it to a real bulk discard below.
      const hostOp = op as Exclude<GitActionIntent['op'], 'discardAll'>;
      const res = await gitAction({ root, op: hostOp, path, ...(paths ? { paths } : {}) });
      if (!res.ok) pushToast({ message: `Git: ${res.error}`, variant: 'error' });
      // Always refresh — even on failure the on-disk state may have partially changed.
      refreshChanges();
      rereadOpenDiffs((d) => isUnderRoot(root, d.path));
    },
  );

  // One repo after another so a failure names its repo and the rest still run; one refresh.
  const runGitFanOut = useCallback(
    async (op: 'stageAll' | 'unstageAll', targets: BulkTarget[]) => {
      for (const { root, paths } of targets) {
        const res = await gitAction({ root, op, ...(paths ? { paths } : {}) });
        if (!res.ok)
          pushToast({ message: `Git (${repoBaseName(root)}): ${res.error}`, variant: 'error' });
        rereadOpenDiffs((d) => isUnderRoot(root, d.path));
      }
      refreshChanges();
    },
    [refreshChanges, rereadOpenDiffs],
  );

  // Discard everything in `plan`. Refresh once, even after a stop part-way.
  const discardAll = useStableCallback(async (root: string, plan: DiscardAllPlan) => {
    const res = await runDiscardAll(plan, (step) => gitAction({ root, ...step }));
    if (!res.ok) pushToast({ message: `Discard all stopped. Git: ${res.error}`, variant: 'error' });
    refreshChanges();
    rereadOpenDiffs((d) => isUnderRoot(root, d.path));
  });

  // Entry point from the Changes tab. Destructive ops get a 2-way confirm first;
  // everything else runs immediately. The repo is settled here, not on confirm: the active
  // session can change while the dialog is open. With no repo to settle on, nothing is asked.
  const onGitAction = useStableCallback(async (intent: GitActionIntent): Promise<void> => {
    const { op, path, repoRoot, paths, targets } = intent;
    const root = repoRoot ?? (active && gitRootForSession(active));
    if (targets && (op === 'stageAll' || op === 'unstageAll')) return runGitFanOut(op, targets);
    const discards = op === 'discardUntracked' || op === 'discardTracked' || op === 'discardAll';
    if (discards && root === undefined) return;
    if (op === 'discardUntracked' && path) {
      showConfirm({
        title: 'Delete untracked file',
        message: `Delete untracked file ${baseName(path)}? This cannot be undone.`,
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: () => void runGit('discardUntracked', path, root),
      });
      return;
    }
    if (op === 'discardTracked' && path) {
      showConfirm({
        title: 'Discard changes',
        message: `Discard changes to ${baseName(path)}? This cannot be undone.`,
        confirmLabel: 'Discard',
        danger: true,
        onConfirm: () => void runGit('discardTracked', path, root),
      });
      return;
    }
    if (op === 'discardAll' && root !== undefined) {
      const plan = discardAllPlan(changesOfRepo(repoRoot), paths);
      const n = plan.count;
      const repos = active?.repos ?? [];
      const repo =
        repoRoot === undefined
          ? undefined
          : repos.find((r) => folderKey(r.root) === folderKey(repoRoot));
      const where = repo && repos.length >= 2 ? ` in ${repoLabel(repo, repos)}` : '';
      showConfirm({
        title: 'Discard all changes',
        message: `Discard all ${n} change${n === 1 ? '' : 's'}${where}? Untracked files are deleted too. This cannot be undone.`,
        confirmLabel: 'Discard all',
        danger: true,
        onConfirm: () => void discardAll(root, plan),
      });
      return;
    }
    return runGit(op, path, repoRoot, paths);
  });

  return { changesOfRepo, onGitAction };
}
