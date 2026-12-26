import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent } from 'storybook/test';
import { AccountMenu } from '../../../../../packages/client/shell/account-menu';
import { demoPeople } from '../../../fixtures/network';

const meta = {
  title: 'Components/Shell/AccountMenu',
  component: AccountMenu,
  parameters: { layout: 'centered' },
  args: {
    person: demoPeople[0],
    presence: { state: 'here', until: null },
    setAway: fn(),
    openSettings: fn(),
    signIn: fn(),
    signOut: fn(),
  },
} satisfies Meta<typeof AccountMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SignedIn: Story = {
  play: async ({ canvas }) => userEvent.click(canvas.getByRole('button', { name: 'Alex' })),
};
export const SignedOut: Story = {
  args: { person: null },
  play: async ({ canvas }) => userEvent.click(canvas.getByRole('button', { name: 'You' })),
};
export const Away: Story = { args: { presence: { state: 'away', until: null } } };
