import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { openRight, workHost } from '../../../fixtures/screens-work';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Right Files',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [(page: HTMLElement) => openRight(page, 'Files')];

export const Populated = screenStory('right-files/populated', {
  host: workHost(),
  open,
  settled: '#right-pane [role="treeitem"][data-path$="README.md"]',
});

export const Empty = screenStory('right-files/empty', {
  host: workHost({
    on: { readDir: ({ path }, emit) => emit({ type: 'dirEntries', path, entries: [] }) },
  }),
  open,
  settled: '#right-pane .files-section__tree .emptystate__title',
});

export const Loading = screenStory('right-files/loading', {
  host: workHost({ on: { readDir() {} } }),
  open,
  settled: '#right-pane .files-section__tree [role="status"]',
});

export const Unavailable = screenStory('right-files/error', {
  host: workHost({ missingHome: true }),
  open,
  settled: '#right-pane .files-missing',
});
