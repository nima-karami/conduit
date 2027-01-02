import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings search',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const search = (words: string) => async (page: HTMLElement) => {
  await userEvent.type(
    await within(page).findByRole('combobox', { name: 'Search settings' }),
    words,
  );
};

const local = createFakeMachineCalls({ here: { name: 'This computer' } });

export const Results = screenStory('settings-search/results', {
  host: settingsHost({ bridge: { machine: local.on(null) } }),
  open: [
    openSettings('General'),
    search('mo'),
    async (page) => {
      const ui = within(page);
      const toggle = await ui.findByRole('switch', { name: 'Remote access' });
      await waitFor(() => {
        if (toggle.hasAttribute('disabled')) throw new Error('Waiting for machine settings');
      });
      await userEvent.click(toggle);
      const confirm = await ui.findByRole('alertdialog', { name: 'Turn off remote access?' });
      await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    },
  ],
  settled: '.settings-results [data-setting="Remote access"] [role="switch"]:enabled',
});

export const Nothing = screenStory('settings-search/nothing', {
  host: settingsHost(),
  open: [openSettings('General'), search('zebra')],
  settled: '.settings__pane [role="status"]',
});

export const Opened = screenStory('settings-search/opened', {
  host: settingsHost(),
  open: [
    openSettings('General'),
    search('mo'),
    async () => {
      await userEvent.keyboard('{Enter}');
    },
  ],
  settled: '[data-tab="appearance"] [data-setting="Monospace font"]',
});
