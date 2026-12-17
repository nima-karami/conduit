import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { GuestPairingDialog } from '../../../webview/components/guest-pairing-dialog';
import { guestConnection, guestInvite, inviteHost } from '../../fixtures/links';

const meta = {
  component: GuestPairingDialog,
  title: 'Components/Links/Guest pairing dialog',
  parameters: { layout: 'fullscreen' },
  args: { mode: 'invite', onClose: fn(), onLinked: fn() },
} satisfies Meta<typeof GuestPairingDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Starting: Story = {
  parameters: { host: inviteHost() },
  play: async ({ canvasElement }) =>
    expect(
      await within(canvasElement.ownerDocument.body).findByText('Starting invite…'),
    ).toBeVisible(),
};
export const InviteCode: Story = {
  parameters: { host: inviteHost(guestInvite) },
  play: async ({ canvasElement }) =>
    expect(
      await within(canvasElement.ownerDocument.body).findByRole('button', { name: 'Copy invite' }),
    ).toBeVisible(),
};
export const JoinBlank: Story = {
  args: { mode: 'join' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole('textbox')).toHaveFocus();
  },
};
export const InvalidInvite: Story = {
  args: { mode: 'join' },
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.type(page.getByRole('textbox'), 'Orchard workshop');
    await userEvent.click(page.getByRole('button', { name: 'Join' }));
    await expect(await page.findByRole('alert')).toBeVisible();
  },
};
const exchanged = {
  ...guestInvite,
  peerName: guestConnection.name,
  peerMachineId: guestConnection.id,
  fingerprint: guestConnection.link.fingerprint,
  fingerprintWords: guestConnection.link.fingerprintWords,
};
export const CompareWords: Story = {
  parameters: { host: inviteHost({ ...exchanged, state: 'confirm' }) },
  play: async ({ canvasElement }) => {
    const input = await within(canvasElement.ownerDocument.body).findByRole('textbox');
    await expect(input).toHaveFocus();
  },
};
export const WaitingForPeer: Story = {
  parameters: { host: inviteHost({ ...exchanged, state: 'waiting-peer' }) },
};
export const Linked: Story = { parameters: { host: inviteHost({ ...exchanged, state: 'done' }) } };
export const Expired: Story = {
  parameters: { host: inviteHost({ ...guestInvite, state: 'expired' }) },
};
export const StartFailed: Story = {
  parameters: { host: inviteHost(undefined, 'The workshop could not start an invite.') },
  play: async ({ canvasElement }) =>
    expect(
      await within(canvasElement.ownerDocument.body).findByText(
        'The workshop could not start an invite.',
      ),
    ).toBeVisible(),
};
