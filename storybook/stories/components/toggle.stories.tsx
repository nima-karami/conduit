import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Toggle } from '../../../webview/components/toggle';

const meta = {
  title: 'Primitives/Toggle',
  component: Toggle,
  args: { value: false, ariaLabel: 'Demo', onChange: fn() },
} satisfies Meta<typeof Toggle>;

export default meta;
export const Off: StoryObj<typeof meta> = {};
export const On: StoryObj<typeof meta> = { args: { value: true } };
