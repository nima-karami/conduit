import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  createFakeNetwork,
  demoCloud,
  demoDirectory,
  SPACES,
} from '../../../../../packages/client/dashboard/network.fake';
import { HOME } from '../../../../../packages/client/dashboard/people/people.fake';
import { InSpace } from '../../../../../packages/client/sharing/in-space';
import { NetworkStage } from '../../../fixtures/dashboard';

const meta = {
  title: 'Components/Sharing/InSpace',
  component: InSpace,
  args: { space: { id: SPACES.shop, network: HOME } },
} satisfies Meta<typeof InSpace>;
export default meta;
type Story = StoryObj<typeof meta>;
const inNetwork = (cloud: typeof demoCloud) => (Story: () => React.ReactNode) => (
  <NetworkStage network={createFakeNetwork({ directory: demoDirectory, cloud })}>
    <Story />
  </NetworkStage>
);

export const Default: Story = { decorators: [inNetwork(demoCloud)] };
export const LibraryUnavailable: Story = {
  decorators: [inNetwork(() => ({ ok: false, error: 'cloud_unreachable' }))],
};
