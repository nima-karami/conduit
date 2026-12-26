import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { App } from '../../../../../packages/client/app';
import { connected, stateMessage } from '../../../fixtures/base';
import { demoNetworkStore } from '../../../fixtures/network';
import type { StoryHostSpec } from '../../../host/story-host';

const host: StoryHostSpec = {
  on: {
    ready(_, emit) {
      emit(stateMessage({ sessions: [] }));
      emit(connected());
    },
  },
};

/** The whole app on a Desktop that has an account, where its account dialogs are opened from. The
 *  account itself comes with the story's id (fixtures/shells.ts). */
const meta = {
  component: App,
  title: 'Screens/Desktop account',
  parameters: { layout: 'fullscreen', host },
} satisfies Meta<typeof App>;
export default meta;
type Story = StoryObj<typeof meta>;

async function accountMenu(canvasElement: HTMLElement, item: string) {
  const ui = within(canvasElement.ownerDocument.body);
  const trigger = await ui.findByRole('button', { name: /^(You|Alex)$/ }, { timeout: 15_000 });
  await userEvent.click(trigger);
  await userEvent.click(await ui.findByRole('menuitem', { name: item }));
  return ui;
}

async function shownDialog(ui: ReturnType<typeof within>, role: 'dialog' | 'alertdialog') {
  const dialog = await waitFor(
    () => {
      const found = ui.getByRole(role);
      expect(found).not.toHaveAttribute('aria-busy');
      expect(found).toBeVisible();
      return found;
    },
    { timeout: 15_000 },
  );
  return within(dialog);
}

export const SignIn: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await shownDialog(await accountMenu(canvasElement, 'Sign in'), 'dialog');
    await expect(dialog.getByRole('button', { name: 'Sign in' })).toBeVisible();
  },
};

export const SignOut: Story = {
  args: { network: demoNetworkStore('editor') },
  play: async ({ canvasElement }) => {
    const dialog = await shownDialog(await accountMenu(canvasElement, 'Sign out'), 'alertdialog');
    await expect(dialog.getByRole('button', { name: 'Sign out' })).toBeVisible();
  },
};
