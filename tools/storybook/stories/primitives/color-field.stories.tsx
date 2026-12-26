import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ColorField } from '../../../../packages/client/settings/color-field';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/Color field',
  component: ColorField,
  render: controlled(ColorField, { value: 'value', onChange: 'onChange' }),
  args: { value: '#243647', onChange: fn() },
} satisfies Meta<typeof ColorField>;
export default meta;

export const CodeBackground: StoryObj<typeof meta> = {};
export const CustomColour: StoryObj<typeof meta> = { args: { value: '#314b3c' } };
