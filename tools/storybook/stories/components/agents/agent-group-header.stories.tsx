import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { AgentGroupHeader } from '../../../../../packages/client/sessions/project-group-header';
import { previewMachine } from '../../../fixtures/agents';

const meta = {
  title: 'Components/Agents/AgentGroupHeader',
  component: AgentGroupHeader,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <div role="tree" aria-label="Agents">
        <Story />
      </div>
    ),
  ],
  args: {
    group: 'working',
    roots: 3,
    folded: false,
    tabbable: true,
    onToggle: fn(),
    onFocus: () => {},
  },
} satisfies Meta<typeof AgentGroupHeader>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Working: Story = {};
export const NeedsYou: Story = { args: { group: 'blocked', roots: 1 } };
export const OfflineMachine: Story = {
  args: {
    group: 'machine:orchard-preview',
    machine: { name: previewMachine.name, offline: true },
    folded: true,
    roots: 2,
  },
};
export const Focused: Story = {
  play: async ({ canvas }) => {
    const group = await canvas.findByRole('treeitem');
    group.focus();
    await expect(group).toHaveFocus();
  },
};
