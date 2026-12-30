type Gh = (args: string[]) => string;
type Run = { head_sha: string; html_url: string };
export function workflowHealth(
  repo: string,
  workflow: string,
  gh?: Gh,
):
  | { state: 'green' | 'running'; run: Run }
  | { state: 'red'; run: Run; commits: string[] }
  | { state: 'no result'; run: Run; reason: string };
export function printMainHealth(repo: string, options?: { warn?: boolean; gh?: Gh }): 0 | 1 | 2;
export function reportFailure(
  repo: string,
  workflow: string,
  id: string,
  summary: string,
  gh?: Gh,
): void;
