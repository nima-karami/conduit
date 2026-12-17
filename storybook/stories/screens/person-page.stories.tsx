import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { connectionHost, openConnection } from '../../fixtures/screens-people';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Person page',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openConnection(/Paper Orchard/)];

export const Populated = screenStory('person-page/populated', {
  host: connectionHost('person', false),
  open,
  settled: '.link-page .connection-status[data-tone="up"]',
});

export const Offline = screenStory('person-page/offline', {
  host: connectionHost('person', true),
  open,
  settled: '.link-page .link-page__banner[data-tone="offline"]',
});
