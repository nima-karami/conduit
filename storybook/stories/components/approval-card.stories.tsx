import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { ApprovalCard } from '../../../webview/components/approval-card';
import { catalogueAsk, cataloguePermission } from '../../fixtures/permissions';
import type { StoryHostSpec } from '../../host/story-host';

function askHost(loading: boolean, multiple = false): StoryHostSpec {
  const second = { ...catalogueAsk, askId: 'orchard-second-ask' };
  return {
    messages: multiple ? [catalogueAsk, second] : [catalogueAsk],
    on: {
      'mcp:ownerPermissions:get': ({ requestId, state }, emit) => {
        if (loading) return;
        const permissions = state === 'open' ? [cataloguePermission] : [];
        if (multiple && state === 'open')
          permissions.push({ ...cataloguePermission, id: second.askId });
        emit({ type: 'mcp:ownerPermissions', requestId, page: { permissions, nextCursor: null } });
      },
    },
  };
}
const meta = {
  component: ApprovalCard,
  title: 'Components/Permissions/Approval card',
  parameters: { host: askHost(false) },
  args: { announce: fn() },
} satisfies Meta<typeof ApprovalCard>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Open: Story = {
  play: async ({ canvas }) =>
    waitFor(() => expect(canvas.getByRole('button', { name: /Allow once/i })).toBeVisible()),
};
export const LoadingOwnerOptions: Story = {
  parameters: { host: askHost(true) },
  play: async ({ canvas }) =>
    waitFor(() => expect(canvas.getByText('Loading permission options…')).toBeVisible()),
};
export const MultipleRequests: Story = {
  parameters: { host: askHost(false, true) },
};
export const NoAsks: Story = {
  parameters: { host: { messages: [] } },
  play: async ({ canvasElement }) => expect(canvasElement).toBeEmptyDOMElement(),
};
