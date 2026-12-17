import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { sideHost } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Sidebar spaces',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const allOnly = '.spaces > [data-space-id="all"]:only-child';

export const Populated = screenStory('sidebar-spaces/populated', {
  host: sideHost(),
  settled: '.spaces [data-space-id="compass"]',
});

export const Empty = screenStory('sidebar-spaces/empty', {
  host: sideHost({ state: (base) => ({ ...base, projects: [], sessions: [] }) }),
  settled: allOnly,
});

export const FilteredToNothing = screenStory('sidebar-spaces/filtered-to-nothing', {
  host: sideHost({ state: (base) => ({ ...base, sessions: [] }) }),
  open: [
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: 'Spaces view options' }));
      await userEvent.click(await ui.findByRole('menuitemcheckbox', { name: 'Hide empty spaces' }));
      await ui.findByRole('menuitemcheckbox', { name: 'Hide empty spaces', checked: true });
    },
  ],
  settled: allOnly,
});
