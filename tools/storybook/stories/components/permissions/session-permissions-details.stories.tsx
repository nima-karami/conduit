import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { SessionPermissionsDetails } from '../../../../../packages/client/permissions/session-permissions-details';
import { demoSessions } from '../../../fixtures/base';
import { blankActivity, cataloguePolicy, sessionDetailsHost } from '../../../fixtures/permissions';
import type { StoryEmit } from '../../../host/story-host';

type Args = Omit<ComponentProps<typeof SessionPermissionsDetails>, 'mcp'>;
const meta = {
  component: SessionPermissionsDetails,
  title: 'Components/Permissions/Session permissions details',
  parameters: { host: sessionDetailsHost },
  render: function Render(args: Args) {
    return <SessionPermissionsDetails {...args} mcp={useConduitMcp()} />;
  },

  args: {
    policy: cataloguePolicy,
    session: demoSessions[0],
    onOpenActivity: fn(),
    applyNative: true,
    onApplyNativeChange: fn(),
  },
} satisfies Meta<typeof SessionPermissionsDetails>;
export default meta;

type Story = StoryObj<Args>;

export const SessionDetails: Story = {};
export const NoGrantOrRecentActivity: Story = {
  args: { policy: { ...cataloguePolicy, grants: [] } },
  parameters: {
    host: {
      ...sessionDetailsHost,
      on: {
        'mcp:activity:get': ({ requestId }: { requestId: number }, emit: StoryEmit) =>
          emit({ type: 'mcp:activity', requestId, page: blankActivity }),
      },
    },
  },
};
export const ReadOnly: Story = {
  args: { policy: { ...cataloguePolicy, readOnly: true } },
};
export const MachineOffline: Story = {
  args: {
    policy: { ...cataloguePolicy, readOnly: true },
    machineName: 'Workstation',
    unreadable: 'Workstation is offline.',
    onApplyNativeChange: undefined,
  },
};
