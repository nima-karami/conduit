import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { LibrarySettings } from '../../../webview/components/library-settings';
import { catalogueLibrary, libraryHost } from '../../fixtures/messages';

const meta = {
  title: 'Components/Messages/LibrarySettings',
  component: LibrarySettings,
  parameters: { layout: 'fullscreen' },

  args: { onManageAccess: fn(), onActivity: fn(), registerBack: fn() },
} satisfies Meta<typeof LibrarySettings>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = { parameters: { host: libraryHost() } };
export const Empty: Story = { parameters: { host: libraryHost('empty') } };
export const Loading: Story = { parameters: { host: libraryHost('loading') } };
export const ReadError: Story = { parameters: { host: libraryHost('error') } };
export const CollectionSelected: Story = { ...Populated, args: { initialId: catalogueLibrary.id } };
