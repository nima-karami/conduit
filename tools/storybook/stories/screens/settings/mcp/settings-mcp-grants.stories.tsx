import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import {
  catalogueGrant,
  openSettings,
  permissionBridge,
  permissionGrants,
  permissionPolicy,
  permissionSettingsHost as settingsHost,
} from '../../../../fixtures/screens-settings';
import { workMcpState } from '../../../../fixtures/screens-work';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions grants',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openSettings('Permissions', 'Grants')];

export const Populated = screenStory('settings-mcp-grants/populated', {
  host: settingsHost({
    bridge: permissionBridge,
    policy: { ...permissionPolicy, grants: permissionGrants },
  }),
  open,
  settled: '.permission-grants-table tbody tr',
});

export const Empty = screenStory('settings-mcp-grants/empty', {
  host: settingsHost({ bridge: permissionBridge, policy: { ...permissionPolicy, grants: [] } }),
  open,
  settled: '.permissions-grants:not(:has(.permission-grants-table))',
});

export const Revoked = screenStory('settings-mcp-grants/revoked', {
  host: settingsHost({
    bridge: permissionBridge,
    policy: { ...permissionPolicy, grants: permissionGrants },
    on: {
      'mcp:grantLifecycle'({ requestId }, emit) {
        emit({
          type: 'mcp:grantLifecycleResult',
          requestId,
          result: { ok: true, undoToken: 'story-undo' },
        });
        emit({
          type: 'mcp:state',
          state: {
            ...workMcpState,
            policy: {
              ...permissionPolicy,
              grants: [
                { ...catalogueGrant, state: 'revoked', endedAt: new Date().toISOString() },
                ...permissionGrants.slice(1),
              ],
            },
          },
        });
      },
    },
  }),
  open: [
    ...open,
    async (page) => {
      const ui = within(page);
      await userEvent.click(
        await ui.findByRole('button', { name: 'Actions for send_input grant' }),
      );
      await userEvent.click(await ui.findByRole('menuitem', { name: 'Revoke' }));
    },
  ],
  settled: '.permissions-grants [role="status"]',
});
