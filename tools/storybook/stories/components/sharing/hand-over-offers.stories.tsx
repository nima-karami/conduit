import type { Meta, StoryObj } from '@storybook/react-vite';
import { PEOPLE } from '../../../../../packages/client/dashboard/network.fake';
import { HOME, peopleDirectory } from '../../../../../packages/client/dashboard/people/people.fake';
import { HandOverOffers } from '../../../../../packages/client/sharing/hand-over-offers';
import { PeopleStage } from '../../../fixtures/people';

const meta = {
  title: 'Components/Sharing/HandOverOffers',
  component: HandOverOffers,
  args: {
    offers: [{ network: HOME, name: 'Alex’s network', from: PEOPLE.alex, to: PEOPLE.sam, at: 0 }],
  },
  decorators: [
    (Story) => (
      <PeopleStage directory={{ ...peopleDirectory, me: PEOPLE.sam }}>
        <Story />
      </PeopleStage>
    ),
  ],
} satisfies Meta<typeof HandOverOffers>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Offered: Story = {};
