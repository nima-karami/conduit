import { describe, expect, it } from 'vitest';
import { planInstall } from '../../src/network/install-plan';
import type { ProbeResult } from '../../src/network/remote-scripts';

const local = { version: '1.4.0', linkMajor: 1 };

function probe(over: Partial<ProbeResult> = {}): ProbeResult {
  return {
    os: 'linux',
    arch: 'x64',
    home: '/home/u',
    userData: '/home/u/.config/conduit',
    freeBytes: null,
    kup: false,
    linger: true,
    systemdRun: true,
    installed: [],
    recorded: null,
    agents: [],
    ...over,
  };
}

describe('planInstall', () => {
  const mac = { os: 'macos', arch: 'arm64' } as const;
  const desktop = { desktopProfile: true, guiLogin: true };
  const older = { version: '1.3.9', linkMajor: 1 };

  it('installs on macos arm64', () => {
    expect(
      planInstall(local, probe({ ...mac, mac: { ...desktop, desktopProfile: false } })),
    ).toEqual({ kind: 'install', version: local.version });
  });

  it.each(['1.3.9', '1.4.0', '1.5.0'])(
    'attaches to the installed desktop runtime %s',
    (version) => {
      const p = probe({
        ...mac,
        mac: desktop,
        recorded: { version, linkMajor: 1 },
        installed: [version],
      });
      expect(planInstall(local, p)).toEqual({ kind: 'attach', version });
    },
  );

  it('upgrades an older server on a Mac that never had the app', () => {
    const p = probe({ ...mac, mac: { ...desktop, desktopProfile: false }, recorded: older });
    expect(planInstall(local, p)).toEqual({
      kind: 'upgrade',
      version: local.version,
      from: older.version,
    });
  });

  it('macos x64 is unsupported', () => {
    const p = probe({ ...mac, arch: 'x64', mac: desktop });
    expect(planInstall(local, p)).toEqual({ kind: 'unsupported', os: 'macos', arch: 'x64' });
  });

  it('refuses a desktop profile without a record even if a runtime is installed', () => {
    const p = probe({ ...mac, mac: desktop, installed: [older.version] });
    expect(planInstall(local, p)).toEqual({ kind: 'desktop-closed' });
  });

  it('refuses a desktop profile when the recorded runtime is missing', () => {
    const p = probe({ ...mac, mac: desktop, recorded: older, installed: [local.version] });
    expect(planInstall(local, p)).toEqual({ kind: 'desktop-closed' });
  });

  it('preserves an incompatible link major for a desktop profile', () => {
    const p = probe({ ...mac, mac: desktop, recorded: { ...older, linkMajor: 2 } });
    expect(planInstall(local, p)).toEqual({ kind: 'incompatible', remote: older.version });
  });

  it('installs when nothing is recorded and the platform is supported', () => {
    expect(planInstall(local, probe())).toEqual({ kind: 'install', version: '1.4.0' });
  });

  it('attaches when the recorded version equals the local one (same link major)', () => {
    const p = probe({ recorded: { version: '1.4.0', linkMajor: 1 } });
    expect(planInstall(local, p)).toEqual({ kind: 'attach', version: '1.4.0' });
  });

  it('attaches to a newer recorded version and never downgrades', () => {
    const p = probe({ recorded: { version: '1.5.2', linkMajor: 1 } });
    expect(planInstall(local, p)).toEqual({ kind: 'attach', version: '1.5.2' });
  });

  it('upgrades when the recorded version is older (same link major)', () => {
    const p = probe({ recorded: { version: '1.3.9', linkMajor: 1 } });
    expect(planInstall(local, p)).toEqual({ kind: 'upgrade', version: '1.4.0', from: '1.3.9' });
  });

  it('a pre-release recorded version is older than its release', () => {
    const p = probe({ recorded: { version: '1.4.0-rc.1', linkMajor: 1 } });
    expect(planInstall(local, p)).toEqual({
      kind: 'upgrade',
      version: '1.4.0',
      from: '1.4.0-rc.1',
    });
  });

  it('is incompatible with a recorded server of another link major, newer or older', () => {
    expect(planInstall(local, probe({ recorded: { version: '2.0.0', linkMajor: 2 } }))).toEqual({
      kind: 'incompatible',
      remote: '2.0.0',
    });
    expect(planInstall(local, probe({ recorded: { version: '0.9.0', linkMajor: 0 } }))).toEqual({
      kind: 'incompatible',
      remote: '0.9.0',
    });
  });

  it.each([
    ['linux arm64', { os: 'linux' as const, arch: 'arm64' as const }],
    ['windows arm64', { os: 'windows' as const, arch: 'arm64' as const }],
    ['another os', { os: 'other' as const, arch: 'x64' as const }],
  ])('is unsupported on %s (RS-D9)', (_label, o) => {
    expect(planInstall(local, probe(o))).toEqual({ kind: 'unsupported', os: o.os, arch: o.arch });
  });

  it('plans for a windows x64 remote like a linux one', () => {
    expect(
      planInstall(local, probe({ os: 'windows', recorded: null, linger: null, kup: null })),
    ).toEqual({ kind: 'install', version: '1.4.0' });
  });

  it('unsupported wins over a recorded server on an arm64 box', () => {
    const p = probe({ arch: 'arm64', recorded: { version: '1.4.0', linkMajor: 1 } });
    expect(planInstall(local, p)).toEqual({ kind: 'unsupported', os: 'linux', arch: 'arm64' });
  });
});
