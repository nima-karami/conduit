import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { openSchedule, scheduleHost } from '../../fixtures/screens-people';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Confirm dialog',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('dialog-confirm/populated', {
  host: scheduleHost,
  open: [
    openSchedule,
    async (page) => {
      const ui = within(page);
      await userEvent.type(
        await ui.findByRole('textbox', { name: 'Message' }),
        'Review the preview',
      );
      await userEvent.click(await ui.findByRole('button', { name: /^Cancel$/ }));
    },
  ],
  settled: '[role="alertdialog"]',
});
