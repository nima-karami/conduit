import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { ReviewSourceControl } from '../../../../../packages/client/review/review-source-control';
import { demoActiveSessionId, demoHome, LONG_TEXT } from '../../../fixtures/base';
import { reviewCommit, reviewHistoryHost } from '../../../fixtures/review';

const meta = {
  component: ReviewSourceControl,
  title: 'Components/Review/ReviewSourceControl',
  parameters: { layout: 'centered', host: reviewHistoryHost('ready') },
  args: {
    sessionId: demoActiveSessionId,
    repoRoot: demoHome,
    locked: false,
    onSetSource: fn(),
    onOpenCompare: fn(),
  },
} satisfies Meta<typeof ReviewSourceControl>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WorkingTree: Story = {};
export const Staged: Story = { args: { source: { kind: 'working', scope: 'staged' } } };
export const Locked: Story = { args: { locked: true } };
export const LongCommitSubject: Story = {
  args: { source: { kind: 'commit', sha: reviewCommit.sha, subject: LONG_TEXT } },
};
export const SourceMenu: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review source' }));
  },
};
