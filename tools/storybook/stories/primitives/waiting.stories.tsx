import type { Meta, StoryObj } from '@storybook/react-vite';
import { Waiting } from '../../../../packages/client/loading/loading';

const meta = {
  title: 'Primitives/Waiting',
  component: Waiting,
  args: { kind: 'code', label: 'Loading file' },
  render: (args) => (
    <div style={{ display: 'flex', width: 480, height: 320 }}>
      <Waiting {...args} />
    </div>
  ),
} satisfies Meta<typeof Waiting>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Hold: Story = {};

/** In a box that is as high as its content, the look holds its own room. */
export const WithRoom: Story = {
  args: { kind: 'rows', room: 160 },
  render: (args) => (
    <div style={{ width: 480 }}>
      <Waiting {...args} />
    </div>
  ),
};
