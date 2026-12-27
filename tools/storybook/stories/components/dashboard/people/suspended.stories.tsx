import type { Meta, StoryObj } from '@storybook/react-vite';
import { PEOPLE } from '../../../../../../packages/client/dashboard/network.fake';
import { Suspended } from '../../../../../../packages/client/dashboard/people/everyone';
import {
  peopleDirectory,
  ROLES,
} from '../../../../../../packages/client/dashboard/people/people.fake';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/Suspended',
  component: Suspended,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const [network] = peopleDirectory.networks;
const suspended = (person: string, personName: string, role: string) => ({
  network: network.id,
  name: network.name,
  owner: PEOPLE.alex,
  ownerName: 'Alex',
  person,
  personName,
  role,
});

/** After a backup was restored, the owner says who still belongs. */
export const AfterARestore: Story = {
  render: () =>
    withPeople((here) => <Suspended here={here} />, {
      'GET memberships/suspended': [
        suspended(PEOPLE.sam, 'Sam', ROLES.member),
        suspended(PEOPLE.jo, 'Priya', ROLES.reviewer),
      ],
    }),
};
