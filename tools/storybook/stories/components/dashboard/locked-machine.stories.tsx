import type { Meta, StoryObj } from '@storybook/react-vite';
import { LockedMachine } from '../../../../../packages/client/dashboard/machines/locked-machine';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const at = { view: 'dashboard', section: 'machines', machine: MACHINES.build } as const;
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
  title: 'Components/Dashboard/LockedMachine',
  component: LockedMachine,
  parameters: { layout: 'fullscreen' },
  beforeEach: useMachineCalls(createFakeMachineCalls),
  render: () => <DashboardStage network={createFakeNetwork()} at={at} />,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const NotAsked: Story = {};
export const Asked: Story = {
  render: () => <DashboardStage network={createFakeNetwork({ cloud: asked })} at={at} />,
};
