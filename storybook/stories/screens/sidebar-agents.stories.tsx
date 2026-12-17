import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { defaultSidebarUi } from '../../../src/sidebar-state';
import { App } from '../../../webview/app';
import { demoNetwork, filterSidebar, sideHost } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Sidebar agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('sidebar-agents/populated', {
  host: sideHost({ network: demoNetwork }),
  settled: '.sidebar [data-remote-id]',
});

export const Empty = screenStory('sidebar-agents/empty', {
  host: sideHost({
    state: (base) => ({
      ...base,
      projects: [...base.projects, { id: 'drafts', name: 'Drafts', order: 2 }],
    }),
    sidebarUi: { ...defaultSidebarUi(), selection: { kind: 'space', projectId: 'drafts' } },
  }),
  settled: '.sidebar__scroll .emptystate',
});

export const FilteredToNothing = screenStory('sidebar-agents/filtered-to-nothing', {
  host: sideHost(),
  open: [filterSidebar('Search agents', 'Filter sessions', '.sidebar [data-sessionid]')],
  settled: '.agents__nomatch',
});

export const Grouped = screenStory('sidebar-agents/grouped', {
  host: sideHost({ network: demoNetwork }),
  open: [
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: 'Agents view options' }));
      await userEvent.click(await ui.findByRole('menuitemradio', { name: 'By machine' }));
      await userEvent.keyboard('{Escape}');
    },
  ],
  settled: '[data-agent-group="machine:build-bench"]',
});

export const HelperSessions = screenStory('sidebar-agents/helper-sessions', {
  host: sideHost(),
  settled: '.sidebar [data-sessionid="auth-checks"][aria-level="3"]',
});
