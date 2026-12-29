import type { Meta, StoryObj } from '@storybook/react-vite';
import { IconWorking } from '../../../../packages/client/loading/loading';

const meta = {
  title: 'Primitives/Drop mark',
  component: IconWorking,
  render: (args) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <IconWorking {...args} />
      Saving
    </span>
  ),
} satisfies Meta<typeof IconWorking>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};
export const Reduced: Story = { globals: { reduceMotion: 'on' } };
