import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import {
  ShortcutsTab,
  useShortcutSettings,
} from '../../../../../packages/client/settings/shortcuts-tab';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';

function Shortcuts(props: Omit<Parameters<typeof useShortcutSettings>[0], 'showing'>) {
  const shortcuts = useShortcutSettings({ ...props, showing: true });
  return (
    <>
      <ShortcutsTab {...shortcuts} />
      {shortcuts.overlay}
    </>
  );
}

const meta = {
  title: 'Components/Shell/Shortcuts tab',
  component: ShortcutsTab,
  args: { rows: [], reset: fn(), overlay: <></> },
  render: (_, { parameters }) => (
    <Shortcuts settings={parameters.settings ?? DEFAULT_SETTINGS} update={fn()} />
  ),
} satisfies Meta<typeof ShortcutsTab>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Defaults: Story = {};
export const CustomBinding: Story = {
  parameters: { settings: { ...DEFAULT_SETTINGS, shortcuts: { openCommands: 'Mod+Alt+P' } } },
};
export const Recording: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getAllByRole('button', { name: /^Record shortcut/ })[0]);
    await expect(canvas.getByText('Press keys…')).toBeVisible();
  },
};

export const ConflictingBindings: Story = {
  play: async ({ canvas }) => {
    const search = canvas.getByRole('button', {
      name: 'Record shortcut for Search files & sessions',
    });
    await expect(search).toHaveAccessibleDescription(/Also Next session\. Also Previous session/);
    const row = search.closest('.shortcuts__row');
    await expect(row?.querySelector('.shortcuts__clash')).toHaveTextContent('Also Next session +1');
  },
  parameters: {
    settings: {
      ...DEFAULT_SETTINGS,
      shortcuts: { nextSession: 'Mod+P', previousSession: 'Mod+P' },
    },
  },
};
