import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isDenied as checkPath, isEnginePathDenied, protectProfile } from './fs-deny';

const isDenied = (path: string, fold?: boolean, profile = '/actual-profile') =>
  checkPath(path, fold, profile);
it('protects every live Engine profile including a nonstandard directory', () => {
  const stop = protectProfile('/special');
  try {
    expect(isEnginePathDenied('/special/cache/user')).toBe(true);
    expect(isEnginePathDenied('/special-other/cache/user')).toBe(false);
  } finally {
    stop();
  }
});
// The deny-list is B's own, fixed and applied before any read (spec 5.3). Windows spellings are
// matched case-insensitively and separator-blind, POSIX paths exactly as given.

describe('isDenied', () => {
  it('refuses every deny-list entry', () => {
    const denied = [
      '/home/u/.ssh/id_rsa',
      '/home/u/proj/a/.gnupg/x',
      '/home/u/proj/.claude/settings.json',
      '/home/u/.claude.json',
      '/home/u/.codex/auth.json',
      '/home/u/proj/.cursor/x',
      '/home/u/.config/opencode/x',
      '/home/u/proj/.env',
      '/home/u/proj/.env.local',
      '/home/u/proj/.git/config',
      '/home/u/proj/.git',
      '/home/u/proj/sub/.git/objects/info/alternates',
      'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Credentials\\x',
    ];
    for (const p of denied) expect(isDenied(p), p).toBe(true);
  });

  it('leaves ordinary files and near-miss names alone', () => {
    const allowed = [
      '/home/u/proj/readme.md',
      '/home/u/proj/sshd.md',
      '/home/u/proj/my.env.md',
      '/home/u/proj/config/opencode.json',
      'C:\\Users\\u\\proj\\notes.txt',
    ];
    for (const p of allowed) expect(isDenied(p), p).toBe(false);
  });

  it('matches Windows spellings case-insensitively', () => {
    expect(isDenied('C:\\Users\\U\\APPDATA\\roaming\\microsoft\\CREDENTIALS\\x')).toBe(true);
    expect(isDenied('C:/Users/u/.SSH/id')).toBe(true);
  });

  it('folds case when asked', () => {
    expect(isDenied('/Users/u/p/.ENV', true)).toBe(true);
    expect(isDenied('/Users/u/p/.SSH/id', true)).toBe(true);
  });

  it.each([
    ['darwin', '/Users/u/.ssh', true],
    ['linux', '/home/u/.ssh', false],
    ['win32', 'C:/Users/u/.ssh', true],
    ['win32', '/home/u/.ssh', false],
  ])('uses the filesystem default on %s', (platform, path, denied) => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    if (descriptor === undefined) throw new Error('process.platform has no descriptor');
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      expect(isDenied(path.replace('.ssh', '.SSH'))).toBe(denied);
      expect(isDenied(path.replace('.ssh', '.ſsh'))).toBe(denied);
      expect(isDenied(path.replace('.ssh', '.ßh'))).toBe(denied);
      expect(isDenied(path)).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });

  it('matches POSIX names exactly', () => {
    expect(isDenied('/home/u/proj/.SSH/id', false)).toBe(false);
  });
});

it.each([
  '.npmrc',
  '.netrc',
  '.pypirc',
  'client.pem',
  'client.key',
  '.aws/credentials',
  '.azure/tokens',
  '.kube/config',
  '.docker/config.json',
  '.config/gcloud/credentials',
  '.config/gh/hosts.yml',
  '.config/Conduit/network',
  'Library/Application Support/Conduit/network',
  'AppData/Roaming/Conduit/network',
  '.conduit/network/device/device.json',
])('filters network credentials at %s', (path) => {
  for (const entry of [path.toLowerCase(), path.toUpperCase()]) {
    expect(isDenied('/work/' + entry)).toBe(true);
    expect(isDenied('C:\\work\\' + entry.replaceAll('/', '\\'))).toBe(true);
  }
});
it('excludes an explicitly located Conduit profile without hiding neighbouring projects', () => {
  expect(isDenied('/work/profile/network/private', false, '/work/profile')).toBe(true);
  expect(isDenied('/work/profile-new/public', false, '/work/profile')).toBe(false);
  expect(isDenied('/work/conduit/package.json')).toBe(false);
});

it.each([
  '.config/Conduit (dev)',
  'AppData/Local/Conduit',
  'AppData/Roaming/Conduit (dev)',
  '.local/share/conduit',
  'Library/Application Support/Conduit (dev)',
])('protects %s', (dir) => {
  expect(isDenied('/home/user/' + dir + '/network/device/device.json', false, '/custom')).toBe(
    true,
  );
});
it.each([
  '.npmrc::$DATA',
  'a.pem::$DATA',
  'id_rsa',
  'id_ed25519.pub',
  'network/device/device.json',
  'auth.json',
])('protects %s including Windows alternate streams', (path) => {
  expect(isDenied('C:/Users/u/' + path, true, 'C:/custom')).toBe(true);
});
it('allows project .conduit files outside the private profile', () => {
  expect(isDenied('/project/.conduit/review-notes.json', false, '/private')).toBe(false);
});
it('protects the physical location behind a linked profile', () => {
  // macOS reaches its temp folder through a link of its own.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'profile-')));
  try {
    const link = join(dir, 'link'),
      real = join(dir, 'real');
    mkdirSync(real);
    symlinkSync(real, link, 'junction');
    const stop = protectProfile(link);
    try {
      for (const root of [link, real]) {
        const secret = join(root, 'server.secret');
        expect(checkPath(secret, false, link)).toBe(true);
        expect(isEnginePathDenied(secret)).toBe(true);
      }
    } finally {
      stop();
    }
    expect(isEnginePathDenied(join(real, 'server.secret'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('allows colons in POSIX names and rejects Windows alternate streams', () => {
  expect(isDenied('/project/12:00.log', false)).toBe(false);
  expect(isDenied('/project/12:00.log', true)).toBe(false);
  expect(isDenied('C:/project/12:00.log', true)).toBe(true);
  expect(isDenied('//host/share/file:stream', true)).toBe(true);
});
