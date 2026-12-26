import type { Meta, StoryObj } from '@storybook/react-vite';
import { MACHINES, PEOPLE, SPACES } from '../../../../../packages/client/dashboard/network.fake';
import { ResourceGlyph } from '../../../../../packages/client/sharing/resource-glyph';

const meta = {
  title: 'Components/Sharing/ResourceGlyph',
  component: ResourceGlyph,
} satisfies Meta<typeof ResourceGlyph>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Session: Story = {
  args: {
    of: {
      on: { kind: 'session', machine: MACHINES.build, session: 'docs' },
      name: 'Docs site',
      owner: PEOPLE.alex,
      harness: 'claude',
    },
  },
};
export const Space: Story = {
  args: { of: { on: { kind: 'space', id: SPACES.shop }, name: 'Shop', owner: PEOPLE.alex } },
};
export const Machine: Story = {
  args: {
    of: {
      on: { kind: 'machine', id: MACHINES.build },
      name: 'Build server',
      owner: PEOPLE.alex,
      form: 'lite',
    },
  },
};
