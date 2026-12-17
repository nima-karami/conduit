import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { WORKER_PROFILE } from '../../../src/conduit-mcp/policy-profiles';
import { PermissionsRoleDrawer } from '../../../webview/components/permissions-role-drawer';
import { LONG_TEXT } from '../../fixtures/base';
import { catalogueProfile } from '../../fixtures/permissions';

const meta = {
  component: PermissionsRoleDrawer,
  title: 'Components/Permissions/Role drawer',
  decorators: [
    (Story) => (
      <div className="permissions-roles__side" style={{ width: 420, height: 560 }}>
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
  },
} satisfies Meta<typeof PermissionsRoleDrawer>;
export default meta;
type Story = StoryObj<typeof meta>;
export const CustomRole: Story = {};
export const BuiltInRole: Story = { args: { profile: WORKER_PROFILE } };
export const UnusedRole: Story = { args: { used: 0 } };
export const ReadOnlyRemote: Story = { args: { readOnly: true, libraryDisabled: true } };
export const LongRoleName: Story = { args: { profile: { ...catalogueProfile, name: LONG_TEXT } } };
