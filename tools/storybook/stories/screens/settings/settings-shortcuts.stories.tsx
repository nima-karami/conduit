import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings shortcuts',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('settings-shortcuts/populated', {
  host: settingsHost(),
  open: [openSettings('Shortcuts')],
  settled: '.shortcuts__row',
});
