import type { Meta } from '@storybook/react-vite';
import { fireEvent, userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { reviewHost, reviewSubject } from '../../fixtures/review';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Review',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

async function openWorkingReview(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: /^Changes$/ }));
  await userEvent.click(await ui.findByRole('button', { name: /^Review changes$/ }));
}

export const Populated = screenStory('review/populated', {
  host: reviewHost('populated'),
  open: [openWorkingReview],
  settled: '.review__scroll .rcard .rhunk',
});

export const NothingToReview = screenStory('review/nothing-to-review', {
  host: reviewHost('empty'),
  open: [openWorkingReview],
  settled: '.review__scroll .emptystate--pane:not([role="status"])',
});

export const Loading = screenStory('review/loading', {
  host: reviewHost('loading'),
  open: [
    async (page) => {
      const ui = within(page);
      await userEvent.click(
        await ui.findByRole('button', { name: /^Search sessions, agents, files$/ }),
      );
      const palette = await ui.findByPlaceholderText(
        'Search files & sessions, or type > for commands…',
      );
      await fireEvent.change(palette, { target: { value: '>View commit history' } });
      const command = await ui.findByText(
        (_, element) =>
          element?.matches('.palette__title') === true &&
          element.textContent === 'View commit history',
      );
      await userEvent.click(command);
      await userEvent.click(await ui.findByRole('option', { name: new RegExp(reviewSubject) }));
      await userEvent.click(await ui.findByRole('button', { name: /^Review changes$/ }));
    },
  ],
  settled: '.review__scroll [role="status"]',
});
