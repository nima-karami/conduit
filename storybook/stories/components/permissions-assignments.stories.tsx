import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn } from 'storybook/test';
import { pointKey } from '../../../src/conduit-mcp/policy-profiles';
import { PermissionsAssignments } from '../../../webview/components/permissions-assignments';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoActiveSessionId, demoSessions } from '../../fixtures/base';
import {
  cataloguePolicy,
  permissionHost,
  sessionDetailsHost,
  workshopPolicy,
} from '../../fixtures/permissions';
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
export const SessionDetails: Story = {
  args: { focusAgentKey: pointKey({ kind: 'session', sessionId: demoActiveSessionId }) },
  parameters: { host: sessionDetailsHost },
};
const remoteSessionId = 'workshop-catalogue';
const remoteSessionName = 'Workshop catalogue';
const remotePolicy = {
  ...workshopPolicy,
  policy: {
    ...workshopPolicy.policy,
    sessions: {
      [remoteSessionId]: {
        ...cataloguePolicy.sessions[demoActiveSessionId],
        label: remoteSessionName,
      },
    },
  },
};
const remoteHost = permissionHost({ ...cataloguePolicy, machines: [remotePolicy] });

export const RemoteControllers: Story = {
  parameters: { host: remoteHost },
  args: {
    machineName: workshop.name,
    policy: remotePolicy.policy,
    sessionLabels: { [remoteSessionId]: remoteSessionName },
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: true,
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('combobox', { name: 'Role for Workshop catalogue' }),
    ).toBeEnabled(),
};
export const RemoteOlderPeer: Story = {
  parameters: { host: remoteHost },
  args: {
    machineName: workshop.name,
    policy: remotePolicy.policy,
    sessionLabels: { [remoteSessionId]: remoteSessionName },
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: false,
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('combobox', { name: 'Role for Workshop catalogue' }),
    ).toBeDisabled(),
};
