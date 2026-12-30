import type { Meta, StoryObj } from '@storybook/react-vite';

import { HeaderTotals } from '../../../../packages/client/source-control/lines-pending';

const meta = {
  title: 'Primitives/HeaderTotals',
  component: HeaderTotals,
  parameters: { layout: 'centered' },
  args: { words: '12 changes · 2 repos', stat: { pending: false, added: 251, removed: 235 } },
} satisfies Meta<typeof HeaderTotals>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Counted: Story = {};
export const LinesUnread: Story = { args: { stat: { pending: true } } };
