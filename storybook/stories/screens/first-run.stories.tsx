import type { Meta } from '@storybook/react-vite';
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
  settled: '.center-empty .startroute',
});
