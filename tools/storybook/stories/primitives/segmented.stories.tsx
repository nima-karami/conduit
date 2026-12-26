import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Segmented } from '../../../../packages/client/components/segmented';
import { LONG_TEXT } from '../../fixtures/base';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/Segmented',
  component: Segmented,
  render: controlled(Segmented<string>, { value: 'value', onChange: 'onChange' }),
  args: {
    value: 'comfortable',
    options: [
      { id: 'comfortable', label: 'Comfortable' },
      { id: 'compact', label: 'Compact' },
    ],
    onChange: fn(),
  },
} satisfies Meta<typeof Segmented<string>>;
export default meta;

export const Comfortable: StoryObj<typeof meta> = {};
export const Compact: StoryObj<typeof meta> = { args: { value: 'compact' } };
export const LongLabel: StoryObj<typeof meta> = {
  args: {
    options: [
      { id: 'comfortable', label: LONG_TEXT },
      { id: 'compact', label: 'Compact' },
    ],
  },
};
export const Empty: StoryObj<typeof meta> = { args: { options: [] } };
