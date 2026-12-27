import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import {
  OfItsOwn,
  TableRowFrame,
} from '../../../../../../packages/client/dashboard/people/table-parts';

const meta = {
  title: 'Components/Dashboard/People/OfItsOwn',
  component: OfItsOwn,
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
        <div role="gridcell">
          <OfItsOwn>
            <button type="button" className="btn btn--sm">
              Member
            </button>
          </OfItsOwn>
        </div>
      </TableRowFrame>
    </div>
  ),
};
