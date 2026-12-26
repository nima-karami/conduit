import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn, within } from 'storybook/test';
import { peopleDirectory } from '../../../../../packages/client/dashboard/people/people.fake';
import { PeopleField } from '../../../../../packages/client/sharing/people-field';
import '../../../../../packages/client/sharing/sharing.css';

const meta = {
  title: 'Components/Sharing/PeopleField',
  component: PeopleField,
  args: { people: peopleDirectory.people, picked: [], onChange: fn() },
  render: function Picking(args) {
    const [picked, setPicked] = useState(args.picked);
    return <PeopleField {...args} picked={picked} onChange={setPicked} />;
  },
} satisfies Meta<typeof PeopleField>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Picked: Story = { args: { picked: peopleDirectory.people.slice(1) } };
export const Finding: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole('combobox'), 'sa');
    await within(document.body).findByRole('option', { name: /Sam/ });
  },
};
