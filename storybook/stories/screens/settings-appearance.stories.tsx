import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { connected, stateMessage } from '../../fixtures/base';
import { screenStory } from '../../lib/screen-story';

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
  open: [
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('button', { name: /^Settings$/ }));
      await userEvent.click(await ui.findByRole('button', { name: /^Appearance$/ }));
    },
  ],
  settled: '.settings__pane .range-slider',
});
