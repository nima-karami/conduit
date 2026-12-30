import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Appearance } from '../../../../../packages/client/settings/sections/appearance';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';

const meta = {
  title: 'Components/Settings/Appearance',
  component: Appearance,
  args: { settings: DEFAULT_SETTINGS, update: fn() },
} satisfies Meta<typeof Appearance>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
