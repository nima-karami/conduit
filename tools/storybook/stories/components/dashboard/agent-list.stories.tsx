import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentList } from '../../../../../packages/client/dashboard/agents/agent-list';
import {
  agentGroups,
  DEFAULT_VIEW,
  NO_QUERY,
} from '../../../../../packages/client/dashboard/agents/agent-tree';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/dashboard/agents/agents.css';

const [shop] = agentGroups(demoDirectory, NO_QUERY, () => DEFAULT_VIEW, Date.now());
const actions = {
  open: fn(),
  menu: fn(),
  canMove: () => true,
  canDrop: () => false,
  drop: fn(),
  drag: fn(),
  renaming: null,
  menuOn: null,
  renamed: fn(),
};
const meta = {
  title: 'Components/Dashboard/AgentList',
  component: AgentList,
  args: { label: 'Agents in shop', rows: shop.blocks[0].rows, actions },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <AgentList {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof AgentList>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LeadAndHelpers: Story = {};
export const Renaming: Story = {
  args: { actions: { ...actions, renaming: shop.blocks[0].rows[1].key } },
};
