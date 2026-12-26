import type { Meta, StoryObj } from '@storybook/react-vite';

import { BarOutline } from '../../../../packages/client/shell/bar-menu';

const meta = {
  title: 'Primitives/BarOutline',
  component: BarOutline,
  decorators: [
    (Story) => (
      <div style={{ position: 'relative', width: 240, height: 120 }}>
        <Story />
      </div>
    ),
  ],
  parameters: { layout: 'centered' },
} satisfies Meta<typeof BarOutline>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Down: Story = {};
export const Up: Story = { args: { side: 'up' } };
