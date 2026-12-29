export function classifiesPlatformArea(area: string): boolean;
export function hasPlatformOwner(file: string): boolean;
export const jobPaths: Record<string, string[]>;
export function selectJobs(
  files: string[],
  full: boolean,
): { jobs: Record<string, boolean>; jobReasons: Record<string, string> };
