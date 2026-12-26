import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ROLES } from '../../../../../../packages/client/dashboard/people/people.fake';
import { RoleDialog } from '../../../../../../packages/client/dashboard/people/role-dialog';
import { withPeople } from '../../../../fixtures/people';

const meta = {
  title: 'Components/Dashboard/People/RoleDialog',
  component: RoleDialog,
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const New: Story = {
  render: () =>
    withPeople((here) => (
      <RoleDialog network={here.network.id} mine={here.mine} people={[]} onClose={fn()} />
    )),
};
export const Edit: Story = {
  render: () =>
    withPeople((here) => (
      <RoleDialog
        network={here.network.id}
        role={here.roles.find(({ id }) => id === ROLES.member)}
        mine={here.mine}
        people={here.people.filter((person) => here.roleOf(person)?.id === ROLES.member)}
        onClose={fn()}
      />
    )),
};
