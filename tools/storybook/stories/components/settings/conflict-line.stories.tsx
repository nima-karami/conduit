import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { ConflictLine } from '../../../../../packages/client/source-control/conflict-line';
import { LONG_TEXT } from '../../../fixtures/base';
import { workshop } from '../../../fixtures/settings-machines';

const meta = {
  title: 'Components/Settings/Conflict line',
  component: ConflictLine,
  args: {
    machine: workshop.name,
    state: { kind: 'stale', current: 'Resume agents', onApplyMine: fn(), onUseTheirs: fn() },
  },
} satisfies Meta<typeof ConflictLine>;
export default meta;

type Story = StoryObj<typeof meta>;
export const ChangedSetting: Story = {};
export const ChangedFile: Story = {
  args: { state: { kind: 'stale', current: null, onApplyMine: fn(), onUseTheirs: fn() } },
};
export const LongCurrentValue: Story = {
  args: { state: { kind: 'stale', current: LONG_TEXT, onApplyMine: fn(), onUseTheirs: fn() } },
};
export const Unsaved: Story = {
  args: { state: { kind: 'unsaved', message: 'The machine disconnected.', onTryAgain: fn() } },
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Try again' })).toHaveFocus();
  },
};
