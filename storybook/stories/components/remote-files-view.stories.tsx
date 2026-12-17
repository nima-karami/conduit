import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { RemoteFilesView } from '../../../webview/components/remote-files-view';
import { demoHome } from '../../fixtures/base';
import { remoteListingHost, remoteReadError, remoteRow } from '../../fixtures/links';

const meta = {
  component: RemoteFilesView,
  title: 'Components/Links/Remote files',
  decorators: [
    (Story) => (
      <div style={{ width: 340, height: 480, display: 'flex', flexDirection: 'column' }}>
        <Story />
      </div>
    ),
  ],
  args: { row: remoteRow, onOpenFile: fn() },
} satisfies Meta<typeof RemoteFilesView>;
export default meta;
type Story = StoryObj<typeof meta>;

const entries = [
  { kind: 'dir' as const, name: 'catalogue' },
  { kind: 'file' as const, name: 'orchard-harvest-inventory-and-shipping-notes.md' },
];
const ready = remoteListingHost({ ok: true, path: demoHome, entries });
export const Populated: Story = {
  parameters: { host: ready },
  play: async ({ canvas }) => expect(await canvas.findByText(entries[1].name)).toBeVisible(),
};
export const Empty: Story = {
  parameters: { host: remoteListingHost({ ok: true, path: demoHome, entries: [] }) },
  play: async ({ canvas }) =>
    expect(await canvas.findByText('This folder is empty.')).toBeVisible(),
};
export const Loading: Story = {
  parameters: { host: remoteListingHost() },
  play: async ({ canvas }) => expect(await canvas.findByText('Loading…')).toBeVisible(),
};
export const ReadError: Story = {
  parameters: { host: remoteListingHost(remoteReadError) },
  play: async ({ canvas }) =>
    expect(await canvas.findByRole('button', { name: 'Retry' })).toBeVisible(),
};
export const Offline: Story = { args: { row: { ...remoteRow, machineState: 'down' } } };
export const BrowseOnly: Story = { args: { onOpenFile: undefined }, parameters: { host: ready } };
export const KeyboardFocus: Story = {
  parameters: { host: ready },
  play: async ({ canvas }) => {
    await canvas.findByText(entries[1].name);
    await userEvent.tab();
    await expect(canvas.getByRole('treeitem', { name: /Compass/i })).toHaveFocus();
  },
};
