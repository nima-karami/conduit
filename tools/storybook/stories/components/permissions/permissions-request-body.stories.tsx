import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { PermissionsRequestBodyProps } from '../../../../../packages/client/permissions/permissions-request-body';
import { PermissionsRequestBody } from '../../../../../packages/client/permissions/permissions-request-body';
import type { PermissionAnswerResult } from '../../../../../packages/workspace/conduit-mcp/request-types';
import { LONG_TEXT } from '../../../fixtures/base';
import { cataloguePermission } from '../../../fixtures/permissions';

type Answer = PermissionsRequestBodyProps['answer'];
const open = {
  request: cataloguePermission,
  answer: fn(async (): Promise<PermissionAnswerResult> => ({ ok: true })),
} satisfies PermissionsRequestBodyProps;
const meta = {
  component: PermissionsRequestBody,
  title: 'Components/Permissions/Request body',

  args: { ...open },
} satisfies Meta<typeof PermissionsRequestBody>;
export default meta;

type Story = StoryObj<PermissionsRequestBodyProps>;

export const Local: Story = {};
export const LongReason: Story = {
  args: { ...open, request: { ...cataloguePermission, why: LONG_TEXT } },
};
export const PermissionEnded: Story = {
  args: {
    ...open,
    request: {
      ...cataloguePermission,
      answerable: false,
      state: 'withdrawn',
      withdrawReason: 'The session stopped.',
    },
  },
};
export const Guarded: Story = { args: { ...open, guarded: true } };
export const AllowScope: Story = {
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Allow…$/ }));
    await expect(canvas.getByText('This target only')).toBeVisible();
  },
};
export const AnswerFailed: Story = {
  args: {
    ...open,
    answer: fn<Answer>(async () => ({
      ok: false,
      reason: 'not_answerable',
      message: 'The permission is no longer available.',
    })),
  },
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /Allow once/i }));
    await expect(await canvas.findByText('The permission is no longer available.')).toBeVisible();
  },
};
