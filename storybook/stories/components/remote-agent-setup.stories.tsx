import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RemoteAgentSetup } from '../../../webview/components/agent-setup-group';
import type { SettingsTarget } from '../../../webview/settings-target';
import { agentSetupStatus, previewMachine } from '../../fixtures/agents';

const meta = {
  title: 'Components/Agents/RemoteAgentSetup',
  component: RemoteAgentSetup,
  parameters: { layout: 'centered' },

  args: {
    machineId: previewMachine.id,
    connected: true,
    config: fn<SettingsTarget['config']>(async () => ({
      ok: true,
      result: { op: 'setup', rev: 'demo-revision', status: agentSetupStatus },
    })),
  },
} satisfies Meta<typeof RemoteAgentSetup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Linked: Story = {};
export const Offline: Story = { args: { connected: false } };
export const Loading: Story = {
  args: { config: fn<SettingsTarget['config']>(() => new Promise<never>(() => {})) },
};
