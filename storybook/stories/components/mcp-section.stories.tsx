import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { McpInstallRow } from '../../../webview/components/mcp-install-row';
import { McpSection } from '../../../webview/components/mcp-section';
import { agentSetupStatus, linkedMachines, previewMachine } from '../../fixtures/agents';
import { demoSessions } from '../../fixtures/base';
import { linkedRulesHost, messagesHost } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/McpSection',
  component: McpSection,
  parameters: { layout: 'fullscreen' },

  args: {
    tab: 'settings',
    settings: (
      <McpInstallRow
        cli="codex"
        status={agentSetupStatus.clis[0]}
        onAct={fn(async () => null)}
        onRecheck={fn()}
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
  args: { machineName: previewMachine.name, serverConnected: false, settings: null },
  parameters: { host: linkedRulesHost('waiting') },
};
export const Conflict: Story = {
  args: { machineName: previewMachine.name },
  parameters: { host: linkedRulesHost('conflict') },
};
export const OlderPeer: Story = {
  args: {
    machineName: linkedMachines[2].name,
    activityAvailable: false,
    sessionRulesWritable: false,
    settings: null,
  },
};
