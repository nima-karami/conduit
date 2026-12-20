import { describe, expect, it } from 'vitest';
import { findMacUpdateProof, provesMacUpdate } from '../e2e/ci-mac-proof.mjs';

const scope = { repo: 'owner/repo', tree: 'a'.repeat(40), now: Date.parse('2026-12-20T00:00:00Z') };
const run = {
  id: 7,
  path: '.github/workflows/mac-update.yml',
  event: 'workflow_dispatch',
  head_branch: 'release/v1.0.0',
  head_repository: { full_name: scope.repo },
  head_commit: { tree_id: scope.tree },
  conclusion: 'success',
  run_attempt: 1,
  created_at: '2026-12-19T00:00:00Z',
};

describe('reusing the signed Mac update test', () => {
  it('accepts a dispatched run and the nightly on main', () => {
    expect(provesMacUpdate(run, scope)).toBe(true);
    const nightly = { ...run, event: 'schedule', head_branch: 'main' };
    expect(provesMacUpdate(nightly, scope)).toBe(true);
  });

  it.each([
    { path: '.github/workflows/mac-e2e.yml' },
    { head_repository: { full_name: 'fork/repo' } },
    { head_repository: null },
    { head_commit: { tree_id: 'b'.repeat(40) } },
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { conclusion: null },
    { run_attempt: 2 },
    { event: 'pull_request' },
    { event: 'schedule', head_branch: 'feature' },
    { created_at: '2026-12-01T00:00:00Z' },
  ])('rejects %o', (patch) => {
    expect(provesMacUpdate({ ...run, ...patch }, scope)).toBe(false);
  });

  it('finds the matching run among others, or nothing', () => {
    const gh = (runs: object[]) => () => JSON.stringify({ workflow_runs: runs });
    const other = { ...run, id: 8, run_attempt: 2 };
    expect(findMacUpdateProof(scope.repo, scope.tree, gh([other, run]), scope.now)?.id).toBe(7);
    expect(findMacUpdateProof(scope.repo, scope.tree, gh([other]), scope.now)).toBeNull();
  });
});
