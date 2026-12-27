import type { Meta, StoryObj } from '@storybook/react-vite';
import { DropMark } from '../../../../packages/client/loading/loading';

const meta = {
  title: 'Primitives/Drop mark',
  component: DropMark,
  render: (args) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <DropMark {...args} />
      Saving
    </span>
  ),
} satisfies Meta<typeof DropMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};
export const Reduced: Story = { globals: { reduceMotion: 'on' } };
