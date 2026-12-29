import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { Launchers } from '../../../../../packages/client/settings/sections/agents';

const meta = {
  title: 'Components/Settings/Launchers',
  component: Launchers,
  args: {
    state: {
      launchers: undefined,
      error: undefined,
      change: fn(),
      busy: false,
      commandLine: '',
      setCommandLine: fn(),
      launcherLabel: '',
      setLauncherLabel: fn(),
    },
    live: false,
  },
} satisfies Meta<typeof Launchers>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
