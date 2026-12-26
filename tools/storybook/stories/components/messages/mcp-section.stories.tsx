import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { AgentSetupGroup } from '../../../../../packages/client/agent-setup/agent-setup-group';
import { McpSection } from '../../../../../packages/client/agent-setup/mcp-section';
import { agentSetupStatus } from '../../../fixtures/agents';
import { demoSessions } from '../../../fixtures/base';
import { messagesHost } from '../../../fixtures/messages';
import { workshopMcp } from '../../../fixtures/permissions';
import { workshop } from '../../../fixtures/settings-machines';

const meta = {
  title: 'Components/Messages/McpSection',
  component: McpSection,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],

  args: {
    tab: 'settings',
    settings: (
      <AgentSetupGroup
        setup={{ status: agentSetupStatus, checking: false, failed: false, refresh: fn() }}
        connected
        spendFocus={fn()}
      />
    ),
    sessions: demoSessions,
    onTabChange: fn(),
    onOpenLibrary: fn(),
    serverConnected: true,
    activityScope: {},
    activityMachines: [],
    registerBack: fn(),
  },
} satisfies Meta<typeof McpSection>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Settings: Story = { parameters: { host: messagesHost() } };
export const Offline: Story = {
  args: {
    tab: 'agents',
    sessions: [],
    machineName: workshop.name,
    mcp: workshopMcp({}, { ...workshop, state: 'down' }),
  },
};
export const NotSaved: Story = {
  args: {
    tab: 'grants',
    machineName: workshop.name,
    mcp: workshopMcp({ saveError: 'Some rules are not saved yet.' }),
  },
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Retry saving' }));
    await expect(await canvas.findByText('The machine did not confirm the change.')).toBeVisible();
  },
};
export const NoPermissionsRead: Story = {
  args: {
    tab: 'agents',
    machineName: workshop.name,
    policyProblem: 'Configuration is unavailable on this machine.',
  },
};
export const NotReadAgain: Story = {
  args: {
    tab: 'grants',
    machineName: workshop.name,
    mcp: workshopMcp({ readOnly: true }),
    policyProblem: 'You no longer have access to this machine.',
    onReloadPolicy: fn(),
  },
};
export const OlderPeer: Story = {
  args: {
    machineName: 'Orchard archive',
    activityAvailable: false,
    sessionRulesWritable: false,
    settings: null,
  },
};
