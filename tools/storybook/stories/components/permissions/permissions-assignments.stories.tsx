import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn } from 'storybook/test';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { PermissionsAssignments } from '../../../../../packages/client/permissions/permissions-assignments';
import { pointKey } from '../../../../../packages/workspace/conduit-mcp/policy-profiles';
import { demoActiveSessionId, demoSessions } from '../../../fixtures/base';
import {
  cataloguePolicy,
  permissionHost,
  sessionDetailsHost,
  workshopMcp,
} from '../../../fixtures/permissions';
import { workshop } from '../../../fixtures/settings-machines';
import type { StoryHostSpec } from '../../../host/story-host';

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
/** What clearing a session's changes asks the person to confirm. */
export const ReviewReset: Story = {
  args: SessionDetails.args,
  parameters: {
    host: {
      ...sessionDetailsHost,
      on: {
        ...sessionDetailsHost.on,
        'mcp:reviewLocalPolicy': ({ requestId }, emit) => {
          emit({
            type: 'mcp:reviewLocalPolicyResult',
            requestId,
            result: { ok: true, requiresNativeReview: false },
          });
        },
      },
    } satisfies StoryHostSpec,
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Reset all to role' }));
    await canvas.findByRole('heading', { name: /^Review assignment/ });
    // Before and after, each fact under its term.
    const fact = (term: string) =>
      canvas.getAllByText(term, { selector: 'dt' }).map((dt) => dt.nextElementSibling?.textContent);
    await expect(fact('Role')).toEqual(['Catalogue reviewer', 'Catalogue reviewer']);
    await expect(fact('Exceptions')).toEqual(['2', '0']);
    await expect(fact('On-screen only')).toEqual(['Yes', 'Yes']);
    await expect(canvas.getByRole('button', { name: 'Confirm and save' })).toBeEnabled();
  },
};
const remoteSessionId = 'workshop-catalogue';
const remoteSessionName = 'Workshop catalogue';
const remoteSessions = {
  [remoteSessionId]: { ...cataloguePolicy.sessions[demoActiveSessionId], label: remoteSessionName },
};
function OnWorkshop({ machine = workshop, ...args }: Args & { machine?: typeof workshop }) {
  const mcp = workshopMcp({ sessions: remoteSessions }, machine);
  if (!mcp.state) return null;
  return <PermissionsAssignments {...args} mcp={mcp} policy={mcp.state.policy} />;
}

export const RemoteControllers: Story = {
  render: (args) => <OnWorkshop {...args} />,
  args: {
    machineName: workshop.name,
    sessionLabels: { [remoteSessionId]: remoteSessionName },
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: true,
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('button', { name: 'Role for Workshop catalogue' }),
    ).toBeEnabled(),
};
export const RemoteOlderPeer: Story = {
  render: (args) => <OnWorkshop {...args} />,
  args: {
    machineName: workshop.name,
    sessionLabels: { [remoteSessionId]: remoteSessionName },
    controllers: [{ machineId: 'orchard-desk', name: 'Orchard desk' }],
    sessionRulesWritable: false,
  },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('button', { name: 'Role for Workshop catalogue' }),
    ).toBeDisabled(),
};
export const MachineAway: Story = {
  render: (args) => <OnWorkshop {...args} machine={{ ...workshop, state: 'down' }} />,
  args: { machineName: workshop.name, sessionLabels: { [remoteSessionId]: remoteSessionName } },
  play: async ({ canvas }) =>
    expect(
      await canvas.findByRole('button', { name: 'Role for Workshop catalogue' }),
    ).toBeDisabled(),
};
