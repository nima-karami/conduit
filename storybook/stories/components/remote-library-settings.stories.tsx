import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { RemoteLibrarySettings } from '../../../webview/components/library-settings';

const meta = {
  title: 'Components/Messages/RemoteLibrarySettings',
  component: RemoteLibrarySettings,
  parameters: { layout: 'centered' },

  args: { onShowLocal: fn() },
} satisfies Meta<typeof RemoteLibrarySettings>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LinkedMachine: Story = {};
