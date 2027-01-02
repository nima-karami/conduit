import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { generalGroups } from '../../../../../packages/client/settings/sections/general';
import { SettingGroups } from '../../../../../packages/client/settings/setting-groups';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';
import { onThisComputer } from './target-decorator';

function General(props: Parameters<typeof generalGroups>[0]) {
  return <SettingGroups columns={generalGroups(props)} />;
}

const meta = {
  title: 'Components/Settings/General',
  component: General,
  decorators: [onThisComputer],
  args: {
    settings: DEFAULT_SETTINGS,
    update: fn(),
    resetAll: fn(),
    desktop: true,
    phone: false,
    serverConnected: true,
    mac: true,
  },
} satisfies Meta<typeof General>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
