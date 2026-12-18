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
  gh?: (args: string[]) => string,
  inventory?: Inventory,
): (ReleaseRun & { html_url: string }) | null;

export function scopeArtifactName(tree: string): string;
export function previousReleaseBase(tag: string, cwd?: string): string | null;
export function boundToTree(
  run: ReleaseRun,
  result: unknown,
  scope: { repo: string; tree: string },
): boolean;
export function scopeProof<R extends { id: number }>(
  evidence: { run: R; result: unknown }[],
  scope: { base: string },
  inventory?: Inventory,
): { run: R; reruns: R[]; rerunCleared: string[] } | null;
export function findReleaseScopeProof(
  repo: string,
  tree: string,
  base: string,
  gh?: (args: string[]) => string,
  inventory?: Inventory,
): {
  run: ReleaseRun & { html_url: string };
  reruns: (ReleaseRun & { html_url: string })[];
  rerunCleared: string[];
} | null;
export function findReleaseProof(
  repo: string,
  tree: string,
  base: string | null,
  gh?: (args: string[]) => string,
  inventory?: Inventory,
): {
  kind: 'full' | 'scope';
  run: ReleaseRun & { html_url: string };
  reruns: (ReleaseRun & { html_url: string })[];
  rerunCleared: string[];
} | null;
export function flakyReleaseLine(proof: { rerunCleared: string[] }): string | null;
export function rerunOnTree(evidence: { result: unknown }[]): string[];
export function treeEvidence(
  repo: string,
  tree: string,
  gh?: (args: string[]) => string,
): { run: ReleaseRun & { html_url: string }; result: unknown }[];
