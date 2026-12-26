import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { ShortcutsTab } from '../../../../../packages/client/settings/shortcuts-tab';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';

const meta = {
  title: 'Components/Shell/Shortcuts tab',
  component: ShortcutsTab,
  args: { settings: DEFAULT_SETTINGS, update: fn() },
} satisfies Meta<typeof ShortcutsTab>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Defaults: Story = {};
export const CustomBinding: Story = {
  args: { settings: { ...DEFAULT_SETTINGS, shortcuts: { openCommands: 'Mod+Alt+P' } } },
};
export const Recording: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getAllByRole('button', { name: /^Record shortcut/ })[0]);
    await expect(canvas.getByText('Press keys…')).toBeVisible();
  },
};

export const ConflictingBindings: Story = {
  args: {
    settings: {
      ...DEFAULT_SETTINGS,
      shortcuts: { openSearch: 'Mod+Shift+P', openCommands: 'Mod+Shift+P' },
    },
  },
};
