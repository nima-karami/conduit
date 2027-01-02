import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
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

export const Pattern = screenStory('settings-library/pattern', {
  host: populated,
  open: [
    library,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: 'Add a pattern…' }));
      const pattern = await ui.findByRole('textbox', { name: /Exclude patterns/ });
      await userEvent.type(pattern, '*.tmp');
      await expect(pattern).toHaveValue('*.tmp');
    },
  ],
  settled: '.library-excludes textarea:focus',
});
