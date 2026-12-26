import type { Meta, StoryObj } from '@storybook/react-vite';

import { LinesPending } from '../../../../packages/client/source-control/lines-pending';

const meta = {
  title: 'Primitives/LinesPending',
  component: LinesPending,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof LinesPending>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Counting: Story = {};
