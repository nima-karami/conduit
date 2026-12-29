// @vitest-environment jsdom
import '../components/loading-dom.testing';
import type {
  ProjectSetupRequest,
  ProjectSetupResult,
} from '@conduit/workspace/conduit-mcp/setup-types';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AgentCli,
  CliInstallStatus,
  McpInstallStatus,
  ProjectInstall,
} from '../../workspace/conduit-mcp/install-types';
import { MCP_STR } from '../messages/conduit-mcp-strings';
import { McpProjectEntries } from './mcp-project-entries';

vi.mock('../bridge', () => ({ isHosted: false, logToHost: vi.fn() }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLDivElement;
afterEach(async () => {
  const current = root;
  root = null;
  if (current) await act(async () => current.unmount());
  host?.remove();
  vi.clearAllMocks();
});

const ROOT = '/work/app';
type Act = (req: ProjectSetupRequest) => Promise<ProjectSetupResult | null>;

const cliStatus = (cli: AgentCli, project: ProjectInstall | null): CliInstallStatus => ({
  cli,
  found: true,
  user: { state: 'installed', path: `/home/ada/${cli}` },
  project,
});
const none = (cli: AgentCli): ProjectInstall =>
  cli === 'cursor'
    ? { entries: [], installable: false, installPath: null }
    : { entries: [], installable: true, installPath: `${ROOT}/${cli}.cfg` };
const allNone = (): McpInstallStatus => ({
  clis: (['claude', 'codex', 'cursor', 'opencode'] as const).map((c) => cliStatus(c, none(c))),
});

async function mount(status: McpInstallStatus | null, onAct: Act = vi.fn<Act>(async () => null)) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(<McpProjectEntries status={status} projectPath={ROOT} onAct={onAct} />),
  );
}

const byName = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );

describe('McpProjectEntries', () => {
  it('none found shows the commit warning and Install for this project (not for Cursor)', async () => {
    const onAct = vi.fn<Act>(async () => null);
    await mount(allNone(), onAct);
    expect(host.textContent).toContain(MCP_STR.install.projectNone);
    expect(host.textContent?.split(MCP_STR.install.projectWarn)).toHaveLength(2);
    expect(host.textContent).toContain('claude.cfg');
    expect(host.textContent).not.toContain(`${ROOT}/claude.cfg`);
    expect(byName(MCP_STR.install.installProjectAria('claude'))).toBeDefined();
    expect(byName(MCP_STR.install.installProjectAria('codex'))).toBeDefined();
    expect(byName(MCP_STR.install.installProjectAria('opencode'))).toBeDefined();
    expect(byName(MCP_STR.install.installProjectAria('cursor'))).toBeUndefined();
    await act(async () => byName(MCP_STR.install.installProjectAria('codex'))?.click());
    expect(onAct).toHaveBeenCalledWith({
      cli: 'codex',
      action: 'install',
      path: ROOT,
    });
  });

  it('Remove only for ours/other-conduit, with entryScope', async () => {
    const onAct = vi.fn<Act>(async () => null);
    const status: McpInstallStatus = {
      clis: [
        cliStatus('claude', {
          entries: [
            { scope: 'local', state: 'ours', path: '/home/ada/.claude.json' },
            { scope: 'project', state: 'conflict', path: `${ROOT}/.mcp.json` },
          ],
          installable: false,
          installPath: null,
        }),
        cliStatus('codex', {
          entries: [
            { scope: 'project', state: 'other-conduit', path: `${ROOT}/.codex/config.toml` },
          ],
          installable: false,
          installPath: null,
        }),
        cliStatus('cursor', none('cursor')),
        cliStatus('opencode', {
          entries: [{ scope: 'project', state: 'error', path: `${ROOT}/opencode.json` }],
          installable: false,
          installPath: null,
        }),
      ],
    };
    await mount(status, onAct);
    expect(host.textContent).not.toContain(MCP_STR.install.projectNone);
    expect(host.textContent).toContain(MCP_STR.install.projectState.conflict);
    expect(host.textContent).toContain(`${ROOT}/opencode.json`);
    const removes = [...host.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(removes).toEqual([
      MCP_STR.install.removeAria('claude', 'local'),
      MCP_STR.install.removeAria('codex', 'project'),
    ]);
    await act(async () => byName(MCP_STR.install.removeAria('claude', 'local'))?.click());
    expect(onAct).toHaveBeenCalledWith({
      cli: 'claude',
      action: 'remove',
      path: ROOT,
      entryScope: 'local',
    });
  });

  it('Codex row carries the trusted-project note', async () => {
    await mount(allNone());
    const codex = [...host.querySelectorAll('.mcp-project__cli')].find((el) =>
      el.textContent?.includes('Codex'),
    );
    expect(codex?.textContent).toContain(MCP_STR.install.codexTrustNote);
    expect(host.textContent?.split(MCP_STR.install.codexTrustNote)).toHaveLength(2);
  });

  it('failed action shows actionFailed for that file', async () => {
    const onAct = vi.fn<Act>(async (req) => ({
      ok: false,
      status: cliStatus(req.cli, none(req.cli)),
      code: 'EACCES',
    }));
    await mount(allNone(), onAct);
    await act(async () => byName(MCP_STR.install.installProjectAria('opencode'))?.click());
    expect(host.textContent).toContain(
      MCP_STR.install.actionFailed(`${ROOT}/opencode.cfg`, 'EACCES'),
    );
  });

  it('names scopes with the localisable labels, never the raw key', () => {
    const S = MCP_STR.install;
    expect(S.removeAria('claude', 'local')).toContain(S.projectScope.local);
    expect(S.removeAria('claude', 'local')).not.toContain('local');
    expect(S.shadowed('project')).toContain(S.projectScope.project);
    expect(S.shadowed('project')).not.toContain('project entry');
  });

  it('a rejected act reads as plain copy with the code only in a title', async () => {
    await mount(
      allNone(),
      vi.fn<Act>(async () => ({ ok: false, code: 'EINVAL' })),
    );
    await act(async () => byName(MCP_STR.install.installProjectAria('codex'))?.click());
    expect(host.textContent).not.toContain('EINVAL');
    expect(host.querySelector('[title="EINVAL"]')).not.toBeNull();
  });

  it('renders nothing while checking or without a project answer', async () => {
    await mount(null);
    expect(host.textContent).toBe('');
    await act(async () => root?.unmount());
    root = null;
    await mount({ clis: allNone().clis.map((c) => ({ ...c, project: null })) });
    expect(host.textContent).toBe('');
  });
});

describe('McpProjectEntries short paths', () => {
  it('shortens Windows paths relative to the project too', async () => {
    const win = String.raw`C:\work\app`;
    const status: McpInstallStatus = {
      clis: [
        cliStatus('claude', {
          entries: [],
          installable: true,
          installPath: `${win}${String.raw`\.codex\config.toml`}`,
        }),
      ],
    };
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root?.render(
        <McpProjectEntries status={status} projectPath={win} onAct={async () => null} />,
      ),
    );
    expect(host.querySelector('.mcp-project__path')?.textContent).toBe(
      String.raw`.codex\config.toml`,
    );
  });
});
