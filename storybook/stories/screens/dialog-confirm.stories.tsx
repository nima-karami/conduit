import type { Meta } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { demoActiveSessionId } from '../../fixtures/base';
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
      await waitFor(
        () => {
          const term = window.__terms?.[demoActiveSessionId];
          expect(term?.buffer.active.getLine(2)?.translateToString(true)).toBe('README.md');
        },
        { timeout: 10_000 },
      );
      const ui = within(page);
      const input = await ui.findByRole('textbox', { name: 'Message' });
      await userEvent.click(input);
      await expect(input).toHaveFocus();
      await userEvent.clear(input);
      await userEvent.keyboard('Review the preview');
      await expect(input).toHaveValue('Review the preview');
      await userEvent.click(await ui.findByRole('button', { name: /^Cancel$/ }));
      const dialog = await ui.findByRole('alertdialog', { name: 'Discard this message' });
      await expect(dialog).toHaveTextContent('Close without arming "Review the preview"?');
    },
  ],
  settled: '[role="alertdialog"]',
});
