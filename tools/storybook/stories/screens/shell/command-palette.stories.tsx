import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { sideHost } from '../../../fixtures/screens-side';
import { screenStory } from '../../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Command palette',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

async function openPalette(page: HTMLElement) {
  await userEvent.click(
    await within(page).findByRole('button', {
      name: /Search sessions, agents, files$/,
    }),
  );
}

export const Populated = screenStory('command-palette/populated', {
  host: sideHost(),
  open: [openPalette],
  settled: '.palette__row',
});

export const NoResults = screenStory('command-palette/no-results', {
  host: sideHost(),
  open: [
    openPalette,
    async (page) => {
      await userEvent.type(
        await within(page).findByRole('combobox', { name: 'Search' }),
        'zz-no-matches',
      );
    },
  ],
  settled: '.palette__empty',
});
