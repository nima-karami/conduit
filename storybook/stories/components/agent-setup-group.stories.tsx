import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentSetupGroup } from '../../../webview/components/agent-setup-group';
import { agentSetupStatus } from '../../fixtures/agents';

const meta = {
  title: 'Components/Agents/AgentSetupGroup',
  component: AgentSetupGroup,
  parameters: { layout: 'centered' },

  args: {
    setup: { status: agentSetupStatus, checking: false, failed: false, refresh: fn() },
    connected: true,
    spendFocus: fn(),
  },
} satisfies Meta<typeof AgentSetupGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Installed: Story = {};
export const Loading: Story = {
  args: { setup: { ...meta.args.setup, status: null, checking: true } },
};
export const Failed: Story = {
  args: { setup: { ...meta.args.setup, status: null, failed: true } },
};
export const Offline: Story = {
  args: { connected: false, setup: { ...meta.args.setup, status: null } },
};
