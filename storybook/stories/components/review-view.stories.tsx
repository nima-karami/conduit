import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { ReviewView } from '../../../webview/components/review-view';
import type { ReviewSource } from '../../../webview/docs';
import { getReviewNav } from '../../../webview/review-nav-store';
import { demoActiveSessionId, demoHome } from '../../fixtures/base';
import {
  commitFilesHost,
  rangeFilesHost,
  reviewBranch,
  reviewChanges,
  reviewCommit,
  reviewDiff,
  reviewRepo,
} from '../../fixtures/review';

const meta = {
  component: ReviewView,
  title: 'Components/Review/ReviewView',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="docpanel__body" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    reviewRepos: [reviewRepo],
    repoChanges: [
      { ...reviewChanges, changes: reviewChanges.changes.filter((file) => !file.staged) },
    ],
    repoGit: { [demoHome]: { kind: 'branch', branch: 'main', dirty: true } },
    fallbackRoot: demoHome,
    home: demoHome,
    diffs: new Map([[reviewDiff.path, reviewDiff]]),
    sessionId: demoActiveSessionId,
    sessionLabel: 'Compass workspace',
    onRequestDiff: fn(),
    onJumpToHunk: fn(),
    onOpenDiff: fn(),
    onGitAction: fn(async () => {}),
    onClose: fn(),
    onSetSource: fn(),
    onOpenCompare: fn(),
    paneTab: 'changes',
    explorerCollapsed: false,
    onTogglePanel: fn(),
    onShowChanges: fn(),
  },
} satisfies Meta<typeof ReviewView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WorkingTree: Story = {};
export const NothingToReview: Story = {
  args: { repoChanges: [{ ...reviewChanges, changes: [] }] },
};

const commitSource = {
  kind: 'commit',
  sha: reviewCommit.sha,
  subject: reviewCommit.subject,
  repoRoot: demoHome,
} satisfies ReviewSource;
const rangeSource = {
  kind: 'range',
  base: { kind: 'branch', ref: 'main' },
  head: { kind: 'branch', ref: reviewBranch },
  repoRoot: demoHome,
} satisfies ReviewSource;

export const Loading: Story = {
  args: { source: commitSource },
  parameters: { host: commitFilesHost('loading') },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Loading commit changes…')).toBeVisible();
  },
};
export const LoadedCommit: Story = {
  args: { source: commitSource },
  parameters: { host: commitFilesHost('ready') },
};
export const CommitReadFailed: Story = {
  args: { source: commitSource },
  parameters: { host: commitFilesHost('error') },
};
export const RangeComparison: Story = {
  args: { source: rangeSource },
  parameters: { host: rangeFilesHost('ready') },
};
export const RangeLoading: Story = {
  args: { source: rangeSource },
  parameters: { host: rangeFilesHost('loading') },
};
export const RangeEmpty: Story = {
  args: { source: rangeSource },
  parameters: { host: rangeFilesHost('empty') },
};
export const RangeReadFailed: Story = {
  args: { source: { ...rangeSource, head: { kind: 'branch', ref: 'feature/removed-redirect' } } },
  parameters: { host: rangeFilesHost('error') },
};
export const NoFilterMatches: Story = {
  play: async ({ canvas }) => {
    const navigator = await waitFor(() => {
      const model = getReviewNav();
      if (!model) throw new Error('Review has not published its file navigator');
      return model;
    });
    navigator.onFilter('catalogue');
    await expect(await canvas.findByText('No files match the filter')).toBeVisible();
  },
};
