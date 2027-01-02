import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import type { SetupStatus } from '../../../../../packages/workspace/conduit-mcp/setup-types';
import { severalAgentsStatus } from '../../../fixtures/agents';
import { demoNetworkStore } from '../../../fixtures/network';
import { mcpBridge, openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings agents',
  parameters: { layout: 'fullscreen' },
  args: { network: demoNetworkStore('editor') },
} satisfies Meta<typeof App>;
export default meta;

const [codex, claude, cursor] = severalAgentsStatus.clis;
const status: SetupStatus = {
  ...severalAgentsStatus,
  clis: [
    claude,
    {
      ...codex,
      items: {
        ...codex.items,
        mcp: { ...codex.items.mcp, state: 'outdated' },
        hook: { ...codex.items.hook, state: 'other-conduit' },
      },
    },
    {
      ...cursor,
      cli: 'opencode',
      items: {
        ...cursor.items,
        mcp: { state: 'missing', path: '/demo/compass/.config/opencode/opencode.json' },
      },
    },
    { ...cursor, found: false },
  ],
  attention: [{ cli: 'codex', item: 'mcp', state: 'outdated' }],
};

const host = settingsHost({
  bridge: {
    ...mcpBridge,
    async config(op) {
      if (op.op === 'projectSetup.get') {
        return {
          ok: true,
          result: {
            op: 'projectSetup',
            rev: 'project-entries',
            projects: [
              { cli: 'claude', path: '~/work/shop' },
              { cli: 'codex', path: '~/work/infra' },
            ].map(({ cli, path }) => ({
              path,
              clis: [
                {
                  cli: cli === 'claude' ? 'claude' : 'codex',
                  found: true,
                  project: {
                    entries: [{ scope: 'project', state: 'ours', path: `${path}/.mcp.json` }],
                  },
                },
              ],
            })),
          },
        };
      }
      if (op.op === 'file.get') {
        return {
          ok: true,
          result: {
            op: 'file',
            file: 'agents',
            rev: 'agent-file',
            text: '[\n  { "id": "claude", "label": "Claude Code", "command": "claude" },\n  { "id": "codex", "label": "Codex", "command": "codex" }\n]',
          },
        };
      }
      return (
        mcpBridge?.config?.(op) ?? {
          ok: false,
          error: 'unavailable',
          message: 'Configuration unavailable.',
        }
      );
    },
    mcpSetup: {
      status: async () => status,
      plan: async () => ({
        id: 'setup-review',
        home: status.home,
        entries: [
          {
            cli: 'codex',
            item: 'mcp',
            action: 'update',
            path: codex.items.mcp.path,
            reason: 'outdated',
          },
          {
            cli: 'codex',
            item: 'hook',
            action: 'update',
            path: codex.items.hook.path,
            reason: 'other-conduit',
          },
          { cli: 'opencode', item: 'mcp', action: 'add', path: status.clis[2].items.mcp.path },
          { cli: 'opencode', item: 'hook', action: 'add', path: status.clis[2].items.hook.path },
        ],
        permissions: [],
      }),
      apply: async () => [],
    },
  },
});
const agents = openSettings(/^Agents(?: needs attention)?$/i);

export const Populated = screenStory('settings-agents/populated', {
  host,
  open: [agents],
  settled: '.settings__pane [data-setting="Project entries"]',
});

const showAllPrograms = async (page: HTMLElement) => {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: 'More agent setup actions' }));
  await userEvent.click(await ui.findByRole('menuitem', { name: 'Show all programs' }));
};

export const Review = screenStory('settings-agents/review', {
  host,
  open: [
    agents,
    showAllPrograms,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'Set up all' }));
    },
  ],
  settled: '.agent-setup-review__files',
});

export const File = screenStory('settings-agents/file', {
  host,
  open: [
    agents,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'agents.json' }));
    },
  ],
  settled: '#config-file-agents:not([disabled])',
});

const selectProgram = (name: string) => async (page: HTMLElement) => {
  const group = await within(page).findByRole('group', { name });
  await userEvent.click(await within(group).findByRole('button', { name: new RegExp(`^${name}`) }));
};

export const Codex = screenStory('settings-agents/codex', {
  host,
  open: [agents, showAllPrograms, selectProgram('Codex')],
  settled: '.agent-setup-details [data-setting="MCP entry"]',
});
export const Claude = screenStory('settings-agents/claude', {
  host,
  open: [agents, showAllPrograms, selectProgram('Claude Code')],
  settled: '.agent-setup-details [data-setting="Settings file"]',
});
export const OpenCode = screenStory('settings-agents/open-code', {
  host,
  open: [agents, showAllPrograms, selectProgram('OpenCode')],
  settled: '.agent-setup-details [data-setting="Settings file"]',
});
