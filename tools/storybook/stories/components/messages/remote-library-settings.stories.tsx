import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { LibraryLink } from '../../../../../packages/client/dashboard/library/settings-link';

const meta = {
  title: 'Components/Messages/LibraryLink',
  component: LibraryLink,
  parameters: { layout: 'centered' },

  args: { onClose: fn() },
} satisfies Meta<typeof LibraryLink>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LinkedMachine: Story = {};
