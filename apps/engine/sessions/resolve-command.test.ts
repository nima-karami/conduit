import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCommand, withProgramDirs } from './shells';

// The PATH walk probes the real (host) file system, so the dir is joined natively; the platform
// argument only picks the extension probe, which is what these cases pin.
let dir: string;
let savedPath: string | undefined;

const touch = (name: string): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, '');
  return p;
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resolve-command-'));
  savedPath = process.env.PATH;
  process.env.PATH = dir;
  // A developer's Windows box has real programs in these.
  for (const name of ['USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) vi.stubEnv(name, '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.PATH = savedPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('resolveCommand', () => {
  it('win32 bare name prefers .exe over .cmd', () => {
    touch('claude.cmd');
    const exe = touch('claude.exe');
    expect(resolveCommand('claude', 'win32')).toBe(exe);
  });

  it('win32 only .cmd present → the .cmd', () => {
    const cmd = touch('claude.cmd');
    expect(resolveCommand('claude', 'win32')).toBe(cmd);
  });

  it('absolute existing path → itself', () => {
    const p = touch('claude.bat');
    expect(resolveCommand(p, 'win32')).toBe(p);
  });

  it('a relative PATH entry is never searched, even one that exists from the cwd (review S1)', () => {
    fs.mkdirSync(path.join(dir, 'rel'));
    touch(path.join('rel', 'claude.cmd'));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      process.env.PATH = 'rel';
      expect(resolveCommand('claude', 'win32')).toBeUndefined();
      expect(resolveCommand('claude.cmd', 'win32')).toBeUndefined();
    } finally {
      process.chdir(cwd);
    }
  });

  it('a relative path with a separator → undefined even when it exists (review S2)', () => {
    touch('x.cmd');
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(resolveCommand(`.${path.sep}x.cmd`, 'win32')).toBeUndefined();
    } finally {
      process.chdir(cwd);
    }
  });

  it('win32 finds an installer’s folder after PATH', () => {
    const local = path.join(dir, 'local');
    vi.stubEnv('LOCALAPPDATA', local);
    fs.mkdirSync(path.join(local, 'cursor-agent'), { recursive: true });
    const late = touch(path.join('local', 'cursor-agent', 'cursor-agent.cmd'));
    expect(resolveCommand('cursor-agent', 'win32')).toBe(late);
    expect(resolveCommand('cursor-agent.cmd', 'win32')).toBe(late);
    const first = touch('cursor-agent.cmd');
    expect(resolveCommand('cursor-agent', 'win32')).toBe(first);
  });

  it('posix finds a program in the user’s own bin after PATH', () => {
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, path.join(dir, 'home'));
    const own = path.join(dir, 'home', '.local', 'bin');
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, 'conduit-probe'), '');
    expect(resolveCommand('conduit-probe', 'linux')).toBe(path.join(own, 'conduit-probe'));
    const onPath = touch('conduit-probe');
    expect(resolveCommand('conduit-probe', 'linux')).toBe(onPath);
  });

  it('a win32 terminal gets those folders at the end of the PATH it already has', () => {
    const env = {
      Path: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\A B',
      LOCALAPPDATA: 'C:\\Users\\A B\\AppData\\Local',
      APPDATA: 'C:\\Users\\A B\\AppData\\Roaming',
    };
    expect(withProgramDirs(env, 'win32').Path).toBe(
      [
        'C:\\Windows',
        'C:\\Users\\A B\\.local\\bin',
        'C:\\Users\\A B\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
        'C:\\Users\\A B\\AppData\\Local\\cursor-agent',
        'C:\\Users\\A B\\AppData\\Roaming\\npm',
      ].join(';'),
    );
    expect(withProgramDirs(env, 'linux')).toEqual(env);
    // A PATH of only these would replace the one the pane gets from the system.
    expect(withProgramDirs({ USERPROFILE: env.USERPROFILE }, 'win32')).toEqual({
      USERPROFILE: env.USERPROFILE,
    });
  });

  it('not found → undefined', () => {
    touch('claude.cmd');
    expect(resolveCommand('codex', 'win32')).toBeUndefined();
    expect(resolveCommand(path.join(dir, 'gone.exe'), 'win32')).toBeUndefined();
  });
});
