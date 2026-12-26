import type { Meta, StoryObj } from '@storybook/react-vite';

import { TreeChevron } from '../../../../packages/client/files/tree-chevron';

const meta = {
  title: 'Primitives/TreeChevron',
  component: TreeChevron,
  parameters: { layout: 'centered' },

  args: { open: false },
} satisfies Meta<typeof TreeChevron>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Collapsed: Story = {};
export const Expanded: Story = { args: { open: true } };
