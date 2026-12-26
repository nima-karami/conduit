/**
 * Platform rules shared by the e2e harness, the runner and their unit tests. Side-effect-free on
 * purpose: harness.mjs resolves hc and mutates env at import, so unit tests cannot import it.
 * harness.mjs re-exports these.
 */

import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';

/** The whole suite runs on Windows and Linux; a Mac runs only `mac-*` (see `notRunReason`). */
export function e2ePlatformSupported(platform = process.platform) {
  return platform === 'win32' || platform === 'linux';
}

/**
 * Exit code for "nothing ran". Distinct from a pass, an assertion (1), a usage or infra error (2),
 * `e2e:remote --no-wait` (3) and the watchdog (124). See docs/specs/archive/2026-12-18-mac-app.md, criterion 11.
 */
export const EXIT_NOT_RUN = 69;

/**
 * Where e2e profiles live, links resolved: Electron reports its profile so (/var is /private/var on
 * a Mac), and the instance name is a hash of that path. The app's own `os.tmpdir()` stays as it is.
 */
export const profileRoot = () => realpathSync(tmpdir());

export const isMacScenario = (name) => name.startsWith('mac-');

/**
 * Why `name` can't run on `platform`, or null when it can.
 * @param {string} name
 * @param {string} [platform]
 * @returns {string | null}
 */
export function notRunReason(name, platform = process.platform) {
  if (platform === 'darwin') {
    return isMacScenario(name) ? null : 'a Mac runs only the mac-* scenarios';
  }
  return isMacScenario(name) ? 'it needs macOS' : null;
}

/**
 * How a scenario that can't run here ends, or null when it can run. The full suite's Windows and
 * Linux runs include `mac-*`, and their reports and proof accept only a SKIP row, so there the
 * runner's child SKIPs; naming one locally is refused by `platformSelection` before that.
 * @param {string} name
 * @param {{ platform?: string, underRunner?: boolean }} [o]
 * @returns {{ code: number, message: string } | null}
 */
export function notRunOutcome(name, { platform = process.platform, underRunner = false } = {}) {
  const reason = notRunReason(name, platform);
  if (reason === null) return null;
  return platform !== 'darwin' && underRunner
    ? { code: 0, message: `[${name}] SKIP — ${reason}` }
    : { code: EXIT_NOT_RUN, message: `[${name}] NOT RUN — ${reason}` };
}

/**
 * The scenarios of a resolved selection that run on this platform, or the refusal. `everything`:
 * nobody named them, so the ones that can't run are dropped instead of refused.
 * @param {{ names: string[], everything: boolean, ci: boolean, platform?: string }} o
 * @returns {{ names: string[] } | { exit: number, message: string }}
 */
export function platformSelection({ names, everything, ci, platform = process.platform }) {
  const mac = platform === 'darwin';
  if (!mac && (ci || everything)) return { names };
  const blocked = names.filter((name) => notRunReason(name, platform) !== null);
  const runnable = names.filter((name) => !blocked.includes(name));
  if (blocked.length > 0 && !everything) {
    const lines = blocked.map((name) => `  ${name}: ${notRunReason(name, platform)}`);
    return { exit: EXIT_NOT_RUN, message: `[smoke] NOT RUN\n${lines.join('\n')}` };
  }
  if (mac && runnable.length === 0) {
    return { exit: EXIT_NOT_RUN, message: '[smoke] NOT RUN: no mac-* scenario was selected' };
  }
  return { names: runnable };
}

/** The shell agent a scenario opens when it does not name one. */
export function defaultShellAgent(platform = process.platform) {
  return platform === 'win32' ? 'shell:cmd' : 'shell:bash';
}

/**
 * The SKIP line for a scenario that only makes sense on Windows (cmd.exe, PowerShell, ConPTY,
 * .cmd stubs). Null on win32, where the scenario runs.
 * @param {string} name
 * @param {string} reason what is Windows-specific in this scenario
 * @param {string} [platform]
 * @returns {string | null}
 */
export function windowsOnlySkipMessage(name, reason, platform = process.platform) {
  return platform === 'win32' ? null : `[${name}] SKIP — Windows-only: ${reason}`;
}

/**
 * `stty size` output: "<rows> <cols>" on its own line.
 * @param {string} text
 * @returns {{ rows: number, cols: number } | null}
 */
export function parseSttySize(text) {
  const m = /^\s*(\d+) (\d+)\s*$/m.exec(text);
  return m ? { rows: Number(m[1]), cols: Number(m[2]) } : null;
}

/**
 * A POSIX path as a Monaco `uri.path` would compare it: separators normalised to `/`, a leading
 * `/` ensured, and lowercased only on win32, the one platform whose paths are case-insensitive.
 * @param {string} p
 * @param {string} [platform]
 */
export function uriPathKey(p, platform = process.platform) {
  let s = String(p).replace(/\\/g, '/');
  if (!s.startsWith('/')) s = `/${s}`;
  return platform === 'win32' ? s.toLowerCase() : s;
}

/**
 * The prompt a shell ends its line with: cmd.exe's `>` on win32, `$`/`#` everywhere else. Exposed
 * as a RegExp so a page-side waitForFunction can receive its source.
 * @param {string} [platform]
 * @returns {RegExp}
 */
export function shellPromptPattern(platform = process.platform) {
  return platform === 'win32' ? />\s*$/ : /[$#]\s*$/;
}

/**
 * @param {string} line
 * @param {string} [platform]
 */
export function isShellPromptLine(line, platform = process.platform) {
  return shellPromptPattern(platform).test(line);
}

/** The file-manager menu label; mirrors packages/client/workbench/platform-words.ts (e2e cannot import TS). */
export function revealLabel(platform = process.platform) {
  if (platform === 'win32') return 'Reveal in Explorer';
  if (platform === 'darwin') return 'Reveal in Finder';
  return 'Show in Files';
}

/** The palette's file-manager commands, from the same map. */
export function revealCommands(platform = process.platform) {
  const [verb, , app] = revealLabel(platform).split(' ');
  return [`${verb} project in ${app}`, `${verb} active file in ${app}`];
}
