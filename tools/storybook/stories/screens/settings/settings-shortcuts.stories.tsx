import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings shortcuts',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('settings-shortcuts/populated', {
  host: settingsHost(),
  open: [openSettings('Shortcuts')],
  settled: '.shortcuts__row',
});

const record = async (page: HTMLElement) => {
  await userEvent.click(
    await within(page).findByRole('button', { name: 'Record shortcut for Next session' }),
  );
};
export const Recording = screenStory('settings-shortcuts/recording', {
  host: settingsHost(),
  open: [openSettings('Shortcuts'), record],
  settled: '.shortcuts__binding[aria-pressed="true"]',
});
export const Clash = screenStory('settings-shortcuts/clash', {
  host: settingsHost(),
  open: [
    openSettings('Shortcuts'),
    record,
    async (page) => {
      const ui = within(page);
      const modifier = /Mac/i.test(navigator.platform) ? 'Meta' : 'Control';
      await userEvent.keyboard(`{${modifier}>}p{/${modifier}}`);
      await expect(await ui.findByText('Also Search files & sessions')).toBeVisible();
      await expect(await ui.findByText('Also Next session')).toBeVisible();
      const record = ui.getByRole('button', { name: 'Record shortcut for Next session' });
      await expect(record).toHaveAccessibleDescription(
        /Shortcut clash\. Also Search files & sessions/,
      );
    },
  ],
  settled: '.shortcuts__clash-dot',
});
