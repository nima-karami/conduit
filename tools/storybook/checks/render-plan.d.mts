export interface RenderJob {
  id: string;
  theme: string;
  checkSceneShaders?: true;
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
export function renderJobs(ids: readonly string[], base?: RenderPlan['base']): RenderJob[];
export function shardJobs(jobs: readonly RenderJob[], shard: string): RenderJob[];
export function mergeProblems(
  plan: RenderPlan,
  reports: readonly {
    visited: string[];
    renderedComponentIds: string[];
    sceneShadersChecked?: boolean;
  }[],
): string[];
