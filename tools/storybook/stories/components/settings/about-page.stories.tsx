import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { About } from '../../../../../packages/client/settings/sections/about';

const meta = {
  title: 'Components/Settings/About',
  component: About,
  args: {
    updateStatus: null,
    onCheckUpdate: fn(),
    onRelaunch: fn(),
    releaseNotesBtnRef: { current: null },
    onShowReleaseNotes: fn(),
  },
} satisfies Meta<typeof About>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
