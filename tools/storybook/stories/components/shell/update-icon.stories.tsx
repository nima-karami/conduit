import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { UpdateIcon } from '../../../../../packages/client/shell/update-icon';

const meta = {
  title: 'Components/Shell/UpdateIcon',
  component: UpdateIcon,
  parameters: { layout: 'centered' },
  args: { status: { type: 'updateStatus', status: 'downloading', percent: 40 }, open: fn() },
} satisfies Meta<typeof UpdateIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Downloading: Story = {};
export const Ready: Story = { args: { status: { type: 'updateStatus', status: 'ready' } } };
