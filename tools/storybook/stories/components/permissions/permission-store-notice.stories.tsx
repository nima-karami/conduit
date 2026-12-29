import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { PermissionStoreNotice } from '../../../../../packages/client/permissions/permission-store-notice';
import type { PolicyEditResult } from '../../../../../packages/workspace/conduit-mcp/policy-types';
import { LONG_TEXT } from '../../../fixtures/base';

const meta = {
  component: PermissionStoreNotice,
  title: 'Components/Permissions/Store notice',
  args: {
    saveError: 'The permissions file could not be replaced.',
    backupWarning: null,
    readOnly: false,
    onRetry: fn<() => Promise<PolicyEditResult | null>>(async () => ({ ok: true })),
  },
} satisfies Meta<typeof PermissionStoreNotice>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SaveError: Story = {};
export const BackupWarning: Story = { args: { saveError: null, backupWarning: LONG_TEXT } };
export const ReadOnly: Story = { args: { readOnly: true } };
export const Retrying: Story = {
  args: { onRetry: fn<() => Promise<PolicyEditResult | null>>(() => new Promise(() => {})) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Retry saving current rules' }));
    const button = canvas.getByRole('button', { name: 'Retry saving current rules' });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};
export const RetryFailed: Story = {
  args: {
    onRetry: fn<() => Promise<PolicyEditResult | null>>(async () => ({
      ok: false,
      error: 'save-failed',
    })),
  },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Retry saving current rules' }));
    await expect(await canvas.findByText(/Permissions could not be saved/)).toBeVisible();
  },
};
