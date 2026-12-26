import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { McpSetupBanner } from '../../../../../packages/client/agent-setup/mcp-setup-banner';
import { demoSessions } from '../../../fixtures/base';

const meta = {
  title: 'Components/Messages/McpSetupBanner',
  component: McpSetupBanner,
  parameters: { layout: 'centered' },

  args: {
    session: demoSessions[0],
    nc: { cli: 'claude', install: 'not-installed', launch: 1, reason: 'no-initialize' },
    messagingOn: true,
    onOpenMcpSettings: fn(),
  },
} satisfies Meta<typeof McpSetupBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InstallAvailable: Story = {};
export const AlreadyInstalled: Story = { args: { nc: { ...meta.args.nc, install: 'installed' } } };
export const MessagingOff: Story = { args: { messagingOn: false } };
