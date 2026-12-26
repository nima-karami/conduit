import type { ActivityEntry } from '@conduit/protocol/network/cloud-api';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { activityRows } from '../../../../../../packages/client/dashboard/people/activity-model';
import { ActivityTable } from '../../../../../../packages/client/dashboard/people/activity-table';
import { demoPeopleAnswers } from '../../../../../../packages/client/dashboard/people/people.fake';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/ActivityTable',
  component: ActivityTable,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

const view = {
  filtering: false,
  onClear: fn(),
  group: 'none',
  sort: { column: 'when', reversed: false },
  columns: ['kind', 'when'],
  onSort: fn(),
  folded: new Set<string>(),
  onFold: fn(),
} as const;

export const Default: Story = {
  render: () =>
    withPeople((here) => (
      <ActivityTable
        {...view}
        rows={activityRows(
          demoPeopleAnswers['GET networks/:id/activity'] as ActivityEntry[],
          here.directory,
          here.roles,
        )}
      />
    )),
};
export const Nothing: Story = { render: () => <ActivityTable {...view} rows={[]} /> };
