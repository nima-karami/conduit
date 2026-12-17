import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, within } from 'storybook/test';
import { NewLinkDialog } from '../../../webview/components/new-link-dialog';

const meta = {
  component: NewLinkDialog,
  title: 'Components/Links/New link dialog',
  parameters: { layout: 'fullscreen' },
  args: { onClose: fn(), onChoose: fn() },
} satisfies Meta<typeof NewLinkDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InitialFocus: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await expect(page.getByRole('button', { name: /Add a machine over SSH/ })).toHaveFocus();
  },
};
export const GuestInviteFocus: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.tab();
    await expect(page.getByRole('button', { name: /Invite someone/ })).toHaveFocus();
  },
};
