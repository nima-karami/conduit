import type { Meta, StoryObj } from '@storybook/react-vite';
import { LogoWaiting } from '../../../../packages/client/loading/loading';

const meta = {
  title: 'Primitives/Logo waiting',
  component: LogoWaiting,
  args: { label: 'Connecting' },
} satisfies Meta<typeof LogoWaiting>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Hold: Story = {};
export const Reduced: Story = { globals: { reduceMotion: 'on' } };
