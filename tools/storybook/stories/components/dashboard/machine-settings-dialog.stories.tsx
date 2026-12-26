import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, waitFor } from 'storybook/test';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { MachineSettingsDialog } from '../../../../../packages/client/dashboard/machines/machine-settings';
import {
  createFakeNetwork,
  demoDirectory,
  MACHINES,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const at = { view: 'dashboard', section: 'machines', machine: MACHINES.workstation } as const;
const remoteOff = {
  ...demoDirectory,
  machines: demoDirectory.machines.map((machine) =>
    machine.id === MACHINES.workstation && machine.access !== 'locked'
      ? { ...machine, remoteAccess: false }
      : machine,
  ),
};
const refusing = () => {
  const calls = createFakeMachineCalls();
  calls.refuse.add('settings');
  return calls;
};
const meta = {
  title: 'Components/Dashboard/MachineSettingsDialog',
  component: MachineSettingsDialog,
  parameters: { layout: 'fullscreen' },
  render: () => <DashboardStage network={createFakeNetwork()} at={at} />,
  play: async ({ userEvent }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    // The first dialog of a page fades in late on a busy machine.
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible(), { timeout: 15_000 });
  },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const answering = useMachineCalls(createFakeMachineCalls);

export const Open: Story = { beforeEach: answering };
export const TurningOffRemoteAccess: Story = {
  beforeEach: answering,
  play: async (context) => {
    await meta.play(context);
    await context.userEvent.click(await screen.findByRole('switch', { name: 'Remote access' }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeVisible(), { timeout: 15_000 });
  },
};
export const RemoteAccessOff: Story = {
  beforeEach: useMachineCalls(refusing),
  render: () => <DashboardStage network={createFakeNetwork({ directory: remoteOff })} at={at} />,
};
export const NotLoaded: Story = { beforeEach: useMachineCalls(refusing) };
