import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { demoNetworkStore } from '../../../fixtures/network';
import {
  catalogueLibrary,
  emptyLibrary,
  libraryBridge,
  openSettings,
  settingsHost,
} from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings library',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const library = openSettings('Library');
const populated = settingsHost({ bridge: libraryBridge(catalogueLibrary) });

export const Populated = screenStory('settings-library/populated', {
  host: populated,
  open: [library],
  settled: '.library-root',
});

export const Empty = screenStory('settings-library/empty', {
  host: settingsHost({ bridge: libraryBridge(emptyLibrary) }),
  open: [library],
  settled: '.library-drop-zone',
});

export const PreviewOpen = screenStory('settings-library/preview-open', {
  host: populated,
  open: [
    library,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: /^Checklists$/ }));
    },
  ],
  settled: '[data-tree-row$="/review.md"]',
});

export const SignedIn = {
  ...screenStory('settings-library/signed-in', {
    host: settingsHost(),
    open: [library],
    settled: '.settings__pane > .btn:not(:disabled)',
  }),
  args: { network: demoNetworkStore('editor') },
};
