import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentIdentity } from '../../../../../packages/client/dashboard/agents/agent-row';
import { readItems, rowOf } from '../../../../../packages/client/dashboard/agents/agent-tree';
import { demoDirectory } from '../../../../../packages/client/dashboard/network.fake';
import '../../../../../packages/client/dashboard/agents/agents.css';

const row = rowOf(readItems(demoDirectory, Date.now())[0]);

const meta = {
  title: 'Components/Dashboard/AgentIdentity',
  component: AgentIdentity,
  args: {
    row,
    actions: {
      open: fn(),
      menu: fn(),
      canMove: () => true,
      canDrop: () => false,
      drop: fn(),
      drag: fn(),
      renaming: null,
      menuOn: null,
      renamed: fn(),
    },
    onRenamed: fn(),
  },
  render: (args) => (
    <div className="agent-row" style={{ position: 'relative', height: 45 }}>
      <AgentIdentity {...args} />
    </div>
  ),
} satisfies Meta<typeof AgentIdentity>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AtRest: Story = {};
export const Renaming: Story = { args: { actions: { ...meta.args.actions, renaming: row.key } } };
