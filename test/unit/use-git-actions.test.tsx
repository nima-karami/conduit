// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../helpers/clean-git-env';
import type { ChangeDTO } from '../../src/protocol';
import type { Session } from '../../src/types';
import type { ConfirmState } from '../../webview/components/confirm-dialog';
import type { GitActionIntent } from '../../webview/git-intent';
import { useGitActions } from '../../webview/use-git-actions';

const { host } = vi.hoisted(() => ({ host: { roots: [] as string[] } }));
// The real git layer behind the bridge, with main's refusal of a root no session owns.
vi.mock('../../webview/bridge', async () => {
  const { executeGitAction } = await import('../../src/git-actions');
  return {
    gitAction: (req: Parameters<typeof executeGitAction>[0]) =>
      host.roots.includes(req.root)
        ? executeGitAction(req)
        : Promise.resolve({ ok: false, error: 'Unknown or untrusted repository root.' }),
  };
});
const toasts = vi.hoisted(() => [] as string[]);
vi.mock('../../webview/toast-store', () => ({
  pushToast: (t: { message: string }) => toasts.push(t.message),
}));

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd },
  );

/** A repo with one edited and one untracked file, named the same in every repo. */
function dirtyRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'conduit-git-actions-'));
  git(root, 'init', '-q');
  git(root, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(root, 'edited.txt'), 'committed\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'base');
  writeFileSync(join(root, 'edited.txt'), 'changed\n');
  writeFileSync(join(root, 'new.txt'), 'new\n');
  return root;
}
const edited = (root: string) => readFileSync(join(root, 'edited.txt'), 'utf8');
const hasNew = (root: string) => existsSync(join(root, 'new.txt'));

const session = (id: string, root: string) =>
  ({ id, home: root, activeRepoRoot: root, repos: [{ root }] }) as unknown as Session;
const changes = [
  { path: 'edited.txt', kind: 'M', staged: false, added: 1, removed: 1 },
  { path: 'new.txt', kind: 'U', staged: false, added: 1, removed: 0 },
] as ChangeDTO[];

let root: Root | undefined;
let a: string;
let b: string;
let dialog: ConfirmState | undefined;
let onGitAction: (intent: GitActionIntent) => Promise<void>;
let refreshed: ReturnType<typeof vi.fn<() => void>>;

const showConfirm = (state: ConfirmState) => {
  dialog = state;
};
function Harness({ active }: { active: Session | undefined }) {
  ({ onGitAction } = useGitActions({
    active,
    repoChanges: active && [{ root: active.home, changes }],
    showConfirm,
    refreshChanges: refreshed,
    rereadOpenDiffs: () => {},
  }));
  return null;
}
const show = (active: Session | undefined) => act(() => root?.render(<Harness active={active} />));

/** Asks in A, moves to `then` while the dialog is open, confirms, and waits for the git run. */
async function confirmAfter(intent: GitActionIntent, then: Session | undefined) {
  show(session('A', a));
  await onGitAction(intent);
  expect(dialog).toBeDefined();
  show(then);
  dialog?.onConfirm();
  await vi.waitFor(() => expect(refreshed).toHaveBeenCalled(), 5000);
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  a = dirtyRepo();
  b = dirtyRepo();
  host.roots = [a, b];
  toasts.length = 0;
  dialog = undefined;
  refreshed = vi.fn<() => void>();
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root?.unmount());
  for (const dir of [a, b]) rmSync(dir, { recursive: true, force: true });
});

describe('a discard confirmed after the active session changed', () => {
  it('discards the edited file in the session that asked', async () => {
    await confirmAfter({ op: 'discardTracked', path: 'edited.txt' }, session('B', b));
    expect([edited(a), edited(b)]).toEqual(['committed\n', 'changed\n']);
  });

  it('deletes the untracked file in the session that asked', async () => {
    await confirmAfter({ op: 'discardUntracked', path: 'new.txt' }, session('B', b));
    expect([hasNew(a), hasNew(b)]).toEqual([false, true]);
  });

  it('discards everything in the session that asked, and nothing in the other', async () => {
    await confirmAfter({ op: 'discardAll' }, session('B', b));
    expect([edited(a), hasNew(a)]).toEqual(['committed\n', false]);
    expect([edited(b), hasNew(b)]).toEqual(['changed\n', true]);
  });

  it('still discards the file when no session is left', async () => {
    await confirmAfter({ op: 'discardTracked', path: 'edited.txt' }, undefined);
    expect(edited(a)).toBe('committed\n');
  });

  it.each<GitActionIntent>([
    { op: 'discardTracked', path: 'edited.txt' },
    { op: 'discardUntracked', path: 'new.txt' },
    { op: 'discardAll' },
  ])('asks nothing for $op with no session, so a later one can’t be hit', async (intent) => {
    show(undefined);
    await onGitAction(intent);
    expect(dialog).toBeUndefined();
    show(session('B', b));
    expect([edited(b), hasNew(b)]).toEqual(['changed\n', true]);
  });

  it('shows the refusal when the closed session’s repo is no longer a known root', async () => {
    show(session('A', a));
    await onGitAction({ op: 'discardTracked', path: 'edited.txt' });
    host.roots = [b];
    show(undefined);
    dialog?.onConfirm();
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalled(), 5000);
    expect(toasts).toEqual(['Git: Unknown or untrusted repository root.']);
    expect(edited(a)).toBe('changed\n');
  });
});
