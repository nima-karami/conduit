import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import type { ConduitMcpApi } from '../../../../../packages/client/messages/use-conduit-mcp';
import { PermissionsGrants } from '../../../../../packages/client/permissions/permissions-grants';
import { catalogueGrant, cataloguePolicy } from '../../../fixtures/permissions';

const meta = {
  component: PermissionsGrants,
  title: 'Components/Permissions/Grants',

  args: {
    policy: cataloguePolicy,
    grantLifecycle: fn<ConduitMcpApi['grantLifecycle']>(async () => ({
      ok: true,
      undoToken: 'orchard-undo-grant',
    })),
  },
} satisfies Meta<typeof PermissionsGrants>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Active: Story = {};
export const Empty: Story = { args: { policy: { ...cataloguePolicy, grants: [] } } };
export const Expired: Story = {
  args: {
    policy: {
      ...cataloguePolicy,
      grants: [{ ...catalogueGrant, state: 'expired', expiresAt: catalogueGrant.createdAt }],
    },
  },
};
export const Suspended: Story = {
  args: { policy: { ...cataloguePolicy, grants: [{ ...catalogueGrant, state: 'suspended' }] } },
};
export const ReadOnly: Story = { args: { policy: { ...cataloguePolicy, readOnly: true } } };
export const AnotherMachine: Story = {
  args: { grantLifecycle: fn(async () => ({ ok: true as const })) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: /Revoke/ })).toBeEnabled();
    await expect(canvas.getByRole('button', { name: /Extend/ })).toBeEnabled();
  },
};
export const RevokeReceipt: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Revoke/ }));
    await expect(await canvas.findByRole('button', { name: 'Undo' })).toHaveFocus();
  },
};
export const RevokeFailed: Story = {
  args: {
    grantLifecycle: fn<ConduitMcpApi['grantLifecycle']>(async () => ({
      ok: false,
      error: 'save-failed',
    })),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Revoke/ }));
    await expect(await canvas.findByText(/Could not save the grant change/)).toBeVisible();
  },
};
