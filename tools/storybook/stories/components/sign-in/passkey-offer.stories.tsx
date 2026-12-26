import type { Meta, StoryObj } from '@storybook/react-vite';
import { createFakeNetwork } from '../../../../../packages/client/dashboard/network.fake';
import {
  createPeopleCloud,
  peopleDirectory,
} from '../../../../../packages/client/dashboard/people/people.fake';
import { PasskeyOffer } from '../../../../../packages/client/sign-in/passkey-offer';
import { NetworkStage } from '../../../fixtures/dashboard';

const network = createFakeNetwork({
  directory: peopleDirectory,
  cloud: createPeopleCloud({ 'GET account': { passkeys: [] } }).cloud,
});
const meta = {
  title: 'Components/Sign in/Passkey offer',
  component: PasskeyOffer,
  render: () => (
    <NetworkStage network={network}>
      <PasskeyOffer />
    </NetworkStage>
  ),
} satisfies Meta<typeof PasskeyOffer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Offer: Story = {
  play: async ({ canvas }) => void (await canvas.findByRole('button', { name: 'Add a passkey' })),
};
