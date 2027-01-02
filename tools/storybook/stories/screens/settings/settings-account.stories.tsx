import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { installBrowserShell } from '../../../../../packages/client/bridge';
import { account } from '../../../fixtures/entry';
import { answeringNetwork } from '../../../fixtures/network';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings account',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const accountNetwork = (currentDevice: string) =>
  answeringNetwork({
    'GET account': {
      ...account,
      passkeys: [
        { id: 'touch-id', name: 'MacBook Touch ID', addedAt: 0 },
        { id: 'security-key', name: 'Security key', addedAt: 0 },
      ],
      devices: [
        {
          id: 'this',
          name: currentDevice,
          system: 'darwin',
          kind: 'client',
          current: true,
          lastSeen: Date.now(),
        },
        {
          id: 'phone',
          name: 'Pixel 9',
          system: null,
          kind: 'client',
          current: false,
          lastSeen: Date.now() - 3_600_000,
        },
        {
          id: 'studio',
          name: 'Studio laptop',
          system: 'darwin',
          kind: 'client',
          current: false,
          lastSeen: Date.now() - 86_400_000,
        },
      ],
    },
  });

export const Populated = {
  ...screenStory('settings-account/populated', {
    host: settingsHost(),
    open: [openSettings('Account')],
    settled: '.account__columns',
  }),
  args: { network: accountNetwork('This computer') },
  beforeEach() {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'PublicKeyCredential');
    Object.defineProperty(window, 'PublicKeyCredential', { configurable: true, value: undefined });
    return () => {
      if (descriptor) Object.defineProperty(window, 'PublicKeyCredential', descriptor);
      else Reflect.deleteProperty(window, 'PublicKeyCredential');
    };
  },
};

export const Web = {
  ...screenStory('settings-account/web', {
    host: settingsHost(),
    open: [openSettings('Account')],
    settled: '.account__columns',
  }),
  args: { network: accountNetwork('This browser') },
  beforeEach: () => installBrowserShell('0.87.0'),
};
