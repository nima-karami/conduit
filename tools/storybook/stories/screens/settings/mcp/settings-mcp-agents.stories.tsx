import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import {
  openSettings,
  permissionBridge,
  permissionPolicy,
  selectedSessionName,
  permissionSettingsHost as settingsHost,
} from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const agents = openSettings('Permissions', 'Agents');
const host = settingsHost({ bridge: permissionBridge });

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
  settled: '.permissions-agents-list__row:has(button[aria-label="Role for Payment tests"])',
});

export const Empty = screenStory('settings-mcp-agents/empty', {
  host: settingsHost({ bridge: permissionBridge, noSessions: true }),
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

async function chooseRole(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: `Role for ${selectedSessionName}` }));
  await userEvent.click(await ui.findByRole('menuitem', { name: 'Reviewer' }));
}

export const Staged = screenStory('settings-mcp-agents/staged', {
  host,
  open: [agents, chooseRole, selectAgent],
  settled: '.permission-stage-bar',
});

export const Check = screenStory('settings-mcp-agents/check', {
  host,
  open: [
    agents,
    selectAgent,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByText('What it can do', { selector: 'summary' }));
      await userEvent.click(await ui.findByText('Check a request', { selector: 'summary' }));
      const checker = within(await ui.findByRole('region', { name: 'Check a request' }));
      await userEvent.click(await checker.findByRole('button', { name: 'Target' }));
      await userEvent.click(await ui.findByRole('menuitem', { name: 'Checkout refactor' }));
      await userEvent.click(await checker.findByRole('button', { name: 'Check' }));
      await checker.findByText('Ask', { exact: true });
      (await checker.findByRole('status')).scrollIntoView({ block: 'nearest' });
    },
  ],
  settled: '.permission-agent-check[open] .session-permissions__section',
});

export const Relaunch = screenStory('settings-mcp-agents/relaunch', {
  host: settingsHost({
    bridge: {
      ...permissionBridge,
      async config(op) {
        const reply = await permissionBridge.config(op);
        if (!reply) throw new Error('Missing config fixture');
        if (!reply.ok || reply.result.op !== 'policyBatchReview') return reply;
        const id =
          Object.keys(permissionPolicy.sessions).find(
            (key) => permissionPolicy.sessions[key]?.label === selectedSessionName,
          ) ?? '';
        return {
          ok: true,
          result: {
            ...reply.result,
            consequences: ['native_launch'],
            nativeChanges: [
              {
                sessionId: id,
                before: {
                  status: 'available',
                  intent: { family: 'claude', optedIn: false, requested: null },
                },
                after: {
                  status: 'available',
                  intent: { family: 'claude', optedIn: true, requested: { mode: 'plan' } },
                },
              },
            ],
          },
        };
      },
    },
  }),
  open: [
    agents,
    chooseRole,
    selectAgent,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'Review' }));
    },
  ],
  settled: '.permission-review__changes',
});
