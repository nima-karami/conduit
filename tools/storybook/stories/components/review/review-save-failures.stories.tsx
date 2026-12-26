import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { ReviewSaveFailures } from '../../../../../packages/client/review/review-save-failures';

const mark = {
  path: 'src/review/review.ts',
  source: 'working',
  contentHash: 'a',
  at: '2026-12-01',
};
const meta = {
  title: 'Components/Review/ReviewSaveFailures',
  component: ReviewSaveFailures,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div style={{ width: 'min(520px, 100vw)' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    onRetryNote: fn(),
    onDiscardNote: fn(),
    onRetryMark: fn(),
    onDiscardMark: fn(),
    notes: [
      {
        root: '/repo',
        id: 1,
        status: 'failed',
        change: {
          patch: {
            op: 'edit',
            id: 'first',
            body: 'Check the empty state before showing the table.',
          },
        },
      },
      {
        root: '/repo',
        id: 2,
        status: 'gone',
        change: {
          patch: {
            op: 'edit',
            id: 'second',
            body: 'Keep the error next to the field it describes.',
          },
        },
      },
    ],
    marks: [{ root: '/repo', id: 3, status: 'failed', change: { mark, on: true } }],
  },
} satisfies Meta<typeof ReviewSaveFailures>;
export default meta;

type Story = StoryObj<typeof meta>;
export const FailedChanges: Story = {
  play: async ({ canvas, args }) => {
    await expect(canvas.getByText('review.ts')).toHaveAttribute('title', 'src/review/review.ts');
    await userEvent.click(canvas.getAllByRole('button', { name: /^Retry$/ })[0]);
    await expect(args.onRetryNote).toHaveBeenCalledWith(1);
    await userEvent.click(canvas.getByRole('button', { name: 'Keep as new note' }));
    await expect(args.onRetryNote).toHaveBeenCalledWith(2);
    await userEvent.click(canvas.getAllByRole('button', { name: /^Discard$/ })[2]);
    await expect(args.onDiscardMark).toHaveBeenCalledWith(3);
  },
};
