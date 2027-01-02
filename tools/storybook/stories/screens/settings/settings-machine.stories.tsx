import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { severalAgentsStatus } from '../../../fixtures/agents';
import { demoNetworkStore } from '../../../fixtures/network';
import { machineEntry, useMachineConfigs, withMachines } from '../../../fixtures/network-store';
import {
  benchConfig,
  chooseSettingsMachine,
  openSettings,
  settingsHost,
  settingsPolicy,
} from '../../../fixtures/screens-settings';
import type { StoryHostSpec } from '../../../host/story-host';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings machine',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const machine = openSettings('Machine');
const localCalls = createFakeMachineCalls({
  here: { name: 'This computer', startsWithComputer: true },
});
const host = settingsHost({
  bridge: {
    machine: localCalls.on(null),
    mcpSetup: {
      status: async () => ({
        ...severalAgentsStatus,
        attention: [{ cli: 'codex', item: 'mcp', state: 'outdated' }],
      }),
      plan: async () => ({
        id: 'machine-setup',
        home: severalAgentsStatus.home,
        entries: [],
        permissions: [],
      }),
      apply: async () => [],
    },
    async lsp(message) {
      if (message.type === 'lsp:trustState')
        return { trusted: ['~/work/shop', '~/work/infra'], prompt: null };
      if (message.type === 'lsp:statusSnapshot') return { servers: [], languages: [] };
      return { ok: true };
    },
  },
});
const storyButton = (name: string) => async (page: HTMLElement) => {
  await userEvent.click(await within(page).findByRole('button', { name }));
};
const bench = machineEntry({ id: 'bench', owner: 'person-alex', name: 'Build bench' });
const studio = machineEntry({ ...bench, id: 'studio', name: 'Studio desktop', online: false });
const garden = machineEntry({ ...bench, id: 'garden', name: 'Garden laptop', version: '0.1.0' });
const machines = createFakeMachineCalls({
  bench: { name: bench.name, startsWithComputer: true },
  studio: { name: studio.name, startsWithComputer: true },
});
const setupRemote = withMachines(() => (id) => ({
  machine: machines.on(id),
  permissions: async (op) =>
    op.op === 'native.get'
      ? { ok: true, result: { op: 'native', rev: 'bench-native', sessions: {} } }
      : { ok: false, error: 'unavailable', message: 'Permissions unavailable.' },
  lsp: async () => ({ trusted: ['~/work/shop', '~/work/infra'], prompt: null }),
  config: async (op) => {
    if (id === garden.id)
      return { ok: false, error: 'peer_incompatible', message: 'Update needed' };
    if (op.op === 'policy.get')
      return {
        ok: true,
        result: { op: 'policy', rev: 'bench-policy', policy: settingsPolicy },
      };
    if (op.op === 'sessionRules.get')
      return {
        ok: true,
        result: { op: 'sessionRules', rev: 'bench-rules', spaces: [], controllers: [], rows: [] },
      };
    const reply = benchConfig(op);
    if (reply.ok && reply.result.op === 'settings') {
      return {
        ...reply,
        result: {
          ...reply.result,
          values: { ...reply.result.values, defaultAgentId: '', scrollbackPersistence: true },
        },
      };
    }
    return reply;
  },
}));

export const Populated = {
  ...screenStory('settings-machine/populated', {
    host,
    open: [machine],
    settled: '[data-setting="Trusted folders"]',
  }),
  args: { network: demoNetworkStore('editor') },
};

export const RemoteAccess = {
  ...screenStory('settings-machine/remote-access', {
    host,
    open: [
      machine,
      async (page) => {
        await userEvent.click(await within(page).findByRole('switch', { name: 'Remote access' }));
      },
    ],
    settled: '[role="alertdialog"]',
  }),
  args: { network: demoNetworkStore('editor') },
};

export const EditingName = {
  ...screenStory('settings-machine/editing-name', {
    host,
    open: [
      machine,
      async (page) => {
        const input = await within(page).findByRole('textbox', { name: 'Name' });
        await waitFor(() => {
          if (input.hasAttribute('readonly')) throw new Error('Waiting for the machine name');
        });
        await userEvent.clear(input);
        await userEvent.type(input, 'Studio');
      },
    ],
    settled: '.settings-machine-input:focus',
  }),
  args: { network: demoNetworkStore('editor') },
};

export const Remote = {
  ...screenStory('settings-machine/remote', {
    host,
    open: [machine, chooseSettingsMachine],
    settled: '.machine-settings__body [data-setting="Trusted folders"]',
  }),
  beforeEach: setupRemote,
  args: { network: demoNetworkStore('editor', [bench]) },
};

const chooseGarden = async (page: HTMLElement) => {
  await storyButton('Settings machine')(page);
  await userEvent.click(await within(page).findByRole('menuitem', { name: /Garden laptop/ }));
};

export const Picker = {
  ...screenStory('settings-machine/picker', {
    host,
    open: [
      machine,
      chooseGarden,
      async (page) => {
        await within(page).findByRole('button', { name: 'Open Garden laptop' });
      },
      chooseSettingsMachine,
      storyButton('Permissions'),
      async (page) => {
        const ui = within(page);
        await userEvent.click(await ui.findByRole('tab', { name: 'Roles' }));
        await ui.findByRole('rowheader', { name: 'Reviewer' });
      },
      storyButton('Settings machine'),
    ],
    settled: '[role="menu"]',
  }),
  beforeEach: setupRemote,
  args: { network: demoNetworkStore('editor', [bench, studio, garden]) },
};

export const Older = {
  ...screenStory('settings-machine/older', {
    host,
    open: [machine, chooseGarden],
    settled: '.settings-machine-state button',
  }),
  beforeEach: useMachineConfigs(() => ({
    ok: false,
    error: 'peer_incompatible',
    message: 'Update needed',
  })),
  args: { network: demoNetworkStore('editor', [garden]) },
};

const offlineStore = demoNetworkStore('editor', [{ ...studio, online: true }]);
const onlineDirectory = offlineStore.directory();
let offline = false;
const offlineNetwork = {
  ...offlineStore,
  directory: () => (offline ? offlineDirectory : onlineDirectory),
};
const offlineDirectory = onlineDirectory && {
  ...onlineDirectory,
  machines: [studio],
};
export const Offline = {
  ...screenStory('settings-machine/offline', {
    host,
    open: [
      machine,
      async (page) => {
        await storyButton('Settings machine')(page);
        await userEvent.click(
          await within(page).findByRole('menuitem', { name: /Studio desktop/ }),
        );
        await within(page).findByRole('button', { name: 'Remove ~/work/shop' });
        offline = true;
        offlineStore.setPreferences({ lastView: 'editor' });
      },
    ],
    settled: '.machine-settings__body[inert]',
  }),
  beforeEach: () => {
    offline = false;
    return setupRemote();
  },
  args: { network: offlineNetwork },
};

export const Loading = {
  ...screenStory('settings-machine/loading', {
    host,
    open: [machine, chooseSettingsMachine],
    settled: '.settings-machine-page .still-water[aria-busy="true"]',
  }),
  beforeEach: useMachineConfigs(() => new Promise(() => {})),
  args: Remote.args,
};

export const Failed = {
  ...screenStory('settings-machine/failed', {
    host,
    open: [machine, chooseSettingsMachine],
    settled: '.settings-machine-state button',
  }),
  beforeEach: useMachineConfigs(() => ({
    ok: false,
    error: 'no_answer',
    message: 'The machine did not answer.',
  })),
  args: Remote.args,
};

const disconnectedHost: StoryHostSpec = settingsHost({ offline: true });
export const Disconnected = screenStory('settings-machine/disconnected', {
  host: disconnectedHost,
  open: [machine],
  settled: '.machine-settings__notice[role="status"]',
});
