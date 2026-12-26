import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import type { ReviewNavModel } from '../../../../../packages/client/review/review-nav-store';
import { ReviewNavigator } from '../../../../../packages/client/review/review-navigator';
import { reviewFileKey } from '../../../../../packages/client/review/review-repos';
import { demoHome } from '../../../fixtures/base';
import { reviewChanges, reviewFiles, reviewRepo } from '../../../fixtures/review';

const model: ReviewNavModel = {
  source: undefined,
  files: reviewFiles,
  groups: null,
  repoRoot: demoHome,
  repoCount: 1,
  totalCount: reviewFiles.length,
  activeKey: reviewFileKey(reviewFiles[0]),
  reviewed: new Set<string>(),
  canMark: () => true,
  filter: '',
  onPick: fn(),
  onToggleReviewed: fn(),
  onFilter: fn(),
};
const meta = {
  component: ReviewNavigator,
  title: 'Components/Review/ReviewNavigator',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <aside className="rightpane" style={{ height: '100vh' }}>
        <Story />
      </aside>
    ),
  ],
  args: {
    model,
    repoChanges: [reviewChanges],
    onAction: fn(async () => {}),
    onRefresh: fn(),
    onReviewScope: fn(),
  },
} satisfies Meta<typeof ReviewNavigator>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Loading: Story = { args: { model: null, repoChanges: undefined } };
export const NoChanges: Story = {
  args: {
    model: { ...model, files: [], totalCount: 0, activeKey: null },
    repoChanges: [{ ...reviewChanges, changes: [] }],
  },
};
export const NoFilterMatches: Story = {
  args: { model: { ...model, files: [], activeKey: null, filter: 'test-results' } },
};
export const Grouped: Story = {
  args: {
    model: {
      ...model,
      repoRoot: null,
      groups: [{ root: demoHome, name: reviewRepo.name, files: reviewFiles, reviewed: 0 }],
    },
  },
};
