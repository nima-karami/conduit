import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { PlanActionBar } from '../../../../../packages/client/plans/plan-action-bar';

const meta = {
  title: 'Components/Plans/Plan action bar',
  component: PlanActionBar,
  args: {
    pending: 3,
    live: true,
    sendBlockedReason: null,
    saveState: 'saved',
    source: false,
    nextCount: 2,
    onSend: fn(),
    onToggleSource: fn(),
    onNextChange: fn(),
    onRetrySave: fn(),
  },
} satisfies Meta<typeof PlanActionBar>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Saved: Story = {};
export const Pending: Story = { args: { saveState: 'pending' } };
export const Saving: Story = { args: { saveState: 'saving' } };
export const SaveFailed: Story = { args: { saveState: 'failed' } };
export const ReadOnlySource: Story = { args: { saveState: 'readonly', source: true } };
export const NoChanges: Story = { args: { pending: 0, nextCount: 0 } };
export const CopyForOfflineSession: Story = { args: { live: false } };
export const SendBlocked: Story = {
  args: { sendBlockedReason: 'Wait for the latest comments to finish saving before sending.' },
};
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Next change (2)' })).toHaveFocus();
  },
};

export const OfflineWithNoPendingUpdates: Story = {
  args: { live: false, pending: 0, nextCount: 0 },
};
