import type { AgentCli } from '@conduit/workspace/conduit-mcp/install-types';
import type { AgentSetupStep, MachineOs } from '@conduit/workspace/contracts/machines';

// The one table of the commands that install and sign in an agent CLI (spec F2, RS-D12). Each is a
// constant: no user text is spliced in, so there is nothing to quote.

const LINUX: Record<AgentCli, Record<AgentSetupStep, string>> = {
  claude: {
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    login: 'claude',
  },
  codex: {
    // The Linux installer for Codex is npm; a box without npm shows npm's own error (plan Decisions).
    install: 'npm install -g --prefix "$HOME/.local" @openai/codex',
    login: 'codex login --device-auth',
  },
  cursor: {
    install: 'curl https://cursor.com/install -fsS | bash',
    login: 'cursor-agent login',
  },
  opencode: {
    install: 'curl -fsSL https://opencode.ai/install | bash',
    login: 'opencode auth login',
  },
};

const MACOS: typeof LINUX = {
  ...LINUX,
  codex: {
    ...LINUX.codex,
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
  },
};

// Each is the vendor's own line, run on a clean Windows.
const WINDOWS_SCRIPT: Record<Exclude<AgentCli, 'opencode'>, string> = {
  claude: 'irm https://claude.ai/install.ps1 | iex',
  codex: 'irm https://chatgpt.com/codex/install.ps1 | iex',
  cursor: "irm 'https://cursor.com/install?win32=true' | iex",
};
// The person's shell may be cmd or Git Bash, and an install script is PowerShell's.
const powershell = (script: string) =>
  `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`;
const WINDOWS_INSTALL: Record<AgentCli, string> = {
  claude: powershell(WINDOWS_SCRIPT.claude),
  codex: powershell(WINDOWS_SCRIPT.codex),
  cursor: powershell(WINDOWS_SCRIPT.cursor),
  // By its full name: PowerShell would pick npm.ps1, which a stock Windows refuses to run.
  opencode: 'npm.cmd install -g opencode-ai',
};

type FileOf = (program: string) => string | undefined;

// WHY: PowerShell picks a program's .ps1 over its .cmd, which a stock Windows refuses to run, and
// Git Bash finds a .cmd only by its full name.
function byFileName(line: string, fileOf: FileOf): string {
  const [program = '', ...rest] = line.split(' ');
  const extension =
    fileOf(program)
      ?.match(/\.(cmd|bat)$/i)?.[0]
      .toLowerCase() ?? '';
  return [program + extension, ...rest].join(' ');
}

/** The command for a person to read and run in their own shell. Every program has one on every
 *  system, so a pane never offers a button that can only fail. */
export function setupLine(
  cli: AgentCli,
  os: MachineOs,
  step: AgentSetupStep,
  fileOf: FileOf,
): string {
  if (os !== 'windows') return (os === 'macos' ? MACOS : LINUX)[cli][step];
  return step === 'install' ? WINDOWS_INSTALL[cli] : byFileName(LINUX[cli].login, fileOf);
}
