import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn, userEvent, within } from 'storybook/test';
import { SignOutDialog } from '../../../../packages/client/pages/sign-out-dialog';
import { SettingsPage } from '../../../../packages/client/settings/settings-page';
import { NetworkStoreContext } from '../../../../packages/client/shell/seams';
import { useWindowSize } from '../../../../packages/client/shell/window-size';
import { demoAgents } from '../../fixtures/base';
import { answeringNetwork } from '../../fixtures/network';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOUR = 3_600_000;
const device = (n: number, name: string, ago: number, system: string | null, current = false) => ({
  id: id(n),
  kind: 'client',
  name,
  system,
  lastSeen: Date.now() - ago,
  current,
});
const account = {
  id: id(1),
  name: 'Alex',
  email: 'alex@example.com',
  providers: ['github'],
  passkeys: [{ id: 'key', name: 'Mac', addedAt: Date.UTC(2026, 2, 14, 12) }],
  devices: [
    device(2, 'Laptop · Chrome', 0, null, true),
    device(3, 'Laptop', 0, 'linux'),
    device(4, 'Mac', 2 * HOUR, 'darwin'),
    device(5, 'iPhone · Safari', 30 * HOUR, null),
  ],
  owned: [{ id: id(9), name: 'Alex’s network', members: 1 }],
};

const meta = {
  title: 'Pages/Account',
  component: SettingsPage,
  parameters: { layout: 'fullscreen' },
  args: {
    agents: demoAgents,
    initialTab: 'account',
    onClose: fn(),
    onSetChangesView: fn(),
    signOut: fn(),
  },
  // As the app does: a phone shows one level of Settings at a time.
  render: function Page(args) {
    return <SettingsPage {...args} phone={useWindowSize() === 'phone'} />;
  },
  decorators: [
    (Story, { parameters }) => (
      <NetworkStoreContext
        value={answeringNetwork({ 'GET account': { ...account, ...parameters.account } })}
      >
        <Story />
      </NetworkStoreContext>
    ),
  ],
} satisfies Meta<typeof SettingsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const press =
  (name: string): Story['play'] =>
  async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole('button', { name }));
    await within(document.body).findByRole('alertdialog');
  };

export const Populated: Story = {
  play: async ({ canvas }) => void (await canvas.findByText('iPhone · Safari')),
};
export const SignOutDevice: Story = { play: press('Sign out Mac') };
export const Delete: Story = { play: press('Delete account…') };
export const HandOverFirst: Story = {
  parameters: { account: { owned: [{ id: id(8), name: 'Studio', members: 3 }] } },
  play: press('Delete account…'),
};
export const SignOut: Story = {
  render: (_args, { parameters }) => (
    <SignOutDialog
      computer="Laptop"
      libraryLost={parameters.libraryLost}
      signOut={async () => ({ ok: true, value: {} })}
      onClose={fn()}
    />
  ),
};
export const SignOutLibraryLost: Story = {
  ...SignOut,
  parameters: { libraryLost: true },
};
