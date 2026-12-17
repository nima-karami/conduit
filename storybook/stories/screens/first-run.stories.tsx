import type { Meta } from '@storybook/react-vite';
import { within } from 'storybook/test';
import { App } from '../../../webview/app';
import { sideHost } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/First run',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('first-run/populated', {
  host: sideHost({
    state: (base) => ({ ...base, sessions: [], projects: [], repos: [] }),
  }),
  open: [
    async (page) => {
      const ui = within(page);
      await ui.findByText('No agents yet', { selector: '.sidebar .emptystate__title' });
      await ui.findByRole('button', { name: 'Start an agent' });
    },
  ],
  settled: '.sidebar .emptystate--panel .emptystate__action button',
});
