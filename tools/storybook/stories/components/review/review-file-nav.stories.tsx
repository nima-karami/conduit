import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ReviewFileNav } from '../../../../../packages/client/review/review-file-nav';
import { reviewFileKey } from '../../../../../packages/client/review/review-repos';
import { demoHome } from '../../../fixtures/base';
import { reviewFiles } from '../../../fixtures/review';

const meta = {
  component: ReviewFileNav,
  title: 'Components/Review/ReviewFileNav',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <aside className="rightpane" style={{ height: '100vh' }}>
        <Story />
      </aside>
    ),
  ],
  args: {
    blocks: [
      {
        sections: [
          { id: 'staged', label: 'Staged', files: reviewFiles.filter((file) => file.staged) },
          { id: 'unstaged', label: 'Unstaged', files: reviewFiles.filter((file) => !file.staged) },
        ],
      },
    ],
    activeKey: reviewFileKey(reviewFiles[0]),
    reviewed: new Set<string>(),
    canMark: (): boolean => true,
    onPick: fn(),
    onToggleReviewed: fn(),
    onSectionReview: fn(),
  },
} satisfies Meta<typeof ReviewFileNav>;
export default meta;
type Story = StoryObj<typeof meta>;

export const StagedAndUnstaged: Story = {};
export const Empty: Story = { args: { blocks: [], activeKey: null } };
export const LinesPending: Story = {
  args: { linesPendingRoots: new Set([demoHome]), canMark: () => false },
};
export const Reviewed: Story = { args: { reviewed: new Set([reviewFileKey(reviewFiles[1])]) } };
export const HideReviewed: Story = { args: { ...Reviewed.args, showReviewed: false } };
