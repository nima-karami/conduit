import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import { AccountPage } from '../../../../packages/client/pages/account';
import { account, withAnswers } from '../../fixtures/entry';

const meta = {
  title: 'Pages/AccountPage',
  component: AccountPage,
  args: { signOut: fn() },
} satisfies Meta<typeof AccountPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TwoProviders: Story = {
  render: (args) =>
    withAnswers(<AccountPage {...args} />, {
      'GET account': { ...account, providers: ['github', 'google'] },
    }),
};
export const NoPasskey: Story = {
  render: (args) =>
    withAnswers(<AccountPage {...args} />, { 'GET account': { ...account, passkeys: [] } }),
};
export const Unreachable: Story = {
  render: (args) => withAnswers(<AccountPage {...args} />, { 'GET account': undefined }),
};
export const QuietActionsByKeyboard: Story = {
  ...TwoProviders,
  play: async ({ canvas }) => {
    for (const name of ['Sign out', 'Passkey', 'Delete account…']) {
      const action = await canvas.findByRole('button', { name });
      action.focus();
      await waitFor(() => expect(getComputedStyle(action).opacity).toBe('1'));
    }
  },
};
