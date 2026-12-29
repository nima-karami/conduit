import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor } from 'storybook/test';
import { LevelWater } from '../../../../packages/client/loading/level-water';

const meta = {
  title: 'Primitives/Level water',
  component: LevelWater,
  args: { share: 0.4 },
  render: (args) => (
    <div className="treehead" style={{ width: 340 }}>
      <LevelWater {...args} />
      orchard
    </div>
  ),
} satisfies Meta<typeof LevelWater>;
export default meta;

type Story = StoryObj<typeof meta>;
const drawn: Story['play'] = async ({ canvasElement }) => {
  await waitFor(() =>
    expect(canvasElement.querySelector<HTMLCanvasElement>('canvas')?.style.opacity).toBe('1'),
  );
};
export const ShareKnown: Story = { play: drawn };
export const Rising: Story = { args: { share: 'rising' }, play: drawn };
export const NothingKnown: Story = { args: { share: null }, play: drawn };
export const NothingWaits: Story = { args: { share: undefined } };
