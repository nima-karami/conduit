import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { SelectField } from '../../../webview/components/select-field';
import { LONG_TEXT } from '../../fixtures/base';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/SelectField',
  component: SelectField,
  parameters: { layout: 'centered' },
  render: controlled(SelectField, { value: 'value', onChange: 'onChange' }),
  args: {
    ariaLabel: 'Editor font',
    value: 'plex',
    options: [
      { value: 'plex', label: 'IBM Plex Mono', detail: 'Default' },
      { value: 'jetbrains', label: 'JetBrains Mono', group: 'Other fonts' },
    ],
    onChange: fn(),
  },
} satisfies Meta<typeof SelectField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Editor font' }));
  },
};
export const Disabled: Story = { args: { disabled: true } };
export const Empty: Story = { args: { options: [], value: '' } };
export const LongOption: Story = {
  ...Open,
  args: { options: [{ value: 'plex', label: LONG_TEXT }] },
};
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('button', { name: 'Editor font' }).focus();
  },
};
