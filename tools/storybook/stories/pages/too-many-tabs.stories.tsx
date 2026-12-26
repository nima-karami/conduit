import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { TooManyTabs, tooManyTabs } from '../../../../packages/client/host/too-many-tabs';

const meta = {
  title: 'Pages/Too many tabs',
  component: TooManyTabs,
  parameters: { layout: 'fullscreen' },
  args: { again: fn() },
  beforeEach: () => tooManyTabs(),
} satisfies Meta<typeof TooManyTabs>;
export default meta;

export const Open: StoryObj<typeof meta> = {};
