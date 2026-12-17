import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { McpInstallRow } from '../../../webview/components/mcp-install-row';
import { agentSetupStatus } from '../../fixtures/agents';

const meta = {
  title: 'Components/Messages/McpInstallRow',
  component: McpInstallRow,
  parameters: { layout: 'centered' },

  args: {
    cli: 'codex',
    status: agentSetupStatus.clis[0],
    onAct: fn(async () => null),
    onRecheck: fn(),
  },
} satisfies Meta<typeof McpInstallRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Installed: Story = {};
export const Loading: Story = { args: { status: null } };
export const Rechecking: Story = { args: { checking: true } };
export const NotInstalled: Story = {
  args: {
    status: { ...meta.args.status, user: { ...meta.args.status.user, state: 'not-installed' } },
  },
};
export const Conflict: Story = {
  args: { status: { ...meta.args.status, user: { ...meta.args.status.user, state: 'conflict' } } },
};
export const Focused: Story = { args: { focusOnMount: true } };
