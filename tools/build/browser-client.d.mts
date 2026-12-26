import type { BuildOptions, Metafile } from 'esbuild';

export function buildBrowserClient(
  options: { version: string; out: string } & Pick<BuildOptions, 'absWorkingDir' | 'logLevel'>,
): Promise<{ files: { path: string; contents: Uint8Array }[]; metafile: Metafile }>;
