import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import {
  RowEnd,
  TableRowFrame,
} from '../../../../../../packages/client/dashboard/people/table-parts';
import { IconMore } from '../../../../../../packages/client/icons';

const meta = {
  title: 'Components/Dashboard/People/RowEnd',
  component: RowEnd,
  parameters: { layout: 'padded' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Default: Story = {
  render: () => (
    <div role="grid" aria-label="People" className="ptable">
      <TableRowFrame
        attributes={{ 'data-key': 'sam', 'data-group': '', 'data-cursor': undefined, tabIndex: 0 }}
        setCursor={fn()}
        onOpen={fn()}
      >
        <div role="gridcell">Sam</div>
        <RowEnd>
          <button type="button" className="iconbtn" aria-label="More for Sam">
            <IconMore size={16} />
          </button>
        </RowEnd>
      </TableRowFrame>
    </div>
  ),
};
