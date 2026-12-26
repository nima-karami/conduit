import type { Meta, StoryObj } from '@storybook/react-vite';
import { Plus } from 'lucide-react';
import { fn, within } from 'storybook/test';
import { MenuButton } from '../../../../packages/client/components/menu-button';

const meta = {
  title: 'Components/MenuButton',
  component: MenuButton,
  args: {
    label: 'Add',
    icon: <Plus size={16} aria-hidden />,
    items: [
      { label: 'New file', onClick: fn() },
      { label: 'Upload', onClick: fn() },
    ],
  },
} satisfies Meta<typeof MenuButton>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add' }));
    await within(document.body).findByRole('menuitem', { name: 'Upload' });
  },
};
