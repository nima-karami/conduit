import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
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
    async () => {
      await userEvent.keyboard('{Meta>}p{/Meta}');
    },
  ],
  settled: '.shortcuts__conflict',
});
