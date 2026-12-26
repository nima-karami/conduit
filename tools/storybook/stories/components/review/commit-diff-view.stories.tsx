import type { Meta, StoryObj } from '@storybook/react-vite';
import { commitDiffPath } from '../../../../../packages/client/editor/docs';
import { CommitDiffView } from '../../../../../packages/client/source-control/commit-view';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { commitFilesHost, reviewCommit } from '../../../fixtures/review';

const meta = {
  component: CommitDiffView,
  title: 'Components/Review/CommitDiffView',
  parameters: { layout: 'fullscreen', host: commitFilesHost('ready') },
  decorators: [
    (Story) => (
      <div className="termwrap docpanel__body" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    sessionId: demoActiveSessionId,
    root: demoHome,
    path: commitDiffPath(reviewCommit.sha, 'src/auth.ts'),
  },
} satisfies Meta<typeof CommitDiffView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Loading: Story = { parameters: { host: commitFilesHost('loading') } };
export const NotInCommit: Story = {
  args: {
    path: commitDiffPath(
      reviewCommit.sha,
      'docs/workspace-administration/invitation-and-sign-in-redirect-troubleshooting.md',
    ),
  },
};
