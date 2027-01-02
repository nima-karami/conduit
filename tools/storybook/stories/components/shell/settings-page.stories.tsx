import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import {
  installBrowserShell,
  toggleBrowserNotifications,
} from '../../../../../packages/client/bridge';
import { createBrowserNotifications } from '../../../../../packages/client/host/browser-host';
import { SettingsPage } from '../../../../../packages/client/settings/settings-page';
import { NetworkStoreContext } from '../../../../../packages/client/shell/seams';
import { createSignedOutNetwork } from '../../../../../packages/client/shell/signed-out-network';
import { severalAgentsStatus } from '../../../fixtures/agents';
import { demoAgents, stateMessage } from '../../../fixtures/base';
import { mcpBridge } from '../../../fixtures/screens-settings';
import { shellChangelog } from '../../../fixtures/shell';
import { atWindowSize } from '../../../fixtures/viewport';
import type { StoryHostSpec } from '../../../host/story-host';

const meta = {
  title: 'Components/Shell/Settings page',
  component: SettingsPage,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <NetworkStoreContext value={createSignedOutNetwork()}>
        <Story />
      </NetworkStoreContext>
    ),
  ],
  args: {
    agents: demoAgents,
    about: stateMessage().about,
    onClose: fn(),
    onSetChangesView: fn(),
    signOut: fn(),
    onCheckUpdate: fn(),
    onRelaunch: fn(),
  },
} satisfies Meta<typeof SettingsPage>;
export default meta;

type Story = StoryObj<typeof meta>;

const rawFeedError = [
  'Cannot find latest-mac.yml in the latest release artifacts (https://example.com/conduit/releases/download/v1.4.0/latest-mac.yml): HttpError: 404',
  '"method: GET url: https://example.com/conduit/releases/download/v1.4.0/latest-mac.yml"',
  'Headers: {',
  "  \"content-security-policy\": \"default-src 'none'; base-uri 'self'; connect-src 'self'\"",
  '}',
  '    at createHttpError (/Applications/Conduit.app/Contents/Resources/app.asar/out/main.js:1:1)',
].join('\n');
export const General: Story = { args: { mac: false, initialTab: 'general' } };
export const GeneralNotificationsBlocked: Story = {
  args: { mac: false, initialTab: 'general' },
  async beforeEach() {
    const notifications = createBrowserNotifications(
      () => 'denied',
      async () => 'denied',
      () => {},
    );
    const dispose = installBrowserShell('0.0.0', { notifications });
    await toggleBrowserNotifications();
    return dispose;
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('Blocked in this browser')).toBeVisible(),
};
export const PhoneSections: Story = {
  args: { phone: true },
  beforeEach: atWindowSize('phone'),
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Appearance' })).toBeVisible(),
};
export const PhoneSection: Story = {
  args: { phone: true, initialTab: 'appearance' },
  beforeEach: atWindowSize('phone'),
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'All settings' })).toBeVisible(),
};
export const GeneralOnMac: Story = {
  args: { mac: true },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('switch', { name: 'Show in menu bar' })).toBeInTheDocument(),
};
export const Appearance: Story = { args: { initialTab: 'appearance' } };
export const Shortcuts: Story = { args: { initialTab: 'shortcuts' } };
export const About: Story = {
  args: { initialTab: 'about' },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Check now' })).toBeVisible(),
};
export const UpdateAvailable: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'available', version: '1.4.0' },
  },
  play: async ({ canvas }) => expect(await canvas.findByText('Update available')).toBeVisible(),
};
export const ReleaseNotes: Story = {
  args: { initialAboutReleaseNotes: true },
  parameters: {
    host: { bridge: { readChangelog: async () => shellChangelog } } satisfies StoryHostSpec,
  },
};

export const AboutCheckFailed: Story = {
  args: {
    initialTab: 'about',
    updateStatus: {
      type: 'updateStatus',
      status: 'error',
      message: 'The update feed could not be reached.',
    },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('The update feed could not be reached.')).toBeVisible(),
};
export const AboutLongError: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'error', message: rawFeedError },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Retry' })).toBeVisible(),
};
export const AboutUpdatesUnsupported: Story = {
  args: {
    initialTab: 'about',
    updateStatus: {
      type: 'updateStatus',
      status: 'unsupported',
      message: 'This copy runs from a temporary folder. Move Conduit to Applications to update.',
    },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('link', { name: 'Releases page' })).toBeVisible(),
};
export const AboutUpdateRefused: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'refused', version: '1.4.0' },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByText(/macOS refused the update to v1\.4\.0/)).toBeVisible(),
};
export const AboutDownloadingUpdate: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'downloading', version: '1.4.0', percent: 54 },
  },
  play: async ({ canvas }) => expect(await canvas.findByText('Downloading… 54%')).toBeVisible(),
};
export const AboutReadyUpdate: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'ready', version: '1.4.0' },
  },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Relaunch' })).toBeVisible(),
};

export const MessagingOffline: Story = {
  args: { initialTab: 'permissions', serverConnected: false },
  parameters: {
    host: {
      bridge: mcpBridge,
    } satisfies StoryHostSpec,
  },
};
export const Library: Story = { args: { initialTab: 'library' } };
const agentsHost = (projects: 'answer' | 'fail'): StoryHostSpec => ({
  bridge: {
    ...mcpBridge,
    mcpSetup: {
      status: async () => severalAgentsStatus,
      plan: async () => ({
        id: 'empty-plan',
        home: severalAgentsStatus.home,
        entries: [],
        permissions: [],
      }),
      apply: async () => [],
    },
    config: async (op) => {
      if (op.op === 'projectSetup.get') {
        return projects === 'answer'
          ? { ok: true, result: { op: 'projectSetup', rev: 'projects-1', projects: [] } }
          : { ok: false, error: 'unavailable', message: 'The project entries could not be read.' };
      }
      if (op.op === 'file.get')
        return { ok: true, result: { op: 'file', file: op.file, rev: 'agents-1', text: '[]' } };
      return { ok: false, error: 'unavailable', message: 'Configuration unavailable.' };
    },
  },
});
export const Agents: Story = {
  args: { initialTab: 'agents' },
  parameters: { host: agentsHost('answer') },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Claude Code', { exact: true })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'agents.json' })).toBeVisible();
  },
};
export const AgentsProjectsFailed: Story = {
  args: { initialTab: 'agents' },
  parameters: { host: agentsHost('fail') },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('The project entries could not be read.')).toBeVisible();
  },
};
