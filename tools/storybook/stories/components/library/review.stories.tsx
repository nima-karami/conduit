import type { Meta, StoryObj } from '@storybook/react-vite';
import { Review } from '../../../../../packages/client/dashboard/library/review';
import { LibraryStage, Loaded } from '../../../fixtures/library';

const nothing = () => {};

const meta = {
  title: 'Components/Library/Review',
  component: Review,
  parameters: { layout: 'fullscreen' },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Pending: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={({ api }) => api.change('review')}>
        {(change) => <Review change={change} open={nothing} done={nothing} back={nothing} />}
      </Loaded>
    </LibraryStage>
  ),
};
export const OutOfDate: Story = {
  render: () => (
    <LibraryStage>
      <Loaded load={({ api }) => api.change('other')}>
        {(change) => <Review change={change} open={nothing} done={nothing} back={nothing} />}
      </Loaded>
    </LibraryStage>
  ),
};
