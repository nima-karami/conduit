import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { MESSAGE_TOO_LONG } from '../../../../../packages/workspace/messages/message-text';
import {
  openSchedule,
  scheduleHost,
  waitForScheduleTerminal,
} from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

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
    waitForScheduleTerminal,
    async (page) => {
      const ui = within(page);
      const input = await ui.findByRole('textbox', { name: 'Message' });
      await userEvent.click(input);
      await expect(input).toHaveFocus();
      await userEvent.paste('Review the catalogue. '.repeat(800));
      await ui.findByText(MESSAGE_TOO_LONG, { selector: '.tmdlg__hint' });
    },
  ],
  settled: '.tmdlg__hint--error',
});
