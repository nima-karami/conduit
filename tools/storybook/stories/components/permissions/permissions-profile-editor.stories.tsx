import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import type { PolicySaveResult } from '../../../../../packages/client/messages/use-conduit-mcp';
import { PermissionsProfileEditor } from '../../../../../packages/client/permissions/permissions-profile-editor';
import type { Profile } from '../../../../../packages/workspace/conduit-mcp/policy-types';
import { LONG_TEXT } from '../../../fixtures/base';
import { catalogueProfile } from '../../../fixtures/permissions';

type Save = (profile: Profile) => Promise<PolicySaveResult | null>;
const meta = {
  component: PermissionsProfileEditor,
  title: 'Components/Permissions/Profile editor',
  decorators: [
    (Story) => (
      <div className="permissions-roles__side" style={{ height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
  args: {
    draft: catalogueProfile,
    readOnly: false,
    onCancel: fn(),
    onSave: fn<Save>(async () => ({ ok: true })),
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
  args: { onSave: fn<Save>(() => new Promise(() => {})) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review and save' }));
    const button = canvas.getByRole('button', { name: 'Review and save' });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};
export const StalePolicy: Story = {
  args: { onSave: fn<Save>(async () => ({ ok: false, error: 'conflict' })) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Review and save' }));
    await expect(
      await canvas.findByText(
        'Permissions changed while you were editing. Reopen this role and try again.',
      ),
    ).toBeVisible();
  },
};
/** That machine asks by itself about what is lost; its answer can also go missing. */
export const AnotherMachine: Story = {
  args: { oneStep: true, onSave: fn<Save>(async () => ({ ok: false, error: 'no-answer' })) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    await expect(await canvas.findByText(/may have been saved/)).toBeVisible();
  },
};
