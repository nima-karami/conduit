import type { Run } from '../build/mac-signature.mjs';

export interface TestBuildArgs {
  version: string;
  feed: string;
  /** Null for an unsigned build. */
  cert: string | null;
  out: string;
}
export function parseArgs(argv: string[]): TestBuildArgs;
export function testBuildConfig<T extends object>(
  build: T,
  options: { version: string; feed: string; out: string },
): T & Record<string, unknown>;
export function buildTestApp(
  args: TestBuildArgs,
  deps: {
    root: string;
    platform: string;
    env: Record<string, string | undefined>;
    run?: Run;
    build: (configFile: string, env: Record<string, string | undefined>) => void;
  },
): void;
