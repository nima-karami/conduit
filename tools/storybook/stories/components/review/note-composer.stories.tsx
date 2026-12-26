import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { NoteComposer } from '../../../../../packages/client/notes/note-thread';
import { LONG_TEXT } from '../../../fixtures/base';
import { reviewNote } from '../../../fixtures/review';

const meta = {
  component: NoteComposer,
  title: 'Components/Review/NoteComposer',
  parameters: { layout: 'centered' },
  args: {
    label: 'Note on line 1',
    onSave: fn(),
    onCancel: fn(),
    onBodyChange: fn(),
    onDirtyChange: fn(),
  },
} satisfies Meta<typeof NoteComposer>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Empty: Story = {};
export const Draft: Story = {
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole('textbox'), reviewNote.body);
  },
};
export const EditingLongNote: Story = { args: { initialBody: LONG_TEXT } };
export const OpenNoteLimit: Story = {
  args: { refused: 'Resolve an open note before adding another.' },
};
export const SaveDisabled: Story = {
  ...Draft,
  args: { saveDisabled: true },
};
