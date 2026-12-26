import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ActivityPage } from '../../../../../../packages/client/dashboard/people/activity';
import { demoPeopleAnswers } from '../../../../../../packages/client/dashboard/people/people.fake';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/ActivityPage',
  component: ActivityPage,
} satisfies Meta;
export default meta;
type Story = StoryObj;

const none = { entries: [], onClear: fn() };
export const Nothing: Story = {
  render: () => withPeople((here) => <ActivityPage here={here} filtering={false} {...none} />),
};
export const NoMatch: Story = {
  render: () => withPeople((here) => <ActivityPage here={here} filtering {...none} />),
};
export const Entries: Story = {
  render: () =>
    withPeople((here) => (
      <ActivityPage
        here={here}
        filtering={false}
        onClear={fn()}
        entries={demoPeopleAnswers['GET networks/:id/activity'] as ActivityEntry[]}
      />
    )),
};
