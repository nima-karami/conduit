export function keepThroughHc(env: Record<string, string | undefined>): Record<
  string,
  string | undefined
> & {
  CONDUIT_E2E_KEEP_ENV: string;
  NODE_OPTIONS: string;
};
