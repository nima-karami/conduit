import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AgentGroups } from '../../../../../packages/client/dashboard/agents/agent-groups';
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

const meta = {
  title: 'Components/Dashboard/AgentGroups',
  component: AgentGroups,
  args: {
    groups: agentGroups(demoDirectory, NO_QUERY, () => DEFAULT_VIEW, Date.now()),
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
      <AgentGroups {...args} />
    </NetworkStage>
  ),
} satisfies Meta<typeof AgentGroups>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A phone's list. */
export const UnderSpaces: Story = {};
