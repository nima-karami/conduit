import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { useConduitMcp } from '../../../../../packages/client/messages/use-conduit-mcp';
import { SessionDrawer } from '../../../../../packages/client/permissions/session-drawer';
import { demoActiveSessionId, demoSessions } from '../../../fixtures/base';
import { createStoryStore, withStore } from '../../../fixtures/network-store';
import { cataloguePolicy, sessionDetailsHost } from '../../../fixtures/permissions';

type Args = Omit<ComponentProps<typeof SessionDrawer>, 'mcp'>;

const meta = {
  component: SessionDrawer,
  title: 'Components/Permissions/Session drawer',
  parameters: { host: sessionDetailsHost },
  decorators: [withStore(createStoryStore())],
  render: function Render(args: Args) {
    return <SessionDrawer {...args} mcp={useConduitMcp()} />;
  },
  args: {
    sessionId: demoActiveSessionId,
    policy: cataloguePolicy,
    sessions: demoSessions,
    serverConnected: true,
    onSaving: fn(),
    onClose: fn(),
    onOpenInSettings: fn(),
    onOpenActivity: fn(),
    onRelaunch: fn(async () => {}),
  },
} satisfies Meta<typeof SessionDrawer>;
export default meta;

export const OpenDrawer: StoryObj<Args> = {};
