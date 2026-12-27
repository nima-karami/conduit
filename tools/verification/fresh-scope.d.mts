export interface FreshRun {
  eventName: string | undefined;
  refType: string | undefined;
  event: {
    before?: string;
    after?: string;
    pull_request?: { base: { sha: string }; head: { sha: string } };
  };
}
export function freshScope(
  run: FreshRun,
  git: { hasCommit: (sha: string) => boolean; changedFiles: (range: string) => string[] },
): { range: string; audit: boolean };
