import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { PermissionsRoles } from '../../../../../packages/client/permissions/permissions-roles';
import { demoSessions } from '../../../fixtures/base';
import { cataloguePolicy, permissionHost, workshopMcp } from '../../../fixtures/permissions';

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
    libraryHere: true,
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
const workshopProfiles = cataloguePolicy.profiles.map((profile) =>
  profile.builtIn ? profile : { ...profile, name: 'Workshop reviewer' },
);

export const RemoteRules: Story = {
  render: (args) => (
    <PermissionsRoles {...args} mcp={workshopMcp({ profiles: workshopProfiles })} />
  ),
  play: async ({ canvas }) => expect(await canvas.findByText('Workshop reviewer')).toBeVisible(),
};
export const CustomRoleSelected: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole('row', { name: /Catalogue reviewer/ }));
    await expect(await canvas.findByRole('heading', { name: 'Catalogue reviewer' })).toBeVisible();
  },
};

/** Another machine's roles: the Library that this page could read and save is this computer's. */
export const AnotherMachine: Story = { args: { libraryHere: false } };
