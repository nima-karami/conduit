import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { shellChangelog } from '../../../fixtures/shell';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings about',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const about = openSettings('About');

export const Populated = screenStory('settings-about/populated', {
  host: settingsHost(),
  open: [about],
  settled: '.about__updatectl',
});

export const UpdateAvailable = screenStory('settings-about/update-available', {
  host: settingsHost({
    on: {
      updateCheck(_, emit) {
        emit({ type: 'updateStatus', status: 'available', version: '0.2.0' });
      },
    },
  }),
  open: [
    about,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: 'Check now' }));
      await ui.findByText('Update available', { selector: '.about__updatestatus' });
    },
  ],
  settled: '.about__updatestatus',
});

export const ReleaseNotes = screenStory('settings-about/release-notes', {
  host: settingsHost({ bridge: { readChangelog: async () => shellChangelog } }),
  open: [
    about,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'Release notes' }));
    },
  ],
  settled: '.about--relnotes',
});
