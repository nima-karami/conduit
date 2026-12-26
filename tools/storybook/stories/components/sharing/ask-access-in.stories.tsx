import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  type CloudReply,
  createFakeNetwork,
  demoCloud,
  MACHINES,
  PEOPLE,
} from '../../../../../packages/client/dashboard/network.fake';
import { AskForAccessIn } from '../../../../../packages/client/sharing/ask-access';
import { useAccessRequests } from '../../../../../packages/client/sharing/cloud-values';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/sharing/sharing.css';

const on = { kind: 'machine', id: MACHINES.build } as const;
const other = { kind: 'machine', id: MACHINES.sams } as const;
const asked: CloudReply = (route, request) =>
  route === 'GET access-requests'
    ? { ok: true, value: [{ id: 'r1', from: PEOPLE.alex, on, at: 0 }] }
    : demoCloud(route, request);

function Several() {
  const requests = useAccessRequests();
  return (
    <>
      <AskForAccessIn on={on} requests={requests} />
      <AskForAccessIn on={other} requests={requests} />
    </>
  );
}

const meta = {
  title: 'Components/Sharing/AskForAccessIn',
  component: AskForAccessIn,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const OneAskedOneNot: Story = {
  render: () => (
    <NetworkStage network={createFakeNetwork({ cloud: asked })}>
      <Several />
    </NetworkStage>
  ),
};
