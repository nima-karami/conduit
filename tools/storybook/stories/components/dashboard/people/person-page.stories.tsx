import type { Meta, StoryObj } from '@storybook/react-vite';
import { PEOPLE } from '../../../../../../packages/client/dashboard/network.fake';
import { PersonPage } from '../../../../../../packages/client/dashboard/people/person-page';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/PersonPage',
  component: PersonPage,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => withPeople((here) => <PersonPage here={here} id={PEOPLE.sam} />),
};
export const NothingShared: Story = {
  render: () =>
    withPeople((here) => <PersonPage here={here} id={PEOPLE.sam} />, { 'GET grants': [] }),
};
