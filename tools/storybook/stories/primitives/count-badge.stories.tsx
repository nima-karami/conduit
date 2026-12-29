import type { Meta, StoryObj } from '@storybook/react-vite';
import { Bell } from 'lucide-react';
import { Counted } from '../../../../packages/client/components/count-badge';

const meta = {
  title: 'Primitives/CountBadge',
  component: Counted,
  parameters: { layout: 'centered' },
  args: { count: 3, children: <Bell size={16} aria-hidden /> },
} satisfies Meta<typeof Counted>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Urgent: Story = { args: { urgent: true } };
export const OverNinetyNine: Story = { args: { count: 140 } };
export const Nothing: Story = { args: { count: 0 } };
