import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RemoteAgents } from '../../../../../packages/client/settings/sections/agents';
import { mcpBridge } from '../../../fixtures/screens-settings';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Remote agents',
  component: RemoteAgents,
  decorators: [onThisComputer],
  parameters: { host: { bridge: mcpBridge } },
  args: {
    machineId: 'build-bench',
    onFocusCliSpent: fn(),
    serverConnected: false,
    onDraftDirty: fn(),
  },
} satisfies Meta<typeof RemoteAgents>;
export default meta;

export const Offline: StoryObj<typeof meta> = {};
