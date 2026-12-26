import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { AccountDialog } from '../../../../packages/client/pages/account-dialog';

const meta = {
  title: 'Pages/AccountDialog',
  component: AccountDialog,
  args: {
    question: {
      title: 'Sign out Mac?',
      confirm: {
        label: 'Sign out Mac',
        danger: true,
        run: async () => ({ ok: false, error: 'cloud_unreachable' }),
      },
    },
    onClose: fn(),
  },
} satisfies Meta<typeof AccountDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Asks: Story = {};
export const Refused: Story = {
  play: async () => {
    const dialog = within(await within(document.body).findByRole('alertdialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Sign out Mac' }));
    await dialog.findByRole('alert');
  },
};
