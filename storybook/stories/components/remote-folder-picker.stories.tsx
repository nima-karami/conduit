import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ComponentProps } from 'react';
import { expect, fn, userEvent } from 'storybook/test';
import { RemoteFolderPicker } from '../../../webview/components/remote-folder-picker';
import { orchardPath } from '../../fixtures/agents';

type List = ComponentProps<typeof RemoteFolderPicker>['list'];
const list = fn<List>(async (path) => {
  if (path === `${orchardPath}/src`)
    return { path, parent: orchardPath, names: [], truncated: false };
  return {
    path: orchardPath,
    parent: null,
    truncated: false,
    names: ['src', 'docs', 'packaging-and-inventory-reconciliation'],
  };
});

const meta = {
  title: 'Components/Agents/RemoteFolderPicker',
  component: RemoteFolderPicker,
  parameters: { layout: 'centered' },
  args: { list, onPick: fn(), onClose: fn() },
} satisfies Meta<typeof RemoteFolderPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {};
export const Loading: Story = { args: { list: fn<List>(() => new Promise<never>(() => {})) } };
export const Unavailable: Story = { args: { list: fn<List>(async () => null) } };
export const Truncated: Story = {
  args: {
    list: fn<List>(async () => ({
      path: orchardPath,
      parent: null,
      names: ['src', 'docs'],
      truncated: true,
    })),
  },
};
export const EmptySubfolder: Story = {
  play: async ({ canvas }) => {
    const option = await canvas.findByRole('option', { name: 'src' });
    await userEvent.click(option);
    await expect(await canvas.findByRole('option', { name: 'Parent folder' })).toBeVisible();
  },
};
export const KeyboardSelection: Story = {
  play: async ({ canvas }) => {
    (await canvas.findByRole('listbox', { name: 'Remote folders' })).focus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(await canvas.findByRole('option', { name: 'src', selected: true })).toBeVisible();
  },
};
