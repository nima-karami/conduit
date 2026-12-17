import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { openSchedule, scheduleHost } from '../../fixtures/screens-people';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Schedule dialog',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('dialog-schedule/populated', {
  host: scheduleHost,
  open: [openSchedule],
  settled: '.tmdlg__row',
});

export const MessageTooLong = screenStory('dialog-schedule/error', {
  host: scheduleHost,
  open: [
    openSchedule,
    async (page) => {
      const ui = within(page);
      await userEvent.click(await ui.findByRole('textbox', { name: 'Message' }));
      await userEvent.paste('Review the catalogue. '.repeat(800));
    },
  ],
  settled: '.tmdlg__hint--error',
});
