import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { pointKey } from '../../../src/conduit-mcp/policy-profiles';
import { PermissionsAssignments } from '../../../webview/components/permissions-assignments';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoActiveSessionId, demoSessions } from '../../fixtures/base';
import { cataloguePolicy, permissionHost, sessionDetailsHost } from '../../fixtures/permissions';
import { workshop } from '../../fixtures/settings-machines';

type Args = Omit<ComponentProps<typeof PermissionsAssignments>, 'mcp'>;
const meta = {
  component: PermissionsAssignments,
  title: 'Components/Permissions/Assignments',
  parameters: { host: permissionHost() },
  render: function Render(args: Args) {
    return <PermissionsAssignments {...args} mcp={useConduitMcp()} />;
  },

  args: {
    policy: cataloguePolicy,
    sessions: demoSessions,
    serverConnected: true,
    registerBack: fn(),
    onOpenActivity: fn(),
    onRelaunch: fn(async () => {}),
    onFocusAgentSpent: fn(),
  },
} satisfies Meta<typeof PermissionsAssignments>;
export default meta;

type Story = StoryObj<Args>;

export const Agents: Story = {};
export const NoSessions: Story = { args: { sessions: [] } };
export const Disconnected: Story = { args: { serverConnected: false } };
export const ReadOnly: Story = { args: { policy: { ...cataloguePolicy, readOnly: true } } };
export const SessionDetails: Story = {
  args: { focusAgentKey: pointKey({ kind: 'session', sessionId: demoActiveSessionId }) },
  parameters: { host: sessionDetailsHost },
};
export const RemoteControllers: Story = {
  args: {
    machineName: workshop.name,
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: true,
  },
};
export const RemoteOlderPeer: Story = {
  args: {
    machineName: workshop.name,
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: false,
  },
};
