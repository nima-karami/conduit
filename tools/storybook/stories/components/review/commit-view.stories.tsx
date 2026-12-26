import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { CommitView } from '../../../../../packages/client/source-control/commit-view';
import { demoActiveSessionId, demoHome, LONG_TEXT } from '../../../fixtures/base';
import { commitFilesHost, reviewCommit } from '../../../fixtures/review';

const meta = {
  component: CommitView,
  title: 'Components/Review/CommitView',
  parameters: { layout: 'fullscreen', host: commitFilesHost('ready') },
  // The centre pane it sits in is ink in every theme.
  decorators: [
    (Story) => (
      <div className="termwrap">
        <Story />
      </div>
    ),
  ],
  args: {
    sessionId: demoActiveSessionId,
    root: demoHome,
    commit: reviewCommit,
    onOpenFile: fn(),
    onReviewCommit: fn(),
  },
} satisfies Meta<typeof CommitView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Loading: Story = { parameters: { host: commitFilesHost('loading') } };
export const NoFiles: Story = { parameters: { host: commitFilesHost('empty') } };
export const ReadFailed: Story = { parameters: { host: commitFilesHost('error') } };
export const Unavailable: Story = { args: { commit: undefined } };
export const LongMergeSubject: Story = {
  args: { commit: { ...reviewCommit, subject: LONG_TEXT, parents: ['bebaf44', 'af7a129'] } },
};
