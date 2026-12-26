import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent, waitFor } from 'storybook/test';
import { LoadingDialog } from '../../../../../packages/client/components/loading-dialog';

const meta = {
  title: 'Components/Overlays/LoadingDialog',
  component: LoadingDialog,
  parameters: { layout: 'fullscreen' },
  args: { failed: false, onRetry: fn(), onClose: fn() },
} satisfies Meta<typeof LoadingDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: 'Loading' });
    await waitFor(() => expect(getComputedStyle(dialog).opacity).toBe('1'), { timeout: 15_000 });
  },
};
export const Failed: Story = {
  args: { failed: true },
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
    await userEvent.keyboard('{Escape}');
    await expect(args.onClose).toHaveBeenCalledOnce();
  },
};
