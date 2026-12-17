import type { Meta, StoryObj } from '@storybook/react-vite';

import { AgentMark } from '../../../webview/components/session-card';

const meta = {
  title: 'Primitives/AgentMark',
  component: AgentMark,
  parameters: { layout: 'centered' },

  args: { state: 'idle' },
} satisfies Meta<typeof AgentMark>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Idle: Story = {};
export const Working: Story = { args: { state: 'working' } };
export const WorkingStill: Story = { args: { state: 'working', still: true } };
export const NeedsYou: Story = { args: { state: 'blocked' } };
export const Done: Story = { args: { state: 'done' } };
export const Stopped: Story = { args: { state: 'stopped' } };
