import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';
import { LocalFolders } from '../../../../../packages/client/dashboard/library/local-folders';
import { catalogueLibrary, libraryHost } from '../../../fixtures/messages';

const meta = {
  title: 'Components/Messages/LocalFolders',
  component: LocalFolders,
  parameters: { layout: 'fullscreen' },

  args: { registerBack: fn() },
} satisfies Meta<typeof LocalFolders>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {
  parameters: { host: libraryHost() },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('option', { name: /Orchard handbook/ })).toBeVisible();
  },
};
export const Empty: Story = { parameters: { host: libraryHost('empty') } };
export const Loading: Story = { parameters: { host: libraryHost('loading') } };
export const ReadError: Story = { parameters: { host: libraryHost('error') } };
export const Unavailable: Story = {};
export const CollectionSelected: Story = { ...Populated, args: { initialId: catalogueLibrary.id } };
