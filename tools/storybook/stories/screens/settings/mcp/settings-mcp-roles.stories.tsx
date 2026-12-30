import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import { mcpBridge, openSettings, settingsHost } from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions roles',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const roles = openSettings('Permissions', 'Roles');
const host = settingsHost({ bridge: mcpBridge });

async function selectRole(page: HTMLElement) {
  await userEvent.click(await within(page).findByText('Catalogue reviewer'));
}

export const Populated = screenStory('settings-mcp-roles/populated', {
  host,
  open: [roles],
  settled: '.permissions-role-list__row',
});

export const DrawerOpen = screenStory('settings-mcp-roles/drawer-open', {
  host,
  open: [roles, selectRole],
  settled: '.permissions-roles__side .permissions-drawer__groups',
});

export const Conflict = screenStory('settings-mcp-roles/conflict', {
  host: settingsHost({
    bridge: mcpBridge,
    on: {
      'mcp:reviewLocalPolicy'({ requestId }, emit) {
        emit({
          type: 'mcp:reviewLocalPolicyResult',
          requestId,
          result: { ok: false, error: 'conflict' },
        });
      },
    },
  }),
  open: [
    roles,
    selectRole,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: /^Edit$/ }));
      await userEvent.click(await ui.findByRole('button', { name: 'Review and save' }));
    },
  ],
  settled: '.permissions-roles__side [role="alert"]',
});
