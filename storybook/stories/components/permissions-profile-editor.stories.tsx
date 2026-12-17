import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import type { PolicyEditResult, Profile } from '../../../src/conduit-mcp/policy-types';
import { PermissionsProfileEditor } from '../../../webview/components/permissions-profile-editor';
import { LONG_TEXT } from '../../fixtures/base';
import { catalogueProfile } from '../../fixtures/permissions';

type Save = (profile: Profile) => Promise<PolicyEditResult | null>;
const meta = {
  component: PermissionsProfileEditor,
  title: 'Components/Permissions/Profile editor',
  args: {
    draft: catalogueProfile,
    readOnly: false,
    onCancel: fn(),
    onReviewAndSave: fn<Save>(async () => ({ ok: true })),
    onDelete: fn(),
  },
} satisfies Meta<typeof PermissionsProfileEditor>;
export default meta;
type Story = StoryObj<typeof meta>;
export const EditRole: Story = {};
export const NewRole: Story = {
  args: { draft: { ...catalogueProfile, name: '' }, onDelete: undefined },
};
export const ReadOnly: Story = { args: { readOnly: true } };
export const LongRoleName: Story = { args: { draft: { ...catalogueProfile, name: LONG_TEXT } } };
export const Saving: Story = {
  args: { onReviewAndSave: fn<Save>(() => new Promise(() => {})) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review and save' }));
    await expect(canvas.getByRole('button', { name: 'Reviewing…' })).toBeDisabled();
  },
};
export const StalePolicy: Story = {
  args: { onReviewAndSave: fn<Save>(async () => ({ ok: false, error: 'conflict' })) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review and save' }));
    await expect(
      await canvas.findByText(
        'Permissions changed while you were editing. Reopen this role and try again.',
      ),
    ).toBeVisible();
  },
};
