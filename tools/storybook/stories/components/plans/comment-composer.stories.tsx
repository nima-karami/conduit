import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { CommentComposer } from '../../../../../packages/client/plans/plan-comments-panel';
import { MAX_COMMENT_TEXT } from '../../../../../packages/workspace/plans/plan-comments';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  title: 'Components/Plans/Comment composer',
  component: CommentComposer,
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
  args: { label: 'Comment on this section', onSave: fn(), onCancel: fn() },
} satisfies Meta<typeof CommentComposer>;
export default meta;

type Story = StoryObj<typeof meta>;
export const NewComment: Story = {};
export const Editing: Story = {
  args: { label: 'Edit comment', initialBody: 'Can we confirm the retry window before release?' },
};
export const LongDraft: Story = { args: { initialBody: LONG_TEXT } };
export const AtLimit: Story = {
  args: { initialBody: `${LONG_TEXT}\n`.repeat(MAX_COMMENT_TEXT).slice(0, MAX_COMMENT_TEXT) },
};

export const WhitespaceDraft: Story = { args: { initialBody: '   ' } };
