import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentRow } from '../../../../../packages/client/dashboard/agents/agent-row';
import { readItems, rowOf } from '../../../../../packages/client/dashboard/agents/agent-tree';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/dashboard/agents/agents.css';

const row = rowOf(readItems(demoDirectory, Date.now())[0]);

const meta = {
  title: 'Components/Dashboard/AgentRow',
  component: AgentRow,
  args: {
    row: row,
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
    press: { stop: fn(), start: fn(), move: fn(), lift: fn(), took: () => false },
    onCursor: fn(),
    menuButton: true,
    children: <span className="agent-row__name">{row.session.title}</span>,
  },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <div style={{ position: 'relative', height: 45 }}>
        <AgentRow {...args} />
      </div>
    </NetworkStage>
  ),
} satisfies Meta<typeof AgentRow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WithItsMenu: Story = {};
