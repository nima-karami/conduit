import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProjectEntries } from '../../../../../packages/client/settings/sections/agents';
import { mcpBridge } from '../../../fixtures/screens-settings';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Project entries',
  component: ProjectEntries,
  decorators: [onThisComputer],
  parameters: { host: { bridge: mcpBridge } },
  args: { machineId: null },
} satisfies Meta<typeof ProjectEntries>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
