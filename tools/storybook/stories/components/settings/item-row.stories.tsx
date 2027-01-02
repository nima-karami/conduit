import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ItemRow } from '../../../../../packages/client/settings/rows';

const meta = {
  title: 'Components/Settings/Item row',
  component: ItemRow,
  args: { name: 'Claude Code' },
} satisfies Meta<typeof ItemRow>;
export default meta;

type Story = StoryObj<typeof meta>;
export const WithAction: Story = {
  args: {
    attention: 'Out of date',
    detail: 'Update available',
    control: (
      <button type="button" className="btn btn--sm">
        Update
      </button>
    ),
    onOpen: fn(),
  },
};
