import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { BranchChip } from '../../../../../packages/client/source-control/branch-chip';
import { demoActiveSessionId } from '../../../fixtures/base';
import { reviewBranch, reviewRefsHost, reviewRepo } from '../../../fixtures/review';

const meta = {
  component: BranchChip,
  title: 'Components/Review/BranchChip',
  parameters: { layout: 'centered', host: reviewRefsHost('ready') },
  args: {
    repo: reviewRepo,
    sessionId: demoActiveSessionId,
    headName: reviewRepo.name,
    git: { kind: 'branch', branch: 'main' },
    onViewHistory: fn(),
    onSwitched: fn(),
    onActivate: fn(),
  },
} satisfies Meta<typeof BranchChip>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Clean: Story = {};
export const DirtyLongBranch: Story = {
  args: { git: { kind: 'branch', branch: reviewBranch, dirty: true } },
};
export const Detached: Story = { args: { git: { kind: 'detached', sha: '6de7f9d' } } };
export const Unborn: Story = { args: { git: { kind: 'branch', branch: 'main', unborn: true } } };
export const Unknown: Story = { args: { git: undefined } };
export const Open: Story = {
  play: async ({ canvas }) => {
    canvas.getByRole('button').focus();
    await userEvent.keyboard('{Enter}');
  },
};
