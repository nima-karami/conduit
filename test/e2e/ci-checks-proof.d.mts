export interface ChecksRun {
  id: number;
  path: string;
  event: string;
  head_branch: string;
  head_sha: string;
  run_attempt: number;
  head_repository: { full_name: string } | null;
  head_commit: { tree_id: string };
  html_url?: string;
}

interface Expected {
  tree: string;
  need: string;
  toolchain?: { node: string; os: string };
}

type Ancestor = (older: string, newer: string) => boolean;

export function checksArtifactName(tree: string): string;
export function storyNeed(
  trigger: {
    event?: string;
    refType?: string;
    refName?: string;
    baseRef?: string;
    before?: string;
    base?: string;
    stories?: string;
  },
  git?: {
    resolve?: (rev: string) => string | null;
    previousRelease?: (tag: string) => string | null;
  },
): string;
export function checksRefusal(
  run: ChecksRun,
  record: unknown,
  expected: Expected & { repo: string },
  ancestor?: Ancestor,
): string | null;
export function findChecksProof(
  repo: string,
  expected: Expected,
  gh?: import('./ci-artifact.mjs').Gh,
  ancestor?: Ancestor,
): { run: ChecksRun | null; refused: string[] };
export function reusableChecks(
  env: Record<string, string | undefined>,
  expected: Pick<Expected, 'tree' | 'need'>,
  gh?: import('./ci-artifact.mjs').Gh,
  ancestor?: Ancestor,
): { run: ChecksRun | null; refused: string[] };
