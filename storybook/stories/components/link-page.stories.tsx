import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { DEFAULT_SPACES_VIEW } from '../../../src/sidebar-view';
import { LinkPage } from '../../../webview/components/link-page';
import { demoProjects, demoSessions, LONG_TEXT } from '../../fixtures/base';
import { guestConnection, machineConnection, remoteRow, workshopLink } from '../../fixtures/links';

const meta = {
  component: LinkPage,
  title: 'Components/Links/Link page',
  args: {
    connection: machineConnection,
    appVersion: '0.80.3',
    sessions: demoSessions,
    spaces: demoProjects,
    spaceSort: DEFAULT_SPACES_VIEW.sort,
    mcp: null,
    ownLink: workshopLink,
    remoteRows: [remoteRow],
    menuItems: [{ label: 'Rename', onClick: fn() }],
    accessPending: false,
    onAccessChange: fn(async () => ({ ok: true as const })),
    onConfirm: fn(),
    onMachineAction: fn(),
    onOpenRemote: fn(),
    onMessage: fn(),
    onPermissions: fn(),
    requestCount: 0,
    onRequest: fn(),
    onRemove: fn(),
    renaming: false,
    onRename: fn(),
  },
} satisfies Meta<typeof LinkPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Machine: Story = {};
export const MachineWithoutAgents: Story = { args: { remoteRows: [] } };
export const SlowMachine: Story = {
  args: {
    connection: {
      ...machineConnection,
      machine: { ...machineConnection.machine, state: 'degraded' },
    },
  },
};
export const Offline: Story = {
  args: {
    connection: { ...machineConnection, machine: { ...machineConnection.machine, state: 'down' } },
    remoteRows: [{ ...remoteRow, machineState: 'down' }],
  },
};
export const OlderPeer: Story = { args: { ownLink: { ...workshopLink, protocolMinor: 0 } } };
export const UpdateRequired: Story = {
  args: {
    connection: {
      ...machineConnection,
      machine: { ...machineConnection.machine, state: 'incompatible' },
    },
  },
};
export const ChangedIdentity: Story = {
  args: {
    connection: {
      ...machineConnection,
      machine: { ...machineConnection.machine, state: 'identity-changed' },
    },
    remoteRows: [],
  },
};
export const NeedsPerson: Story = {
  args: {
    connection: {
      ...machineConnection,
      machine: { ...machineConnection.machine, state: 'down' },
      error: { code: 'ssh_needs_person', detail: { reason: 'Confirm the host fingerprint.' } },
    },
  },
};
export const ConnectFailure: Story = {
  args: {
    connection: {
      ...machineConnection,
      machine: { ...machineConnection.machine, state: 'down' },
      error: { code: 'ssh_auth_failed', detail: {} },
    },
  },
};
export const Guest: Story = {
  args: { connection: guestConnection, ownLink: undefined, remoteRows: [], requestCount: 2 },
};
export const RemovedGuest: Story = {
  args: {
    connection: {
      ...guestConnection,
      link: { ...guestConnection.link, state: 'revoked', revokedBy: 'peer' },
    },
    ownLink: undefined,
    remoteRows: [],
  },
};
export const LongGuestName: Story = {
  args: {
    connection: {
      ...guestConnection,
      name: LONG_TEXT,
      link: { ...guestConnection.link, name: LONG_TEXT },
    },
    ownLink: undefined,
    remoteRows: [],
  },
};
export const Renaming: Story = { args: { ...Guest.args, renaming: true } };
export const ActionsOpen: Story = {
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Actions for/ }));
    const page = within(canvasElement.ownerDocument.body);
    await waitFor(() => expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible());
  },
};
