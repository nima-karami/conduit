import type { Meta, StoryObj } from '@storybook/react-vite';
import { LoadBar } from '../../../../../packages/client/machines/load-bar';

const meta = {
  title: 'Components/Machines/LoadBar',
  component: LoadBar,
  parameters: { layout: 'centered' },
  args: { percent: 38, value: '38%' },
} satisfies Meta<typeof LoadBar>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Full: Story = { args: { percent: 94, value: '94%' } };
export const Memory: Story = { args: { percent: 47, value: '15 / 32 GB' } };
