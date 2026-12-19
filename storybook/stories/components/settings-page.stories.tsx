import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SettingsPage } from '../../../webview/components/settings-page';
import { demoAgents, stateMessage } from '../../fixtures/base';
import { shellChangelog } from '../../fixtures/shell';
import type { StoryHostSpec } from '../../host/story-host';

const meta = {
  title: 'Components/Shell/Settings page',
  component: SettingsPage,
  parameters: { layout: 'fullscreen' },
  args: {
    agents: demoAgents,
    about: stateMessage().about,
    onOpenConnection: fn(),
    onClose: fn(),
    onSetChangesView: fn(),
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
export const General: Story = { args: { mac: false } };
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
export const Links: Story = { args: { initialTab: 'links' } };

export const SkillsNoProject: Story = {
  args: { initialTab: 'skills' },
  parameters: {
    host: {
      bridge: {
        skills: {
          list: async () => [
            {
              id: 'catalogue-review',
              name: 'Catalogue review',
              description: 'Check an orchard catalogue before publishing.',
              version: '1.0.0',
              project: { status: 'not-installed', installedVersion: null },
              global: { status: 'installed', installedVersion: '1.0.0' },
            },
          ],
          install: fn(async () => ({ ok: true as const })),
        },
      },
    } satisfies StoryHostSpec,
  },
};
export const SkillsInProject: Story = {
  ...SkillsNoProject,
  args: { initialTab: 'skills', projectPath: '/demo/orchard' },
};
export const MessagingOffline: Story = {
  args: { initialTab: 'mcp', serverConnected: false },
  parameters: {
    host: {
      bridge: { mcpInstall: { status: async () => ({ clis: [] }), act: fn() } },
    } satisfies StoryHostSpec,
  },
};
export const Library: Story = { args: { initialTab: 'library' } };
