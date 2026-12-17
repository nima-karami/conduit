import type { Meta } from '@storybook/react-vite';
import { userEvent, within } from 'storybook/test';
import { App } from '../../../webview/app';
import { openProjectCommand, projectBoardHost } from '../../fixtures/screens-project';
import { screenStory } from '../../lib/screen-story';

const meta = {
  component: App,
  title: 'Screens/Board',
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof App>;
export default meta;

function openBoard(page: HTMLElement) {
  return openProjectCommand(page, 'Open feature board');
}

export const Populated = screenStory('board/populated', {
  host: projectBoardHost('populated'),
  open: [openBoard],
  settled: '.board__cols .bcard',
});

export const Empty = screenStory('board/empty', {
  host: projectBoardHost('empty'),
  open: [openBoard],
  settled: '.board__cols:has(.bcol__cards):not(:has(.bcard))',
});

export const CardOpen = screenStory('board/drawer-open', {
  host: projectBoardHost('card-open'),
  open: [
    openBoard,
    async (page) => {
      const ui = within(page);
      await userEvent.pointer({
        target: await ui.findByText('Preview catalogue'),
        keys: '[MouseRight]',
      });
      const menu = await ui.findByRole('menu');
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Edit spec…' }));
      await ui.findByRole('dialog', { name: 'Spec for Preview catalogue' });
    },
  ],
  settled: '.specmodal[role="dialog"] .specmodal__editor[placeholder=""]',
});
