import type { Meta, StoryObj } from '@storybook/react-vite';
import { StatusMessage } from '../../../../packages/ui/status-message';

const meta = {
  title: 'Primitives/StatusMessage',
  component: StatusMessage,
  parameters: { layout: 'centered' },
  args: { children: 'Connecting to the workspace…' },
} satisfies Meta<typeof StatusMessage>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Connecting: Story = {};
export const Connected: Story = { args: { children: 'Workspace connected.' } };
