import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentSetupDialog } from '../../../webview/components/agent-setup-dialog';
import { linkedMachine } from '../../fixtures/agents';

const meta = {
  title: 'Components/Agents/AgentSetupDialog',
  component: AgentSetupDialog,
  parameters: { layout: 'fullscreen' },

  args: {
    machine: linkedMachine,
    onSetMode: fn(async () => ({ ok: true as const, value: null })),
    onOpenPane: fn(async () => ({ sessionId: 'setup-orchard', error: null })),
    onRefresh: fn(async () => ({ agents: ['codex'], error: null })),
    onClose: fn(),
  },
} satisfies Meta<typeof AgentSetupDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FullMode: Story = {};
export const LightMode: Story = {
  args: { machine: { ...linkedMachine, mode: 'light', agents: [] } },
};
export const Disconnected: Story = { args: { machine: { ...linkedMachine, state: 'down' } } };
export const NoCliInstalled: Story = { args: { machine: { ...linkedMachine, agents: [] } } };
