import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { diffBoard } from '../../../src/conduit-proposal';
import { BoardProposalBanner } from '../../../webview/components/proposal-banner';
import { orchardBoard, proposedBoard } from '../../fixtures/plans';

const meta = {
  title: 'Components/Plans/Board proposal banner',
  component: BoardProposalBanner,
  args: { diff: diffBoard(orchardBoard, proposedBoard), onAccept: fn(), onReject: fn() },
} satisfies Meta<typeof BoardProposalBanner>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Summary: Story = {};
export const ExpandedWithLongTitle: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'View diff' }));
    await expect(canvas.getByRole('list')).toBeVisible();
  },
};
export const EmptyDiff: Story = {
  args: { diff: diffBoard(orchardBoard, orchardBoard) },
  play: ExpandedWithLongTitle.play,
};
