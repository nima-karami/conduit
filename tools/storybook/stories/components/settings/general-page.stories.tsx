import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { General } from '../../../../../packages/client/settings/sections/general';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';
import { onThisComputer } from './target-decorator';

const meta = {
  title: 'Components/Settings/General',
  component: General,
  decorators: [onThisComputer],
  args: {
    settings: DEFAULT_SETTINGS,
    update: fn(),
    onSetChangesView: fn(),
    serverConnected: true,
    mac: true,
  },
} satisfies Meta<typeof General>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
