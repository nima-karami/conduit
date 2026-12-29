export interface RenderJob {
  id: string;
  theme: string;
}
export interface RenderPlan {
  base: string | null;
  ids: string[];
  privateIds: string[];
}

export function planRender(
  values: { all?: boolean; base?: string; only?: string[] },
  positionals?: string[],
): Promise<RenderPlan>;
export function changedSince(base: string, cwd?: string): string[] | null;
export function shardCount(stories: number): number;
export function shardNames(count: number): string[];
export function renderJobs(ids: readonly string[]): RenderJob[];
export function checksSceneShaders(job: RenderJob): boolean;
export function shardJobs(jobs: readonly RenderJob[], shard: string): RenderJob[];
export function mergeProblems(
  plan: Pick<RenderPlan, 'ids' | 'privateIds'>,
  reports: readonly { visited: string[]; renderedComponentIds: string[] }[],
): string[];
