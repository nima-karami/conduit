import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { PermissionsCheckRequest } from '../../../../../packages/client/permissions/permissions-check-request';
import type { PreviewResult } from '../../../../../packages/workspace/conduit-mcp/policy-types';
import { demoActiveSessionId, demoSessions } from '../../../fixtures/base';
import { catalogueAssignment, cataloguePolicy } from '../../../fixtures/permissions';

const sessions = demoSessions.slice(0, 2).map(({ id, name }) => ({ id, label: name }));
const denied: PreviewResult = {
  ok: true,
  editToken: cataloguePolicy.editToken,
  runtime: 'unevaluated',
  decision: {
    decision: 'deny',
    reason: {
      by: 'exception',
      point: { kind: 'session', sessionId: demoActiveSessionId },
      profileId: catalogueAssignment.profileId,
    },
    rule: { when: null, reach: null, move: null },
    grantId: null,
    grantIds: [],
    overrideId: null,
    overrideIds: [],
    deniedTarget: null,
    forcedAsk: false,
  },
};
async function check(canvas: Parameters<NonNullable<Story['play']>>[0]['canvas']) {
  for (const [field, pick] of [
    ['Session', sessions[0].label],
    ['Target session', sessions[1].label],
  ]) {
    await userEvent.click(canvas.getByRole('button', { name: field }));
    await userEvent.click(await within(document.body).findByRole('menuitem', { name: pick }));
  }
  await userEvent.click(canvas.getByRole('button', { name: 'Check request' }));
}
const meta = {
  component: PermissionsCheckRequest,
  title: 'Components/Permissions/Check request',

  args: {
    sessions,
    draft: null,
    expectedToken: cataloguePolicy.editToken,
    previewPolicy: fn(async (): Promise<PreviewResult | null> => denied),
  },
} satisfies Meta<typeof PermissionsCheckRequest>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Blank: Story = {};
export const NoSessions: Story = { args: { sessions: [] } };
export const WithDraft: Story = {
  args: {
    draft: {
      point: { kind: 'session', sessionId: demoActiveSessionId },
      assignment: catalogueAssignment,
    },
  },
  play: async ({ canvas }) => {
    await check(canvas);
    await expect(await canvas.findByText(/Deny/i, { selector: 'strong' })).toBeVisible();
  },
};
export const Checking: Story = {
  args: { previewPolicy: fn(() => new Promise<PreviewResult | null>(() => {})) },
  play: async ({ canvas }) => {
    await check(canvas);
    const button = canvas.getByRole('button', { name: 'Check request' });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute('aria-busy', 'true');
  },
};
export const Unavailable: Story = {
  args: { previewPolicy: fn(async () => null) },
  play: async ({ canvas }) => {
    await check(canvas);
    await expect(await canvas.findByText(/check is unavailable/)).toBeVisible();
  },
};
