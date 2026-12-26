import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PermissionsRoleDrawer } from '../../../../../packages/client/permissions/permissions-role-drawer';
import { WORKER_PROFILE } from '../../../../../packages/workspace/conduit-mcp/policy-profiles';
import { LONG_TEXT } from '../../../fixtures/base';
import { catalogueProfile } from '../../../fixtures/permissions';

const meta = {
  component: PermissionsRoleDrawer,
  title: 'Components/Permissions/Role drawer',
  decorators: [
    (Story) => (
      <div className="permissions-roles__side" style={{ maxWidth: 420, height: 560 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    profile: catalogueProfile,
    used: 2,
    readOnly: false,
    onClose: fn(),
    onDuplicate: fn(),
    onEdit: fn(),
    onDelete: fn(),
    onViewAgents: fn(),
    onOpenLibrary: fn(),
    libraryHere: true,
  },
} satisfies Meta<typeof PermissionsRoleDrawer>;
export default meta;
type Story = StoryObj<typeof meta>;
export const CustomRole: Story = {};
export const BuiltInRole: Story = { args: { profile: WORKER_PROFILE } };
export const UnusedRole: Story = { args: { used: 0 } };
export const ReadOnlyRemote: Story = { args: { readOnly: true, libraryDisabled: true } };
export const LongRoleName: Story = { args: { profile: { ...catalogueProfile, name: LONG_TEXT } } };
