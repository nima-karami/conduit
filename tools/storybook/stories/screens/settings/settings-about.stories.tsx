import type { HostToWebview } from '@conduit/workspace/protocol';
import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { installBrowserShell } from '../../../../../packages/client/bridge';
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

export const Mac = screenStory('settings-about/mac', {
  host: settingsHost({ version: '0.87.0' }),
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

const releaseNotesChangelog = `# Changelog

## [0.87.0]

- Search in the top bar also finds text in files and in terminals, and agents and files on your other machines
- The bell lists what needs you first, with unread news below it
- Settings are sorted into You, This app and the machine you pick
- After a crash or a restart, sessions that were running can start again by themselves
- Files, Changes and Review are redrawn

## [0.86.0]

- Four more animated backgrounds
- Water shows where a terminal, a folder or a file is loading
- Numbers on the bell, Changes and Messages sit on the icon’s corner
- The edges you drag look and behave the same

## [0.85.0]

- Dialogs, lists, chips and switches move like the menus do
- New agent can choose the freest machine
- Agents and Machines are one table each
`;

export const ReleaseNotes = screenStory('settings-about/release-notes', {
  host: settingsHost({ bridge: { readChangelog: async () => releaseNotesChangelog } }),
  open: [
    about,
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: 'Release notes' }));
    },
  ],
  settled: '[data-release-notes="ready"]',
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

export const Ready = screenStory('settings-about/ready', {
  host: settingsHost({ messages: [{ type: 'updateStatus', status: 'ready', version: '0.90.0' }] }),
  open: [about],
  settled: '.about__updatestatus--ready',
});

export const Web = {
  ...screenStory('settings-about/web', {
    host: settingsHost(),
    open: [
      about,
      async (page) => {
        const settings = await within(page).findByRole('region', { name: 'Settings' });
        const ui = within(settings);
        await ui.findByRole('button', { name: 'Reload tab' });
        expect(await ui.findByText('New version', { exact: true })).toBeVisible();
        expect(await ui.findByText('0.87.0', { exact: true })).toBeVisible();
        await userEvent.click(await within(page).findByRole('button', { name: 'Dismiss update' }));
      },
    ],
    settled: '.settings-about-version',
  }),
  beforeEach() {
    const dispose = installBrowserShell('0.87.0');
    const fetchRelease = globalThis.fetch;
    globalThis.fetch = (request, options) =>
      request === '/releases.json'
        ? Promise.resolve(Response.json({ version: '1.4.0', changelog: shellChangelog }))
        : fetchRelease(request, options);
    return () => {
      globalThis.fetch = fetchRelease;
      dispose();
    };
  },
};
