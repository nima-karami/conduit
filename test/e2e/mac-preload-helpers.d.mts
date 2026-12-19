// Only the surface unit tests import; the module is plain JS.
export function macPreloadSource(options: {
  file: string;
  openBeforeReady?: string[];
  nativeUpdater?: boolean;
}): string;
