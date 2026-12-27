import type { SetupStatus } from '../../../packages/workspace/conduit-mcp/setup-types';

export const previewMachine = {
  id: 'orchard-preview',
  name: 'Orchard preview',
  agents: [{ id: 'codex', label: 'Codex' }],
};

export const orchardPath = '/demo/orchard-preview';

export const agentSetupStatus: SetupStatus = {
  home: { path: '/demo/compass', prefix: '~' },
  clis: [
    {
      cli: 'codex',
      found: true,
      user: { state: 'installed', path: '/demo/compass/.codex/config.toml' },
      project: null,
      items: {
        mcp: { state: 'current', path: '/demo/compass/.codex/config.toml' },
        skill: { state: 'unsupported', path: '' },
        hook: { state: 'missing', path: '/demo/compass/.codex/hooks.json' },
      },
    },
  ],
  attention: [{ cli: 'codex', item: 'hook', state: 'missing' }],
};

const [codexSetup] = agentSetupStatus.clis;
export const severalAgentsStatus: SetupStatus = {
  ...agentSetupStatus,
  clis: [
    codexSetup,
    {
      ...codexSetup,
      cli: 'claude',
      items: {
        ...codexSetup.items,
        mcp: { state: 'current', path: '/demo/compass/.claude.json' },
        hook: { state: 'current', path: '/demo/compass/.claude/settings.json' },
      },
    },
    {
      ...codexSetup,
      cli: 'cursor',
      items: {
        ...codexSetup.items,
        mcp: { state: 'missing', path: '/demo/compass/.cursor/mcp.json' },
        hook: { state: 'unsupported', path: '' },
      },
    },
  ],
};
