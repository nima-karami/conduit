import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { SessionActiveGrants } from '../../../../../packages/client/permissions/session-permissions-details';
import { demoActiveSessionId } from '../../../fixtures/base';
import { cataloguePolicy } from '../../../fixtures/permissions';

const meta = {
  component: SessionActiveGrants,
  title: 'Components/Permissions/Session active grants',

  args: {
    sessionId: demoActiveSessionId,
    policy: cataloguePolicy,
    readOnly: false,
    revokeGrant: fn(async () => true),
  },
} satisfies Meta<typeof SessionActiveGrants>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Active: Story = {};
export const Empty: Story = { args: { policy: { ...cataloguePolicy, grants: [] } } };
export const ReadOnly: Story = { args: { readOnly: true } };
export const RevokeFailed: Story = {
  args: { revokeGrant: fn(async () => false) },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole('button', { name: /Revoke/ }));
    await expect(await canvas.findByText(/could not revoke/i)).toBeVisible();
  },
};
