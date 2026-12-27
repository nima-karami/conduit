import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { connected, stateMessage } from '../../../fixtures/base';
import { openSettings, settingsHost } from '../../../fixtures/screens-settings';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Settings appearance',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('settings-appearance/populated', {
  host: {
    on: {
      ready(_, emit) {
        emit(stateMessage());
        emit(connected());
      },
    },
  },
  open: [openSettings('Appearance')],
  settled: '.settings__pane .range-slider',
});

export const Colour = screenStory('settings-appearance/colour', {
  host: settingsHost(),
  open: [
    openSettings('General'),
    async (page) => {
      const settings = within(await within(page).findByRole('region', { name: 'Settings' }));
      expect(settings.queryByRole('button', { name: 'Skills' })).toBeNull();
      await userEvent.click(await settings.findByRole('button', { name: 'Appearance' }));
      await userEvent.click(await settings.findByRole('radio', { name: 'Ember' }));
      expect(document.documentElement.dataset.optColour).toBe('ember');
      expect(settings.queryByText('Background')).toBeNull();
      expect(page.querySelector('.bgfx')).toBeNull();
    },
  ],
  settled: '.settings__pane .themeopt .segmented__option--on',
});
