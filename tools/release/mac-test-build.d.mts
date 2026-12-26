import type { Run } from '../../apps/desktop/packaging/mac-signature.mjs';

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
  options: { feed: string; out: string },
): T & Record<string, unknown>;
/** The version compiled into a server bundle, or undefined when it can't be found. */
export function compiledVersion(bundle: string): string | undefined;
export function buildTestApp(
  args: TestBuildArgs,
  deps: {
    root: string;
    platform: string;
    env: Record<string, string | undefined>;
    run?: Run;
    /** Compiles the project in the given folder. */
    compile: (project: string, env: Record<string, string | undefined>) => void;
    pack: (project: string, configFile: string, env: Record<string, string | undefined>) => void;
  },
): void;
