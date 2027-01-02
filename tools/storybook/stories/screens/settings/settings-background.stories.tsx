import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { type ScreenStep, screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings background',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const appearance = openSettings('Appearance');
const enter: ScreenStep = async (page) => {
  await userEvent.click(await within(page).findByRole('button', { name: 'View background' }));
  await waitFor(() => {
    if (page.querySelector<HTMLElement>('.settings-page')?.style.visibility !== 'hidden')
      throw new Error('Appearance is still moving');
  });
};
const choose =
  (name: string): ScreenStep =>
  async (page) => {
    const preview = await within(page).findByRole('dialog', { name: 'Background' });
    await userEvent.click(await within(preview).findByRole('button', { name }));
  };
const back: ScreenStep = async (page) => {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => {
    if (page.querySelector('.settings-background-view')) throw new Error('Returning to Appearance');
  });
};
const preview = (open: ScreenStep[], settled = '.settings-background-bar') => ({
  host: settingsHost(),
  open: [appearance, ...open],
  settled,
});

export const Button = screenStory(
  'settings-background/button',
  preview([], '.settings-background-trigger'),
);
export const Alone = screenStory('settings-background/alone', preview([enter]));
export const Changed = screenStory(
  'settings-background/changed',
  preview([enter, choose('Night dunes'), choose('Rose')]),
);
export const Resting = {
  ...screenStory(
    'settings-background/resting',
    preview(
      [
        enter,
        choose('Night dunes'),
        choose('Rose'),
        async (page) => {
          await userEvent.unhover(page.querySelector('.settings-background-bar') ?? page);
          (page.ownerDocument.activeElement as HTMLElement | null)?.blur();
        },
      ],
      '.settings-background-bar[data-resting]',
    ),
  ),
  globals: { animations: 'on' },
};
export const Back = screenStory(
  'settings-background/back',
  preview(
    [enter, choose('Night dunes'), choose('Rose'), back],
    '.settings-background-trigger:focus',
  ),
);
export const StillButton = {
  ...screenStory('settings-background/still-button', preview([], '.settings-background-trigger')),
  globals: { animations: 'off' },
};
export const StillAlone = {
  ...screenStory('settings-background/still-alone', preview([enter])),
  globals: { animations: 'off' },
};
export const StillChanged = {
  ...screenStory(
    'settings-background/still-changed',
    preview([enter, choose('Night dunes'), choose('Rose')]),
  ),
  globals: { animations: 'off' },
};
export const StillResting = {
  ...screenStory(
    'settings-background/still-resting',
    preview([enter, choose('Night dunes'), choose('Rose')]),
  ),
  globals: { animations: 'off' },
};
export const StillBack = {
  ...screenStory(
    'settings-background/still-back',
    preview(
      [enter, choose('Night dunes'), choose('Rose'), back],
      '.settings-background-trigger:focus',
    ),
  ),
  globals: { animations: 'off' },
};
export const MistOnTheRidges = screenStory(
  'settings-background/mist-on-the-ridges',
  preview([enter, choose('Mist on the ridges')]),
);
export const NightDunes = screenStory(
  'settings-background/night-dunes',
  preview([enter, choose('Night dunes')]),
);
export const StarTrails = screenStory(
  'settings-background/star-trails',
  preview([enter, choose('Star trails')]),
);
export const PaperLantern = screenStory(
  'settings-background/paper-lantern',
  preview([enter, choose('Paper lantern')]),
);

export const StillMistOnTheRidges = {
  ...screenStory(
    'settings-background/still-mist-on-the-ridges',
    preview([enter, choose('Mist on the ridges')]),
  ),
  globals: { animations: 'off' },
};

export const StillNightDunes = {
  ...screenStory('settings-background/still-night-dunes', preview([enter, choose('Night dunes')])),
  globals: { animations: 'off' },
};

export const StillStarTrails = {
  ...screenStory('settings-background/still-star-trails', preview([enter, choose('Star trails')])),
  globals: { animations: 'off' },
};

export const StillPaperLantern = {
  ...screenStory(
    'settings-background/still-paper-lantern',
    preview([enter, choose('Paper lantern')]),
  ),
  globals: { animations: 'off' },
};
