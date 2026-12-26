import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { MACHINES, PEOPLE } from '../../../../../packages/client/dashboard/network.fake';
import { ConfirmControl } from '../../../../../packages/client/sharing/confirm-control';

const meta = {
  title: 'Components/Sharing/ConfirmControl',
  component: ConfirmControl,
  args: {
    people: ['Sam'],
    given: [
      {
        on: { kind: 'session', machine: MACHINES.build, session: 'docs' },
        name: 'Docs site',
        owner: PEOPLE.alex,
        machine: 'Build server',
      },
    ],
    run: async () => ({ ok: true, value: {} }),
    onClose: fn(),
  },
} satisfies Meta<typeof ConfirmControl>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Session: Story = {};
export const Machine: Story = {
  args: {
    people: ['Sam', 'Jo'],
    given: [
      {
        on: { kind: 'machine', id: MACHINES.build },
        name: 'Build server',
        owner: PEOPLE.alex,
        machine: 'Build server',
      },
    ],
  },
};
