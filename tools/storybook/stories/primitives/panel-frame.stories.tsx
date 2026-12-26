import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { EmptyState } from '../../../../packages/client/components/empty-state';
import { PanelFrame } from '../../../../packages/client/shell/panel-frame';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/PanelFrame',
  component: PanelFrame,
  parameters: { layout: 'centered' },

  args: {
    region: 'explorer',
    title: 'Files',
    widthVar: '--right-w',
    edge: 'left',
    onWidthCommit: fn(),
    dock: { isOver: false, onDragStart: fn(), onDragEnd: fn() },
    children: <EmptyState title="No files match" hint="Try a shorter search." variant="panel" />,
  },
} satisfies Meta<typeof PanelFrame>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const DropTarget: Story = {
  args: { dock: { ...meta.args.dock, isOver: true }, reorderEdge: 'before' },
};
export const Barless: Story = { args: { barless: true } };
export const LongTitle: Story = { args: { title: LONG_TEXT } };
