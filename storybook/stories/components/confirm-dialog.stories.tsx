import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { fn } from 'storybook/test';
import { ConfirmDialog } from '../../../webview/components/confirm-dialog';
import { LONG_TEXT } from '../../fixtures/base';

const meta = {
  title: 'Primitives/ConfirmDialog',
  component: ConfirmDialog,
  parameters: { layout: 'centered' },
  render: function ConfirmExample(args) {
    const [open, setOpen] = useState(true);
    return open ? (
      <ConfirmDialog
        {...args}
        onClose={() => {
          setOpen(false);
          args.onClose();
        }}
      />
    ) : (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        Remove workspace…
      </button>
    );
  },
  args: {
    onClose: fn(),
    state: {
      title: 'Remove workspace?',
      message: 'This removes the workspace from your sidebar.',
      confirmLabel: 'Remove workspace',
      onConfirm: fn(),
      onCancel: fn(),
    },
  },
} satisfies Meta<typeof ConfirmDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Destructive: Story = {
  args: { state: { ...meta.args.state, danger: true, focusCancel: true } },
};
export const ThreeActions: Story = {
  args: { state: { ...meta.args.state, secondaryLabel: 'Archive instead', onSecondary: fn() } },
};
export const LongText: Story = {
  args: { state: { ...meta.args.state, title: LONG_TEXT, message: LONG_TEXT } },
};
