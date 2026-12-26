import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { SignOutDialog } from '../../../../packages/client/pages/sign-out-dialog';

const meta = {
  title: 'Pages/SignOutDialog',
  component: SignOutDialog,
  args: { computer: null, signOut: async () => ({ ok: true, value: {} }), onClose: fn() },
} satisfies Meta<typeof SignOutDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Browser: Story = {};
export const Desktop: Story = { args: { computer: 'Laptop' } };
export const LibraryLost: Story = { args: { computer: 'Laptop', libraryLost: true } };
