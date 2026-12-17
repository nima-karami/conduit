import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { pointKey } from '../../../src/conduit-mcp/policy-profiles';
import { WorkspacePermissions } from '../../../webview/components/workspace-permissions';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoActiveSessionId, demoSessions } from '../../fixtures/base';
import { cataloguePolicy, sessionDetailsHost } from '../../fixtures/permissions';

type Args = Omit<ComponentProps<typeof WorkspacePermissions>, 'mcp'>;
const meta = {
  component: WorkspacePermissions,
  title: 'Components/Permissions/Workspace permissions',
  parameters: { host: sessionDetailsHost },
  render: function Render(args: Args) {
    return <WorkspacePermissions {...args} mcp={useConduitMcp()} />;
  },

  args: {
    policy: cataloguePolicy,
    sessions: demoSessions,
    serverConnected: true,
    agentKey: pointKey({ kind: 'session', sessionId: demoActiveSessionId }),
    onClose: fn(),
    onOpenInSettings: fn(),
    onOpenActivity: fn(),
    onRelaunch: fn(async () => {}),
  },
} satisfies Meta<typeof WorkspacePermissions>;
export default meta;

type Story = StoryObj<Args>;

export const AgentPermissions: Story = {};
export const Disconnected: Story = { args: { serverConnected: false } };
export const ReadOnly: Story = { args: { policy: { ...cataloguePolicy, readOnly: true } } };
