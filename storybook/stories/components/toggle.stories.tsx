import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Toggle } from '../../../webview/components/toggle';
import { controlled } from '../../lib/controlled';

const meta = {
  title: 'Primitives/Toggle',
  component: Toggle,
  render: controlled(Toggle, { value: 'value', onChange: 'onChange' }),
  args: { value: false, ariaLabel: 'Demo', onChange: fn() },
} satisfies Meta<typeof Toggle>;

export default meta;
export const Off: StoryObj<typeof meta> = {};
export const On: StoryObj<typeof meta> = { args: { value: true } };
