import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ReviewView } from '../../../webview/components/review-view';
import { demoActiveSessionId, demoHome } from '../../fixtures/base';
import {
  commitFilesHost,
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
export const Loading: Story = { args: { repoChanges: undefined, diffs: new Map() } };
export const CommitReadFailed: Story = {
  args: {
    source: {
      kind: 'commit',
      sha: reviewCommit.sha,
      subject: reviewCommit.subject,
      repoRoot: demoHome,
    },
  },
  parameters: { host: commitFilesHost('error') },
};
