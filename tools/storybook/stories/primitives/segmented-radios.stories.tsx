import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SegmentedRadios } from '../../../../packages/client/components/segmented-radios';
import { LONG_TEXT } from '../../fixtures/base';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/SegmentedRadios',
  component: SegmentedRadios,
  parameters: { layout: 'centered' },
  render: controlled(SegmentedRadios<string>, { value: 'value', onChange: 'onChange' }),
  args: {
    label: 'Panel density',
    value: 'comfortable',
    options: [
      { id: 'comfortable', label: 'Comfortable' },
      { id: 'compact', label: 'Compact' },
    ],
    onChange: fn(),
  },
} satisfies Meta<typeof SegmentedRadios>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Comfortable: Story = {};
export const Compact: Story = { args: { value: 'compact' } };
export const Disabled: Story = { args: { disabled: true } };
export const Empty: Story = { args: { options: [], value: '' } };
export const LongLabel: Story = {
  args: {
    options: [
      { id: 'comfortable', label: LONG_TEXT },
      { id: 'compact', label: 'Compact' },
    ],
  },
};
export const Focused: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('radio', { name: 'Comfortable' }).focus();
  },
};
