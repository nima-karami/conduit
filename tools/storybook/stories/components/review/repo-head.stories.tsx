import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { BranchChip } from '../../../../../packages/client/source-control/branch-chip';
import { RepoHead } from '../../../../../packages/client/source-control/repo-head';
import { demoActiveSessionId, demoHome } from '../../../fixtures/base';
import { reviewChanges, reviewRepo } from '../../../fixtures/review';

const meta = {
  component: RepoHead,
  title: 'Components/Review/RepoHead',
  parameters: { layout: 'centered' },
  // A size container takes no width from its content.
  decorators: [
    (Story) => (
      <div style={{ width: 320 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    head: {
      repo: reviewRepo,
      label: 'Compass',
      changes: reviewChanges.changes,
      staged: reviewChanges.changes.filter((item) => item.staged),
      unstaged: reviewChanges.changes.filter((item) => !item.staged),
      lines: true,
    },
    tag: 'home',
    view: 'all',
    collapsed: false,
    onToggle: fn(),
    onActivate: fn(),
    onContextMenu: fn(),
    chip: (
      <BranchChip
        sessionId={demoActiveSessionId}
        repo={reviewRepo}
        headName="Compass"
        git={{ kind: 'branch', branch: 'main', dirty: true }}
        onViewHistory={fn()}
        onSwitched={fn()}
        onActivate={fn()}
      />
    ),
  },
} satisfies Meta<typeof RepoHead>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Expanded: Story = {};
export const Collapsed: Story = { args: { collapsed: true } };
export const LongNestedName: Story = {
  args: {
    tag: 'nested',
    head: {
      ...meta.args.head,
      label: 'Invitation and workspace administration documentation',
      sub: '/demo/compass/docs',
    },
  },
};
export const ActivePicker: Story = {
  args: {
    view: 'active',
    picker: {
      rows: [
        { root: demoHome, name: 'Compass', tag: 'home', checked: true },
        { root: '/demo/compass-docs', name: 'Compass docs', tag: 'attached', checked: false },
      ],
      pinned: true,
      onPick: fn(),
      onShowAll: fn(),
    },
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Active repo: Compass/ }));
  },
};
