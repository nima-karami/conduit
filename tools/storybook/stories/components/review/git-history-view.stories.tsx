import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { GitHistoryView } from '../../../../../packages/client/source-control/git-history-view';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewHistoryHost, reviewRepo } from '../../../fixtures/review';

const meta = {
  component: GitHistoryView,
  title: 'Components/Review/GitHistoryView',
  parameters: { layout: 'fullscreen', host: reviewHistoryHost('ready') },
  decorators: [
    (Story) => (
      <div className="termwrap docpanel__body" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    sessionId: demoActiveSessionId,
    repoRoot: demoHome,
    repos: [reviewRepo],
    onRetarget: fn(),
    onOpenCommitFile: fn(),
    onReviewCommit: fn(),
  },
} satisfies Meta<typeof GitHistoryView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Empty: Story = { parameters: { host: reviewHistoryHost('empty') } };
export const Loading: Story = { parameters: { host: reviewHistoryHost('loading') } };

export const ReadFailed: Story = {
  parameters: { host: reviewHistoryHost('error') },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Retry' })).toBeEnabled();
  },
};
