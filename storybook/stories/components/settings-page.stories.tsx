import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { SettingsPage } from '../../../webview/components/settings-page';
import { demoAgents, stateMessage } from '../../fixtures/base';
import { shellChangelog } from '../../fixtures/shell';
import type { StoryHostSpec } from '../../host/story-host';

const aboutHost = {
  bridge: {
    readLogTail: async () => ({ off: false, tail: '[info] Orchard workspace opened.' }),
  },
} satisfies StoryHostSpec;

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
export const General: Story = {};
export const Appearance: Story = { args: { initialTab: 'appearance' } };
export const Shortcuts: Story = { args: { initialTab: 'shortcuts' } };
export const About: Story = {
  args: { initialTab: 'about' },
  parameters: { host: aboutHost },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Check now' })).toBeVisible(),
};
export const UpdateAvailable: Story = {
  parameters: { host: aboutHost },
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
  parameters: { host: aboutHost },
  play: async ({ canvas }) => expect(await canvas.findByText('Check failed')).toBeVisible(),
};
export const AboutDownloadingUpdate: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'downloading', version: '1.4.0', percent: 54 },
  },
  parameters: { host: aboutHost },
  play: async ({ canvas }) => expect(await canvas.findByText('Downloading… 54%')).toBeVisible(),
};
export const AboutReadyUpdate: Story = {
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'ready', version: '1.4.0' },
  },
  parameters: { host: aboutHost },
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
