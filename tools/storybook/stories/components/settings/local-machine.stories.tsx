import type { Meta, StoryObj } from '@storybook/react-vite';
import { LocalMachine } from '../../../../../packages/client/settings/sections/machine';
import { demoAgents } from '../../../fixtures/base';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Local machine',
  component: LocalMachine,
  decorators: [onThisComputer],
  args: { agents: demoAgents, serverConnected: true, defaultAgentMissing: false },
} satisfies Meta<typeof LocalMachine>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
