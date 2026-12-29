import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { Awaited } from '../../../../packages/client/loading/loading';

const meta = {
  title: 'Primitives/Awaited',
  component: Awaited,
  args: { ready: false, label: 'Loading changes', children: <p>Three changes</p> },
} satisfies Meta<typeof Awaited>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Waiting: Story = {
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('Loading changes', undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
  },
};
export const Ready: Story = { args: { ready: true } };
