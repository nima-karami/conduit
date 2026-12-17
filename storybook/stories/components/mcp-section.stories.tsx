import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { McpSection } from '../../../webview/components/mcp-section';
import { demoSessions } from '../../fixtures/base';
import { messagesHost } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/McpSection',
  component: McpSection,
  parameters: { layout: 'fullscreen' },

  args: {
    tab: 'settings',
    settings: <p>Set up messaging for the catalogue workspace.</p>,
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
export const Offline: Story = { args: { serverConnected: false } };
export const OlderPeer: Story = {
  args: { machineName: 'Orchard archive', activityAvailable: false, sessionRulesWritable: false },
};
