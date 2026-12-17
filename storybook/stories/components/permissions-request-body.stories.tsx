import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import type {
  PermissionAnswerResult,
  RequestAnswerResult,
} from '../../../src/conduit-mcp/request-types';
import type { PermissionsRequestBodyProps } from '../../../webview/components/permissions-request-body';
import { PermissionsRequestBody } from '../../../webview/components/permissions-request-body';
import { LONG_TEXT } from '../../fixtures/base';
import { cataloguePermission } from '../../fixtures/permissions';
import { workshop } from '../../fixtures/settings-machines';

type LocalAnswer = Extract<PermissionsRequestBodyProps, { kind: 'local' }>['answer'];
const local = {
  kind: 'local',
  request: cataloguePermission,
  answer: fn(async (): Promise<PermissionAnswerResult> => ({ ok: true })),
} satisfies PermissionsRequestBodyProps;
const remote = {
  kind: 'remote',
  requestId: cataloguePermission.id,
  machineName: workshop.name,
  permission: {
    tool: cataloguePermission.tool,
    why: cataloguePermission.why,
    grantable: true,
    detail: cataloguePermission.title,
    choices: cataloguePermission.choices,
    canDenySession: false,
  },
  stale: false,
  answerable: true,
  ownerAnswerSupported: true,
  onOpenTerminal: fn(),
  answer: fn(
    async (): Promise<RequestAnswerResult> => ({
      ok: false,
      request: null,
      reason: 'peer_unreachable',
      message: 'The workshop disconnected.',
    }),
  ),
} satisfies PermissionsRequestBodyProps;
const meta = {
  component: PermissionsRequestBody,
  title: 'Components/Permissions/Request body',

  args: { ...local },
} satisfies Meta<typeof PermissionsRequestBody>;
export default meta;

type Story = StoryObj<PermissionsRequestBodyProps>;

export const Local: Story = {};
export const LongReason: Story = {
  args: { ...local, request: { ...cataloguePermission, why: LONG_TEXT } },
};
export const PermissionEnded: Story = {
  args: {
    ...local,
    request: {
      ...cataloguePermission,
      answerable: false,
      state: 'withdrawn',
      withdrawReason: 'The session stopped.',
    },
  },
};
export const Guarded: Story = { args: { ...local, guarded: true } };
export const AllowScope: Story = {
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Allow…$/ }));
    await expect(canvas.getByText('This target only')).toBeVisible();
  },
};
export const Remote: Story = { args: remote };
export const RemoteOffline: Story = { args: { ...remote, stale: true, answerable: false } };
export const OlderPeer: Story = { args: { ...remote, ownerAnswerSupported: false } };
export const AnswerFailed: Story = {
  args: {
    ...local,
    answer: fn<LocalAnswer>(async () => ({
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
