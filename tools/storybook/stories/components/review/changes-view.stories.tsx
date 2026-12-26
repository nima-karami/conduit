import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { BranchChip } from '../../../../../packages/client/source-control/branch-chip';
import { ChangesView } from '../../../../../packages/client/source-control/changes-view';
import { changesModel } from '../../../../../packages/client/source-control/changes-view-model';
import type { RepoChanges } from '../../../../../packages/workspace/protocol';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewChanges, reviewRepo } from '../../../fixtures/review';

function model(repoChanges: RepoChanges[] | undefined, repos = [reviewRepo]) {
  const result = changesModel({ session: { repos, roots: [demoHome] }, repoChanges, view: 'all' });
  if (result.kind === 'no-session') throw new Error('Expected an active review session');
  return result;
}

const meta = {
  component: ChangesView,
  title: 'Components/Review/ChangesView',
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <aside className="rightpane">
        <Story />
      </aside>
    ),
  ],
  args: {
    model: model([reviewChanges]),
    collapsedRepos: new Set<string>(),
    activeTarget: null,
    reviewTitle: 'Review changes',
    onReview: fn(),
    onRefresh: fn(),
    onRetryRepo: fn(),
    onSetView: fn(),
    onOpenDiff: fn(),
    onAction: fn(async () => {}),
    onChangeContextMenu: fn(),
    onRepoHeadContextMenu: fn(),
    onRepoContext: fn(),
    onPickActiveRepo: fn(),
    renderChip: (repo, headName) => (
      <BranchChip
        repo={repo}
        headName={headName}
        sessionId={demoActiveSessionId}
        git={{ kind: 'branch', branch: 'main', dirty: true }}
        onViewHistory={fn()}
        onSwitched={fn()}
        onActivate={fn()}
      />
    ),
  },
} satisfies Meta<typeof ChangesView>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Populated: Story = {};
/** The session's one home repo: the bottom bar names its branch, so no head is drawn. */
export const OneHomeRepo: Story = { args: { bareRepo: true } };
export const Loading: Story = { args: { model: model(undefined) } };
export const NoRepositories: Story = { args: { model: model([], []) } };
export const Clean: Story = { args: { model: model([{ ...reviewChanges, changes: [] }]) } };
export const RefreshFailed: Story = {
  args: {
    model: model([
      { ...reviewChanges, changes: [], lines: false, refreshedAt: 0, error: 'not-found' },
    ]),
  },
};

export const Detecting: Story = { args: { model: { kind: 'detecting' } } };
