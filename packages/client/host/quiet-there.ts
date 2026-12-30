import type { QuietState } from '@conduit/workspace/conduit-mcp/ui-types';

/**
 * The quiet state the app has heard, for the browser's alerts. Its own module, because they start
 * before anything that listens to the bridge may load.
 */
let heard: QuietState | undefined;

export const setQuietHeard = (quiet: QuietState | undefined) => {
  heard = quiet;
};

export const quietHeard = () => heard;
