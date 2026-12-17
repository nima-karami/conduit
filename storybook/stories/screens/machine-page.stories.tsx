import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { connectionHost, openConnection } from '../../fixtures/screens-people';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Machine page',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openConnection(/Build bench/)];

export const Populated = screenStory('machine-page/populated', {
  host: connectionHost('machine', false),
  open,
  settled: '.link-page .connection-status[data-tone="up"]',
});

export const Offline = screenStory('machine-page/offline', {
  host: connectionHost('machine', true),
  open,
  settled: '.link-page .link-page__banner[data-tone="offline"]',
});
