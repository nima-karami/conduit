import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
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
};
export const UpdateAvailable: Story = {
  parameters: { host: aboutHost },
  args: {
    initialTab: 'about',
    updateStatus: { type: 'updateStatus', status: 'available', version: '1.4.0' },
  },
};
export const ReleaseNotes: Story = {
  args: { initialAboutReleaseNotes: true },
  parameters: {
    host: { bridge: { readChangelog: async () => shellChangelog } } satisfies StoryHostSpec,
  },
};
