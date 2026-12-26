import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, within } from 'storybook/test';
import { ComboField } from '../../../../packages/client/components/combo-field';

const meta = {
  title: 'Primitives/ComboField',
  component: ComboField,
  args: {
    'aria-label': 'Agent',
    value: '',
    options: [
      { value: 'reviewer', label: 'Reviewer' },
      { value: 'builder', label: 'Builder' },
      { value: 'release', label: 'Release notes and version bumps for every package' },
    ],
    onChange: fn(),
  },
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div style={{ width: 240 }}>
        <ComboField {...args} value={value} onChange={setValue} />
      </div>
    );
  },
} satisfies Meta<typeof ComboField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('combobox', { name: 'Agent' }));
    await userEvent.keyboard('{ArrowDown}');
    await within(document.body).findByRole('option', { name: 'Reviewer', selected: true });
  },
};
export const Typed: Story = {
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole('combobox', { name: 'Agent' });
    await userEvent.type(field, 'rel');
    await within(document.body).findByRole('option', { name: /Release notes/ });
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await expect(field).toHaveValue('release');
  },
};
