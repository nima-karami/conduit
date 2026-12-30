import type { Meta } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { demoActiveSessionId } from '../../../fixtures/base';
import { reviewHost, reviewSubject } from '../../../fixtures/review';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Review',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

async function openWorkingReview(page: HTMLElement) {
  const ui = within(page);
  await userEvent.click(await ui.findByRole('button', { name: /^Changes(,|$)/ }));
  await userEvent.click(await ui.findByRole('button', { name: /^Review changes$/ }));
}

export const Populated = screenStory('review/populated', {
  host: reviewHost('populated'),
  open: [openWorkingReview],
  settled: '.review__scroll .rcard .rhunk',
});

export const NothingToReview = screenStory('review/nothing-to-review', {
  host: reviewHost('empty'),
  open: [
    // A clean tree has no Review button; the shortcut still opens it.
    async (page) => {
      await userEvent.click(await within(page).findByRole('button', { name: /^Changes(,|$)/ }));
      await userEvent.keyboard('{Control>}{Shift>}R{/Shift}{/Control}');
    },
  ],
  settled: '.review__scroll .emptystate--pane:not([role="status"])',
});

export const Loading = screenStory('review/loading', {
  host: reviewHost('loading'),
  open: [
    async (page) => {
      delete page.dataset.storyTerminalReady;
      await waitFor(
        () => {
          const term = window.__terms?.[demoActiveSessionId];
          if (
            term?.buffer.active.getLine(2)?.translateToString(true) !== 'README.md' ||
            !term.modes.bracketedPasteMode
          ) {
            throw new Error('The terminal has not rendered its startup output');
          }
          page.dataset.storyTerminalReady = 'true';
        },
        { timeout: 10_000 },
      );
      const ui = within(page);
      await userEvent.click(
        await ui.findByRole('button', { name: /Search sessions, agents, files$/ }),
      );
      const palette = await ui.findByPlaceholderText(
        'Search files & sessions, or type > for commands…',
      );
      await userEvent.type(palette, '>View commit history');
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
  settled: ':scope[data-story-terminal-ready] .review__scroll [role="status"]',
});
