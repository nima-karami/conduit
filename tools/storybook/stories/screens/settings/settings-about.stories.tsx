import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { shellChangelog } from '../../../fixtures/shell';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings about',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const about = openSettings('About');

export const Populated = screenStory('settings-about/populated', {
  host: settingsHost(),
  open: [about],
  settled: '.about__updatectl',
});

export const UpdateAvailable = screenStory('settings-about/update-available', {
  host: settingsHost({
    on: {
      updateCheck(_, emit) {
        emit({ type: 'updateStatus', status: 'available', version: '0.2.0' });
      },
    },
  }),
  open: [
    about,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: 'Check now' }));
      await ui.findByText('Update available', { selector: '.about__updatestatus' });
    },
  ],
  settled: '.about__updatestatus',
});

export const ReleaseNotes = screenStory('settings-about/release-notes', {
  host: settingsHost({ bridge: { readChangelog: async () => shellChangelog } }),
  open: [
    about,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'Release notes' }));
    },
  ],
  settled: '.about--relnotes',
});

type UpdateStatus = Extract<HostToWebview, { type: 'updateStatus' }>;
/** The host answers a change of the setting with this. */
const answering = (status: Omit<UpdateStatus, 'type'>, version?: string) =>
  settingsHost({
    version,
    on: {
      updateSettings(_, emit) {
        emit({ type: 'updateStatus', ...status });
      },
    },
  });
const pick = (name: string) => async (page: HTMLElement) => {
  await userEvent.click(await within(page).findByRole('radio', { name: new RegExp(`^${name}`) }));
};

export const Preview = screenStory('settings-about/preview', {
  host: answering(
    { status: 'ready', version: '0.86.0-preview.12', releaseNotes: 'Notes' },
    '0.86.0-preview.11',
  ),
  open: [about, pick('Preview')],
  settled: '.about__updatestatus--ready',
});

export const PreviewNotReady = screenStory('settings-about/preview-not-ready', {
  host: answering({ status: 'up-to-date', notReady: '0.86.0-preview.12' }, '0.86.0-preview.11'),
  open: [about, pick('Preview')],
  settled: '.about__channel [role="status"] p',
});

export const NoPreview = screenStory('settings-about/no-preview', {
  host: answering({ status: 'no-preview' }),
  open: [about, pick('Preview')],
  settled: '.about__updatestatus',
});

export const PreviewKept = screenStory('settings-about/preview-kept', {
  host: answering({ status: 'preview-kept' }, '0.86.0-preview.11'),
  open: [about, pick('Preview'), pick('Stable')],
  settled: '.about__channel a',
});

export const PreviewHeld = screenStory('settings-about/preview-held', {
  host: answering({ status: 'up-to-date', willInstall: '0.86.0-preview.12' }),
  open: [
    about,
    pick('Preview'),
    // Going back before Preview is saved leaves nothing to save, and then the host says nothing.
    async (page) => {
      await within(page).findByText(/0\.86\.0-preview\.12/, { selector: '[role="status"] p' });
    },
    pick('Stable'),
  ],
  settled: '.about__channel [role="status"] p',
});
