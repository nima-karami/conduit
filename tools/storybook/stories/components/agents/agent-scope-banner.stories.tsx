import type { Meta, StoryObj } from '@storybook/react-vite';
import { AgentScopeBanner } from '../../../../../packages/client/agent-setup/agent-scope-banner';
import { demoHome, demoSessions } from '../../../fixtures/base';

const scope = {
  unseen: [`${demoHome}/catalogue`],
  typeable: [`${demoHome}/catalogue`],
  stillSeen: [],
};
const meta = {
  title: 'Components/Agents/AgentScopeBanner',
  component: AgentScopeBanner,
  parameters: { layout: 'centered' },

  args: { session: { ...demoSessions[0], agentScope: scope } },
} satisfies Meta<typeof AgentScopeBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FolderAdded: Story = {};
export const Busy: Story = { args: { session: { ...meta.args.session, busy: true } } };
export const PendingAgentReply: Story = {
  args: { session: { ...meta.args.session, agentScope: { ...scope, pasted: scope.unseen[0] } } },
};
export const RemovedFolder: Story = {
  args: {
    session: {
      ...meta.args.session,
      agentScope: { unseen: [], typeable: [], stillSeen: ['/demo/old-catalogue'] },
    },
  },
};
