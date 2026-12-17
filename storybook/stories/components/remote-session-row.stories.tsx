import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { RemoteSessionRow } from '../../../webview/components/remote-session-row';
import { demoProjects, LONG_TEXT } from '../../fixtures/base';
import { remoteRow } from '../../fixtures/links';

const now = Date.parse('2026-01-15T10:00:00Z');
const meta = {
  component: RemoteSessionRow,
  title: 'Components/Links/Remote session row',
  decorators: [
    (Story) => (
      <div className="sidebar" role="tree" style={{ width: 264 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    row: remoteRow,
    spaces: demoProjects,
    now,
    level: 1,
    guides: [],
    lastChild: true,
    selected: false,
    tabbable: true,
    tree: {
      sessionId: remoteRow.id,
      parentId: null,
      depth: 0,
      state: 'idle',
      effectiveState: 'idle',
      stateSince: now - 180_000,
      childIds: [],
      descendantCount: 0,
      childState: null,
      folded: false,
    },
    onSelect: fn(),
    onToggleFold: fn(),
    onTooltipEscape: fn(),
    onRenameEnd: fn(),
    onContextMenu: fn(),
    onFocus: fn(),
  },
} satisfies Meta<typeof RemoteSessionRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {};
export const Selected: Story = { args: { selected: true } };
export const Offline: Story = { args: { row: { ...remoteRow, machineState: 'down' } } };
export const NeedsYou: Story = {
  args: {
    row: {
      ...remoteRow,
      session: {
        ...remoteRow.session,
        attention: {
          attentionReason: 'blocked',
          completions: 0,
          blockedStatusText: { text: 'Approve catalogue publication' },
        },
      },
    },
    tree: { ...meta.args.tree, state: 'blocked', effectiveState: 'blocked' },
  },
};
export const FoldedGroup: Story = {
  args: {
    tree: {
      ...meta.args.tree,
      folded: true,
      childIds: ['remote:orchard-workshop:orchard-check'],
      descendantCount: 1,
      childState: 'blocked',
    },
  },
};
export const Renaming: Story = { args: { editing: true } };
export const LongLabel: Story = {
  args: { row: { ...remoteRow, session: { ...remoteRow.session, label: LONG_TEXT } } },
};
export const KeyboardFocus: Story = {
  play: async ({ canvas }) => {
    await userEvent.tab();
    await expect(canvas.getByRole('treeitem')).toHaveFocus();
  },
};
