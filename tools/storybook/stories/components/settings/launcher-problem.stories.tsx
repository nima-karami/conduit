import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { LauncherProblem } from '../../../../../packages/client/settings/sections/agents';

const meta = {
  title: 'Components/Settings/Launcher problem',
  component: LauncherProblem,
  args: {
    machine: null,
    error: { op: { op: 'launchers.get' }, message: 'The launchers could not be read.' },
    retry: fn(),
  },
} satisfies Meta<typeof LauncherProblem>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
