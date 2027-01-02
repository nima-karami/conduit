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

const appearanceHost = settingsHost();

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

export const Reduced = {
  ...screenStory('settings-appearance/reduced', {
    host: appearanceHost,
    open: [openSettings('Appearance')],
    settled: '[data-setting="Animations"] [aria-checked="false"]',
  }),
  globals: { animations: 'off' },
};

export const Changed = screenStory('settings-appearance/changed', {
  host: appearanceHost,
  open: [
    openSettings('Appearance'),
    async (page) => {
      const settings = within(await within(page).findByRole('region', { name: 'Settings' }));
      await userEvent.click(await settings.findByRole('radio', { name: 'Lagoon' }));
      await userEvent.click(await settings.findByRole('button', { name: 'Monospace font' }));
      await userEvent.click(await within(page).findByRole('menuitem', { name: 'Fira Code' }));
      const color = await settings.findByRole('textbox', { name: 'Background color, hex' });
      await userEvent.clear(color);
      await userEvent.type(color, '#111924{Enter}');
      expect(await settings.findByRole('button', { name: 'Reset monospace font' })).toBeVisible();
      expect(await settings.findByRole('button', { name: 'Reset background color' })).toBeVisible();
    },
  ],
  settled: '[aria-label="Reset background color"]',
});

export const Selected = {
  ...screenStory('settings-appearance/selected', {
    host: appearanceHost,
    open: [
      openSettings('Appearance'),
      async (page) => {
        const ui = within(page);
        await userEvent.click(await ui.findByRole('radio', { name: 'Star trails' }));
        await userEvent.click(await ui.findByRole('radio', { name: 'Teal' }));
      },
    ],
    settled: '[data-seg="teal"][aria-checked="true"]',
  }),
  globals: { animations: 'on' },
};

export const Hex = {
  ...screenStory('settings-appearance/hex', {
    host: appearanceHost,
    open: [
      openSettings('Appearance'),
      async (page) => {
        const field = await within(page).findByRole('textbox', { name: 'Background color, hex' });
        await userEvent.clear(field);
        await userEvent.type(field, '#1a1620{Enter}');
      },
    ],
    settled: '[aria-label="Reset background color"]',
  }),
  globals: { animations: 'on' },
};

export const Refused = {
  ...screenStory('settings-appearance/refused', {
    host: appearanceHost,
    open: [
      openSettings('Appearance'),
      async (page) => {
        const ui = within(page);
        const field = await ui.findByRole('textbox', { name: 'Editor size' });
        await userEvent.clear(field);
        await userEvent.type(field, '70{Enter}');
        expect(await ui.findByText('8 to 32')).toBeVisible();
        expect(field).toHaveValue('70');
        expect(field).toHaveAttribute('aria-invalid', 'true');
      },
    ],
    settled: 'input[aria-label="Editor size"]:focus',
  }),
  globals: { animations: 'on' },
};
