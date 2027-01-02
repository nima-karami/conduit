import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { aboutGroups } from '../../../../../packages/client/settings/sections/about';
import { SettingGroups } from '../../../../../packages/client/settings/setting-groups';
import { DEFAULT_SETTINGS } from '../../../../../packages/workspace/settings';

function About(props: Parameters<typeof aboutGroups>[0]) {
  return <SettingGroups columns={aboutGroups(props)} />;
}

const meta = {
  title: 'Components/Settings/About',
  component: About,
  args: {
    updateStatus: null,
    settings: DEFAULT_SETTINGS,
    update: fn(),
    mac: true,
    desktop: true,
    onCheckUpdate: fn(),
    onRelaunch: fn(),
    releaseNotesBtnRef: { current: null },
    onShowReleaseNotes: fn(),
  },
} satisfies Meta<typeof About>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
