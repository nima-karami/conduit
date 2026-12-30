import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings appearance',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

const appearanceHost = settingsHost({
  on: {
    'menu:state'() {
      // The desktop consumes this menu notification without sending a reply.
    },
  },
});

export const Populated = screenStory('settings-appearance/populated', {
  host: appearanceHost,
  open: [openSettings('Appearance')],
  settled: '.settings__pane .range-slider',
});

export const Colour = screenStory('settings-appearance/colour', {
  host: appearanceHost,
  open: [
    openSettings('General'),
    async (page) => {
      const settings = within(await within(page).findByRole('region', { name: 'Settings' }));
      expect(settings.queryByRole('button', { name: 'Skills' })).toBeNull();
      await userEvent.click(await settings.findByRole('button', { name: 'Appearance' }));
      await userEvent.click(await settings.findByRole('radio', { name: 'Ember' }));
      expect(document.documentElement.dataset.optColour).toBe('ember');
    },
  ],
  settled: '.settings__pane .segmented__option--on',
});

export const Background = screenStory('settings-appearance/background', {
  host: appearanceHost,
  open: [
    openSettings('Appearance'),
    async (page) => {
      const settings = within(await within(page).findByRole('region', { name: 'Settings' }));
      await userEvent.click(await settings.findByRole('radio', { name: 'Star trails' }));
      expect(document.documentElement.dataset.optBackground).toBe('star-trails');
      expect(document.documentElement.dataset.optColour).toBe('indigo');
    },
  ],
  settled: '.settings__pane .segmented__option--on',
});
