import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { demoNetwork, filterSidebar, sideHost } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Sidebar links',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('sidebar-links/populated', {
  host: sideHost({ network: demoNetwork }),
  settled: '.sidebar__links .connection-status',
});

export const Empty = screenStory('sidebar-links/empty', {
  host: sideHost(),
  settled: '.connection-row--empty',
});

export const FilteredToNothing = screenStory('sidebar-links/filtered-to-nothing', {
  host: sideHost({ network: demoNetwork }),
  open: [filterSidebar('Search links', 'Filter links', '.sidebar__links .connection-status')],
  settled: '.links-list__no-match',
});
