import { describe, expect, it } from 'vitest';
import { machinePlatformOf } from '../../src/network/machine-platform';

describe('machinePlatformOf', () => {
  it.each([
    ['linux', 'x64', 'linux-x64', 'linux'],
    ['windows', 'x64', 'win32-x64', 'win32'],
    ['macos', 'arm64', 'darwin-arm64', 'darwin'],
  ])('resolves %s %s to its runtime platform', (os, arch, pin, node) => {
    expect(machinePlatformOf(os, arch)).toEqual({ os, arch, pin, node });
  });

  it.each([
    ['macos', 'x64'],
    ['linux', 'arm64'],
    ['windows', 'arm64'],
    ['darwin', 'arm64'],
    [null, 'x64'],
  ])('refuses unsupported pair %s %s', (os, arch) => {
    expect(machinePlatformOf(os, arch)).toBeNull();
  });
});
