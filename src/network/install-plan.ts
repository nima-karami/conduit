import { versionOrder } from '../contracts/server-protocol';
import { machinePlatformOf } from './machine-platform';
import type { ProbeResult } from './remote-scripts';

export type InstallPlan =
  | { kind: 'attach'; version: string }
  | { kind: 'install'; version: string }
  | { kind: 'upgrade'; version: string; from: string }
  | { kind: 'unsupported'; os: string; arch: string }
  | { kind: 'incompatible'; remote: string }
  | { kind: 'desktop-closed' };

/**
 * What to do on the remote, from the probe. `recorded` is a hint from the remote's own server
 * (decision 8), so attach means "a same-major server runs there, or a newer one, which we never
 * replace". The copy is skipped by the caller when `p.installed` already holds the version.
 */
export function planInstall(
  local: { version: string; linkMajor: number },
  p: ProbeResult,
): InstallPlan {
  if (machinePlatformOf(p.os, p.arch) === null) {
    return { kind: 'unsupported', os: p.os, arch: p.arch };
  }
  const recorded = p.recorded;
  if (recorded !== null && recorded.linkMajor !== local.linkMajor) {
    return { kind: 'incompatible', remote: recorded.version };
  }
  if (p.os === 'macos' && p.mac?.desktopProfile === true) {
    // See the macOS linked-machine plan, Settled decision 3.
    return recorded !== null && p.installed.includes(recorded.version)
      ? { kind: 'attach', version: recorded.version }
      : { kind: 'desktop-closed' };
  }
  if (recorded === null) return { kind: 'install', version: local.version };
  // Both sides carry the same link major, so versionOrder compares only the semver parts.
  const order = versionOrder(
    { generation: local.linkMajor, version: local.version },
    { generation: recorded.linkMajor, version: recorded.version },
  );
  if (order === 'appNewer') {
    return { kind: 'upgrade', version: local.version, from: recorded.version };
  }
  // 'same' and 'appOlder' both attach to the server that is running; appOlder never downgrades.
  return { kind: 'attach', version: recorded.version };
}
