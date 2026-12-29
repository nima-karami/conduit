import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { demoNetworkStore } from '../../../fixtures/network';
import { machineEntry, useMachineConfigs } from '../../../fixtures/network-store';
import {
  benchConfig,
  chooseSettingsMachine,
  openSettings,
  settingsHost,
} from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings general',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const general = openSettings('General');

export const Populated = {
  ...screenStory('settings-general/populated', {
    host: settingsHost(),
    open: [general, chooseSettingsMachine],
    settled: '.settings-machine-page .settings-machine-input',
  }),
  beforeEach: useMachineConfigs(benchConfig),
  args: {
    network: demoNetworkStore('editor', [
      machineEntry({ id: 'bench', owner: 'person-alex', name: 'Build bench' }),
    ]),
  },
};

/** With no sessions restored there are none to start again. */
export const NothingRestored = {
  ...Populated,
  ...screenStory('settings-general/nothing-restored', {
    host: settingsHost(),
    open: [general, chooseSettingsMachine],
    settled: '.settings-machine-page .settings-machine-input',
  }),
  beforeEach: useMachineConfigs((op) => {
    const reply = benchConfig(op);
    if (reply.ok && reply.result.op === 'settings') reply.result.values.restoreSessions = false;
    return reply;
  }),
};

export const Offline = screenStory('settings-general/offline', {
  host: settingsHost({ offline: true }),
  open: [general],
  settled: '.settings__pane .settools__hint',
});
