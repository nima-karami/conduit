import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { PermissionsRoleList } from '../../../../../packages/client/permissions/permissions-role-list';
import { LONG_TEXT } from '../../../fixtures/base';
import { cataloguePolicy, catalogueProfile } from '../../../fixtures/permissions';

const meta = {
  component: PermissionsRoleList,
  title: 'Components/Permissions/Role list',
  args: {
    profiles: cataloguePolicy.profiles,
    selectedId: null,
    usage: new Map([[catalogueProfile.id, 2]]),
    newAgentRole: 'worker',
    readOnly: false,
    libraryHere: true,
    onSelect: fn(),
    onNew: fn(),
  },
} satisfies Meta<typeof PermissionsRoleList>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Roles: Story = {};
export const Empty: Story = { args: { profiles: [], usage: new Map() } };
export const CompactSelected: Story = { args: { compact: true, selectedId: catalogueProfile.id } };
export const ReadOnly: Story = { args: { readOnly: true } };
export const LongRoleName: Story = {
  args: { profiles: [{ ...catalogueProfile, name: LONG_TEXT }] },
};
