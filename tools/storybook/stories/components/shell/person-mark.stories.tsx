import type { Meta, StoryObj } from '@storybook/react-vite';
import { PersonMark } from '../../../../../packages/client/components/person-mark';
import { demoPeople } from '../../../fixtures/network';

const meta = {
  title: 'Components/Shell/PersonMark',
  component: PersonMark,
  parameters: { layout: 'centered' },
  args: { person: demoPeople[0] },
} satisfies Meta<typeof PersonMark>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Alone: Story = {};
export const BesideItsName: Story = {
  render: ({ person }) => (
    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <PersonMark person={person} decorative />
      {person.name}
    </span>
  ),
};
