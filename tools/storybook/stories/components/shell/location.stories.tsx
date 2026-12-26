import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Location } from '../../../../../packages/client/shell/location';

const meta = {
  title: 'Components/Shell/Location',
  component: Location,
  parameters: { layout: 'centered' },
  args: {
    where: { parent: 'shop', name: 'Checkout refactor' },
    hint: 'Ctrl+P',
    keyshortcuts: 'Control+P',
    onSearch: fn(),
  },
} satisfies Meta<typeof Location>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InSpace: Story = {};
export const Section: Story = { args: { where: { name: 'Agents' } } };
export const NothingPicked: Story = { args: { where: null } };
