import type { Gh } from './ci-artifact.mjs';

interface FullRun {
  conclusion: string;
  event: string;
  id: number;
  head_sha: string;
  head_branch: string;
  display_title: string;
  head_commit: { tree_id: string };
}

export function provesFullTree(run: FullRun, result: unknown, tree: string): boolean;
export function findFullTreeProof(
  repo: string,
  tree: string,
): (FullRun & { html_url: string }) | null;

interface ReleaseRun extends FullRun {
  path: string;
  run_attempt: number;
  head_repository: { full_name: string };
}

type Inventory = ReadonlyMap<string, 'run' | 'excluded' | 'quarantined'>;

export function releaseInventory(): Map<string, 'run' | 'excluded' | 'quarantined'>;
export function eligibleFullResult(result: unknown, inventory?: Inventory): boolean;
export function provesReleaseTree(
  run: ReleaseRun,
  result: unknown,
  scope: { repo: string; tree: string },
  inventory?: Inventory,
): boolean;
export function findReleaseTreeProof(
  repo: string,
  tree: string,
  gh?: Gh,
  inventory?: Inventory,
): (ReleaseRun & { html_url: string }) | null;

export function scopeArtifactName(tree: string): string;
export function runMarkerName(tree: string): string;
export function publishedTags(repo: string, gh?: Gh): string[];
export function previousReleaseBase(
  tag: string,
  repo: string,
  options?: { gh?: Gh; cwd?: string },
): string | null;
export function boundToTree(
  run: ReleaseRun,
  result: unknown,
  scope: { repo: string; tree: string },
): boolean;
export function reportsOnTree(
  run: ReleaseRun,
  result: unknown,
  scope: { repo: string; tree: string },
): boolean;

interface Evidence<R> {
  run: R;
  result: unknown;
}
interface Blocker<R> {
  name: string;
  status: string;
  run: R;
}
interface ScopeProof<R> {
  run: R;
  reruns: R[];
  supplied: string[];
}

export function treeBlockers<R extends { id: number }>(
  evidence: Evidence<R>[],
  inventory?: Inventory,
): Blocker<R>[];
export function scopeProof<R extends { id: number }>(
  evidence: Evidence<R>[],
  scope: { base: string | null },
  inventory?: Inventory,
): ScopeProof<R> | null;

type LinkedRun = { id: number; html_url: string };
export type ReleaseDecision =
  | ({ status: 'proven'; kind: 'full' | 'scope' } & ScopeProof<LinkedRun>)
  | { status: 'blocked'; blockers: Blocker<LinkedRun>[] }
  | { status: 'unreadable'; unreadable: string[] }
  | { status: 'missing'; partial: LinkedRun | null };

export function treeEvidence(
  repo: string,
  tree: string,
  gh?: Gh,
): { evidence: Evidence<ReleaseRun & { html_url: string }>[]; unreadable: string[] };
export function releaseDecision(
  repo: string,
  tree: string,
  base: string | null,
  options?: { gh?: Gh; inventory?: Inventory; ownRun?: number },
): ReleaseDecision;
export function describeDecision(decision: ReleaseDecision, tree: string): string;
