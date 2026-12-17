import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { newSessionHost } from '../../fixtures/screens-side';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/New session',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

async function openNewSession(page: HTMLElement) {
  await userEvent.click(await within(page).findByRole('button', { name: 'New agent' }));
}

export const Populated = screenStory('new-session/populated', {
  host: newSessionHost('ready'),
  open: [openNewSession],
  settled: '.ns-machine',
});

export const FolderMissing = screenStory('new-session/folder-missing', {
  host: newSessionHost('missing'),
  open: [openNewSession],
  settled: '.ns-folder__missing',
});

export const LaunchRefused = screenStory('new-session/launch-refused', {
  host: newSessionHost('refused'),
  open: [
    openNewSession,
    async (page) => {
      const modal = await within(page).findByRole('dialog', { name: 'New session' });
      await userEvent.click(await within(modal).findByRole('button', { name: 'Start session' }));
    },
  ],
  settled: '.ns__error',
});
