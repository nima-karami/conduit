import type { Meta, StoryObj } from '@storybook/react-vite';
import { createFakeMachineCalls } from '../../../../../packages/client/dashboard/machines/machine-calls.fake';
import { MachinePage } from '../../../../../packages/client/dashboard/machines/machine-page';
import {
  createFakeNetwork,
  demoCloud,
  demoDirectory,
  MACHINES,
  withOffline,
} from '../../../../../packages/client/dashboard/network.fake';
import { DashboardStage } from '../../../fixtures/dashboard';
import { useMachineCalls } from '../../../fixtures/network-store';

const stage = (machine: string, options?: Parameters<typeof createFakeNetwork>[0]) => () => (
  <DashboardStage
    network={createFakeNetwork(options)}
    at={{ view: 'dashboard', section: 'machines', machine }}
  />
);
const meta = {
  title: 'Components/Dashboard/MachinePage',
  component: MachinePage,
  parameters: { layout: 'fullscreen' },
  beforeEach: useMachineCalls(createFakeMachineCalls),
  render: stage(MACHINES.workstation),
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Mine: Story = {};
export const Shared: Story = { render: stage(MACHINES.sams) };
export const Offline: Story = {
  render: stage(MACHINES.workstation, {
    directory: withOffline(demoDirectory, MACHINES.workstation),
  }),
};
export const NothingRuns: Story = {
  render: stage(MACHINES.workstation, { directory: { ...demoDirectory, sessions: [] } }),
};
export const AccessFailed: Story = {
  render: stage(MACHINES.workstation, {
    cloud: (route, request) =>
      route === 'GET grants'
        ? { ok: false, error: 'cloud_unreachable' }
        : demoCloud(route, request),
  }),
};
export const Gone: Story = { render: stage('00000000-0000-4000-8000-000000000099') };
