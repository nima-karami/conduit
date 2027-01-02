import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { installBrowserShell } from '../../../../../packages/client/bridge';
import { createBrowserNotifications } from '../../../../../packages/client/host/browser-host';
import { demoNetworkStore } from '../../../fixtures/network';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings general',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const fileManager = (enabled: boolean) => {
  let checked = enabled;
  return settingsHost({
    bridge: {
      async fileManagerIntegration(next) {
        checked = next ?? checked;
        return { enabled: checked };
      },
    },
  });
};

const general = openSettings('General');

export const Mac = screenStory('settings-general/mac', {
  host: settingsHost(),
  open: [general],
  settled: '[data-setting="Show in menu bar"]',
});

export const Windows = screenStory('settings-general/windows', {
  host: fileManager(true),
  open: [general],
  settled: '[data-setting="“Open in Conduit” in the right-click menu"]',
});

export const Populated = screenStory('settings-general/populated', {
  host: fileManager(false),
  open: [general],
  settled: '[data-setting="“Open in Conduit” in the right-click menu"]',
});

export const Offline = screenStory('settings-general/offline', {
  host: settingsHost({ offline: true }),
  open: [openSettings('General')],
  settled: '[data-setting="All settings"] .set__desc',
});

export const Web = {
  ...screenStory('settings-general/web', {
    host: settingsHost(),
    open: [openSettings('General')],
    settled: '[data-setting="Auto save"]',
  }),
  beforeEach: () =>
    installBrowserShell('0.87.0', {
      notifications: createBrowserNotifications(
        () => 'granted',
        async () => 'granted',
        () => {},
      ),
    }),
};
export const SignedIn = {
  ...screenStory('settings-general/signed-in', {
    host: settingsHost(),
    open: [openSettings('General')],
    settled: '[data-setting="Auto save"]',
  }),
  args: { network: demoNetworkStore() },
};
