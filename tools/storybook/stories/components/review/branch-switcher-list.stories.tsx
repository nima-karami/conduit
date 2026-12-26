import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { BranchSwitcherList } from '../../../../../packages/client/source-control/branch-switcher-menu';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewRefsHost } from '../../../fixtures/review';

const meta = {
  component: BranchSwitcherList,
  title: 'Components/Review/BranchSwitcherList',
  parameters: { layout: 'centered', host: reviewRefsHost('ready') },
  args: {
    sessionId: demoActiveSessionId,
    repoRoot: demoHome,
    switchable: true,
    switching: false,
    onSelect: fn(),
    onArrowUpFromFilter: fn(),
  },
} satisfies Meta<typeof BranchSwitcherList>;
export default meta;

type Story = StoryObj<typeof meta>;
export const Branches: Story = {};
export const Loading: Story = { parameters: { host: reviewRefsHost('loading') } };
export const NoOtherBranches: Story = { parameters: { host: reviewRefsHost('empty') } };
export const ReadFailed: Story = { parameters: { host: reviewRefsHost('error') } };
export const Switching: Story = { args: { switching: true } };
export const ReadOnly: Story = { args: { switchable: false } };
export const NoMatches: Story = {
  play: async ({ canvas }) => {
    await userEvent.type(canvas.getByRole('textbox'), 'release-candidate');
  },
};
