/** The variables the Windows registry holds that say where a program reads and writes. */
const KEPT = [
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'PATH',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
];

const preload = new URL('./fixtures/keep-env.mjs', import.meta.url).href;

/**
 * `env` with what it takes for the server it starts to see these values, whatever hc lays over
 * them. A variable `env` lacks stays lacking.
 * @param {Record<string, string | undefined>} env
 */
export function keepThroughHc(env) {
  const byUpper = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  const kept = Object.fromEntries(KEPT.map((key) => [key, byUpper.get(key) ?? null]));
  const option = `--import=${preload}`;
  const options = env.NODE_OPTIONS ?? '';
  return {
    ...env,
    CONDUIT_E2E_KEEP_ENV: JSON.stringify(kept),
    NODE_OPTIONS: options.includes(option) ? options : `${options} ${option}`.trim(),
  };
}
