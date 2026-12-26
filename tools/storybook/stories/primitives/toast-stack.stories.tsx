import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { ToastStack } from '../../../../packages/client/components/toasts';
import { dismissToast, pushToast } from '../../../../packages/client/overlays/toast-store';

const meta = {
  title: 'Primitives/Toasts/On the sign-in page',
  component: ToastStack,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof ToastStack>;

export default meta;

type Story = StoryObj<typeof meta>;

export const TextThatWouldBeLost: Story = {
  beforeEach: () => {
    const id = pushToast({
      variant: 'info',
      durationMs: 0,
      message: 'Signing in loses the unsaved text of report.md',
      action: { label: 'Copy', run: fn() },
    });
    return () => dismissToast(id);
  },
};
