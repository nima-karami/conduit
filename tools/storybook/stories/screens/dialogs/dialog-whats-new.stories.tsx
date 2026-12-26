import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { noticeHost } from '../../../fixtures/screens-people';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/What is new dialog',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

export const Populated = screenStory('dialog-whats-new/populated', {
  host: noticeHost(),
  open: [
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: "What's new" }));
    },
  ],
  settled: '[data-whats-new]',
});
