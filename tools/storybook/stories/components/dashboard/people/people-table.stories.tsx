import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { demoPeopleAnswers } from '../../../../../../packages/client/dashboard/people/people.fake';
import { PeopleTable } from '../../../../../../packages/client/dashboard/people/people-table';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/PeopleTable',
  component: PeopleTable,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const view = {
  picked: undefined,
  query: { text: '', picked: {} },
  filtering: false,
  onClear: fn(),
  group: 'none',
  sort: { column: 'seen', reversed: false },
  columns: ['email', 'role', 'machines', 'agents', 'seen'],
  onSort: fn(),
  folded: new Set<string>(),
  onFold: fn(),
} as const;

export const Default: Story = {
  render: () => withPeople((here) => <PeopleTable here={here} {...view} />),
};
export const ByState: Story = {
  render: () => withPeople((here) => <PeopleTable here={here} {...view} group="state" />),
};

const [invite] = demoPeopleAnswers['GET networks/:id/invites'] as object[];
export const SomeoneWaiting: Story = {
  render: () =>
    withPeople((here) => <PeopleTable here={here} {...view} />, {
      'GET networks/:id/invites': [
        invite,
        {
          ...invite,
          id: 'kim',
          state: 'confirm',
          waiting: { id: 'kim', name: 'Kim', email: 'kim@example.com' },
        },
      ],
    }),
};
