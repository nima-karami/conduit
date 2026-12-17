export const USAGE: string;
export interface RemoteArgs {
  full: boolean;
  affected: boolean;
  names: string[];
  shards: number;
  wait: boolean;
  verify: boolean;
  out: string | null;
  timeoutMin: number;
  repeat: number;
  rerun: number | null;
  release: boolean;
}
export interface RunListItem {
  databaseId: number;
  displayTitle: string;
  status: string;
  headSha: string;
  headBranch: string;
  event: string;
  url: string;
}
export function parseArgs(argv: string[]): RemoteArgs | { error: string };
export function selectionKey(o: {
  full: boolean;
  affected?: boolean;
  names: string[];
  verify: boolean;
  base?: string;
  repeat?: number;
  rerun?: number | null;
}): string;
export function rerunNames(
  result: {
    results?: { name: string; status: string; attempts?: number; attempt?: number }[];
    affected?: { names: string[] };
    prepare?: string;
  } | null,
): { names: string[] } | { error: string };
export function rerunRefusal(o: {
  runTree: string | null;
  headTree: string;
  runId: number;
}): string | null;
export function makeNonce(selKey: string, rand: string, lane: string): string;
export function parseTitle(
  title: string,
): { selection: string; nonce: string; selKey: string | null; lane: string | null } | null;
export function matchInFlight(
  runs: RunListItem[],
  o: { sha: string; selKey: string; full: boolean; lane: string },
): { attach: RunListItem } | { waitFor: RunListItem } | { dispatch: true };
export function supersededRuns(
  runs: RunListItem[],
  o: { lane: string; newer: RunListItem },
): RunListItem[];
export function runState(view: {
  status: string;
  jobs?: { name: string; status: string }[];
}): string;
export function finalStatus(conclusion: string, result?: { status: string } | null): string;
export function exitCodeFor(status: string): number;
export function checkExclusions(
  names: string[],
  exclusions: Record<string, string>,
): { refuse?: string; notice?: string };
export function formatResults(result: {
  status: string;
  sha: string;
  url?: string;
  verify?: string;
  rerun?: string | null;
  lastNightlySha?: string | null;
  quarantineCandidates?: { name: string; count: number; last: string }[];
  warnings?: string[];
  results: {
    name: string;
    status: string;
    seconds: number;
    shard: number | null;
    artifact?: string;
    reason?: string;
    alsoFailingOnNightly?: boolean;
    attempt?: number;
  }[];
}): string;
export function isTransientGhError(message: unknown): boolean;
export function withGhRetry<T>(
  fn: () => T | Promise<T>,
  o: {
    attempts?: number;
    baseMs?: number;
    maxMs?: number;
    sleep: (ms: number) => Promise<void>;
    onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  },
): Promise<T>;
