import type { Meta, StoryObj } from '@storybook/react-vite';

import { HeaderDiffstat } from '../../../../packages/client/source-control/lines-pending';

const meta = {
  title: 'Primitives/HeaderDiffstat',
  component: HeaderDiffstat,
  parameters: { layout: 'centered' },

  args: { stat: { pending: false, added: 38, removed: 12 } },
} satisfies Meta<typeof HeaderDiffstat>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Mixed: Story = {};
export const Additions: Story = { args: { stat: { pending: false, added: 38, removed: 0 } } };
export const Deletions: Story = { args: { stat: { pending: false, added: 0, removed: 12 } } };
export const Pending: Story = { args: { stat: { pending: true } } };
export const NoChanges: Story = { args: { stat: { pending: false, added: 0, removed: 0 } } };
