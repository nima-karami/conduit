import type { Meta, StoryObj } from '@storybook/react-vite';
import { MachineMark } from '../../../../../packages/client/machines/machine-mark';

const meta = {
  title: 'Components/Machines/MachineMark',
  component: MachineMark,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof MachineMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Computer: Story = { args: { form: 'full' } };
export const Server: Story = { args: { form: 'lite' } };
export const Locked: Story = { args: { locked: true } };
