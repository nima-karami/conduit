import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import {
  mcpBridge,
  openSettings,
  selectedSessionName,
  settingsHost,
} from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const agents = openSettings('Permissions', 'Agents');
const host = settingsHost({ bridge: mcpBridge });

async function selectAgent(page: HTMLElement) {
  await userEvent.click(
    await within(page).findByText(selectedSessionName, {
      selector: '.permissions-agents-list__title',
    }),
  );
}

export const Populated = screenStory('settings-mcp-agents/populated', {
  host,
  open: [agents],
  settled: '.permissions-agents-list__row:has(button[aria-label="Role for Fix login redirect"])',
});

export const Empty = screenStory('settings-mcp-agents/empty', {
  host: settingsHost({ bridge: mcpBridge, noSessions: true }),
  open: [
    agents,
    async (page) => {
      // The sidebar behind Settings stays mounted and says the same.
      await within(page).findByText('No agents yet', { selector: '.permissions-agents-list > p' });
    },
  ],
  settled: '.permissions-agents-list',
});

export const DrawerOpen = screenStory('settings-mcp-agents/drawer-open', {
  host,
  open: [agents, selectAgent],
  settled: '.permissions-roles__side',
});

export const Conflict = screenStory('settings-mcp-agents/conflict', {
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
    agents,
    async (page) => {
      const ui = within(page);
      await userEvent.click(
        await ui.findByRole('button', { name: new RegExp(selectedSessionName) }),
      );
      await userEvent.click(await within(document.body).findByText('Catalogue reviewer'));
      await userEvent.click(await ui.findByRole('button', { name: 'Review changes' }));
    },
  ],
  settled: '.permissions-stack [role="alert"]',
});
