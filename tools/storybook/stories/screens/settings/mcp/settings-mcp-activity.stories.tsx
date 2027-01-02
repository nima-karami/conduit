import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import {
  openSettings,
  permissionActivity,
  permissionBridge,
  permissionSettingsHost as settingsHost,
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
  host: settingsHost({ bridge: permissionBridge, activity: permissionActivity }),
  open,
  settled: '.permissions-activity tbody tr',
});

export const Empty = screenStory('settings-mcp-activity/empty', {
  host: settingsHost({ bridge: permissionBridge }),
  open: [
    ...open,
    async (page) => {
      await within(page).findByText('No activity');
    },
  ],
  settled: '.permissions-activity:not(:has(table))',
});

const history = settingsHost({ bridge: permissionBridge, activity: permissionActivity });
const filters = async (page: HTMLElement) =>
  userEvent.click(await within(page).findByRole('button', { name: 'Filters' }));
const why = async (page: HTMLElement) => {
  const entries = await within(page).findAllByRole('button', {
    name: /^Why · close_session · Payment tests/,
  });
  await userEvent.click(entries[0]);
};

export const Filters = screenStory('settings-mcp-activity/filters', {
  host: history,
  open: [...open, filters],
  settled: '.permission-activity-filter-panel',
});
const filterDecision = async (page: HTMLElement) => {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: 'Decision' }));
  await userEvent.click(await ui.findByRole('menuitem', { name: 'Deny' }));
};
export const Filtered = screenStory('settings-mcp-activity/filtered', {
  host: history,
  open: [...open, filters, filterDecision],
  settled: '.permission-filter-button span',
});
export const Active = screenStory('settings-mcp-activity/active', {
  host: history,
  open: [
    ...open,
    filters,
    filterDecision,
    async () => {
      await userEvent.keyboard('{Escape}');
    },
  ],
  settled: '.permission-section-toolbar .permission-filter-button[aria-expanded="false"] span',
});
export const Why = screenStory('settings-mcp-activity/why', {
  host: history,
  open: [...open, why],
  settled: '.permissions-activity__why',
});
export const ToolsOff = screenStory('settings-mcp-activity/tools-off', {
  host: history,
  open: [
    ...open,
    why,
    async (page) => {
      await userEvent.click(
        await within(page).findByRole('switch', { name: 'Conduit tools for agents' }),
      );
    },
  ],
  settled: '.permission-tools-armed',
});
