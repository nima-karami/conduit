import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import type { AgentRowModel } from '../../../../../packages/client/sessions/session-card';
import { AgentRow } from '../../../../../packages/client/sessions/session-card';
import { demoSessions, LONG_TEXT } from '../../../fixtures/base';

const row: AgentRowModel = {
  depth: 0,
  state: 'working',
  effectiveState: 'working',
  stateSince: Date.parse('2026-01-15T09:55:00Z'),
  childIds: [],
  descendantCount: 0,
  childState: null,
  folded: false,
};
const meta = {
  title: 'Components/Agents/AgentRow',
  component: AgentRow,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div role="tree" aria-label="Agents" style={{ width: 300 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    session: demoSessions[0],
    row,
    icon: { type: 'kind', kind: 'codex' },
    label: demoSessions[0].name,
    tooltip: demoSessions[0].name,
    now: Date.parse('2026-01-15T10:00:00Z'),
    selected: false,
    tabbable: true,
    pinned: false,
    editing: false,
    onEditStart: fn(),
    onEditEnd: fn(),
    onRename: fn(),
    onSelect: fn(),
    onPin: fn(),
    onClose: fn(),
    onRelaunch: fn(),
    onFold: fn(),
  },
} satisfies Meta<typeof AgentRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};
export const NeedsYou: Story = {
  args: {
    row: { ...row, state: 'blocked', effectiveState: 'blocked' },
    statusText: { text: 'Confirm inventory source' },
  },
};
export const Selected: Story = { args: { selected: true } };
export const SomeoneElses: Story = {
  args: { person: { id: 'sam', name: 'Sam' }, machine: { name: 'Sam’s laptop' } },
};
export const WaitsToMove: Story = { args: { move: 'Moves to Checkout when finished' } };
export const Stopped: Story = {
  args: {
    session: { ...demoSessions[0], status: 'exited' },
    row: { ...row, state: 'stopped', effectiveState: 'stopped' },
  },
};
export const PinnedLongName: Story = {
  args: { pinned: true, session: { ...demoSessions[0], name: LONG_TEXT }, label: LONG_TEXT },
};
export const NotSharedYet: Story = {
  args: { waiting: { label: 'Not shared yet', onAsk: fn() } },
};
export const Renaming: Story = { args: { editing: true } };
export const ChosenIcon: Story = {
  args: { icon: { type: 'lucide', name: 'rocket' } },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('svg.lucide-rocket')).toBeVisible(), {
      timeout: 10_000,
    });
  },
};
