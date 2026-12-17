import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { PermissionsRoles } from '../../../webview/components/permissions-roles';
import { SettingsTargetProvider, useSettingsTarget } from '../../../webview/settings-target';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoSessions } from '../../fixtures/base';
import { cataloguePolicy, permissionHost, workshopPolicy } from '../../fixtures/permissions';
import { settingsMachineHost, workshop, workshopSnapshot } from '../../fixtures/settings-machines';

type Args = Omit<ComponentProps<typeof PermissionsRoles>, 'mcp'>;

function MachineRoles(args: Args) {
  return <PermissionsRoles {...args} mcp={useSettingsTarget().mcp} />;
}
const meta = {
  component: PermissionsRoles,
  title: 'Components/Permissions/Roles',
  parameters: { host: permissionHost() },
  render: function Render(args: Args) {
    return <PermissionsRoles {...args} mcp={useConduitMcp()} />;
  },

  args: {
    serverConnected: true,
    sessions: demoSessions,
    registerBack: fn(),
    onViewAgents: fn(),
    onOpenLibrary: fn(),
  },
} satisfies Meta<typeof PermissionsRoles>;
export default meta;

type Story = StoryObj<Args>;

export const Roles: Story = {};
export const NoCustomRoles: Story = {
  parameters: {
    host: permissionHost({
      ...cataloguePolicy,
      profiles: cataloguePolicy.profiles.filter((profile) => profile.builtIn),
    }),
  },
};
export const BeforePolicyLoads: Story = {
  parameters: { host: { messages: [] } },
};
export const Offline: Story = { args: { serverConnected: false } };
const remotePolicy = {
  ...workshopPolicy,
  policy: {
    ...workshopPolicy.policy,
    profiles: workshopPolicy.policy.profiles.map((profile) =>
      profile.builtIn ? profile : { ...profile, name: 'Workshop reviewer' },
    ),
  },
};
const machineHost = settingsMachineHost(workshop, { ok: true, result: workshopSnapshot });

export const RemoteRules: Story = {
  parameters: {
    host: {
      ...machineHost,
      messages: [
        ...(machineHost.messages ?? []),
        ...(permissionHost({ ...cataloguePolicy, machines: [remotePolicy] }).messages ?? []),
      ],
    },
  },
  render: (args) => (
    <SettingsTargetProvider machineId={workshop.machineId}>
      <MachineRoles {...args} />
    </SettingsTargetProvider>
  ),
  play: async ({ canvas }) => expect(await canvas.findByText('Workshop reviewer')).toBeVisible(),
};
export const CustomRoleSelected: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('row', { name: /Catalogue reviewer/ }));
    await expect(await canvas.findByRole('heading', { name: 'Catalogue reviewer' })).toBeVisible();
  },
};
