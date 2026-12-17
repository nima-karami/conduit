import type { Meta } from '@storybook/react-vite';
import { App } from '../../../webview/app';
import {
  chooseSettingsMachine,
  openSettings,
  remoteSettingsHost,
  settingsHost,
} from '../../fixtures/screens-settings';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings general',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const general = openSettings('General');

export const Populated = screenStory('settings-general/populated', {
  host: remoteSettingsHost,
  open: [general, chooseSettingsMachine],
  settled: '.settings-machine-page .settings-machine-input',
});

export const Offline = screenStory('settings-general/offline', {
  host: settingsHost({ offline: true }),
  open: [general],
  settled: '.settings__pane .settools__hint',
});
