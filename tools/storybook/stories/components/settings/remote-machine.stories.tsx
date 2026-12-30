import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RemoteMachine } from '../../../../../packages/client/settings/sections/machine';
import { demoAgents } from '../../../fixtures/base';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/Remote machine',
  component: RemoteMachine,
  decorators: [onThisComputer],
  args: { agents: demoAgents, agentsKnown: true, onDraftDirty: fn() },
} satisfies Meta<typeof RemoteMachine>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
