import type { Gh } from './ci-artifact.mjs';

export interface MacUpdateRun {
  id: number;
  path: string;
  event: string;
  head_branch: string;
  head_repository: { full_name: string } | null;
  head_commit: { tree_id: string };
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
}
export interface MacJob {
  name: string;
  conclusion: string | null;
  labels?: string[];
  runner_name?: string | null;
  runner_id?: number | null;
  steps?: { conclusion?: string | null }[];
}
export function failedTest(job: MacJob): boolean;
export function provesMacUpdate(
  run: MacUpdateRun,
  scope: { repo: string; tree: string; now: number },
): boolean;
export function findMacUpdateProof(
  repo: string,
  tree: string,
  gh?: Gh,
  now?: number,
): MacUpdateRun | null;
export function macUpdateFailures(
  repo: string,
  tree: string,
  gh?: Gh,
  now?: number,
): { run: string; attempt: number; conclusion: string }[];
export function macGate(
  phase: 'before' | 'after',
  repo: string,
  tree: string,
  gh?: Gh,
  now?: number,
): { refused: boolean; reused?: boolean; lines: string[] };
