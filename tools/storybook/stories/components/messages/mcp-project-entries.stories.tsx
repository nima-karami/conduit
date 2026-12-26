import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { McpProjectEntries } from '../../../../../packages/client/agent-setup/mcp-project-entries';
import type { McpInstallStatus } from '../../../../../packages/workspace/conduit-mcp/install-types';
import { agentSetupStatus } from '../../../fixtures/agents';
import { demoHome } from '../../../fixtures/base';

const installPath = `${demoHome}/.mcp.json`;
const status: McpInstallStatus = {
  clis: [
    {
      ...agentSetupStatus.clis[0],
      cli: 'claude',
      project: {
        entries: [
          { scope: 'project', state: 'ours', path: installPath },
          { scope: 'local', state: 'conflict', path: `${demoHome}/.claude/settings.local.json` },
        ],
        installable: true,
        installPath,
      },
    },
  ],
};
const meta = {
  title: 'Components/Messages/McpProjectEntries',
  component: McpProjectEntries,
  parameters: { layout: 'centered' },

  args: { status, projectPath: demoHome, onAct: fn(async () => null) },
} satisfies Meta<typeof McpProjectEntries>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InstalledAndConflicting: Story = {};
export const InstallableEmpty: Story = {
  args: {
    status: {
      clis: [{ ...status.clis[0], project: { entries: [], installable: true, installPath } }],
    },
  },
};
export const Unavailable: Story = { args: { status: null } };
