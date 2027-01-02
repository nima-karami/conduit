import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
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

async function openActions(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole('button', { name: 'Actions for open_file grant' }));
  return within(await within(canvasElement.ownerDocument.body).findByRole('menu'));
}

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
  play: async ({ canvasElement }) => {
    const actions = await openActions(canvasElement);
    for (const name of ['Revoke', 'Extend by one hour']) {
      const item = actions.getByRole('menuitem', { name });
      await expect(item).toBeVisible();
      await expect(item).not.toHaveAttribute('aria-disabled', 'true');
    }
  },
};
export const RevokeReceipt: Story = {
  play: async ({ canvas, canvasElement }) => {
    const actions = await openActions(canvasElement);
    await userEvent.click(actions.getByRole('menuitem', { name: 'Revoke' }));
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
  play: async ({ canvas, canvasElement }) => {
    const actions = await openActions(canvasElement);
    await userEvent.click(actions.getByRole('menuitem', { name: 'Revoke' }));
    await expect(await canvas.findByText(/Could not save the grant change/)).toBeVisible();
  },
};
