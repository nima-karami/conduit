import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { AutoSaveDelayField } from '../../../../packages/client/settings/auto-save-delay-field';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/AutoSaveDelayField',
  component: AutoSaveDelayField,
  parameters: { layout: 'centered' },
  render: controlled(AutoSaveDelayField, { value: 'value', onChange: 'onCommit' }),
  args: { value: 1000, onCommit: fn() },
} satisfies Meta<typeof AutoSaveDelayField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const InvalidDraft: Story = {
  play: async ({ canvas }) => {
    await userEvent.clear(canvas.getByRole('spinbutton'));
    await userEvent.type(canvas.getByRole('spinbutton'), '0');
  },
};
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('spinbutton').focus();
  },
};
