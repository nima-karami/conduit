import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PlanCommentsPanel } from '../../../webview/components/plan-comments-panel';
import { LONG_TEXT } from '../../fixtures/base';
import { orchardBlocks, orchardComments } from '../../fixtures/plans';

const meta = {
  title: 'Components/Plans/Plan comments panel',
  component: PlanCommentsPanel,
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    anchored: orchardComments,
    blocks: orchardBlocks,
    disabled: false,
    onAdd: fn(),
    onEdit: fn(),
    onResolve: fn(),
    onDelete: fn(),
    onReattach: fn(),
    onJump: fn(),
    onRetry: fn(),
  },
} satisfies Meta<typeof PlanCommentsPanel>;
export default meta;

type Story = StoryObj<typeof meta>;
export const OpenAndResolved: Story = {};
export const Empty: Story = { args: { anchored: [] } };
export const AwaitingComments: Story = { args: { disabled: true } };
export const SaveFailed: Story = { args: { unsavedIds: new Set(['refresh-check']) } };
export const Detached: Story = {
  args: { anchored: orchardComments.map((entry) => ({ ...entry, index: null })) },
};
export const LongComment: Story = {
  args: {
    anchored: orchardComments.map((entry) => ({
      ...entry,
      comment: { ...entry.comment, text: LONG_TEXT },
    })),
  },
};
