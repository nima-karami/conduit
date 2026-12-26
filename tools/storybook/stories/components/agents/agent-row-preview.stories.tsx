import type { Meta, StoryObj } from '@storybook/react-vite';
import { AgentRowPreview } from '../../../../../packages/client/sessions/session-card';

const meta = {
  title: 'Components/Agents/AgentRowPreview',
  component: AgentRowPreview,
  parameters: { layout: 'centered' },

  args: {},
} satisfies Meta<typeof AgentRowPreview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Example: Story = {};
