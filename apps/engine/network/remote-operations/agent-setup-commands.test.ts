import { describe, expect, it } from 'vitest';
import { setupLine } from './agent-setup-commands';

describe('setupLine', () => {
  const nothing = () => undefined;

  it('is the bare command, for a person to read and run themselves', () => {
    expect(setupLine('claude', 'linux', 'install', nothing)).toBe(
      'curl -fsSL https://claude.ai/install.sh | bash',
    );
    expect(setupLine('codex', 'macos', 'login', nothing)).toBe('codex login --device-auth');
    expect(setupLine('claude', 'windows', 'login', nothing)).toBe('claude');
  });

  it('installs on Windows with lines cmd, PowerShell and Git Bash all take', () => {
    const ps = 'powershell -NoProfile -ExecutionPolicy Bypass -Command';
    expect(
      (['claude', 'codex', 'cursor', 'opencode'] as const).map((cli) =>
        setupLine(cli, 'windows', 'install', nothing),
      ),
    ).toEqual([
      `${ps} "irm https://claude.ai/install.ps1 | iex"`,
      `${ps} "irm https://chatgpt.com/codex/install.ps1 | iex"`,
      `${ps} "irm 'https://cursor.com/install?win32=true' | iex"`,
      'npm.cmd install -g opencode-ai',
    ]);
  });

  it('signs in on Windows by the .cmd file where the program is one', () => {
    const at = (name: string) =>
      ({
        'cursor-agent': 'C:\\Users\\A B\\AppData\\Local\\cursor-agent\\cursor-agent.CMD',
        opencode: 'C:\\Users\\A B\\AppData\\Roaming\\npm\\opencode.cmd',
        codex: 'C:\\Users\\A B\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
      })[name];
    expect(setupLine('cursor', 'windows', 'login', at)).toBe('cursor-agent.cmd login');
    expect(setupLine('opencode', 'windows', 'login', at)).toBe('opencode.cmd auth login');
    expect(setupLine('codex', 'windows', 'login', at)).toBe('codex login --device-auth');
    expect(setupLine('cursor', 'linux', 'login', at)).toBe('cursor-agent login');
  });
});
