import type { Meta, StoryObj } from '@storybook/react-vite';
import { PEOPLE } from '../../../../../packages/client/dashboard/network.fake';
import { HOME } from '../../../../../packages/client/dashboard/people/people.fake';
import { LeavingEffect } from '../../../../../packages/client/sharing/leaving-effect';
import { NETWORK_STR } from '../../../../../packages/client/sharing/sharing-strings';
import { PeopleStage } from '../../../fixtures/people';

const meta = {
  title: 'Components/Sharing/LeavingEffect',
  component: LeavingEffect,
  args: {
    network: HOME,
    person: PEOPLE.sam,
    children: (effect) => NETWORK_STR.machinesLeave('Sam', effect),
  },
  render: (args, { parameters }) => (
    <PeopleStage answers={parameters.answers}>
      <LeavingEffect {...args} />
    </PeopleStage>
  ),
} satisfies Meta<typeof LeavingEffect>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotCounted: Story = {};
export const Counted: Story = {
  parameters: {
    answers: { 'GET networks/:id/people/:person/effect': { machines: 2, people: 3 } },
  },
};
