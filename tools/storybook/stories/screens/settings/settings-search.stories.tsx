import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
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

export const Results = screenStory('settings-search/results', {
  host: settingsHost(),
  open: [openSettings('General'), search('mo')],
  settled: '.settings-results [role="option"]',
});

export const Nothing = screenStory('settings-search/nothing', {
  host: settingsHost(),
  open: [openSettings('General'), search('zebra')],
  settled: '.settings__pane [role="status"]',
});
