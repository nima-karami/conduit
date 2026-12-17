export type MachinePlatform =
  | { os: 'linux'; arch: 'x64'; pin: 'linux-x64'; node: 'linux' }
  | { os: 'windows'; arch: 'x64'; pin: 'win32-x64'; node: 'win32' }
  | { os: 'macos'; arch: 'arm64'; pin: 'darwin-arm64'; node: 'darwin' };

const PLATFORMS: readonly MachinePlatform[] = [
  { os: 'linux', arch: 'x64', pin: 'linux-x64', node: 'linux' },
  { os: 'windows', arch: 'x64', pin: 'win32-x64', node: 'win32' },
  { os: 'macos', arch: 'arm64', pin: 'darwin-arm64', node: 'darwin' },
];

export function machinePlatformOf(os: unknown, arch: unknown): MachinePlatform | null {
  return PLATFORMS.find((platform) => platform.os === os && platform.arch === arch) ?? null;
}
