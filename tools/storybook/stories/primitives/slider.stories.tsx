import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Slider } from '../../../../packages/client/components/slider';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/Slider',
  component: Slider,
  render: controlled(Slider, { value: 'value', onChange: 'onChange' }),
  args: {
    ariaLabel: 'Volume',
    min: 0,
    max: 100,
    step: 5,
    value: 40,
    format: (value) => `${value}%`,
    onChange: fn(),
  },
} satisfies Meta<typeof Slider>;
export default meta;

export const Adjustable: StoryObj<typeof meta> = {};
export const Minimum: StoryObj<typeof meta> = { args: { value: 0 } };
export const Maximum: StoryObj<typeof meta> = { args: { value: 100 } };
