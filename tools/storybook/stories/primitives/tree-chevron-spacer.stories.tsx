import type { Meta, StoryObj } from '@storybook/react-vite';
import { TreeChevron, TreeChevronSpacer } from '../../../../packages/client/files/tree-chevron';

const meta = {
  title: 'Primitives/TreeChevronSpacer',
  component: TreeChevronSpacer,
  parameters: { layout: 'centered' },
  render: (args) => (
    <div>
      <div>
        <TreeChevron open /> Documentation
      </div>
      <div>
        <TreeChevronSpacer {...args} /> README.md
      </div>
    </div>
  ),
  args: { size: 'row' },
} satisfies Meta<typeof TreeChevronSpacer>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Row: Story = {};
export const Header: Story = { args: { size: 'head' } };
