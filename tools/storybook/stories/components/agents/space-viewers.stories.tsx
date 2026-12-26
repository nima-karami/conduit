import type { Meta, StoryObj } from '@storybook/react-vite';
import { SpaceViewers } from '../../../../../packages/client/components/space-viewers';
import { demoPeople } from '../../../fixtures/network';

const meta = {
  title: 'Components/Agents/SpaceViewers',
  component: SpaceViewers,
  parameters: { layout: 'centered' },
  args: { space: 'shop', people: demoPeople.slice(0, 2) },
} satisfies Meta<typeof SpaceViewers>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Few: Story = {};
export const Many: Story = {
  args: {
    people: Array.from({ length: 12 }, (_, i) => ({
      ...demoPeople[0],
      id: `person-${i}`,
      name: `Person ${i + 1}`,
    })),
  },
};
