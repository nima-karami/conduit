import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ChangePeek } from '../../../../../packages/client/source-control/change-peek';
import { LONG_TEXT } from '../../../fixtures/base';
import { reviewDiff, reviewNote } from '../../../fixtures/review';

const meta = {
  component: ChangePeek,
  title: 'Components/Review/ChangePeek',
  parameters: { layout: 'centered' },
  // The centre pane it sits in is ink in every theme.
  decorators: [
    (Story) => (
      <div className="termwrap">
        <Story />
      </div>
    ),
  ],
  args: {
    marker: {
      kind: 'modified',
      startLine: 1,
      endLine: 1,
      addedLines: 1,
      removedLines: 1,
      oldRange: [1, 1],
      removedText: [reviewDiff.head.trim()],
    },
    index: 0,
    total: 2,
    path: reviewDiff.path,
    untracked: false,
    hashes: null,
    onClose: fn(),
    onNext: fn(),
    onPrev: fn(),
    onAnnounce: fn(),
  },
} satisfies Meta<typeof ChangePeek>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Modified: Story = {};
export const UntrackedAddition: Story = {
  args: {
    untracked: true,
    marker: {
      ...meta.args.marker,
      kind: 'added',
      removedText: [],
      removedLines: 0,
      oldRange: [1, 0],
    },
  },
};
export const DeletedLongLine: Story = {
  args: {
    index: 1,
    marker: {
      ...meta.args.marker,
      kind: 'deleted',
      addedLines: 0,
      removedText: [`export const help = '${LONG_TEXT}';`],
    },
    path: `/demo/compass/${reviewNote.path}`,
  },
};
