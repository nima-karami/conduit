import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../packages/client/app';
import { mcpBridge, openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings agents',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('settings-agents/populated', {
  host: settingsHost({ bridge: mcpBridge }),
  open: [openSettings('Agents')],
  settled: '.settings__pane .agent-setup-title',
});
