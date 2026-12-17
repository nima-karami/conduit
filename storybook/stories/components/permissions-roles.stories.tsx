import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn, userEvent } from 'storybook/test';
import { PermissionsRoles } from '../../../webview/components/permissions-roles';
import { useConduitMcp } from '../../../webview/use-conduit-mcp';
import { demoSessions } from '../../fixtures/base';
import { cataloguePolicy, permissionHost, workshopPolicy } from '../../fixtures/permissions';

type Args = Omit<ComponentProps<typeof PermissionsRoles>, 'mcp'>;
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
export const Loading: Story = {
  parameters: { host: permissionHost(cataloguePolicy, { loading: true }) },
};
export const Offline: Story = { args: { serverConnected: false } };
export const StoreReadOnly: Story = {
  parameters: { host: permissionHost({ ...cataloguePolicy, readOnly: true }) },
};
export const RemoteRules: Story = {
  parameters: { host: permissionHost({ ...cataloguePolicy, machines: [workshopPolicy] }) },
};
export const CustomRoleSelected: Story = {
  play: async ({ canvas }) => userEvent.click(await canvas.findByText('Catalogue reviewer')),
};
