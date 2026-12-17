import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { openSettings, settingsHost } from '../../fixtures/screens-settings';
import { demoNetwork } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings links',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openSettings('Links')];

export const Populated = screenStory('settings-links/populated', {
  host: settingsHost(),
  open,
  settled: '.settings-links .connection-status[data-tone="up"]',
});

export const Offline = screenStory('settings-links/offline', {
  host: settingsHost({
    network: {
      ...demoNetwork,
      links: demoNetwork.links.map((link) => ({ ...link, state: 'down' })),
      machines: demoNetwork.machines.map((machine) => ({ ...machine, state: 'down' })),
    },
  }),
  open,
  settled: '.settings-links .connection-status[data-tone="offline"]',
});
