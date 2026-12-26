import type { Meta, StoryObj } from '@storybook/react-vite';

import { TravellingRow } from '../../../../packages/client/dashboard/agents/travelling-row';

const meta = {
  title: 'Primitives/TravellingRow',
  component: TravellingRow,
  args: { agent: 'checkout', children: 'Checkout refactor' },
} satisfies Meta<typeof TravellingRow>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Row: Story = {};
