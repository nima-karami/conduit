import type { Meta, StoryObj } from '@storybook/react-vite';
import { HOME } from '../../../../../packages/client/dashboard/people/people.fake';
import { LeaveEffect } from '../../../../../packages/client/sharing/leaving-effect';
import { PeopleStage } from '../../../fixtures/people';

const meta = {
  title: 'Components/Sharing/LeaveEffect',
  component: LeaveEffect,
  args: { network: HOME },
  render: (args) => (
    <PeopleStage answers={{ 'GET networks/:id/people/:person/effect': { machines: 1, people: 3 } }}>
      <LeaveEffect {...args} />
    </PeopleStage>
  ),
} satisfies Meta<typeof LeaveEffect>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OneMachine: Story = {};
