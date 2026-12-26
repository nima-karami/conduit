import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CliScanEnv, detectAgentClis } from './shells';

const winEnv = (
  files: string[],
  pathDirs: string[],
  vars: Record<string, string> = {},
): CliScanEnv => {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    platform: 'win32',
    pathDirs,
    homeDir: 'C:\\Users\\u',
    env: vars,
    join: path.win32.join,
    isFile: (p) => set.has(p.toLowerCase()),
    isExecutable: () => false,
  };
};

const posixEnv = (exes: string[], pathDirs: string[]): CliScanEnv => {
  const set = new Set(exes);
  return {
    platform: 'linux',
    pathDirs,
    homeDir: '/home/u',
    env: {},
    join: path.posix.join,
    isFile: (p) => set.has(p),
    isExecutable: (p) => set.has(p),
  };
};

const commands = (env: CliScanEnv) =>
  Object.fromEntries(detectAgentClis(env).map((d) => [d.id, d.command]));

describe('detectAgentClis', () => {
  it('win32 prefers .exe over .cmd in the same dir', () => {
    const env = winEnv(['C:\\bin\\claude.cmd', 'C:\\bin\\claude.exe'], ['C:\\bin']);
    expect(commands(env)).toEqual({ 'cli:claude': 'C:\\bin\\claude.exe' });
  });

  it('win32 .cmd found when no .exe', () => {
    const env = winEnv(['C:\\npm\\codex.cmd'], ['C:\\npm']);
    expect(commands(env)).toEqual({ 'cli:codex': 'C:\\npm\\codex.cmd' });
  });

  it('win32 .bat found', () => {
    const env = winEnv(['C:\\b\\aider.bat'], ['C:\\b']);
    expect(commands(env)).toEqual({ 'cli:aider': 'C:\\b\\aider.bat' });
  });

  it('win32 claude.ps1 and extensionless claude are ignored', () => {
    const env = winEnv(['C:\\npm\\claude.ps1', 'C:\\npm\\claude'], ['C:\\npm']);
    expect(detectAgentClis(env)).toEqual([]);
  });

  it('win32 first PATH dir wins', () => {
    const env = winEnv(['C:\\b\\gemini.exe', 'C:\\a\\gemini.cmd'], ['C:\\a', 'C:\\b']);
    expect(commands(env)).toEqual({ 'cli:gemini': 'C:\\a\\gemini.cmd' });
  });

  it('posix bare name with X_OK', () => {
    const env = posixEnv(['/usr/bin/codex'], ['/usr/bin']);
    expect(commands(env)).toEqual({ 'cli:codex': '/usr/bin/codex' });
    const notExec: CliScanEnv = { ...env, isExecutable: () => false };
    expect(detectAgentClis(notExec)).toEqual([]);
  });

  it('posix ~/.local/bin probed even when not on PATH', () => {
    const env = posixEnv(['/home/u/.local/bin/claude', '/home/u/.bun/bin/opencode'], ['/usr/bin']);
    expect(commands(env)).toEqual({
      'cli:claude': '/home/u/.local/bin/claude',
      'cli:opencode': '/home/u/.bun/bin/opencode',
    });
  });

  const installed = [
    'C:\\Users\\u\\.local\\bin\\claude.exe',
    'C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
    'C:\\Users\\u\\AppData\\Local\\cursor-agent\\cursor-agent.cmd',
    'C:\\Users\\u\\AppData\\Roaming\\npm\\opencode.cmd',
  ];
  const vars = {
    USERPROFILE: 'C:\\Users\\u',
    LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
    APPDATA: 'C:\\Users\\u\\AppData\\Roaming',
  };

  it('win32 looks in the installers’ folders, whose PATH a running engine never got', () => {
    expect(Object.values(commands(winEnv(installed, [], vars)))).toEqual(installed);
  });

  it('win32 PATH comes before the installers’ folders', () => {
    const env = winEnv([...installed, 'C:\\mine\\claude.cmd'], ['C:\\mine'], vars);
    expect(commands(env)['cli:claude']).toBe('C:\\mine\\claude.cmd');
  });

  it('win32 takes no folder from a value that is not absolute (review S1)', () => {
    const env = winEnv(['rel\\.local\\bin\\claude.exe', '.local\\bin\\claude.exe'], [], {
      USERPROFILE: 'rel',
      LOCALAPPDATA: '',
    });
    expect(commands(env)).toEqual({});
  });

  it('ids cli:<name>, product name, args [], icon terminal, cwdStrategy workspaceFolder', () => {
    const env = winEnv(
      ['C:\\b\\claude.exe', 'C:\\b\\codex.exe', 'C:\\b\\cursor-agent.exe'],
      ['C:\\b'],
    );
    const defs = detectAgentClis(env);
    expect(defs.map((d) => d.id)).toEqual(['cli:claude', 'cli:codex', 'cli:cursor-agent']);
    expect(defs.map((d) => d.label)).toEqual(['Claude Code', 'Codex', 'Cursor']);
    expect(defs[2]).toEqual({
      id: 'cli:cursor-agent',
      label: 'Cursor',
      command: 'C:\\b\\cursor-agent.exe',
      args: [],
      icon: 'terminal',
      color: 'green',
      cwdStrategy: 'workspaceFolder',
    });
  });

  it('relative PATH entries are never probed (review S1)', () => {
    const win = winEnv(
      ['bin\\claude.exe', 'claude.cmd', 'C:\\b\\codex.exe'],
      ['bin', '.', 'C:\\b'],
    );
    expect(commands(win)).toEqual({ 'cli:codex': 'C:\\b\\codex.exe' });
    const posix = posixEnv(['node_modules/.bin/claude'], ['node_modules/.bin', '.']);
    expect(detectAgentClis(posix)).toEqual([]);
  });

  it('none found → []', () => {
    expect(detectAgentClis(winEnv([], ['C:\\a']))).toEqual([]);
    expect(detectAgentClis(posixEnv([], []))).toEqual([]);
  });
});
