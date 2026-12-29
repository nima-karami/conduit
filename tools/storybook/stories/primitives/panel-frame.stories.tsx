import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { EmptyState } from '../../../../packages/client/components/empty-state';
import { PanelFrame } from '../../../../packages/client/shell/panel-frame';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/PanelFrame',
  component: PanelFrame,
  parameters: { layout: 'centered' },
  // The row a panel and its divider stand in.
  decorators: [
    (Story) => (
      <div className="workbench" style={{ height: 420 }}>
        <Story />
      </div>
    ),
  ],

  args: {
    region: 'explorer',
    title: 'Files',
    widthVar: '--right-w',
    edge: 'left',
    width: 385,
    standardWidth: 385,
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
export const AboutToClose: Story = {
  // An explorer panel with no view up has no edge to drag, so the agents panel it is.
  args: {
    region: 'sessions',
    widthVar: '--left-w',
    width: 264,
    standardWidth: 264,
    edge: 'right',
    onClose: fn(),
    barless: true,
  },
  play: async ({ canvas }) => {
    const separator = canvas.getByRole('separator');
    const box = separator.getBoundingClientRect();
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    await userEvent.pointer([
      { keys: '[MouseLeft>]', target: separator, coords: at },
      { target: separator, coords: { ...at, clientX: at.clientX - 200 } },
    ]);
    await expect(canvas.getByRole('status')).toHaveTextContent('Close');
  },
};
