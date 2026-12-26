import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Toggle } from '../../../../packages/client/components/toggle';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/Toggle',
  component: Toggle,
  parameters: { layout: 'centered' },
  render: controlled(Toggle, { value: 'value', onChange: 'onChange' }),
  args: { value: false, ariaLabel: 'Restore previous session', onChange: fn() },
} satisfies Meta<typeof Toggle>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Off: Story = {};
export const On: Story = { args: { value: true } };
export const Disabled: Story = { args: { disabled: true } };
export const DisabledOn: Story = { args: { disabled: true, value: true } };
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('switch').focus();
  },
};
