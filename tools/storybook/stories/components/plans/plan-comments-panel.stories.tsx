import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { PlanCommentsPanel } from '../../../../../packages/client/plans/plan-comments-panel';
import { LONG_TEXT } from '../../../fixtures/base';
import { orchardBlocks, orchardComments } from '../../../fixtures/plans';

const meta = {
  title: 'Components/Plans/Plan comments panel',
  component: PlanCommentsPanel,
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    anchored: orchardComments,
    blocks: orchardBlocks,
    disabled: false,
    onAdd: fn(),
    onEdit: fn(),
    onResolve: fn(),
    onDelete: fn(),
    onReattach: fn(),
    onJump: fn(),
    onRetry: fn(),
  },
} satisfies Meta<typeof PlanCommentsPanel>;
export default meta;

type Story = StoryObj<typeof meta>;
export const OpenAndResolved: Story = {};
export const Empty: Story = { args: { anchored: [] } };
export const AwaitingComments: Story = { args: { disabled: true } };
export const SaveFailed: Story = { args: { unsavedIds: new Set(['refresh-check']) } };
export const Detached: Story = {
  args: { anchored: orchardComments.map((entry) => ({ ...entry, index: null })) },
};
export const LongComment: Story = {
  args: {
    anchored: orchardComments.map((entry) => ({
      ...entry,
      comment: { ...entry.comment, text: LONG_TEXT },
    })),
  },
};

function openCommentAction(name: string, visible: string): NonNullable<Story['play']> {
  return async ({ canvas }) => {
    const buttons = canvas.getAllByRole('button', { name });
    await userEvent.click(buttons[0]);
    await expect(await canvas.findByText(visible, { exact: true })).toBeVisible();
  };
}
export const AddComment: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add comment' }));
    await expect(await canvas.findByRole('textbox')).toHaveFocus();
  },
};
export const Reply: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getAllByRole('button', { name: 'Reply' })[0]);
    await expect(await canvas.findByRole('textbox')).toHaveFocus();
  },
};
export const Edit: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getAllByRole('button', { name: 'Edit' })[0]);
    await expect(await canvas.findByRole('textbox')).toHaveValue(orchardComments[0].comment.text);
  },
};
export const DeleteConfirmation: Story = {
  play: openCommentAction('Delete', 'Delete this comment?'),
};
export const ReattachPicker: Story = {
  args: Detached.args,
  play: async ({ canvas, canvasElement }) => {
    await userEvent.click(canvas.getAllByRole('button', { name: 'Re-attach to…' })[0]);
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole('listbox'),
    ).toBeVisible();
  },
};
export const AllResolved: Story = {
  args: {
    anchored: orchardComments.map((entry) => ({
      ...entry,
      comment: { ...entry.comment, status: 'resolved', sentAt: '2026-01-15T09:48:00Z' },
    })),
  },
};
export const NoBlocksToCommentOn: Story = { args: { anchored: [], blocks: [] } };
