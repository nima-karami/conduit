import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { NoteThread } from '../../../../../packages/client/notes/note-thread';
import { LONG_TEXT } from '../../../fixtures/base';
import { reviewNote } from '../../../fixtures/review';

const meta = {
  component: NoteThread,
  title: 'Components/Review/NoteThread',
  parameters: { layout: 'centered' },
  args: { note: reviewNote, disabled: false, onEdit: fn(), onResolve: fn(), onDelete: fn() },
} satisfies Meta<typeof NoteThread>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Open: Story = {};
export const Disabled: Story = { args: { disabled: true } };
export const Resolved: Story = {
  args: { note: { ...reviewNote, resolvedAt: '2026-01-15T09:30:00Z' } },
};
export const Sent: Story = {
  args: { note: { ...reviewNote, sentAt: '2026-01-15T09:30:00Z' } },
};
export const LongBody: Story = { args: { note: { ...reviewNote, body: LONG_TEXT } } };
export const Editing: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Edit' }));
  },
};
