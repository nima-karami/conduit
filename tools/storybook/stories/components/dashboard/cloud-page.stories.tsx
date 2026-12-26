import type { Meta, StoryObj } from '@storybook/react-vite';
import { CloudPage } from '../../../../../packages/client/dashboard/cloud-page';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';

const meta = {
  title: 'Components/Dashboard/CloudPage',
  component: CloudPage,
  args: { children: 'The page' },
} satisfies Meta<typeof CloudPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Online: Story = {
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <CloudPage {...args} />
    </NetworkStage>
  ),
};
export const Unreachable: Story = {
  render: (args) => (
    <NetworkStage network={createFakeNetwork({ status: 'offline' })}>
      <CloudPage {...args} />
    </NetworkStage>
  ),
};
