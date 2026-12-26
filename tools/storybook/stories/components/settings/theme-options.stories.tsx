import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ThemeOptionPickers } from '../../../../../packages/client/settings/theme-options';
import { THEMES } from '../../../../../packages/workspace/themes/registry';
import { controlled } from '../../../lib/controlled';

const meta = {
  title: 'Components/Settings/ThemeOptions',
  component: ThemeOptionPickers,
  parameters: { layout: 'centered' },
  render: controlled(ThemeOptionPickers, { value: 'stored', onChange: 'onChange' }),
  args: { theme: THEMES[0], stored: {}, onChange: fn() },
} satisfies Meta<typeof ThemeOptionPickers>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Picked: Story = { args: { stored: { liquid: { colour: 'lagoon' } } } };
