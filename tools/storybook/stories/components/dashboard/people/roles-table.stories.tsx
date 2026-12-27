import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RolesTable } from '../../../../../../packages/client/dashboard/people/roles-table';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/RolesTable',
  component: RolesTable,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () =>
    withPeople((here) => (
      <RolesTable
        here={here}
        adding={false}
        onAdded={fn()}
        text=""
        kinds={[]}
        onClear={fn()}
        group="none"
        sort={{ column: 'people', reversed: false }}
        columns={[
          'people',
          'upTo',
          'machines.bring',
          'library.propose',
          'library.approve',
          'people.manage',
        ]}
        onSort={fn()}
        folded={new Set()}
        onFold={fn()}
      />
    )),
};
