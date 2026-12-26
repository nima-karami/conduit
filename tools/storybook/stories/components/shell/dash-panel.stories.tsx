import type { Meta, StoryObj } from '@storybook/react-vite';
import { DashPanel } from '../../../../../packages/client/shell/dashboard-panel';

const meta = {
  title: 'Components/Shell/DashPanel',
  component: DashPanel,
  args: { surface: 'main', style: { height: 240, padding: 20 }, children: 'Agents' },
} satisfies Meta<typeof DashPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Panel: Story = {};
/** A page that is split or whole draws the same element without a panel. */
export const Plain: Story = { args: { surface: null } };
