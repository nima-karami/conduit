import type { Gh } from './ci-artifact.mjs';
import type { MacJob } from './ci-mac-proof.mjs';

export interface FinishedRun {
  id: number;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  html_url: string;
  head_repository: { full_name: string } | null;
}
export const MAX_RESTARTS: number;
export function gotNoMac(job: MacJob): boolean;
export function macRestart<J extends MacJob>(
  run: FinishedRun,
  jobs: J[],
  runsBeside: Pick<FinishedRun, 'id' | 'html_url' | 'head_repository'>[],
): { job: J | null; reason: string };
export function restartMacJob(repo: string, runId: string | number, gh?: Gh): string;
