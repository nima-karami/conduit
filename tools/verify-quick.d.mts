export function missingInstall(cwd: string, exists?: (path: string) => boolean): string | null;
export function staleBuildInfo(names: readonly string[], current: readonly string[]): string[];
export function quickSteps(o: {
  files: string[];
  base: string;
  cwd: string;
  read?: (path: string) => Buffer | string | null;
}): {
  name: string;
  tool: 'biome' | 'tsc' | 'vitest' | 'trayCheck' | 'storyCoverage';
  args: string[];
}[];
