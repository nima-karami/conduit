import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ViewSwitch } from '../../../../../packages/client/shell/view-switch';

const meta = {
  title: 'Components/Shell/ViewSwitch',
  component: ViewSwitch,
  parameters: { layout: 'centered' },
  args: { view: 'dashboard', show: fn() },
} satisfies Meta<typeof ViewSwitch>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OnDashboard: Story = {};
export const OnEditor: Story = { args: { view: 'editor' } };
