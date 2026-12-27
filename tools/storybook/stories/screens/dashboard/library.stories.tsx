import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { catalogueLibrary, libraryBridge } from '../../../fixtures/screens-settings';
import { atWindowSize } from '../../../fixtures/viewport';
import { cloudAway, LibraryDemo } from './library-demo';

const meta = {
  title: 'Screens/Dashboard/Library',
  component: LibraryDemo,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof LibraryDemo>;
export default meta;
type Story = StoryObj<typeof meta>;
function board(id: string): Story {
  return {
    args: { board: id },
    play: async ({ canvasElement }) => {
      const view = within(canvasElement.ownerDocument.body);
      const click = async (name: string) =>
        userEvent.click((await view.findAllByRole('button', { name }))[0]);
      const n = id === 'NT6_04' ? 13 : Number(id.slice(-2));
      if ([1, 2].includes(n) && canvasElement.ownerDocument.documentElement.clientWidth < 600)
        await userEvent.click(await view.findByTitle('skills/code-review/SKILL.md'));
      if (n === 2) await click('Edit access');
      if (n === 3 || n === 10) {
        await click('Add');
        if (n === 3) await userEvent.click(await view.findByText('Folder…'));
      }
      if ([5, 8, 13].includes(n)) await click('Review');
      if (n === 11) await userEvent.click((await view.findAllByText('code-review'))[0]);
      if (n === 12) {
        await click('More');
        await userEvent.click(await view.findByRole('menuitem', { name: 'Erase from history…' }));
        await userEvent.click(await view.findByRole('button', { name: /test-accounts\.md/ }));
      }
      if ([2, 3, 8, 12].includes(n))
        await waitFor(() => expect(view.getByRole('dialog')).toBeVisible());
      if ([5, 13].includes(n))
        await waitFor(() => expect(view.getByRole('button', { name: 'Approve' })).toBeEnabled());
    },
  };
}
function settledWhileOpen(id: string, sign: string): Story {
  return {
    args: { board: id },
    play: async ({ canvasElement }) => {
      const view = within(canvasElement.ownerDocument.body);
      await userEvent.click((await view.findAllByRole('button', { name: 'Review' }))[0]);
      await expect(await view.findByText(sign)).toBeVisible();
      await expect(view.queryByRole('button', { name: 'Approve' })).toBeNull();
    },
  };
}
/** Conduit Cloud can't be reached: this machine's saved copy, with nothing that needs the Cloud. */
export const OfflineCopy: Story = {
  args: { board: 'offline' },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement.ownerDocument.body);
    await expect(await view.findByText(/^Last updated/)).toBeVisible();
    await userEvent.click(view.getByRole('button', { name: 'Retry' }));
    await expect(await view.findByText(/^Last updated/)).toBeVisible();
    for (const name of ['Edit', 'Edit access', 'Add'])
      await expect(view.queryByRole('button', { name })).toBeNull();
  },
};
/** The copy is older than 7 days, or there is none. */
export const ExpiredCopy: Story = {
  args: { board: 'expired' },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement.ownerDocument.body);
    await expect(await view.findByRole('alert')).toHaveTextContent('Offline');
    await expect(view.getByRole('button', { name: 'Retry' })).toBeVisible();
  },
};
export const DraftWhileOffline: Story = {
  args: { board: 'draft' },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement.ownerDocument.body);
    const window = canvasElement.ownerDocument.defaultView;
    // A phone shows the tree or the file.
    if (canvasElement.ownerDocument.documentElement.clientWidth < 600)
      await userEvent.click(await view.findByTitle('skills/code-review/SKILL.md'));
    await userEvent.click(await view.findByRole('button', { name: 'Edit' }));
    const content = await view.findByRole('textbox', { name: 'Content' });
    await userEvent.type(content, '{Control>}a{/Control}Retry once, then report.');
    window?.dispatchEvent(new Event(cloudAway));
    window?.dispatchEvent(new Event('conduit-library-updated'));
    await waitFor(() => expect(view.queryByRole('button', { name: 'Propose' })).toBeNull());
    await expect(content).toHaveValue('Retry once, then report.');
  },
};
export const UpdatedWhileOpen = settledWhileOpen('updated', 'This change was updated.');
export const DeclinedWhileOpen = settledWhileOpen('declined', 'Declined');
export const NT5_01 = board('NT5_01');
export const NT5_02 = board('NT5_02');
export const NT5_03 = board('NT5_03');
export const NT5_04 = board('NT5_04');
export const NT5_05 = board('NT5_05');
export const NT5_06 = board('NT5_06');
export const NT5_07 = board('NT5_07');
export const NT5_08 = board('NT5_08');
export const NT5_09 = board('NT5_09');
export const NT5_10 = board('NT5_10');
export const NT5_11 = board('NT5_11');
export const NT5_12 = board('NT5_12');
export const NT6_04 = board('NT6_04');
export const TabsNarrow: Story = { args: { board: 'NT5_06' }, beforeEach: atWindowSize('narrow') };
export const TabsPhone: Story = { args: { board: 'NT5_04' }, beforeEach: atWindowSize('phone') };
export const LocalFolders: Story = {
  args: { board: 'NT5_01' },
  parameters: { host: { bridge: libraryBridge(catalogueLibrary) } },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement.ownerDocument.body);
    await userEvent.click(await view.findByRole('button', { name: 'More' }));
    await userEvent.click(await view.findByRole('menuitem', { name: 'Local folders' }));
    // The dialog's content is a chunk of its own.
    await waitFor(
      () => {
        const shown = canvasElement.ownerDocument.querySelector('.settings-library');
        expect(shown).toHaveTextContent('Catalogue');
      },
      { timeout: 10_000 },
    );
  },
};
