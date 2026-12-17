import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import { openSettings, settingsHost, skillsBridge } from '../../fixtures/screens-settings';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings skills',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('settings-skills/populated', {
  host: settingsHost({ bridge: skillsBridge }),
  open: [openSettings('Skills')],
  settled: '.skillrow',
});
