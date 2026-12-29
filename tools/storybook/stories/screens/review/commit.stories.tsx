import type { Meta } from '@storybook/react-vite';
import { within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import {
  openProjectHistory,
  projectHistoryHost,
  selectProjectCommit,
} from '../../../fixtures/screens-project';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Commit',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('commit/populated', {
  host: projectHistoryHost('ready'),
  open: [openProjectHistory, selectProjectCommit],
  settled: '.gh .commitview .gh__file-list .gh__file',
});

export const Loading = screenStory('commit/loading', {
  host: projectHistoryHost('ready', 'loading'),
  open: [
    openProjectHistory,
    selectProjectCommit,
    async (page) => {
      await within(page).findByText('Loading changed files…', undefined, { timeout: 3000 });
    },
  ],
  settled: '.gh .commitview .gh__files .still-water__under',
});
