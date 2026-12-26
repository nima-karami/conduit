import type { Meta, StoryObj } from '@storybook/react-vite';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { UpdateButton } from '../../../../../packages/client/dashboard/machines/update-button';
import { createFakeNetwork, MACHINES } from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const machines = { view: 'dashboard', section: 'machines' } as const;
const failed = useMachineCalls(() =>
  createFakeMachineCalls({
    [MACHINES.mac]: { update: { version: '0.84.0' }, updateFailed: { version: '0.84.0' } },
  }),
);
const meta = {
  title: 'Components/Dashboard/MachineNotUpdated',
  component: UpdateButton,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const OnItsCard: Story = {
  beforeEach: failed,
  render: () => <DashboardStage network={createFakeNetwork()} at={machines} />,
};
export const OnItsPage: Story = {
  beforeEach: failed,
  render: () => (
    <DashboardStage network={createFakeNetwork()} at={{ ...machines, machine: MACHINES.mac }} />
  ),
};

const needsRepair = useMachineCalls(() =>
  createFakeMachineCalls({
    [MACHINES.mac]: {
      update: { version: '0.84.0' },
      updateFailed: { version: '0.84.0', reason: 'repair_required' },
    },
  }),
);
export const RepairOnItsCard: Story = { ...OnItsCard, beforeEach: needsRepair };
export const RepairOnItsPage: Story = { ...OnItsPage, beforeEach: needsRepair };

const running = useMachineCalls(() =>
  createFakeMachineCalls({
    [MACHINES.mac]: {
      update: { version: '0.84.0' },
      updating: { version: '0.84.0', since: 1 },
    },
  }),
);
export const RunningOnItsCard: Story = { ...OnItsCard, beforeEach: running };
export const RunningOnItsPage: Story = { ...OnItsPage, beforeEach: running };
