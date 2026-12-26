import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import { AskForAccess } from '../../../../../packages/client/sharing/ask-access';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/sharing/sharing.css';

const on = { kind: 'machine', id: MACHINES.build } as const;
const asked: CloudReply = (route, request) =>
  route === 'GET access-requests'
    ? { ok: true, value: [{ id: 'r1', from: PEOPLE.alex, on, at: 0 }] }
    : demoCloud(route, request);

const meta = {
  title: 'Components/Sharing/AskForAccess',
  component: AskForAccess,
  args: { on },
} satisfies Meta<typeof AskForAccess>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotAsked: Story = {
  decorators: (Shown) => (
    <NetworkStage network={createFakeNetwork()}>
      <Shown />
    </NetworkStage>
  ),
};
export const Asked: Story = {
  decorators: (Shown) => (
    <NetworkStage network={createFakeNetwork({ cloud: asked })}>
      <Shown />
    </NetworkStage>
  ),
};
