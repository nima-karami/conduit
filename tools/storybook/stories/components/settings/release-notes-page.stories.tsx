import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { AboutReleaseNotes } from '../../../../../packages/client/settings/sections/release-notes';
import { shellChangelog } from '../../../fixtures/shell';
import type { StoryHostSpec } from '../../../host/story-host';

const meta = {
  title: 'Components/Settings/About release notes',
  component: AboutReleaseNotes,
  parameters: {
    host: { bridge: { readChangelog: async () => shellChangelog } } satisfies StoryHostSpec,
  },
  args: { installedVersion: '1.4.0', onBack: fn() },
} satisfies Meta<typeof AboutReleaseNotes>;
export default meta;

export const Default: StoryObj<typeof meta> = {};
