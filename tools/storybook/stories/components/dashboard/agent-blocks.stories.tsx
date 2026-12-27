import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentBlocks } from '../../../../../packages/client/dashboard/agents/agent-groups';
import {
  agentGroups,
  DEFAULT_VIEW,
  NO_QUERY,
  type SpaceView,
} from '../../../../../packages/client/dashboard/agents/agent-tree';
import {
  createFakeNetwork,
  demoDirectory,
} from '../../../../../packages/client/dashboard/network.fake';
import { NetworkStage } from '../../../fixtures/dashboard';
import '../../../../../packages/client/dashboard/agents/agents.css';

const [shop] = agentGroups(demoDirectory, NO_QUERY, () => DEFAULT_VIEW, Date.now());
const by = (group: SpaceView['group']) =>
  agentGroups(demoDirectory, NO_QUERY, () => ({ sort: 'recent', group }), Date.now())[0];
const meta = {
  title: 'Components/Dashboard/AgentBlocks',
  component: AgentBlocks,
  args: {
    group: shop,
    actions: {
      open: fn(),
      menu: fn(),
      canMove: () => true,
      canPlace: () => false,
      canDrop: () => false,
      drop: fn(),
      drag: fn(),
      renaming: null,
      menuOn: null,
      renamed: fn(),
      dragged: null,
      move: fn(),
      spaceMenu: () => [],
      overlays: null,
    },
  },
  render: (args) => (
    <NetworkStage network={createFakeNetwork()}>
      <AgentBlocks {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof AgentBlocks>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ByMachine: Story = { args: { group: by('machine') } };
export const ByPerson: Story = { args: { group: by('person') } };
export const ByState: Story = { args: { group: by('state') } };
