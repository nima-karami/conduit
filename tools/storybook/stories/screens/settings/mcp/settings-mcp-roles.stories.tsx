import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../../packages/client/app';
import { demoNetworkStore } from '../../../../fixtures/network';
import { machineEntry, withMachines } from '../../../../fixtures/network-store';
import {
  benchConfig,
  chooseSettingsMachine,
  libraryBridge,
  openSettings,
  permissionBridge,
  permissionLibrary,
  permissionPolicy,
  selectedSessionName,
  permissionSettingsHost as settingsHost,
} from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions roles',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const roles = openSettings('Permissions', 'Roles');
const bridge = { ...permissionBridge, ...libraryBridge(permissionLibrary) };
const host = settingsHost({ bridge });
const click = (name: string) => async (page: HTMLElement) => {
  await userEvent.click(await within(page).findByRole('button', { name }));
};
const select = (name: string) => async (page: HTMLElement) => {
  await userEvent.click(await within(page).findByRole('row', { name: new RegExp(`^${name}`) }));
};
const custom = select('Reviewer');
const typeName = (name: string) => async (page: HTMLElement) => {
  const input = await within(page).findByRole('textbox', { name: 'Name' });
  await userEvent.clear(input);
  await userEvent.type(input, name);
};
const create = [roles, click('New role'), typeName('Worker copy'), click('Create')];
const rename = [
  roles,
  custom,
  typeName('Checker{Enter}'),
  async (page: HTMLElement) => {
    const rule = await within(page).findByRole('radiogroup', { name: 'send_message decision' });
    await userEvent.click(within(rule).getByRole('radio', { name: 'Deny' }));
  },
];

const stageAgent = async (page: HTMLElement) => {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('tab', { name: 'Agents' }));
  await userEvent.click(await ui.findByRole('button', { name: `Role for ${selectedSessionName}` }));
  await userEvent.click(await ui.findByRole('menuitem', { name: /^(Checker|Reviewer)$/ }));
  await userEvent.click(
    await ui.findByText(selectedSessionName, { selector: '.permissions-agents-list__title' }),
  );
  await userEvent.click(await ui.findByRole('switch', { name: 'Use the role’s mode at launch' }));
};

export const Populated = screenStory('settings-mcp-roles/populated', {
  host,
  open: [roles],
  settled: '.permissions-role-list__row',
});
export const Role = screenStory('settings-mcp-roles/role', {
  host,
  open: [roles, custom],
  settled: '.permission-role-page',
});
export const BuiltIn = screenStory('settings-mcp-roles/built-in', {
  host,
  open: [roles, select('Worker')],
  settled: '.permission-role-page',
});
export const NewRole = screenStory('settings-mcp-roles/new-role', {
  host,
  open: [roles, click('New role'), typeName('Worker copy')],
  settled: '.permission-dialog',
});
export const Draft = screenStory('settings-mcp-roles/draft', {
  host,
  open: create,
  settled: '.permission-stage-bar',
});
export const Staged = screenStory('settings-mcp-roles/staged', {
  host,
  open: rename,
  settled: '.permission-stage-bar',
});
export const DeleteRole = screenStory('settings-mcp-roles/delete-role', {
  host,
  open: [roles, custom, click('Delete')],
  settled: '.permission-dialog',
});
export const Review = screenStory('settings-mcp-roles/review', {
  host,
  open: [...rename, click('Back to roles'), stageAgent, click('Review')],
  settled: '.permission-review__changes',
});
export const ReviewNew = screenStory('settings-mcp-roles/review-new', {
  host,
  open: [
    ...create,
    click('Back to roles'),
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('tab', { name: 'Agents' }));
      await userEvent.click(
        await ui.findByRole('button', { name: `Role for ${selectedSessionName}` }),
      );
      await userEvent.click(await ui.findByRole('menuitem', { name: 'Worker copy' }));
    },
    click('Review'),
  ],
  settled: '.permission-review__changes',
});
export const Applied = screenStory('settings-mcp-roles/applied', {
  host,
  open: [...rename, click('Review'), click('Apply'), click('Back to roles')],
  settled: '.permissions-role-list__row',
});
export const Leave = screenStory('settings-mcp-roles/leave', {
  host,
  open: [roles, stageAgent, click('Back to Conduit')],
  settled: '[role="alertdialog"]',
});
export const Older = screenStory('settings-mcp-roles/older', {
  host: settingsHost({ bridge, policy: { ...permissionPolicy, batchEdits: undefined } }),
  open: [openSettings('Permissions')],
  settled: '.permission-outdated',
});
export const Conflict = screenStory('settings-mcp-roles/conflict', {
  host: settingsHost({
    bridge: {
      ...bridge,
      async config(op) {
        const reply = await permissionBridge.config(op);
        if (!reply) throw new Error('Missing config fixture');
        return reply.ok && reply.result.op === 'policyBatchReview'
          ? { ok: true, result: { ...reply.result, editToken: 'elsewhere' } }
          : reply;
      },
    },
  }),
  open: [...rename, click('Review')],
  settled: '.permission-stage-message[role="alert"]',
});

const remote = {
  args: {
    network: demoNetworkStore('editor', [
      machineEntry({ id: 'bench', owner: 'person-alex', name: 'Build bench' }),
    ]),
  },
};
const benchPolicy = (capable: boolean) =>
  withMachines(() => () => ({
    permissions: async (op) =>
      op.op === 'native.get'
        ? { ok: true, result: { op: 'native', rev: 'bench-native', sessions: {} } }
        : { ok: false, error: 'unavailable', message: 'Permissions unavailable.' },
    config: async (op) => {
      if (op.op === 'policy.get')
        return {
          ok: true,
          result: {
            op: 'policy',
            rev: 'bench-policy',
            policy: { ...permissionPolicy, batchEdits: capable ? true : undefined },
          },
        };
      if (op.op === 'sessionRules.get')
        return {
          ok: true,
          result: {
            op: 'sessionRules',
            rev: permissionPolicy.editToken,
            spaces: [],
            controllers: [],
            rows: [],
          },
        };
      return benchConfig(op);
    },
  }));
export const OtherMachine = {
  ...remote,
  ...screenStory('settings-mcp-roles/other-machine', {
    host,
    open: [roles, chooseSettingsMachine],
    settled: '.settings-machine-page .permissions-role-list__heading button:not(:disabled)',
  }),
  beforeEach: benchPolicy(true),
};
export const OlderMachine = {
  ...remote,
  ...screenStory('settings-mcp-roles/older-machine', {
    host,
    open: [roles, chooseSettingsMachine],
    settled: '.settings-machine-page .permission-outdated',
  }),
  beforeEach: benchPolicy(false),
};

export const PhoneRole = screenStory('settings-mcp-roles/phone-role', {
  host,
  open: [roles, custom, typeName('Checker{Enter}')],
  settled: '.permission-stage-bar',
});
