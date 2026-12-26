import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { openProjectHistory, projectHistoryHost } from '../../../fixtures/screens-project';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/History',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('history/populated', {
  host: projectHistoryHost('ready'),
  open: [openProjectHistory],
  settled: '.gh .gh__rows .gh__row',
});

export const NothingToReview = screenStory('history/nothing-to-review', {
  host: projectHistoryHost('empty'),
  open: [openProjectHistory],
  settled: '.gh > .gh__body--center .emptystate--pane:not([role])',
});

export const Loading = screenStory('history/loading', {
  host: projectHistoryHost('loading'),
  open: [openProjectHistory],
  settled: '.gh .gh__body--center .emptystate--pane[role="status"]',
});
