import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { DetachedNotes } from '../../../../../packages/client/notes/note-thread';
import { LONG_TEXT } from '../../../fixtures/base';
import { reviewNote } from '../../../fixtures/review';

const meta = {
  component: DetachedNotes,
  title: 'Components/Review/DetachedNotes',
  parameters: { layout: 'centered' },
  args: {
    notes: [{ note: reviewNote, line: null }],
    disabled: false,
    onResolve: fn(),
    onDelete: fn(),
  },
} satisfies Meta<typeof DetachedNotes>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Detached: Story = {};
export const Empty: Story = { args: { notes: [] } };
export const Disabled: Story = { args: { disabled: true } };
export const LongBody: Story = {
  args: { notes: [{ note: { ...reviewNote, body: LONG_TEXT }, line: null }] },
};
export const Multiple: Story = {
  args: {
    notes: [
      ...meta.args.notes,
      {
        note: {
          ...reviewNote,
          id: 'note-route-type',
          line: 8,
          snippet: 'export type SignInRoute = string;',
          body: 'Can this type use the route union?',
        },
        line: null,
      },
    ],
  },
};
