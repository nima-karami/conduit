import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { PermissionsUpgradeDialog } from '../../../../../packages/client/permissions/permissions-upgrade-dialog';
import type { PolicyEditResult } from '../../../../../packages/workspace/conduit-mcp/policy-types';
import { demoActiveSessionId } from '../../../fixtures/base';
import { cataloguePolicy } from '../../../fixtures/permissions';

type Acknowledge = (token: string) => Promise<PolicyEditResult | null>;
const meta = {
  component: PermissionsUpgradeDialog,
  title: 'Components/Permissions/Upgrade dialog',
  parameters: { layout: 'fullscreen' },
  args: {
    migration: {
      migratedFrom: 'v0.64',
      acknowledged: false,
      offeredSessionIds: [demoActiveSessionId],
      summary: [
        {
          point: { kind: 'session', sessionId: demoActiveSessionId },
          profileId: 'worker',
          exceptions: 2,
          onScreenOnly: true,
          fields: [{ tool: 'open_file', field: 'access', value: 'ask' }],
        },
      ],
    },
    editToken: cataloguePolicy.editToken,
    acknowledge: fn<Acknowledge>(async () => ({ ok: true })),
    sessions: { [demoActiveSessionId]: { name: 'Catalogue review', onScreenOnly: true } },
    onReview: fn(),
    onReviewSession: fn(),
    onDone: fn(),
  },
} satisfies Meta<typeof PermissionsUpgradeDialog>;
export default meta;

type Story = StoryObj<typeof PermissionsUpgradeDialog>;

export const Converted: Story = {};
export const NoSessionChanges: Story = {
  args: { migration: { migratedFrom: 'v0.64', acknowledged: false, offeredSessionIds: [] } },
};
export const Saving: Story = {
  args: { acknowledge: fn<Acknowledge>(() => new Promise(() => {})) },
  play: async ({ canvasElement }) => {
    const done = within(canvasElement.ownerDocument.body).getByRole('button', { name: 'Done' });
    await userEvent.click(done);
    await expect(done).toBeDisabled();
  },
};
export const SaveFailed: Story = {
  args: { acknowledge: fn<Acknowledge>(async () => ({ ok: false, error: 'save-failed' })) },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(page.getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(
        page.getByText('Could not save your acknowledgement. Please try again.'),
      ).toBeVisible(),
    );
  },
};
