import type { Meta, StoryObj } from '@storybook/react-vite';
import { AgentsToo } from '../../../../../packages/client/sharing/resource-glyph';

const meta = {
  title: 'Components/Sharing/AgentsToo',
  component: AgentsToo,
  args: { person: 'Sam', held: { level: 'control', agents: 'control' } },
} satisfies Meta<typeof AgentsToo>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TheSame: Story = { args: { held: { level: 'control', agents: 'control' } } };
export const Less: Story = { args: { held: { level: 'control', agents: 'view' } } };
