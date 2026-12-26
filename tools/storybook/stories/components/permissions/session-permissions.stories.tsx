import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { SessionPermissions } from '../../../../../packages/client/permissions/session-permissions';
import { qualify } from '../../../../../packages/workspace/contracts/machine-id';
import { demoActiveSessionId, demoSessions } from '../../../fixtures/base';
import {
  createStoryStore,
  useMachineConfigs,
  WORKSTATION,
  withStore,
} from '../../../fixtures/network-store';
import { cataloguePolicy, catalogueRules, sessionDetailsHost } from '../../../fixtures/permissions';

type Args = Omit<ComponentProps<typeof SessionPermissions>, 'mcp'>;
const elsewhere = qualify(WORKSTATION, demoActiveSessionId);

const meta = {
  component: SessionPermissions,
  title: 'Components/Permissions/Session permissions',
  parameters: { host: sessionDetailsHost },
  decorators: [withStore(createStoryStore())],
  render: function Render(args: Args) {
    return <SessionPermissions {...args} mcp={useConduitMcp()} />;
  },
  args: {
    open: { sessionId: demoActiveSessionId, revision: 1 },
    policy: cataloguePolicy,
    sessions: demoSessions,
    serverConnected: true,
    onClose: fn(),
    onOpenInSettings: fn(),
    onOpenActivity: fn(),
    onRelaunch: fn(async () => {}),
  },
} satisfies Meta<typeof SessionPermissions>;
export default meta;

type Story = StoryObj<Args>;

export const ThisComputer: Story = {};
export const AnotherMachine: Story = {
  args: {
    open: { sessionId: elsewhere, revision: 1 },
    sessions: demoSessions.map((session) => ({
      ...session,
      id: qualify(WORKSTATION, session.id),
    })),
  },
  beforeEach: useMachineConfigs(catalogueRules),
};
