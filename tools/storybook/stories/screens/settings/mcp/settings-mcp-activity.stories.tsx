import type { Meta } from '@storybook/react-vite';
import { within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import {
  catalogueActivity,
  mcpBridge,
  openSettings,
  settingsHost,
} from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions activity',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openSettings('Permissions', 'Activity')];

export const Populated = screenStory('settings-mcp-activity/populated', {
  host: settingsHost({ bridge: mcpBridge, activity: [catalogueActivity] }),
  open,
  settled: '.permissions-activity tbody tr',
});

export const Empty = screenStory('settings-mcp-activity/empty', {
  host: settingsHost({ bridge: mcpBridge }),
  open: [
    ...open,
    async (page) => {
      await within(page).findByText('No activity found.');
    },
  ],
  settled: '.permissions-activity:not(:has(table))',
});
