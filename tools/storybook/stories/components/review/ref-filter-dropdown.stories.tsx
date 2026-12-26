import type { Meta, StoryObj } from '@storybook/react-vite';
import { useArgs } from 'storybook/preview-api';
import { fn, userEvent } from 'storybook/test';
import { RefFilterDropdown } from '../../../../../packages/client/source-control/ref-filter-dropdown';
import { reviewBranch, reviewRefs } from '../../../fixtures/review';

const meta = {
  component: RefFilterDropdown,
  title: 'Components/Review/RefFilterDropdown',
  parameters: { layout: 'centered' },
  render: function RefFilterExample(args) {
    const [, updateArgs] = useArgs<typeof args>();
    return (
      <RefFilterDropdown
        {...args}
        onRefFilter={(refFilter) => {
          updateArgs({ refFilter });
          args.onRefFilter(refFilter);
        }}
      />
    );
  },
  args: { refFilter: null, refOptions: reviewRefs, onRefFilter: fn() },
} satisfies Meta<typeof RefFilterDropdown>;
export default meta;

type Story = StoryObj<typeof meta>;
export const AllBranches: Story = {};
export const FilteredToLongBranch: Story = { args: { refFilter: reviewBranch } };
export const MenuOpen: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button'));
  },
};
export const NoRefs: Story = { ...MenuOpen, args: { refOptions: [] } };
