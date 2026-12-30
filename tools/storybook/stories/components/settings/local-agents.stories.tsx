import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { LocalAgents } from '../../../../../packages/client/settings/sections/agents';
import { agentSetupStatus } from '../../../fixtures/agents';
import { mcpBridge } from '../../../fixtures/screens-settings';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Local agents',
  component: LocalAgents,
  decorators: [onThisComputer],
  parameters: { host: { bridge: mcpBridge } },
  args: {
    agentSetup: { status: agentSetupStatus, checking: false, failed: false, refresh: fn() },
    onFocusCliSpent: fn(),
    serverConnected: false,
    onDraftDirty: fn(),
  },
} satisfies Meta<typeof LocalAgents>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
