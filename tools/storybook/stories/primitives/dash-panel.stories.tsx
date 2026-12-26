import type { Meta, StoryObj } from '@storybook/react-vite';

import { DashPanel } from '../../../../packages/client/shell/dashboard-panel';

const meta = {
  title: 'Primitives/DashPanel',
  component: DashPanel,
  args: { surface: 'main', style: { width: 320, padding: 16 }, children: 'Release notes' },
} satisfies Meta<typeof DashPanel>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Panel: Story = {};
