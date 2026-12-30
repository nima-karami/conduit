import type { Meta } from '@storybook/react-vite';
import { App } from '../../../../../../packages/client/app';
import {
  catalogueGrant,
  mcpBridge,
  openSettings,
  settingsHost,
  settingsPolicy,
} from '../../../../fixtures/screens-settings';
import { screenStory } from '../../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings permissions grants',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const open = [openSettings('Permissions', 'Grants')];

export const Populated = screenStory('settings-mcp-grants/populated', {
  host: settingsHost({
    bridge: mcpBridge,
    policy: { ...settingsPolicy, grants: [catalogueGrant] },
  }),
  open,
  settled: '.permissions-grants__item',
});

export const Empty = screenStory('settings-mcp-grants/empty', {
  host: settingsHost({ bridge: mcpBridge }),
  open,
  settled: '.permissions-grants:not(:has(.permissions-grants__list))',
});
