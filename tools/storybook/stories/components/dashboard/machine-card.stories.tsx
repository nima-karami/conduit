import type { Meta, StoryObj } from '@storybook/react-vite';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { MachineCard } from '../../../../../packages/client/dashboard/machines/machine-card';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  demoDirectory,
  MACHINES,
  PEOPLE,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const machines = { view: 'dashboard', section: 'machines' } as const;
const stage = (options?: Parameters<typeof createFakeNetwork>[0]) => () => (
  <DashboardStage network={createFakeNetwork(options)} at={machines} />
);
const asked: CloudReply = (route, request) =>
  route === 'GET access-requests'
    ? {
        ok: true,
        value: [
          { id: 'r1', from: PEOPLE.alex, on: { kind: 'machine', id: MACHINES.build }, at: 0 },
        ],
      }
    : demoCloud(route, request);

const meta = {
  title: 'Components/Dashboard/MachineCard',
  component: MachineCard,
  parameters: { layout: 'fullscreen' },
  beforeEach: useMachineCalls(createFakeMachineCalls),
  render: stage(),
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const All: Story = {};
export const Offline: Story = {
  render: stage({ directory: withOffline(demoDirectory, MACHINES.mac, MACHINES.sams) }),
};
export const Asked: Story = { render: stage({ cloud: asked }) };
export const CloudOffline: Story = { render: stage({ status: 'offline' }) };
export const Loading: Story = { render: stage({ directory: null, status: 'loading' }) };
export const NoMachines: Story = {
  render: stage({ directory: { ...demoDirectory, machines: [], sessions: [] } }),
};
export const NoPrograms: Story = {
  render: stage({
    directory: {
      ...demoDirectory,
      sessions: [],
      machines: demoDirectory.machines.map((machine) =>
        machine.access === 'locked' ? machine : { ...machine, agents: [] },
      ),
    },
  }),
};
export const ManyAgents: Story = {
  render: stage({
    directory: {
      ...demoDirectory,
      sessions: Array.from({ length: 60 }, (_, i) => ({
        ...demoDirectory.sessions[i % demoDirectory.sessions.length],
        session: `s${i}`,
        title: `Agent ${i} with a name long enough to need cutting on a narrow screen`,
        openedBy: null,
      })),
    },
  }),
};
